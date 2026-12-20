import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import {
  CHECKPOINT_AT_POINT,
  CHECKPOINT_AT_POINT_LABEL,
  ConflictError,
  NotFoundError,
  SEED_NEEDS,
  SEED_POINTS,
  ValidationError,
  addStock,
  assertRequiredCoversCommitments,
  buildClaim,
  buildSuggestions,
  checkpointLabel,
  displayItemName,
  findClaimableSuggestion,
  formatItemQuantity,
  inventoryFromPoint,
  needIdFor,
  normalizeItemName,
  parseClaimRequest,
  sameClaimRequest,
  type Claim,
  type ClaimRequest,
  findDuplicateNeed,
  parseBoolean,
  parseItemType,
  parsePositiveInteger,
  presentNeed,
  sortNeeds,
  type ActivityEntry,
  type CollectionPoint,
  type Inventory,
  type ItemType,
  type ShelterNeed,
  type SuggestionResult,
  deliverQuantity,
  nextUncoveredSince,
  parseRequiredQuantity,
  returnInstruction,
  returnQuantity,
} from "@blanket-run/core";
import { resolveDistances } from "./distances";

const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
  marshallOptions: { removeUndefinedValues: true },
});

export function tableNames() {
  return {
    points: process.env.POINTS_TABLE || "blanket-run-points",
    needs: process.env.NEEDS_TABLE || "blanket-run-needs",
    activity: process.env.ACTIVITY_TABLE || "blanket-run-activity",
    claims: process.env.CLAIMS_TABLE || "blanket-run-claims",
    alerts: process.env.ALERTS_TABLE || "blanket-run-alerts",
    appeals: process.env.APPEALS_TABLE || "blanket-run-appeals",
  };
}

async function scanAll<T>(tableName: string): Promise<T[]> {
  const items: T[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await doc.send(
      new ScanCommand({
        TableName: tableName,
        ExclusiveStartKey: startKey,
        ConsistentRead: true,
      }),
    );
    items.push(...((result.Items || []) as T[]));
    startKey = result.LastEvaluatedKey;
  } while (startKey);
  return items;
}

export interface StoredPoint extends CollectionPoint {
  inventoryStored: boolean;
}

function pointView(item: CollectionPoint): StoredPoint {
  const inventory = inventoryFromPoint(item);
  return {
    pointId: item.pointId,
    name: item.name,
    area: item.area,
    inventory,
    inventoryStored: Boolean(item.inventory && typeof item.inventory === "object"),
    blanketAvailable: inventory.blanket?.available ?? 0,
    jacketAvailable: inventory.jacket?.available ?? 0,
    blanketReserved: inventory.blanket?.reserved ?? 0,
    jacketReserved: inventory.jacket?.reserved ?? 0,
    lat: Number(item.lat),
    lng: Number(item.lng),
    checkpoint: CHECKPOINT_AT_POINT,
    checkpointLabel: CHECKPOINT_AT_POINT_LABEL,
  };
}

export function publicPoint(point: StoredPoint): CollectionPoint {
  const { inventoryStored: _stored, ...view } = point;
  return view;
}

type InventoryChange = Partial<Pick<Inventory[string], "available" | "reserved" | "inTransit">>;

/**
 * Builds a DynamoDB update for one item in a collection point's inventory.
 * Legacy points without an inventory map are rewritten with the converted inventory.
 */
