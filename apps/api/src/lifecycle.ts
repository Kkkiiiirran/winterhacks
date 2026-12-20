import { randomUUID } from "node:crypto";
import { TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  agedToRed,
  canCancel,
  canConfirmReturn,
  checkpointAfterDelivery,
  checkpointAfterReturn,
  checkpointLabel,
  deliverQuantity,
  formatItemQuantity,
  inventoryFromPoint,
  isPickupExpired,
  nextUncoveredSince,
  normalizeItemName,
  outstanding,
  parseBoolean,
  parseRequiredQuantity,
  reconcileNeed,
  returnInstruction,
  returnQuantity,
  uncoveredHours,
  type ActivityEntry,
  type Claim,
  type Inventory,
  type ShelterNeed,
} from "@blanket-run/core";
import {
  dynamo,
  getStoredClaim,
  listStoredNeeds,
  listStoredPoints,
  makeActivity,
  publicClaim,
  scanClaims,
  tableNames,
  type StoredClaim,
  type StoredNeed,
  type StoredPoint,
} from "./store";

type Write = NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]>[number];
type InventoryDelta = Partial<Record<"available" | "reserved" | "inTransit", number>>;

interface PointChanges {
  point: StoredPoint;
  items: Map<string, { itemName: string; changes: InventoryDelta }>;
}

function isConflict(error: unknown) {
  return error instanceof Error && (error.name === "TransactionCanceledException" || error.name === "ConditionalCheckFailedException");
}

async function requireClaim(claimId: string): Promise<StoredClaim> {
  const claim = await getStoredClaim(claimId);
  if (!claim) throw new NotFoundError("Claim not found.");
  return claim;
}

function quantityText(claim: StoredClaim, qty: number) {
  return formatItemQuantity(claim.itemType, qty, claim.itemName);
}

function addPointChange(
  changes: Map<string, PointChanges>,
  points: StoredPoint[],
  pointId: string,
  itemType: string,
  itemName: string,
  delta: InventoryDelta,
) {
  const point = points.find((item) => item.pointId === pointId);
  if (!point) throw new NotFoundError("Collection point not found.");
  let entry = changes.get(pointId);
  if (!entry) {
    entry = { point, items: new Map() };
    changes.set(pointId, entry);
  }
  const key = normalizeItemName(itemType);
  const current = entry.items.get(key) ?? { itemName, changes: {} };
  for (const field of ["available", "reserved", "inTransit"] as const) {
    if (delta[field]) current.changes[field] = (current.changes[field] ?? 0) + delta[field]!;
  }
  entry.items.set(key, current);
}

function pointWrites(changes: Map<string, PointChanges>): Write[] {
  const writes: Write[] = [];
  for (const { point, items } of changes.values()) {
    const next: Inventory = structuredClone(inventoryFromPoint(point));
    for (const [key, change] of items) {
      const current = next[key] ?? { itemName: change.itemName, available: 0, reserved: 0, inTransit: 0 };
      next[key] = {
        itemName: current.itemName || change.itemName,
        available: Math.max(0, Number(current.available ?? 0) + (change.changes.available ?? 0)),
        reserved: Math.max(0, Number(current.reserved ?? 0) + (change.changes.reserved ?? 0)),
        inTransit: Math.max(0, Number(current.inTransit ?? 0) + (change.changes.inTransit ?? 0)),
      };
    }
    const stored = point.inventoryStored;
    const conditions = ["attribute_exists(pointId)"];
    const values: Record<string, unknown> = { ":inventory": next };
    if (stored) {
      conditions.push("inventory = :previousInventory");
      values[":previousInventory"] = point.inventory;
    } else {
      conditions.push("attribute_not_exists(inventory)");
    }
    writes.push({
      Update: {
        TableName: tableNames().points,
        Key: { pointId: point.pointId },
        UpdateExpression: "SET inventory = :inventory",
        ConditionExpression: conditions.join(" AND "),
        ExpressionAttributeValues: values,
      },
    });
  }
  return writes;
}

function needCondition(need: StoredNeed) {
  const conditions = [
    "attribute_exists(needId)",
    "#required = :expectedRequired",
    "(attribute_not_exists(reserved) OR reserved = :expectedReserved)",
    "(attribute_not_exists(received) OR received = :expectedReceived)",
  ];
  const values: Record<string, unknown> = {
    ":expectedRequired": need.required,
    ":expectedReserved": need.reserved,
    ":expectedReceived": need.received,
  };
  const storedSince = need.storedUncoveredSince === undefined ? need.uncoveredSince : need.storedUncoveredSince;
  if (storedSince) {
    conditions.push("uncoveredSince = :expectedSince");
    values[":expectedSince"] = storedSince;
  } else {
    conditions.push("(attribute_not_exists(uncoveredSince) OR uncoveredSince = :nullSince)");
    values[":nullSince"] = null;
  }
  return { conditions: conditions.join(" AND "), values };
}

