import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  DynamoDBDocumentClient,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  CHECKPOINT_TRANSITIONS,
  ConflictError,
  MAX_CODE_ATTEMPTS,
  NotFoundError,
  ValidationError,
  checkpointAfterDelivery,
  checkpointLabel,
  codeMatches,
  deliverQuantity,
  formatItemQuantity,
  nextUncoveredSince,
  isCodeLocked,
  nextCheckpoint,
  outstanding,
  parseDropCode,
  type ActivityEntry,
  type CheckpointAction,
  type Claim,
} from "@blanket-run/core";
import {
  getStoredClaim,
  inventoryUpdate,
  listNeeds,
  listStoredPoints,
  publicClaim,
  tableNames,
  type StoredClaim,
} from "./store";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1" }),
  { marshallOptions: { removeUndefinedValues: true } },
);

function secret() {
  return process.env.DROP_CODE_SECRET || "blanket-run-local-drop-code-secret";
}

export function dropCodeFor(claimId: string, version: number): string {
  const digest = createHmac("sha256", secret()).update(`${claimId}:${version}`).digest();
  const number = digest.readUInt32BE(0) % 1_000_000;
  return String(number).padStart(6, "0");
}

export function hashDropCode(claimId: string, code: string): string {
  return createHash("sha256").update(`${claimId}:${code}`).digest("hex");
}

function activity(entry: Omit<ActivityEntry, "activityId" | "at">): ActivityEntry {
  return {
    activityId: randomUUID(),
    at: new Date().toISOString(),
    ...entry,
  };
}

async function requireClaim(claimId: string): Promise<StoredClaim> {
  const claim = await getStoredClaim(claimId);
  if (!claim) throw new NotFoundError("Claim not found.");
  return claim;
}

function actorFor(action: CheckpointAction, body: unknown): ActivityEntry["actorRole"] {
  const role = body && typeof body === "object" ? (body as Record<string, unknown>).actorRole : undefined;
  if (role === "coordinator" || role === "volunteer" || role === "shelter") return role;
  return action === "pickup" ? "coordinator" : "volunteer";
}

async function pointUpdateFor(
  claim: StoredClaim,
  changes: { reserved?: number; inTransit?: number },
  minimums: { reserved?: number; inTransit?: number },
) {
  const point = (await listStoredPoints()).find((item) => item.pointId === claim.pointId);
  if (!point) throw new NotFoundError("Collection point not found.");
  return {
    Update: {
      TableName: tableNames().points,
      Key: { pointId: claim.pointId },
      ...inventoryUpdate(point, claim.itemType, claim.itemName || claim.itemType, changes, minimums),
    },
  };
}