export function inventoryUpdate(
  point: StoredPoint,
  itemType: string,
  displayName: string,
  changes: InventoryChange,
  minimums: InventoryChange = {},
) {
  const key = normalizeItemName(itemType);
  const current = point.inventory[key] ?? {
    itemName: displayName,
    available: 0,
    reserved: 0,
    inTransit: 0,
  };

  if (!point.inventoryStored) {
    const next: Inventory = structuredClone(point.inventory);
    const entry = { ...current, itemName: point.inventory[key]?.itemName || displayName };
    for (const field of ["available", "reserved", "inTransit"] as const) {
      if (changes[field] !== undefined) entry[field] += changes[field]!;
    }
    next[key] = entry;
    const conditions = ["attribute_exists(pointId)", "attribute_not_exists(inventory)"];
    const values: Record<string, unknown> = { ":inventory": next };
    const names: Record<string, string> = {};
    for (const legacyItem of ["blanket", "jacket"] as const) {
      for (const field of ["Available", "Reserved"] as const) {
        const legacy = `${legacyItem}${field}`;
        const original = (point as unknown as Record<string, unknown>)[legacy];
        const token = `${legacyItem}${field}`;
        names[`#${token}`] = legacy;
        if (original === undefined) {
          conditions.push(`attribute_not_exists(#${token})`);
        } else {
          values[`:${token}`] = Number(original);
          conditions.push(`#${token} = :${token}`);
        }
      }
    }
    return {
      UpdateExpression: "SET inventory = :inventory",
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
      ExpressionAttributeValues: values,
    };
  }

  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  const conditions = ["attribute_exists(pointId)", "attribute_exists(inventory)"];

  if (!point.inventory[key]) {
    names["#entry"] = key;
    values[":entry"] = {
      itemName: displayName,
      available: Math.max(0, changes.available ?? 0),
      reserved: Math.max(0, changes.reserved ?? 0),
      inTransit: Math.max(0, changes.inTransit ?? 0),
    };
    conditions.push("attribute_not_exists(inventory.#entry)");
    return {
      UpdateExpression: "SET inventory.#entry = :entry",
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    };
  }

  for (const field of ["available", "reserved", "inTransit"] as const) {
    const delta = changes[field];
    if (delta === undefined || delta === 0) continue;
    names["#item"] = key;
    values[":zero"] = 0;
    names[`#${field}`] = field;
    values[`:delta_${field}`] = delta;
    sets.push(`inventory.#item.#${field} = if_not_exists(inventory.#item.#${field}, :zero) + :delta_${field}`);
    const minimum = minimums[field];
    if (minimum !== undefined) {
      values[`:minimum_${field}`] = minimum;
      conditions.push(
        `(attribute_not_exists(inventory.#item.#${field}) AND :minimum_${field} <= :zero) OR inventory.#item.#${field} >= :minimum_${field}`,
      );
    }
  }

  return {
    UpdateExpression: `SET ${sets.join(", ")}`,
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}

function needView(item: ShelterNeed): ShelterNeed {
  return presentNeed({
    needId: item.needId,
    shelterId: item.shelterId,
    name: item.name,
    area: item.area,
    itemType: normalizeItemName(item.itemType),
    itemName: item.itemName || item.itemType,
    required: Number(item.required),
    received: Number(item.received ?? 0),
    reserved: Number(item.reserved ?? 0),
    urgent: Boolean(item.urgent),
    lat: Number(item.lat),
    lng: Number(item.lng),
    ...(item.uncoveredSince ? { uncoveredSince: item.uncoveredSince } : {}),
    ...(item.agedRedRecorded ? { agedRedRecorded: true } : {}),
  });
}

export async function scanClaims(): Promise<StoredClaim[]> {
  const items = await scanAll<StoredClaim>(tableNames().claims);
  return items.filter((item) => item.recordType !== "idempotency" && !item.claimId.startsWith("idempotency#"));
}

export function makeActivity(entry: Omit<ActivityEntry, "activityId" | "at"> & { at?: string }): ActivityEntry {
  return activityItem(entry);
}

export const dynamo = doc;

function activityItem(entry: Omit<ActivityEntry, "activityId" | "at"> & { at?: string }): ActivityEntry {
  return {
    activityId: randomUUID(),
    at: entry.at || new Date().toISOString(),
    actorRole: entry.actorRole,
    action: entry.action,
    entityId: entry.entityId,
    detail: entry.detail,
  };
}

export async function listStoredPoints(): Promise<StoredPoint[]> {
  const items = await scanAll<CollectionPoint>(tableNames().points);
  return items.map(pointView).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listPoints(): Promise<CollectionPoint[]> {
  return (await listStoredPoints()).map(publicPoint);
}

export async function listNeeds(): Promise<ShelterNeed[]> {
  const items = await scanAll<ShelterNeed>(tableNames().needs);
  return sortNeeds(items.map(needView));
}

export interface StoredNeed extends ShelterNeed {
  storedUncoveredSince?: string | null;
}

export async function listStoredNeeds(): Promise<StoredNeed[]> {
  const items = await scanAll<ShelterNeed>(tableNames().needs);
  return items.map((item) => ({
    ...needView(item),
    storedUncoveredSince: item.uncoveredSince ?? null,
  }));
}

export async function listActivity(): Promise<ActivityEntry[]> {
  const items = await scanAll<ActivityEntry>(tableNames().activity);
  return items.sort((a, b) => b.at.localeCompare(a.at) || b.activityId.localeCompare(a.activityId)).slice(0, 50);
}

export async function getSuggestions(): Promise<SuggestionResult & { generatedAt: string }> {
  const [points, needs] = await Promise.all([listPoints(), listNeeds()]);
  const lookup = await resolveDistances(points, needs);
  return {
    ...buildSuggestions(points, needs, lookup.distances),
    generatedAt: new Date().toISOString(),
  };
}

export interface StoredClaim extends Claim {
  recordType?: "claim" | "idempotency";
  codeHash?: string;
  codeVersion?: number;
  codeUsed?: boolean;
  volunteerId?: string;
}

export function publicClaim(item: StoredClaim): Claim {
  const checkpoint = item.checkpoint || "Reserved";
  const failed = Number(item.failedCodeAttempts ?? 0);
  return {
    claimId: item.claimId,
    volunteerName: item.volunteerName,
    suggestionId: item.suggestionId,
    needId: item.needId,
    shelterId: item.shelterId,
    shelterName: item.shelterName,
    pointId: item.pointId,
    pointName: item.pointName,
    itemType: item.itemType,
    itemName: item.itemName || item.itemType,
    qty: Number(item.qty),
    checkpoint,
    checkpointLabel:
      checkpoint === "Cancelled" && item.checkpointLabel === "Cancelled because the shelter need changed"
        ? item.checkpointLabel
        : checkpointLabel(checkpoint),
    claimedAt: item.claimedAt,
    pickupBy: item.pickupBy,
    idempotencyKey: item.idempotencyKey,
    distanceKm: Number(item.distanceKm),
    distanceSource: item.distanceSource,
    ...(item.pickedUpAt ? { pickedUpAt: item.pickedUpAt } : {}),
    ...(item.inTransitAt ? { inTransitAt: item.inTransitAt } : {}),
    ...(item.arrivedAt ? { arrivedAt: item.arrivedAt } : {}),
    ...(item.receivedAt ? { receivedAt: item.receivedAt } : {}),
    failedCodeAttempts: failed,
    codeLocked: failed >= 5,
    qtyDeliver: deliverQuantity(item),
    qtyReturn: returnQuantity(item),
    returnConfirmed: Boolean(item.returnConfirmed),
    ...(item.cancelledAt ? { cancelledAt: item.cancelledAt } : {}),
    ...(item.expiredAt ? { expiredAt: item.expiredAt } : {}),
    ...(item.returnedAt ? { returnedAt: item.returnedAt } : {}),
    returnInstruction: returnInstruction({
      itemType: item.itemType,
      itemName: item.itemName || item.itemType,
      qty: Number(item.qty),
      qtyDeliver: deliverQuantity(item),
      qtyReturn: returnQuantity(item),
      returnConfirmed: Boolean(item.returnConfirmed),
      pointName: item.pointName,
      checkpoint,
      receivedAt: item.receivedAt,
    }),
  };
}

export async function getStoredClaim(claimId: string): Promise<StoredClaim | undefined> {
  if (claimId.startsWith("idempotency#")) return undefined;
  const item = await getItem<StoredClaim>(claimId);
  if (!item || item.recordType === "idempotency") return undefined;
  return item;
}

interface IdempotencyRecord {
  claimId: string;
  recordType: "idempotency";
  targetClaimId: string;
  request: ClaimRequest;
  volunteerId?: string;
}

function idempotencyId(key: string) {
  return `idempotency#${key}`;
}

async function getItem<T>(key: string): Promise<T | undefined> {
  const result = await doc.send(
    new GetCommand({
      TableName: tableNames().claims,
      Key: { claimId: key },
      ConsistentRead: true,
    }),
  );
  return result.Item as T | undefined;
}

export async function listClaims(volunteerName?: string): Promise<Claim[]> {
  const items = await scanAll<StoredClaim>(tableNames().claims);
  const name = volunteerName?.trim();
  return items
    .filter((item) => item.recordType !== "idempotency" && !item.claimId.startsWith("idempotency#"))
    .filter((item) => !name || item.volunteerName === name)
    .map(publicClaim)
    .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt) || a.claimId.localeCompare(b.claimId));
}