function activityWrite(entry: Omit<ActivityEntry, "activityId" | "at">): Write {
  return {
    Put: {
      TableName: tableNames().activity,
      Item: { ...makeActivity(entry), activityId: randomUUID() },
    },
  };
}

function claimCondition(claim: StoredClaim) {
  const conditions = ["attribute_exists(claimId)", "checkpoint = :expectedCheckpoint"];
  const values: Record<string, unknown> = {
    ":expectedCheckpoint": claim.checkpoint || "Reserved",
  };
  if (claim.qtyDeliver === undefined) {
    conditions.push("attribute_not_exists(qtyDeliver)");
  } else {
    conditions.push("qtyDeliver = :expectedDeliver");
    values[":expectedDeliver"] = claim.qtyDeliver;
  }
  if (claim.qtyReturn === undefined) {
    conditions.push("attribute_not_exists(qtyReturn)");
  } else {
    conditions.push("qtyReturn = :expectedReturn");
    values[":expectedReturn"] = claim.qtyReturn;
  }
  return { conditions: conditions.join(" AND "), values };
}

async function transact(writes: Write[], conflictMessage: string) {
  if (writes.length === 0) return;
  if (writes.length > 100) {
    throw new ConflictError("Too many runs changed at once. Refresh and try again.");
  }
  try {
    await dynamo.send(new TransactWriteCommand({ TransactItems: writes }));
  } catch (error) {
    if (isConflict(error)) throw new ConflictError(conflictMessage);
    throw error;
  }
}

function actorFrom(body: unknown, fallback: ActivityEntry["actorRole"]): ActivityEntry["actorRole"] {
  const role = body && typeof body === "object" ? (body as Record<string, unknown>).actorRole : undefined;
  if (role === "coordinator" || role === "volunteer" || role === "shelter") return role;
  return fallback;
}

function releaseWrite(
  claim: StoredClaim,
  checkpoint: "Cancelled" | "Expired",
  label: string,
  now: string,
): Write {
  const condition = claimCondition(claim);
  return {
    Update: {
      TableName: tableNames().claims,
      Key: { claimId: claim.claimId },
      UpdateExpression: `SET checkpoint = :checkpoint, checkpointLabel = :label, ${checkpoint === "Cancelled" ? "cancelledAt" : "expiredAt"} = :now, qtyDeliver = :zero`,
      ConditionExpression: condition.conditions,
      ExpressionAttributeValues: {
        ...condition.values,
        ":checkpoint": checkpoint,
        ":label": label,
        ":now": now,
        ":zero": 0,
      },
    },
  };
}

async function releaseReservedClaim(
  claim: StoredClaim,
  checkpoint: "Cancelled" | "Expired",
  label: string,
  actorRole: ActivityEntry["actorRole"],
  action: ActivityEntry["action"],
  detail: string,
) {
  const [points, needs] = await Promise.all([listStoredPoints(), listStoredNeeds()]);
  const need = needs.find((item) => item.needId === claim.needId);
  const quantity = deliverQuantity(claim);
  const now = new Date().toISOString();
  const changes = new Map<string, PointChanges>();
  addPointChange(changes, points, claim.pointId, claim.itemType, claim.itemName || claim.itemType, {
    reserved: -quantity,
    available: quantity,
  });
  const writes: Write[] = [releaseWrite(claim, checkpoint, label, now), ...pointWrites(changes)];
  if (need) {
    const nextReserved = Math.max(0, need.reserved - quantity);
    const nextOutstanding = outstanding(need.required, need.received, nextReserved);
    const condition = needCondition(need);
    writes.push({
      Update: {
        TableName: tableNames().needs,
        Key: { needId: need.needId },
        UpdateExpression:
          "SET reserved = :reserved, outstanding = :outstanding, uncoveredSince = :uncoveredSince, agedRedRecorded = :aged",
        ConditionExpression: condition.conditions,
        ExpressionAttributeNames: { "#required": "required" },
        ExpressionAttributeValues: {
          ...condition.values,
          ":reserved": nextReserved,
          ":outstanding": nextOutstanding,
          ":uncoveredSince": nextUncoveredSince(need.uncoveredSince, nextOutstanding, now) ?? null,
          ":aged": nextOutstanding > 0 ? Boolean(need.agedRedRecorded) : false,
        },
      },
    });
  }
  writes.push(activityWrite({ actorRole, action, entityId: claim.claimId, detail }));
  await transact(writes, "This run changed while it was being updated. Refresh and try again.");
}