async function transition(claimId: string, action: Exclude<CheckpointAction, "deliver">, body: unknown): Promise<Claim> {
  const claim = await requireClaim(claimId);
  const target = nextCheckpoint(claim.checkpoint || "Reserved", action);
  const transitionRule = CHECKPOINT_TRANSITIONS[action];
  const now = new Date().toISOString();
  const names = tableNames();
  const deliverQty = deliverQuantity(claim);
  const quantity = formatItemQuantity(claim.itemType, deliverQty, claim.itemName);

  const sets = ["checkpoint = :target", "checkpointLabel = :label"];
  const values: Record<string, unknown> = {
    ":target": target,
    ":label": checkpointLabel(target),
    ":from": transitionRule.from,
  };
  const writes: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]> = [];

  let actionName: ActivityEntry["action"];
  let detail: string;

  if (action === "pickup") {
    const version = Number(claim.codeVersion ?? 0) || 1;
    const code = dropCodeFor(claim.claimId, version);
    sets.push(
      "pickedUpAt = :now",
      "codeVersion = :version",
      "codeHash = :codeHash",
      "failedCodeAttempts = :zero",
      "codeUsed = :unused",
    );
    values[":now"] = now;
    values[":version"] = version;
    values[":codeHash"] = hashDropCode(claim.claimId, code);
    values[":zero"] = 0;
    values[":unused"] = false;
    writes.push(
      await pointUpdateFor(
        claim,
        { reserved: -deliverQty, inTransit: deliverQty },
        { reserved: deliverQty },
      ),
    );
    actionName = "claim_picked_up";
    detail = `${claim.volunteerName} picked up ${quantity} at ${claim.pointName} for ${claim.shelterName}.`;
  } else if (action === "transit") {
    sets.push("inTransitAt = :now");
    values[":now"] = now;
    actionName = "claim_in_transit";
    detail = `${claim.volunteerName} is in transit with ${quantity} from ${claim.pointName} to ${claim.shelterName}.`;
  } else {
    sets.push("arrivedAt = :now");
    values[":now"] = now;
    actionName = "claim_arrived";
    detail = `${claim.volunteerName} arrived at ${claim.shelterName} with ${quantity}.`;
  }

  writes.unshift({
    Update: {
      TableName: names.claims,
      Key: { claimId },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: `attribute_exists(claimId) AND checkpoint = :from AND ${
        claim.qtyDeliver === undefined ? "attribute_not_exists(qtyDeliver)" : "qtyDeliver = :expectedDeliver"
      }`,
      ExpressionAttributeValues: {
        ...values,
        ...(claim.qtyDeliver === undefined ? {} : { ":expectedDeliver": claim.qtyDeliver }),
      },
    },
  });
  writes.push({
    Put: {
      TableName: names.activity,
      Item: activity({
        actorRole: actorFor(action, body),
        action: actionName,
        entityId: claimId,
        detail,
      }),
    },
  });

  try {
    await doc.send(new TransactWriteCommand({ TransactItems: writes }));
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      const latest = await requireClaim(claimId);
      if ((latest.checkpoint || "Reserved") !== transitionRule.from) {
        nextCheckpoint(latest.checkpoint || "Reserved", action);
      }
      throw new ConflictError("This run changed while the checkpoint was being updated. Refresh and try again.");
    }
    throw error;
  }

  return publicClaim((await requireClaim(claimId)) as StoredClaim);
}

export function confirmPickup(claimId: string, body: unknown) {
  return transition(claimId, "pickup", body);
}

export function startTrip(claimId: string, body: unknown) {
  return transition(claimId, "transit", body);
}

export function markArrived(claimId: string, body: unknown) {
  return transition(claimId, "arrive", body);
}