async function replayIdempotentClaim(request: ClaimRequest, volunteerId?: string): Promise<Claim | undefined> {
  const record = await getItem<IdempotencyRecord>(idempotencyId(request.idempotencyKey));
  if (!record) return undefined;
  if (!sameClaimRequest({ ...record.request } as Claim, request)) {
    throw new ConflictError("This idempotency key was already used for a different claim.");
  }
  if (volunteerId && record.volunteerId && record.volunteerId !== volunteerId) {
    throw new ConflictError("This idempotency key was already used for a different claim.");
  }
  const claim = await getItem<StoredClaim>(record.targetClaimId);
  if (!claim) {
    throw new ConflictError("This run is no longer available. Refresh to see the latest suggestions.");
  }
  if (volunteerId && claim.volunteerId && claim.volunteerId !== volunteerId) {
    throw new ConflictError("This idempotency key was already used for a different claim.");
  }
  return publicClaim(claim);
}

export async function createClaim(body: unknown, volunteerId?: string): Promise<{ claim: Claim; created: boolean }> {
  const request = parseClaimRequest(body);

  const replay = await replayIdempotentClaim(request, volunteerId);
  if (replay) return { claim: replay, created: false };

  const [points, needs] = await Promise.all([listStoredPoints(), listNeeds()]);
  const lookup = await resolveDistances(points, needs);
  const matching = buildSuggestions(points, needs, lookup.distances);
  const suggestion = findClaimableSuggestion(matching.suggestions, request, needs);

  const point = points.find((item) => item.pointId === suggestion.pointId);
  const need = needs.find((item) => item.needId === suggestion.needId);
  if (!point || !need) {
    throw new ConflictError("This run is no longer available. Refresh to see the latest suggestions.");
  }

  const claimedAt = new Date().toISOString();
  const claimId = randomUUID();
  const claim = buildClaim(claimId, request, suggestion, claimedAt);
  const nextOutstanding = Math.max(0, need.required - need.received - need.reserved - request.qty);
  const names = tableNames();
  const pointUpdate = inventoryUpdate(
    point,
    suggestion.itemType,
    suggestion.itemName || suggestion.itemType,
    { available: -request.qty, reserved: request.qty },
    { available: request.qty },
  );
  const activity = activityItem({
    actorRole: "volunteer",
    action: "claim_reserved",
    entityId: claimId,
    detail: `${request.volunteerName} reserved ${formatItemQuantity(suggestion.itemType, request.qty, suggestion.itemName)} at ${point.name} for ${need.name}. Pickup by ${claim.pickupBy}.`,
    at: claimedAt,
  });

  const idempotency: IdempotencyRecord = {
    claimId: idempotencyId(request.idempotencyKey),
    recordType: "idempotency",
    targetClaimId: claimId,
    request,
    ...(volunteerId ? { volunteerId } : {}),
  };

  try {
    await doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: names.points,
              Key: { pointId: point.pointId },
              ...pointUpdate,
            },
          },
          {
            Update: {
              TableName: names.needs,
              Key: { needId: need.needId },
              UpdateExpression:
                "SET reserved = if_not_exists(reserved, :zero) + :qty, outstanding = :outstanding, uncoveredSince = :uncoveredSince",
              ConditionExpression:
                "attribute_exists(needId) AND #required = :expectedRequired AND (attribute_not_exists(reserved) OR reserved = :expectedReserved) AND (attribute_not_exists(received) OR received = :expectedReceived) AND #required >= :minimumRequired",
              ExpressionAttributeNames: { "#required": "required" },
              ExpressionAttributeValues: {
                ":qty": request.qty,
                ":zero": 0,
                ":outstanding": nextOutstanding,
                ":uncoveredSince": nextUncoveredSince(need.uncoveredSince, nextOutstanding, claimedAt) ?? null,
                ":expectedRequired": need.required,
                ":expectedReserved": need.reserved,
                ":expectedReceived": need.received,
                ":minimumRequired": need.received + need.reserved + request.qty,
              },
            },
          },
          {
            Put: {
              TableName: names.claims,
              Item: { ...claim, recordType: "claim", ...(volunteerId ? { volunteerId } : {}) },
              ConditionExpression: "attribute_not_exists(claimId)",
            },
          },
          {
            Put: {
              TableName: names.claims,
              Item: idempotency,
              ConditionExpression: "attribute_not_exists(claimId)",
            },
          },
          {
            Put: {
              TableName: names.activity,
              Item: activity,
            },
          },
        ],
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      const repeated = await replayIdempotentClaim(request);
      if (repeated) return { claim: repeated, created: false };
      throw new ConflictError("This run is no longer available. Refresh to see the latest suggestions.");
    }
    throw error;
  }

  return { claim: publicClaim(claim), created: true };
}