export async function cancelClaim(claimId: string, body: unknown): Promise<Claim> {
  await runMaintenance();
  const claim = await requireClaim(claimId);
  canCancel(claim.checkpoint || "Reserved");
  const quantity = deliverQuantity(claim);
  const actor = actorFrom(body, "volunteer");
  await releaseReservedClaim(
    claim,
    "Cancelled",
    checkpointLabel("Cancelled"),
    actor,
    "claim_cancelled",
    `${claim.volunteerName}'s claim for ${quantityText(claim, quantity)} from ${claim.pointName} to ${claim.shelterName} was cancelled. ${quantityText(claim, quantity)} returned to available stock at ${claim.pointName}.`,
  );
  return publicClaim(await requireClaim(claimId));
}

export async function confirmReturn(claimId: string, body: unknown): Promise<Claim> {
  const claim = await requireClaim(claimId);
  canConfirmReturn(claim);
  const quantity = returnQuantity(claim);
  const next = checkpointAfterReturn(claim);
  const now = new Date().toISOString();
  const points = await listStoredPoints();
  const changes = new Map<string, PointChanges>();
  addPointChange(changes, points, claim.pointId, claim.itemType, claim.itemName || claim.itemType, {
    inTransit: -quantity,
    available: quantity,
  });
  const condition = claimCondition(claim);
  const writes: Write[] = [
    {
      Update: {
        TableName: tableNames().claims,
        Key: { claimId },
        UpdateExpression:
          "SET checkpoint = :checkpoint, checkpointLabel = :label, returnConfirmed = :confirmed, returnedAt = :now",
        ConditionExpression: `${condition.conditions} AND (attribute_not_exists(returnConfirmed) OR returnConfirmed = :unconfirmed)`,
        ExpressionAttributeValues: {
          ...condition.values,
          ":checkpoint": next,
          ":label": checkpointLabel(next),
          ":confirmed": true,
          ":unconfirmed": false,
          ":now": now,
        },
      },
    },
    ...pointWrites(changes),
    activityWrite({
      actorRole: actorFrom(body, "coordinator"),
      action: "claim_returned",
      entityId: claimId,
      detail: `${claim.pointName} confirmed the return of ${quantityText(claim, quantity)} from ${claim.volunteerName}. ${quantityText(claim, quantity)} is available again at ${claim.pointName}.`,
    }),
  ];
  await transact(writes, "This return changed while it was being confirmed. Refresh and try again.");
  return publicClaim(await requireClaim(claimId));
}

export interface NeedChangeResult extends ShelterNeed {
  adjustments: Array<{
    claimId: string;
    volunteerName: string;
    checkpoint: string;
    checkpointLabel: string;
    qtyDeliver: number;
    qtyReturn: number;
    released: number;
    instruction: string | null;
  }>;
}