async function recordFailedAttempt(claim: StoredClaim) {
  const failed = Number(claim.failedCodeAttempts ?? 0);
  try {
    await doc.send(
      new UpdateCommand({
        TableName: tableNames().claims,
        Key: { claimId: claim.claimId },
        UpdateExpression: "SET failedCodeAttempts = if_not_exists(failedCodeAttempts, :zero) + :one",
        ConditionExpression:
          "checkpoint = :arrived AND codeVersion = :version AND (attribute_not_exists(failedCodeAttempts) OR failedCodeAttempts = :failed)",
        ExpressionAttributeValues: {
          ":zero": 0,
          ":one": 1,
          ":arrived": "Arrived",
          ":version": Number(claim.codeVersion ?? 1),
          ":failed": failed,
        },
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") {
      throw new ConflictError("The drop code changed while it was being checked. Try again.");
    }
    throw error;
  }

  const attempts = failed + 1;
  await doc.send(
    new PutCommand({
      TableName: tableNames().activity,
      Item: activity({
        actorRole: "volunteer",
        action: "drop_code_failed",
        entityId: claim.claimId,
        detail:
          attempts >= MAX_CODE_ATTEMPTS
            ? `Drop code for ${claim.shelterName} was entered incorrectly ${attempts} times and is locked.`
            : `Incorrect drop code entered for the ${claim.shelterName} delivery. Attempt ${attempts} of ${MAX_CODE_ATTEMPTS}.`,
      }),
    }),
  );

  if (attempts >= MAX_CODE_ATTEMPTS) {
    throw new ConflictError("This drop code is locked. Ask the shelter to issue a new code.");
  }
  throw new ValidationError("That drop code is not correct.");
}

export async function deliver(claimId: string, body: unknown): Promise<Claim> {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const code = parseDropCode(input.code);
  const claim = await requireClaim(claimId);
  nextCheckpoint(claim.checkpoint || "Reserved", "deliver");

  if (claim.codeUsed) {
    throw new ConflictError("This drop code has already been used.");
  }
  const failed = Number(claim.failedCodeAttempts ?? 0);
  if (isCodeLocked(failed)) {
    throw new ConflictError("This drop code is locked. Ask the shelter to issue a new code.");
  }

  if (!claim.codeHash || !codeMatches(claim.codeHash, hashDropCode(claim.claimId, code))) {
    await recordFailedAttempt(claim);
  }

  const need = (await listNeeds()).find((item) => item.needId === claim.needId);
  if (!need) throw new NotFoundError("Shelter need not found.");

  const qty = deliverQuantity(claim);
  if (qty <= 0) {
    throw new ConflictError("This run has nothing left to deliver. Return the items to the collection point.");
  }
  const now = new Date().toISOString();
  const names = tableNames();
  const nextReserved = Math.max(0, need.reserved - qty);
  const nextReceived = need.received + qty;
  const nextOutstanding = outstanding(need.required, nextReceived, nextReserved);
  const target = checkpointAfterDelivery(claim);

  const writes: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]> = [
    {
      Update: {
        TableName: names.claims,
        Key: { claimId },
        UpdateExpression:
          "SET checkpoint = :received, checkpointLabel = :label, receivedAt = :now, codeUsed = :used",
        ConditionExpression: `checkpoint = :arrived AND codeHash = :codeHash AND codeVersion = :version AND (attribute_not_exists(codeUsed) OR codeUsed = :unused) AND (attribute_not_exists(failedCodeAttempts) OR failedCodeAttempts < :limit) AND ${
          claim.qtyDeliver === undefined ? "attribute_not_exists(qtyDeliver)" : "qtyDeliver = :expectedDeliver"
        } AND ${claim.qtyReturn === undefined ? "attribute_not_exists(qtyReturn)" : "qtyReturn = :expectedReturn"}`,
        ExpressionAttributeValues: {
          ":received": target,
          ":label": checkpointLabel(target),
          ":now": now,
          ":used": true,
          ":unused": false,
          ":arrived": "Arrived",
          ":codeHash": claim.codeHash,
          ":version": Number(claim.codeVersion ?? 1),
          ":limit": MAX_CODE_ATTEMPTS,
          ...(claim.qtyDeliver === undefined ? {} : { ":expectedDeliver": claim.qtyDeliver }),
          ...(claim.qtyReturn === undefined ? {} : { ":expectedReturn": claim.qtyReturn }),
        },
      },
    },
    await pointUpdateFor(claim, { inTransit: -qty }, { inTransit: qty }),
    {
      Update: {
        TableName: names.needs,
        Key: { needId: need.needId },
        UpdateExpression:
          "SET reserved = :reserved, received = :received, outstanding = :outstanding, uncoveredSince = :uncoveredSince, agedRedRecorded = :aged",
        ConditionExpression:
          "attribute_exists(needId) AND (attribute_not_exists(reserved) OR reserved = :expectedReserved) AND (attribute_not_exists(received) OR received = :expectedReceived)",
        ExpressionAttributeValues: {
          ":reserved": nextReserved,
          ":received": nextReceived,
          ":outstanding": nextOutstanding,
          ":uncoveredSince": nextUncoveredSince(need.uncoveredSince, nextOutstanding, now) ?? null,
          ":aged": nextOutstanding > 0 ? Boolean(need.agedRedRecorded) : false,
          ":expectedReserved": need.reserved,
          ":expectedReceived": need.received,
        },
      },
    },
    {
      Put: {
        TableName: names.activity,
        Item: activity({
          actorRole: "volunteer",
          action: "claim_received",
          entityId: claimId,
          detail: `${claim.shelterName} received ${formatItemQuantity(claim.itemType, qty, claim.itemName)} from ${claim.volunteerName}, confirmed with the shelter drop code.`,
        }),
      },
    },
  ];

  try {
    await doc.send(new TransactWriteCommand({ TransactItems: writes }));
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      const latest = await requireClaim(claimId);
      if (latest.checkpoint === "Received") {
        throw new ConflictError("This drop code has already been used.");
      }
      throw new ConflictError("This delivery changed while the drop code was being checked. Refresh and try again.");
    }
    throw error;
  }

  return publicClaim(await requireClaim(claimId));
}