export async function getBoard() {
  const [points, needs, claims] = await Promise.all([listPoints(), listNeeds(), listClaims()]);
  const lookup = await resolveDistances(points, needs);
  const matching = buildSuggestions(points, needs, lookup.distances);
  return {
    points,
    needs,
    suggestions: matching.suggestions,
    uncovered: matching.uncovered,
    claims,
    generatedAt: new Date().toISOString(),
  };
}

export async function addPointStock(pointId: string, body: unknown) {
  if (!body || typeof body !== "object") {
    throw new ValidationError("Request body is required.");
  }
  const input = body as Record<string, unknown>;
  const rawItem = input.itemName ?? input.itemType;
  const itemType = parseItemType(rawItem);
  const enteredName = displayItemName(rawItem);
  const qty = parsePositiveInteger(input.qty, "Quantity");

  const points = await listStoredPoints();
  const point = points.find((item) => item.pointId === pointId);
  if (!point) {
    throw new NotFoundError("Collection point not found.");
  }

  const existing = point.inventory[itemType];
  const knownNeed = (await listNeeds()).find((need) => need.itemType === itemType);
  const knownPoint = points.map((candidate) => candidate.inventory[itemType]?.itemName).find(Boolean);
  const itemName = existing?.itemName || knownPoint || knownNeed?.itemName || enteredName;
  const next = addStock(existing?.available ?? 0, qty);
  const names = tableNames();
  const pointUpdate = inventoryUpdate(point, itemType, itemName, { available: qty });
  const activity = activityItem({
    actorRole: "coordinator",
    action: "stock_added",
    entityId: pointId,
    detail: `Added ${formatItemQuantity(itemType, qty, itemName)} at ${point.name}. ${itemName} available is now ${next}.`,
  });

  try {
  await doc.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: names.points,
            Key: { pointId },
            ...pointUpdate,
          },
        },
        {
          Put: {
            TableName: names.activity,
            Item: activity,
          },
        },
      ],
    }),
  );
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      throw new ConflictError("Stock changed while it was being added. Refresh and try again.");
    }
    throw error;
  }

  return { pointId, itemType, itemName, added: qty, available: next };
}