export async function changeNeed(needId: string, body: unknown): Promise<NeedChangeResult> {
  await runMaintenance();
  if (!body || typeof body !== "object") {
    throw new ValidationError("Request body is required.");
  }
  const input = body as Record<string, unknown>;
  if (input.required === undefined && input.urgent === undefined) {
    throw new ValidationError("Provide a required quantity or an urgent flag.");
  }

  const [needs, claims, points] = await Promise.all([listStoredNeeds(), scanClaims(), listStoredPoints()]);
  const current = needs.find((need) => need.needId === needId);
  if (!current) throw new NotFoundError("Shelter need not found.");

  const required = input.required === undefined ? current.required : parseRequiredQuantity(input.required);
  const urgent = input.urgent === undefined ? current.urgent : parseBoolean(input.urgent, "Urgent");
  const quantityChanged = required !== current.required;
  const urgentChanged = urgent !== current.urgent;

  const reconciliation = reconcileNeed(current, claims, required);

  const reducing = quantityChanged && required < current.required;
  const releasedFromNeed = reducing
    ? reconciliation.adjustments.reduce((sum, item) => sum + item.released + item.returnAdded, 0)
    : 0;
  const reservedAfter = Math.max(0, current.reserved - releasedFromNeed);

  const now = new Date().toISOString();
  const nextOutstanding = outstanding(required, current.received, reservedAfter);
  const condition = needCondition(current);
  const writes: Write[] = [
    {
      Update: {
        TableName: tableNames().needs,
        Key: { needId },
        UpdateExpression:
          "SET #required = :required, urgent = :urgent, reserved = :reserved, outstanding = :outstanding, uncoveredSince = :uncoveredSince, agedRedRecorded = :aged",
        ConditionExpression: condition.conditions,
        ExpressionAttributeNames: { "#required": "required" },
        ExpressionAttributeValues: {
          ...condition.values,
          ":required": required,
          ":urgent": urgent,
          ":reserved": reservedAfter,
          ":outstanding": nextOutstanding,
          ":uncoveredSince": nextUncoveredSince(current.uncoveredSince, nextOutstanding, now) ?? null,
          ":aged": nextOutstanding > 0 ? Boolean(current.agedRedRecorded) : false,
        },
      },
    },
  ];

  const pointChanges = new Map<string, PointChanges>();
  const responseAdjustments: NeedChangeResult["adjustments"] = [];

  if (reducing) {
    for (const adjustment of reconciliation.adjustments) {
      if (!adjustment.changed) continue;
      const claim = claims.find((item) => item.claimId === adjustment.claimId)!;
      const claimCheck = claimCondition(claim);
      const sets = [
        "checkpoint = :checkpoint",
        "checkpointLabel = :label",
        "qtyDeliver = :qtyDeliver",
        "qtyReturn = :qtyReturn",
        "returnConfirmed = :returnConfirmed",
      ];
      const values: Record<string, unknown> = {
        ...claimCheck.values,
        ":checkpoint": adjustment.checkpoint,
        ":label": adjustment.checkpointLabel,
        ":qtyDeliver": adjustment.qtyDeliver,
        ":qtyReturn": adjustment.qtyReturn,
        ":returnConfirmed": adjustment.returnConfirmed,
      };
      if (adjustment.checkpoint === "Cancelled") {
        sets.push("cancelledAt = :now");
        values[":now"] = now;
      }
      writes.push({
        Update: {
          TableName: tableNames().claims,
          Key: { claimId: claim.claimId },
          UpdateExpression: `SET ${sets.join(", ")}`,
          ConditionExpression: claimCheck.conditions,
          ExpressionAttributeValues: values,
        },
      });

      if (adjustment.released > 0) {
        addPointChange(pointChanges, points, claim.pointId, claim.itemType, claim.itemName || claim.itemType, {
          reserved: -adjustment.released,
          available: adjustment.released,
        });
        writes.push(
          activityWrite({
            actorRole: "shelter",
            action: adjustment.checkpoint === "Cancelled" ? "claim_cancelled" : "claim_released",
            entityId: claim.claimId,
            detail:
              adjustment.checkpoint === "Cancelled"
                ? `${current.name} no longer needs ${quantityText(claim, adjustment.released)} from ${claim.volunteerName}. The claim was cancelled and ${quantityText(claim, adjustment.released)} returned to available stock at ${claim.pointName}.`
                : `${current.name} lowered its need. ${quantityText(claim, adjustment.released)} reserved by ${claim.volunteerName} returned to available stock at ${claim.pointName}. ${claim.volunteerName} will deliver ${quantityText(claim, adjustment.qtyDeliver)}.`,
          }),
        );
      }
      if (adjustment.returnAdded > 0) {
        const instruction = returnInstruction({
          itemType: claim.itemType,
          itemName: claim.itemName,
          qty: Number(claim.qty),
          qtyDeliver: adjustment.qtyDeliver,
          qtyReturn: adjustment.qtyReturn,
          pointName: claim.pointName,
        });
        writes.push(
          activityWrite({
            actorRole: "shelter",
            action: "claim_return_assigned",
            entityId: claim.claimId,
            detail: `${current.name} lowered its need. ${claim.volunteerName}: ${instruction ?? `return ${quantityText(claim, adjustment.qtyReturn)} to ${claim.pointName}`}.`,
          }),
        );
      }

      responseAdjustments.push({
        claimId: claim.claimId,
        volunteerName: claim.volunteerName,
        checkpoint: adjustment.checkpoint,
        checkpointLabel: adjustment.checkpointLabel,
        qtyDeliver: adjustment.qtyDeliver,
        qtyReturn: adjustment.qtyReturn,
        released: adjustment.released,
        instruction:
          adjustment.returnAdded > 0
            ? returnInstruction({
                itemType: claim.itemType,
                itemName: claim.itemName,
                qty: Number(claim.qty),
                qtyDeliver: adjustment.qtyDeliver,
                qtyReturn: adjustment.qtyReturn,
                pointName: claim.pointName,
              })
            : adjustment.released > 0
              ? `${quantityText(claim, adjustment.released)} returned to available stock at ${claim.pointName}.`
              : null,
      });
    }
  }
  writes.push(...pointWrites(pointChanges));

  if (quantityChanged) {
    writes.push(
      activityWrite({
        actorRole: "shelter",
        action: "need_updated",
        entityId: needId,
        detail: `${current.name} changed the ${current.itemName} need from ${current.required} to ${required}.`,
      }),
    );
  }
  if (urgentChanged) {
    writes.push(
      activityWrite({
        actorRole: "shelter",
        action: "urgent_set",
        entityId: needId,
        detail: `${current.name} ${urgent ? "marked" : "cleared"} urgent on the ${current.itemName} need.`,
      }),
    );
  }

  const updatedView = {
    ...current,
    required,
    urgent,
    reserved: reservedAfter,
    adjustments: responseAdjustments,
  };

  if (!quantityChanged && !urgentChanged) {
    return {
      ...current,
      adjustments: [],
    };
  }

  await transact(writes, "This need changed while you were editing it. Refresh and try again.");
  const latest: StoredNeed = (await listStoredNeeds()).find((need) => need.needId === needId) ?? updatedView;
  const { storedUncoveredSince: _stored, ...view } = latest;
  return { ...view, adjustments: responseAdjustments };
}

