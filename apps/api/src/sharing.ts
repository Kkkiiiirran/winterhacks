import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  alertFingerprint,
  alertTemplate,
  availableQuantity,
  briefFingerprint,
  briefTemplate,
  buildAppeal,
  buildSuggestions,
  compareNeedPriority,
  deliverQuantity,
  gapQuantity,
  haversineKm,
  inventoryFromPoint,
  needColor,
  normalizeItemName,
  parseItemType,
  parseUnitPrice,
  publicNeedPath,
  returnQuantity,
  roundKm,
  unitPriceFor,
  defaultUnitPrice,
  type AlertFacts,
  type AppealView,
  type BriefFacts,
  type CollectionPoint,
  type CopySource,
  type NeedColor,
  type ShelterNeed,
  type SuggestionResult,
} from "@blanket-run/core";
import { resolveDistances } from "./distances";
import { groqConfigured, writeCopy } from "./groq";
import {
  dynamo,
  getStoredClaim,
  listNeeds,
  listPoints,
  publicClaim,
} from "./store";

export function sharingTables() {
  return {
    alerts: process.env.ALERTS_TABLE || "blanket-run-alerts",
    appeals: process.env.APPEALS_TABLE || "blanket-run-appeals",
  };
}

function siteUrl() {
  return (process.env.PUBLIC_SITE_URL || "https://main.d2djn7fofpnemq.amplifyapp.com").replace(/\/$/, "");
}

function missingTable(error: unknown) {
  return error instanceof Error && error.name === "ResourceNotFoundException";
}