const SHELTER_DIRECTORY: Record<string, { name: string; area: string; lat: number; lng: number }> = {
  "shelter-a": { name: "Shelter A", area: "South Delhi", lat: 28.5494, lng: 77.2501 },
  "shelter-b": { name: "Shelter B", area: "Nizamuddin", lat: 28.5892, lng: 77.2507 },
};

export async function createNeed(body: unknown) {
  if (!body || typeof body !== "object") {
    throw new ValidationError("Request body is required.");
  }
  const input = body as Record<string, unknown>;
  const shelterId = typeof input.shelterId === "string" ? input.shelterId.trim() : "";
  const shelter = SHELTER_DIRECTORY[shelterId];
  if (!shelter) {
    throw new ValidationError("Choose Shelter A or Shelter B.");
  }
  const rawItem = input.itemName ?? input.itemType;
  const itemType = parseItemType(rawItem);
  const enteredName = displayItemName(rawItem);
  const required = parsePositiveInteger(input.required, "Required quantity");
  const urgent = input.urgent === undefined ? false : parseBoolean(input.urgent, "Urgent");

  const [existing, points] = await Promise.all([listNeeds(), listPoints()]);
  if (findDuplicateNeed(existing, shelterId, itemType)) {
    throw new ConflictError(`${shelter.name} already has an open ${enteredName} need.`);
  }

  const known =
    existing.find((need) => need.itemType === itemType)?.itemName ||
    points.map((point) => point.inventory[itemType]?.itemName).find(Boolean);
  const itemName = known || enteredName;

  const need = presentNeed({
    needId: needIdFor(shelterId, itemType),
    shelterId,
    name: shelter.name,
    area: shelter.area,
    itemType,
    itemName,
    required,
    received: 0,
    reserved: 0,
    urgent,
    lat: shelter.lat,
    lng: shelter.lng,
    uncoveredSince: new Date().toISOString(),
  });

  const names = tableNames();
  const activity = activityItem({
    actorRole: "shelter",
    action: "need_posted",
    entityId: need.needId,
    detail: `${shelter.name} posted a need for ${formatItemQuantity(itemType, required, itemName)}${urgent ? ", marked urgent" : ""}.`,
  });

  try {
    await doc.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: names.needs,
              Item: need,
              ConditionExpression: "attribute_not_exists(needId)",
            },
          },
          {
            Put: {
              TableName: names.activity,
              Item: activity,
            },
          },
        ],
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "TransactionCanceledException") {
      throw new ConflictError(`${shelter.name} already has an open ${itemName} need.`);
    }
    throw error;
  }

  try {
    const { recordPostedAlert } = await import("./sharing");
    await recordPostedAlert(need.needId);
  } catch (error) {
    console.warn("Alert could not be created for the new need.", error);
  }

  return need;
}