export async function issueNewDropCode(claimId: string) {
  const claim = await requireClaim(claimId);
  if (claim.checkpoint === "Reserved") {
    throw new ConflictError("The drop code is created when pickup is confirmed.");
  }
  if (claim.checkpoint === "Received" || claim.codeUsed || !["PickedUp", "InTransit", "Arrived"].includes(claim.checkpoint)) {
    throw new ConflictError("This delivery has already been received.");
  }

  const version = Number(claim.codeVersion ?? 1) + 1;
  const code = dropCodeFor(claim.claimId, version);
  try {
    await doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: tableNames().claims,
              Key: { claimId },
              UpdateExpression:
                "SET codeVersion = :version, codeHash = :codeHash, failedCodeAttempts = :zero",
              ConditionExpression:
                "checkpoint = :checkpoint AND codeVersion = :previous AND (attribute_not_exists(codeUsed) OR codeUsed = :unused)",
              ExpressionAttributeValues: {
                ":version": version,
                ":codeHash": hashDropCode(claim.claimId, code),
                ":zero": 0,
                ":checkpoint": claim.checkpoint,
                ":previous": Number(claim.codeVersion ?? 1),
                ":unused": false,
              },
            },
          },
          {
            Put: {
              TableName: tableNames().activity,
              Item: activity({
                actorRole: "shelter",
                action: "drop_code_reissued",
                entityId: claimId,
                detail: `${claim.shelterName} issued a new drop code for the delivery from ${claim.pointName}.`,
              }),
            },
          },
        ],
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      throw new ConflictError("The drop code changed. Refresh and try again.");
    }
    throw error;
  }

  return {
    claimId,
    code,
    codeVersion: version,
    locked: false,
  };
}

export async function listDropCodes() {
  const { ScanCommand } = await import("@aws-sdk/lib-dynamodb");
  const result = await doc.send(
    new ScanCommand({
      TableName: tableNames().claims,
      ConsistentRead: true,
    }),
  );
  const claims = ((result.Items || []) as StoredClaim[]).filter(
    (item) =>
      item.recordType !== "idempotency" &&
      !item.claimId.startsWith("idempotency#") &&
      ["PickedUp", "InTransit", "Arrived"].includes(item.checkpoint) &&
      deliverQuantity(item) > 0 &&
      !item.codeUsed &&
      item.codeHash,
  );

  return claims
    .map((claim) => {
      const version = Number(claim.codeVersion ?? 1);
      const failed = Number(claim.failedCodeAttempts ?? 0);
      return {
        claimId: claim.claimId,
        shelterId: claim.shelterId,
        shelterName: claim.shelterName,
        pointName: claim.pointName,
        volunteerName: claim.volunteerName,
        itemType: claim.itemType,
        itemName: claim.itemName || claim.itemType,
        qty: deliverQuantity(claim),
        checkpoint: claim.checkpoint,
        checkpointLabel: checkpointLabel(claim.checkpoint),
        code: dropCodeFor(claim.claimId, version),
        codeVersion: version,
        failedCodeAttempts: failed,
        locked: isCodeLocked(failed),
      };
    })
    .sort((a, b) => a.shelterName.localeCompare(b.shelterName) || a.claimId.localeCompare(b.claimId));
}