async function scanTable<T>(tableName: string): Promise<T[]> {
  const items: T[] = [];
  let startKey: Record<string, unknown> | undefined;
  try {
    do {
      const result = await dynamo.send(
        new ScanCommand({ TableName: tableName, ExclusiveStartKey: startKey, ConsistentRead: true }),
      );
      items.push(...((result.Items || []) as T[]));
      startKey = result.LastEvaluatedKey;
    } while (startKey);
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  return items;
}

async function getRecord<T>(tableName: string, keyName: string, key: string): Promise<T | undefined> {
  try {
    const result = await dynamo.send(
      new GetCommand({ TableName: tableName, Key: { [keyName]: key }, ConsistentRead: true }),
    );
    return result.Item as T | undefined;
  } catch (error) {
    if (missingTable(error)) return undefined;
    throw error;
  }
}

interface StoredAlert {
  alertId: string;
  recordType?: "alert" | "brief";
  needId: string;
  reason: "posted" | "red";
  createdAt: string;
  text?: string;
  source?: CopySource;
  fingerprint?: string;
  failedAt?: string;
}

interface StoredBrief {
  alertId: string;
  recordType: "brief";
  text: string;
  source: CopySource;
  fingerprint: string;
  failedAt?: string;
}

interface StoredAppeal {
  appealId: string;
  recordType: "appeal" | "price";
  needId?: string;
  itemType?: string;
  unitPrice?: number;
  createdAt?: string;
}

export interface AlertView {
  alertId: string;
  needId: string;
  reason: "posted" | "red";
  createdAt: string;
  shelterName: string;
  area: string;
  itemType: string;
  itemName: string;
  outstanding: number;
  color: NeedColor;
  urgent: boolean;
  uncoveredHours: number;
  nearestPoint: { pointId: string; name: string; distanceKm: number; available: number } | null;
  gapQty: number;
  publicPath: string;
  publicUrl: string;
  text: string;
  source: CopySource;
}

interface Snapshot {
  points: CollectionPoint[];
  needs: ShelterNeed[];
  matching: SuggestionResult;
  distances: Array<{ pointId: string; shelterId: string; distanceKm: number }>;
}

async function snapshot(): Promise<Snapshot> {
  const [points, needs] = await Promise.all([listPoints(), listNeeds()]);
  const lookup = await resolveDistances(points, needs);
  return {
    points,
    needs,
    matching: buildSuggestions(points, needs, lookup.distances),
    distances: lookup.distances,
  };
}

function colorOf(need: ShelterNeed): NeedColor {
  return need.color ?? needColor(need);
}

function nearestPoint(need: ShelterNeed, data: Snapshot): AlertView["nearestPoint"] {
  const itemType = normalizeItemName(need.itemType);
  const candidates = data.points
    .map((point) => {
      const available = availableQuantity(inventoryFromPoint(point), itemType);
      const stored = data.distances.find((item) => item.pointId === point.pointId && item.shelterId === need.shelterId);
      const distanceKm = stored ? stored.distanceKm : haversineKm(point.lat, point.lng, need.lat, need.lng);
      return { pointId: point.pointId, name: point.name, distanceKm: roundKm(distanceKm), available };
    })
    .filter((point) => point.available > 0)
    .sort((a, b) => a.distanceKm - b.distanceKm || a.pointId.localeCompare(b.pointId));
  return candidates[0] ?? null;
}

function alertFacts(need: ShelterNeed, data: Snapshot): AlertFacts {
  const nearest = nearestPoint(need, data);
  const publicPath = publicNeedPath(need.needId);
  return {
    needId: need.needId,
    shelterName: need.name,
    area: need.area,
    itemType: need.itemType,
    itemName: need.itemName || need.itemType,
    outstanding: need.outstanding,
    color: colorOf(need),
    urgent: need.urgent,
    uncoveredHours: need.uncoveredHours ?? 0,
    nearestPointName: nearest?.name ?? null,
    nearestDistanceKm: nearest?.distanceKm ?? null,
    nearestAvailable: nearest?.available ?? null,
    gapQty: gapQuantity(need.needId, data.matching.uncovered),
    link: `${siteUrl()}${publicPath}`,
  };
}

function alertIdFor(needId: string, reason: "posted" | "red") {
  return `${reason}#${needId}`;
}

async function putAlertOnce(needId: string, reason: "posted" | "red") {
  try {
    await dynamo.send(
      new PutCommand({
        TableName: sharingTables().alerts,
        Item: {
          alertId: alertIdFor(needId, reason),
          recordType: "alert",
          needId,
          reason,
          createdAt: new Date().toISOString(),
        } satisfies StoredAlert,
        ConditionExpression: "attribute_not_exists(alertId)",
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") return false;
    if (missingTable(error)) return false;
    throw error;
  }
}

export async function recordPostedAlert(needId: string) {
  await putAlertOnce(needId, "posted");
  const needs = await listNeeds();
  const need = needs.find((item) => item.needId === needId);
  if (need && colorOf(need) === "red") await putAlertOnce(needId, "red");
}

export async function recordRedAlert(needId: string) {
  await putAlertOnce(needId, "red");
}

/** Creates missing alerts for existing needs and for needs that are red. */
export async function ensureAlerts(needs?: ShelterNeed[]) {
  const current = needs ?? (await listNeeds());
  const stored = (await scanTable<StoredAlert>(sharingTables().alerts)).filter((item) => item.recordType !== "brief");
  const ids = new Set(stored.map((item) => item.alertId));
  for (const need of current) {
    if (!ids.has(alertIdFor(need.needId, "posted"))) {
      await putAlertOnce(need.needId, "posted");
    }
    if (colorOf(need) === "red" && !ids.has(alertIdFor(need.needId, "red"))) {
      await putAlertOnce(need.needId, "red");
    }
  }
}

const FAILURE_RETRY_MS = 10 * 60 * 1000;

function recentlyFailed(failedAt: string | undefined) {
  if (!failedAt) return false;
  return Date.now() - new Date(failedAt).getTime() < FAILURE_RETRY_MS;
}

async function alertCopy(record: StoredAlert, facts: AlertFacts): Promise<{ text: string; source: CopySource }> {
  const template = alertTemplate(facts);
  const fingerprint = `groq:${alertFingerprint(facts)}`;
  if (record.text && record.fingerprint === fingerprint) {
    if (record.source === "groq" || !groqConfigured() || recentlyFailed(record.failedAt)) {
      return { text: record.text, source: record.source ?? "template" };
    }
  }
  const copy = await writeCopy("alert", facts, template);
  const failedAt = copy.source === "template" && groqConfigured() ? new Date().toISOString() : undefined;
  try {
    await dynamo.send(
      new PutCommand({
        TableName: sharingTables().alerts,
        Item: {
          ...record,
          text: copy.text,
          source: copy.source,
          fingerprint,
          ...(failedAt ? { failedAt } : {}),
        },
      }),
    );
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  return copy;
}

function alertView(
  record: StoredAlert,
  need: ShelterNeed,
  data: Snapshot,
  copy: { text: string; source: CopySource },
): AlertView {
  const facts = alertFacts(need, data);
  return {
    alertId: record.alertId,
    needId: need.needId,
    reason: record.reason,
    createdAt: record.createdAt,
    shelterName: need.name,
    area: need.area,
    itemType: need.itemType,
    itemName: need.itemName || need.itemType,
    outstanding: need.outstanding,
    color: facts.color,
    urgent: need.urgent,
    uncoveredHours: facts.uncoveredHours,
    nearestPoint: nearestPoint(need, data),
    gapQty: facts.gapQty,
    publicPath: publicNeedPath(need.needId),
    publicUrl: facts.link,
    text: copy.text,
    source: copy.source,
  };
}

async function storedAlerts(): Promise<StoredAlert[]> {
  return (await scanTable<StoredAlert>(sharingTables().alerts)).filter(
    (item) => item.recordType !== "brief" && !item.alertId.startsWith("brief#"),
  );
}

export async function listAlerts(): Promise<{ alerts: AlertView[] }> {
  await ensureAlerts();
  const [data, records] = await Promise.all([snapshot(), storedAlerts()]);
  const latest = new Map<string, StoredAlert>();
  for (const record of records) {
    if (!data.needs.some((need) => need.needId === record.needId)) continue;
    const existing = latest.get(record.needId);
    if (!existing || (record.reason === "red" && existing.reason !== "red")) latest.set(record.needId, record);
  }
  const order = new Map(
    [...data.needs]
      .sort((a, b) => compareNeedPriority({ ...a, color: colorOf(a) }, { ...b, color: colorOf(b) }))
      .map((need, index) => [need.needId, index]),
  );
  const selected = [...latest.values()].sort(
    (a, b) => (order.get(a.needId) ?? 0) - (order.get(b.needId) ?? 0),
  );
  const alerts: AlertView[] = [];
  for (const record of selected) {
    const need = data.needs.find((item) => item.needId === record.needId)!;
    const copy = await alertCopy(record, alertFacts(need, data));
    alerts.push(alertView(record, need, data, copy));
  }
  return { alerts };
}

async function alertForNeed(need: ShelterNeed, data: Snapshot): Promise<AlertView> {
  await ensureAlerts(data.needs);
  const records = (await storedAlerts()).filter((item) => item.needId === need.needId);
  const record =
    records.find((item) => item.reason === "red") ??
    records[0] ?? {
      alertId: alertIdFor(need.needId, "posted"),
      needId: need.needId,
      reason: "posted" as const,
      createdAt: new Date().toISOString(),
    };
  const copy = await alertCopy(record, alertFacts(need, data));
  return alertView(record, need, data, copy);
}

function publicNeed(need: ShelterNeed) {
  return {
    needId: need.needId,
    shelterId: need.shelterId,
    shelterName: need.name,
    area: need.area,
    itemType: need.itemType,
    itemName: need.itemName || need.itemType,
    required: need.required,
    received: need.received,
    reserved: need.reserved,
    outstanding: need.outstanding,
    urgent: need.urgent,
    color: colorOf(need),
    uncoveredHours: need.uncoveredHours ?? 0,
    lat: need.lat,
    lng: need.lng,
  };
}

export async function getPublicNeed(needId: string) {
  const data = await snapshot();
  const need = data.needs.find((item) => item.needId === needId);
  if (!need) throw new NotFoundError("Shelter need not found.");
  const alert = await alertForNeed(need, data);
  const otherNeeds = data.needs
    .filter((item) => item.needId !== needId)
    .sort((a, b) => compareNeedPriority({ ...a, color: colorOf(a) }, { ...b, color: colorOf(b) }))
    .map(publicNeed);
  return {
    need: publicNeed(need),
    alert,
    otherNeeds,
    gapQty: alert.gapQty,
    appealPath: `/appeals/${encodeURIComponent(need.needId)}`,
  };
}

async function readPrices(): Promise<Record<string, number>> {
  const items = await scanTable<StoredAppeal>(sharingTables().appeals);
  const prices: Record<string, number> = {};
  for (const item of items) {
    if (item.recordType === "price" && item.itemType && typeof item.unitPrice === "number") {
      prices[normalizeItemName(item.itemType)] = Number(item.unitPrice);
    }
  }
  return prices;
}

export async function listPrices() {
  const [prices, points, needs] = await Promise.all([readPrices(), listPoints(), listNeeds()]);
  const names = new Map<string, string>();
  for (const key of ["blanket", "jacket", "rice", "soap bars", "medicines"]) names.set(key, key);
  for (const point of points) {
    for (const [key, entry] of Object.entries(inventoryFromPoint(point))) {
      if (!names.has(key)) names.set(key, entry.itemName || key);
    }
  }
  for (const need of needs) {
    const key = normalizeItemName(need.itemType);
    if (!names.has(key)) names.set(key, need.itemName || key);
  }
  return {
    prices: [...names.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([itemType, itemName]) => ({
        itemType,
        itemName,
        unitPrice: unitPriceFor(itemType, prices),
        source: prices[itemType] === undefined ? "default" : "edited",
        defaultUnitPrice: defaultUnitPrice(itemType),
      })),
  };
}

export async function updatePrice(itemTypeInput: string, body: unknown) {
  const itemType = parseItemType(decodeURIComponent(itemTypeInput));
  if (!body || typeof body !== "object") throw new ValidationError("Request body is required.");
  const unitPrice = parseUnitPrice((body as Record<string, unknown>).unitPrice);
  await dynamo.send(
    new PutCommand({
      TableName: sharingTables().appeals,
      Item: {
        appealId: `price#${itemType}`,
        recordType: "price",
        itemType,
        unitPrice,
      } satisfies StoredAppeal,
    }),
  );
  return { itemType, unitPrice };
}

async function appealFor(need: ShelterNeed, data: Snapshot): Promise<AppealView & { opened: boolean }> {
  const prices = await readPrices();
  const appeal = buildAppeal({
    needId: need.needId,
    shelterName: need.name,
    area: need.area,
    itemType: need.itemType,
    itemName: need.itemName || need.itemType,
    gapQty: gapQuantity(need.needId, data.matching.uncovered),
    unitPrice: unitPriceFor(need.itemType, prices),
  });
  const record = await getRecord<StoredAppeal>(sharingTables().appeals, "appealId", `appeal#${need.needId}`);
  return { ...appeal, opened: record?.recordType === "appeal" };
}

export async function listGaps() {
  const data = await snapshot();
  const prices = await readPrices();
  const appeals = await scanTable<StoredAppeal>(sharingTables().appeals);
  const opened = new Set(appeals.filter((item) => item.recordType === "appeal").map((item) => item.needId));
  return data.needs.map((need) => {
    const gapQty = gapQuantity(need.needId, data.matching.uncovered);
    const unitPrice = unitPriceFor(need.itemType, prices);
    return {
      needId: need.needId,
      gapQty,
      unitPrice,
      amountInr: gapQty * unitPrice,
      appealOpened: opened.has(need.needId),
      appealPath: `/appeals/${encodeURIComponent(need.needId)}`,
    };
  });
}

export async function openAppeal(needId: string) {
  const data = await snapshot();
  const need = data.needs.find((item) => item.needId === needId);
  if (!need) throw new NotFoundError("Shelter need not found.");
  const appeal = await appealFor(need, data);
  if (appeal.gapQty <= 0) {
    throw new ConflictError("Donated stock covers this need, so there is no gap to raise funds for.");
  }
  await dynamo.send(
    new PutCommand({
      TableName: sharingTables().appeals,
      Item: {
        appealId: `appeal#${need.needId}`,
        recordType: "appeal",
        needId: need.needId,
        createdAt: new Date().toISOString(),
      } satisfies StoredAppeal,
    }),
  );
  return {
    ...appeal,
    opened: true,
    publicUrl: `${siteUrl()}${appeal.publicPath}`,
  };
}

export async function getPublicAppeal(needId: string) {
  const data = await snapshot();
  const need = data.needs.find((item) => item.needId === needId);
  if (!need) throw new NotFoundError("Shelter need not found.");
  const appeal = await appealFor(need, data);
  return {
    appeal: {
      ...appeal,
      publicUrl: `${siteUrl()}${appeal.publicPath}`,
      needPath: publicNeedPath(need.needId),
    },
    need: publicNeed(need),
  };
}

async function briefCopy(id: string, facts: BriefFacts): Promise<{ text: string; source: CopySource }> {
  const template = briefTemplate(facts);
  const fingerprint = `groq-v1:${briefFingerprint(facts)}`;
  const key = `brief#${id}`;
  const cached = await getRecord<StoredBrief>(sharingTables().alerts, "alertId", key);
  if (cached?.text && cached.fingerprint === fingerprint) {
    if (cached.source === "groq" || !groqConfigured() || recentlyFailed(cached.failedAt)) {
      return { text: cached.text, source: cached.source };
    }
  }
  const copy = await writeCopy("brief", facts, template);
  try {
    await dynamo.send(
      new PutCommand({
        TableName: sharingTables().alerts,
        Item: {
          alertId: key,
          recordType: "brief",
          text: copy.text,
          source: copy.source,
          fingerprint,
          ...(copy.source === "template" && groqConfigured() ? { failedAt: new Date().toISOString() } : {}),
        },
      }),
    );
  } catch (error) {
    if (!missingTable(error)) throw error;
  }
  return copy;
}

export async function getClaimBrief(claimId: string) {
  const stored = await getStoredClaim(claimId);
  if (!stored) throw new NotFoundError("Claim not found.");
  const claim = publicClaim(stored);
  const facts: BriefFacts = {
    kind: "claim",
    pointName: claim.pointName,
    shelterName: claim.shelterName,
    itemType: claim.itemType,
    itemName: claim.itemName || claim.itemType,
    qty: claim.qty,
    qtyDeliver: deliverQuantity(claim),
    qtyReturn: returnQuantity(claim),
    returnConfirmed: Boolean(claim.returnConfirmed),
    returnInstruction: claim.returnInstruction ?? null,
    distanceKm: Number.isFinite(claim.distanceKm) ? roundKm(claim.distanceKm) : null,
    distanceSource: claim.distanceSource ?? null,
    checkpoint: claim.checkpoint,
    checkpointLabel: claim.checkpointLabel,
    reason: null,
  };
  const copy = await briefCopy(`claim#${claimId}`, facts);
  return {
    claimId,
    text: copy.text,
    source: copy.source,
    facts: {
      qtyDeliver: facts.qtyDeliver,
      qtyReturn: facts.qtyReturn,
      distanceKm: facts.distanceKm,
      checkpoint: facts.checkpoint,
      checkpointLabel: facts.checkpointLabel,
      returnInstruction: facts.returnInstruction,
    },
  };
}

export async function getSuggestionBrief(suggestionId: string) {
  const data = await snapshot();
  const suggestion = data.matching.suggestions.find((item) => item.suggestionId === suggestionId);
  if (!suggestion) throw new NotFoundError("Suggested run not found.");
  const facts: BriefFacts = {
    kind: "suggestion",
    pointName: suggestion.pointName,
    shelterName: suggestion.shelterName,
    itemType: suggestion.itemType,
    itemName: suggestion.itemName || suggestion.itemType,
    qty: suggestion.qty,
    qtyDeliver: suggestion.qty,
    qtyReturn: 0,
    returnConfirmed: false,
    returnInstruction: null,
    distanceKm: suggestion.distanceKm,
    distanceSource: suggestion.distanceSource,
    checkpoint: null,
    checkpointLabel: null,
    reason: suggestion.reason,
  };
  const copy = await briefCopy(`suggestion#${suggestionId}#${suggestion.qty}`, facts);
  return {
    suggestionId,
    text: copy.text,
    source: copy.source,
    facts: {
      qty: suggestion.qty,
      distanceKm: suggestion.distanceKm,
      distanceSource: suggestion.distanceSource,
      pointName: suggestion.pointName,
      shelterName: suggestion.shelterName,
    },
  };
}

export async function clearSharingData() {
  for (const [table, key] of [
    [sharingTables().alerts, "alertId"],
    [sharingTables().appeals, "appealId"],
  ] as const) {
    const items = await scanTable<Record<string, string>>(table);
    for (const item of items) {
      await dynamo.send(new DeleteCommand({ TableName: table, Key: { [key]: item[key] } }));
    }
  }
}