export async function updateNeed(needId: string, body: unknown) {
  const { changeNeed } = await import("./lifecycle");
  return changeNeed(needId, body);
}

export async function seed(overwrite = false) {
  const names = tableNames();
  const [points, needs] = await Promise.all([
    scanAll<CollectionPoint>(names.points),
    scanAll<ShelterNeed>(names.needs),
  ]);

  if (!overwrite && (points.length > 0 || needs.length > 0)) {
    return { seeded: false, reason: "Tables already contain data." };
  }

  for (const point of SEED_POINTS) {
    await doc.send(
      new PutCommand({
        TableName: names.points,
        Item: point,
        ...(overwrite ? {} : { ConditionExpression: "attribute_not_exists(pointId)" }),
      }),
    );
  }

  for (const need of SEED_NEEDS) {
    await doc.send(
      new PutCommand({
        TableName: names.needs,
        Item: need,
        ...(overwrite ? {} : { ConditionExpression: "attribute_not_exists(needId)" }),
      }),
    );
  }

  await doc.send(
    new PutCommand({
      TableName: names.activity,
      Item: activityItem({
        actorRole: "system",
        action: "seeded",
        entityId: "board",
        detail: "Seeded Lajpat Nagar, Karol Bagh, Shelter A, and Shelter B.",
      }),
    }),
  );

  return { seeded: true };
}

export type { ItemType };