let maintenanceRunning: Promise<void> | null = null;

export async function runMaintenance(): Promise<{ expired: number; aged: number }> {
  if (maintenanceRunning) {
    await maintenanceRunning;
  }
  let expired = 0;
  let aged = 0;
  const task = (async () => {
    const nowDate = new Date();
    const now = nowDate.toISOString();
    const claims = await scanClaims();
    for (const claim of claims) {
      if (!isPickupExpired({ checkpoint: claim.checkpoint || "Reserved", pickupBy: claim.pickupBy }, nowDate)) continue;
      const quantity = deliverQuantity(claim);
      try {
        await releaseReservedClaim(
          claim,
          "Expired",
          checkpointLabel("Expired"),
          "system",
          "claim_expired",
          `The pickup window for ${claim.volunteerName}'s claim of ${quantityText(claim, quantity)} from ${claim.pointName} to ${claim.shelterName} expired. ${quantityText(claim, quantity)} returned to available stock at ${claim.pointName}.`,
        );
        expired += 1;
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }

    const needs = await listStoredNeeds();
    for (const need of needs) {
      const outstandingNow = need.outstanding;
      if (outstandingNow > 0 && !need.storedUncoveredSince) {
        try {
          await dynamo.send(
            new UpdateCommand({
              TableName: tableNames().needs,
              Key: { needId: need.needId },
              UpdateExpression: "SET uncoveredSince = :now",
              ConditionExpression: "attribute_not_exists(uncoveredSince) OR uncoveredSince = :null",
              ExpressionAttributeValues: { ":now": now, ":null": null },
            }),
          );
          need.uncoveredSince = now;
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
      }
      if (outstandingNow <= 0 && (need.storedUncoveredSince || need.agedRedRecorded)) {
        try {
          await dynamo.send(
            new UpdateCommand({
              TableName: tableNames().needs,
              Key: { needId: need.needId },
              UpdateExpression: "SET uncoveredSince = :null, agedRedRecorded = :no",
              ExpressionAttributeValues: { ":null": null, ":no": false },
            }),
          );
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
        continue;
      }
      if (agedToRed(need, nowDate) && !need.agedRedRecorded) {
        const hours = uncoveredHours(need.uncoveredSince, nowDate);
        try {
          await dynamo.send(
            new TransactWriteCommand({
              TransactItems: [
                {
                  Update: {
                    TableName: tableNames().needs,
                    Key: { needId: need.needId },
                    UpdateExpression: "SET agedRedRecorded = :yes",
                    ConditionExpression:
                      "uncoveredSince = :since AND (attribute_not_exists(agedRedRecorded) OR agedRedRecorded = :no)",
                    ExpressionAttributeValues: {
                      ":yes": true,
                      ":no": false,
                      ":since": need.uncoveredSince,
                    },
                  },
                },
                activityWrite({
                  actorRole: "system",
                  action: "need_aged_red",
                  entityId: need.needId,
                  detail: `${need.name} ${need.itemName} need turned red after being uncovered for ${hours} hours.`,
                }),
              ],
            }),
          );
          aged += 1;
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
      }
    }
  })();
  maintenanceRunning = task;
  try {
    await task;
    const { ensureAlerts } = await import("./sharing");
    await ensureAlerts();
  } catch (error) {
    if (!(error instanceof Error && error.name === "ResourceNotFoundException")) throw error;
  } finally {
    maintenanceRunning = null;
  }
  return { expired, aged };
}

export function deliveryCheckpoint(claim: StoredClaim) {
  return checkpointAfterDelivery(claim);
}
