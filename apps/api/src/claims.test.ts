import { beforeEach, describe, expect, it, vi } from "vitest";
import { SEED_NEEDS, SEED_POINTS, ConflictError } from "@blanket-run/core";

type Item = Record<string, any>;

const tables = new Map<string, Map<string, Item>>();
let failNextTransactionWithConflict = false;

function keyName(table: string) {
  if (table === "blanket-run-points") return "pointId";
  if (table === "blanket-run-needs") return "needId";
  if (table === "blanket-run-activity") return "activityId";
  if (table === "blanket-run-claims") return "claimId";
  if (table === "blanket-run-alerts") return "alertId";
  if (table === "blanket-run-appeals") return "appealId";
  return "distanceId";
}

function table(name: string) {
  if (!tables.has(name)) tables.set(name, new Map());
  return tables.get(name)!;
}

function conditionFails() {
  const error = new Error("Transaction cancelled");
  error.name = "TransactionCanceledException";
  return error;
}

vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class {},
}));

function splitTop(expression: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index <= expression.length - separator.length; index++) {
    const char = expression[index];
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth === 0 && expression.startsWith(separator, index)) {
      parts.push(expression.slice(start, index).trim());
      index += separator.length - 1;
      start = index + 1;
    }
  }
  parts.push(expression.slice(start).trim());
  return parts;
}

function pathParts(path: string, names: Record<string, string>): string[] {
  return path.split(".").map((part) => names[part] ?? part);
}

function readPath(item: Item | undefined, path: string, names: Record<string, string>): unknown {
  let current: any = item;
  for (const part of pathParts(path, names)) {
    if (current === undefined || current === null) return undefined;
    current = current[part];
  }
  return current;
}

function writePath(item: Item, path: string, names: Record<string, string>, value: unknown) {
  const parts = pathParts(path, names);
  let current: any = item;
  for (const part of parts.slice(0, -1)) {
    if (current[part] === undefined) current[part] = {};
    current = current[part];
  }
  current[parts[parts.length - 1]] = structuredClone(value);
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function operand(token: string, item: Item | undefined, names: Record<string, string>, values: Record<string, any>): unknown {
  token = token.trim();
  if (token.startsWith(":")) return values[token];
  return readPath(item, token, names);
}

function stripParens(expression: string): string {
  let text = expression.trim();
  while (text.startsWith("(") && text.endsWith(")")) {
    let depth = 0;
    let wraps = true;
    for (let index = 0; index < text.length; index++) {
      if (text[index] === "(") depth++;
      if (text[index] === ")") depth--;
      if (depth === 0 && index < text.length - 1) {
        wraps = false;
        break;
      }
    }
    if (!wraps) break;
    text = text.slice(1, -1).trim();
  }
  return text;
}

function evaluateCondition(expression: string | undefined, item: Item | undefined, names: Record<string, string> = {}, values: Record<string, any> = {}): boolean {
  if (!expression) return true;
  const text = stripParens(expression);
  const orParts = splitTop(text, " OR ");
  if (orParts.length > 1) return orParts.some((part) => evaluateCondition(part, item, names, values));
  const andParts = splitTop(text, " AND ");
  if (andParts.length > 1) return andParts.every((part) => evaluateCondition(part, item, names, values));

  const exists = text.match(/^attribute_(not_)?exists\((.+)\)$/);
  if (exists) {
    const present = readPath(item, exists[2].trim(), names) !== undefined;
    return exists[1] ? !present : present;
  }

  const comparison = text.match(/^(.+?)\s*(<=|>=|<>|=|<|>)\s*(.+)$/);
  if (!comparison) throw new Error(`Unsupported condition: ${text}`);
  const left = operand(comparison[1], item, names, values);
  const right = operand(comparison[3], item, names, values);
  if (left === undefined || right === undefined) return false;
  const equal = (a: unknown, b: unknown): boolean => {
    if (a && b && typeof a === "object" && typeof b === "object") return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
    return a === b;
  };
  switch (comparison[2]) {
    case "=":
      return equal(left, right);
    case "<>":
      return left !== right;
    case "<":
      return (left as number) < (right as number);
    case "<=":
      return (left as number) <= (right as number);
    case ">":
      return (left as number) > (right as number);
    default:
      return (left as number) >= (right as number);
  }
}

function applyUpdate(item: Item, update: any) {
  const names = update.ExpressionAttributeNames ?? {};
  const values = update.ExpressionAttributeValues ?? {};
  const expression: string = update.UpdateExpression;
  if (!expression.startsWith("SET ")) throw new Error(`Unsupported update: ${expression}`);
  for (const assignment of splitTop(expression.slice(4), ",")) {
    const equals = assignment.indexOf("=");
    const target = assignment.slice(0, equals).trim();
    const source = assignment.slice(equals + 1).trim();
    const fallback = source.match(/^if_not_exists\((.+?),\s*(.+?)\)\s*([+-])\s*(.+)$/);
    const addition = source.match(/^(.+?)\s*([+-])\s*(.+)$/);
    let value: unknown;
    if (fallback) {
      const current = operand(fallback[1], item, names, values) ?? operand(fallback[2], item, names, values);
      const delta = operand(fallback[4], item, names, values) as number;
      value = fallback[3] === "+" ? (current as number) + delta : (current as number) - delta;
    } else if (addition && !source.startsWith(":")) {
      const left = operand(addition[1], item, names, values) as number;
      const right = operand(addition[3], item, names, values) as number;
      value = addition[2] === "+" ? left + right : left - right;
    } else {
      value = operand(source, item, names, values);
    }
    writePath(item, target, names, value);
  }
}

vi.mock("@aws-sdk/lib-dynamodb", () => {
  class ScanCommand {
    constructor(public input: any) {}
  }
  class PutCommand {
    constructor(public input: any) {}
  }
  class GetCommand {
    constructor(public input: any) {}
  }
  class UpdateCommand {
    constructor(public input: any) {}
  }
  class TransactWriteCommand {
    constructor(public input: any) {}
  }
  return {
    ScanCommand,
    PutCommand,
    GetCommand,
    UpdateCommand,
    TransactWriteCommand,
    DynamoDBDocumentClient: {
      from: () => ({
        send: async (command: any) => {
          const input = command.input;
          if (command instanceof ScanCommand) {
            return { Items: [...table(input.TableName).values()].map((item) => structuredClone(item)) };
          }
          if (command instanceof GetCommand) {
            const key = input.Key[keyName(input.TableName)];
            const item = table(input.TableName).get(key);
            return { Item: item ? structuredClone(item) : undefined };
          }
          if (command instanceof PutCommand) {
            table(input.TableName).set(input.Item[keyName(input.TableName)], structuredClone(input.Item));
            return {};
          }
          if (command instanceof UpdateCommand) {
            const key = input.Key[keyName(input.TableName)];
            const item = table(input.TableName).get(key);
            if (!evaluateCondition(input.ConditionExpression, item, input.ExpressionAttributeNames, input.ExpressionAttributeValues)) {
              const error = new Error("Condition failed");
              error.name = "ConditionalCheckFailedException";
              throw error;
            }
            applyUpdate(item!, input);
            return {};
          }
          if (command instanceof TransactWriteCommand) {
            if (failNextTransactionWithConflict) {
              failNextTransactionWithConflict = false;
              throw conditionFails();
            }
            const actions = input.TransactItems as any[];
            for (const action of actions) {
              const write = action.Put ?? action.Update;
              if (!write) continue;
              const key = action.Put ? action.Put.Item[keyName(write.TableName)] : write.Key[keyName(write.TableName)];
              const item = table(write.TableName).get(key);
              if (!evaluateCondition(write.ConditionExpression, item, write.ExpressionAttributeNames, write.ExpressionAttributeValues)) {
                throw conditionFails();
              }
            }
            for (const action of actions) {
              if (action.Put) {
                table(action.Put.TableName).set(action.Put.Item[keyName(action.Put.TableName)], structuredClone(action.Put.Item));
              }
              if (action.Update) {
                const item = table(action.Update.TableName).get(action.Update.Key[keyName(action.Update.TableName)])!;
                applyUpdate(item, action.Update);
              }
            }
            return {};
          }
          return {};
        },
      }),
    },
  };
});

vi.mock("./distances", () => ({
  resolveDistances: async () => ({
    distances: [
      { pointId: "lajpat-nagar", shelterId: "shelter-a", distanceKm: 4.3175, distanceSource: "road" },
      { pointId: "karol-bagh", shelterId: "shelter-a", distanceKm: 18.206, distanceSource: "road" },
      { pointId: "lajpat-nagar", shelterId: "shelter-b", distanceKm: 5.3516, distanceSource: "road" },
      { pointId: "karol-bagh", shelterId: "shelter-b", distanceKm: 11.1037, distanceSource: "road" },
    ],
    osrmRequests: 0,
    cacheHits: 4,
  }),
}));

const { createClaim, listClaims, getBoard, updateNeed, getSuggestions, addPointStock, createNeed, listActivity } = await import("./store");
const { handler } = await import("./handler");

const shelterAClaim = {
  suggestionId: "suggestion-need-shelter-a-blanket-lajpat-nagar",
  needId: "need-shelter-a-blanket",
  pointId: "lajpat-nagar",
  itemType: "blanket",
  qty: 12,
  volunteerName: "Volunteer 1",
  idempotencyKey: "attempt-1",
};

function point(id: string) {
  return table("blanket-run-points").get(id)!;
}

function need(id: string) {
  return table("blanket-run-needs").get(id)!;
}

describe("atomic claims", () => {
  beforeEach(() => {
    tables.clear();
    failNextTransactionWithConflict = false;
    for (const item of SEED_POINTS) table("blanket-run-points").set(item.pointId, structuredClone(item));
    for (const item of SEED_NEEDS) table("blanket-run-needs").set(item.needId, structuredClone(item));
  });

  it("reserves 12 blankets from Lajpat Nagar for Shelter A in one transaction", async () => {
    const result = await createClaim(shelterAClaim);
    expect(result.created).toBe(true);
    expect(result.claim.checkpoint).toBe("Reserved");
    expect(result.claim.checkpointLabel).toBe("Reserved for pickup");
    expect(new Date(result.claim.pickupBy).getTime() - new Date(result.claim.claimedAt).getTime()).toBe(2 * 60 * 60 * 1000);

    expect(point("lajpat-nagar").inventory.blanket.available).toBe(8);
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
    expect(point("lajpat-nagar").inventory.jacket.available).toBe(6);
    expect(need("need-shelter-a-blanket").reserved).toBe(12);

    const board = await getBoard();
    expect(board.needs.find((item) => item.needId === "need-shelter-a-blanket")?.outstanding).toBe(0);
    expect(board.claims).toHaveLength(1);
    expect(board.suggestions.some((item) => item.needId === "need-shelter-a-blanket")).toBe(false);

    const activity = [...table("blanket-run-activity").values()];
    expect(activity.some((item) => item.action === "claim_reserved")).toBe(true);
  });

  it("returns the original claim when the same idempotency key is repeated", async () => {
    const first = await createClaim(shelterAClaim);
    const second = await createClaim(shelterAClaim);
    expect(second.created).toBe(false);
    expect(second.claim.claimId).toBe(first.claim.claimId);
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
    expect(await listClaims()).toHaveLength(1);
  });

  it("rejects reuse of an idempotency key for different claim details", async () => {
    await createClaim(shelterAClaim);
    await expect(createClaim({ ...shelterAClaim, volunteerName: "Volunteer 2" })).rejects.toBeInstanceOf(ConflictError);
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
  });

  it("allows only one of two concurrent claims for the same suggestion", async () => {
    const results = await Promise.allSettled([
      createClaim(shelterAClaim),
      createClaim({ ...shelterAClaim, volunteerName: "Volunteer 2", idempotencyKey: "attempt-2" }),
    ]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((item) => item.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictError);
    expect(point("lajpat-nagar").inventory.blanket.available).toBe(8);
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
    expect(need("need-shelter-a-blanket").reserved).toBe(12);
    expect(await listClaims()).toHaveLength(1);
  });

  it("returns a conflict when DynamoDB cancels concurrent transactions", async () => {
    failNextTransactionWithConflict = true;
    await expect(createClaim(shelterAClaim)).rejects.toBeInstanceOf(ConflictError);
    expect(point("lajpat-nagar").inventory.blanket.available).toBe(20);
  });

  it("rejects a stale suggestion and leaves counts unchanged", async () => {
    await createClaim(shelterAClaim);
    await expect(
      createClaim({ ...shelterAClaim, volunteerName: "Volunteer 2", idempotencyKey: "attempt-2" }),
    ).rejects.toThrow("This run is no longer available. Refresh to see the latest suggestions.");
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
  });

  it("rejects a jacket claim against a blanket need", async () => {
    await expect(createClaim({ ...shelterAClaim, itemType: "jacket" })).rejects.toThrow(
      "The claim item type must match the shelter need.",
    );
    expect(point("lajpat-nagar").inventory.jacket.available).toBe(6);
    expect(point("lajpat-nagar").inventory.blanket.available).toBe(20);
  });

  it("lists claims for one volunteer and reading suggestions leaves reservations unchanged", async () => {
    await createClaim(shelterAClaim);
    expect(await listClaims("Volunteer 1")).toHaveLength(1);
    expect(await listClaims("Volunteer 2")).toHaveLength(0);
    await getSuggestions();
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);
    expect(need("need-shelter-a-blanket").reserved).toBe(12);
  });

  it("releases unneeded reserved stock when a need is lowered below its reserved quantity", async () => {
    const claim = await createClaim(shelterAClaim);
    const result = await updateNeed("need-shelter-a-blanket", { required: 7 });
    expect(result.required).toBe(7);
    expect(result.reserved).toBe(7);
    expect(need("need-shelter-a-blanket").reserved).toBe(7);
    expect(point("lajpat-nagar").inventory.blanket.available).toBe(13);
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(7);
    const stored = (await listClaims()).find((item) => item.claimId === claim.claim.claimId)!;
    expect(stored.checkpoint).toBe("Reserved");
    expect(stored.qtyDeliver).toBe(7);
  });
});

const testAccounts: Record<string, { sub: string; name: string; email: string; role: string }> = {
  "token-coordinator": { sub: "sub-coordinator", name: "Demo Coordinator", email: "coordinator@donazon.demo", role: "coordinator" },
  "token-shelter": { sub: "sub-shelter", name: "Demo Shelter", email: "shelter@donazon.demo", role: "shelter" },
  "token-volunteer": { sub: "sub-volunteer", name: "Volunteer 1", email: "volunteer@donazon.demo", role: "volunteer" },
  "token-volunteer-2": { sub: "sub-volunteer-2", name: "Volunteer 2", email: "volunteer2@donazon.demo", role: "volunteer" },
};

const originalFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const target = new Headers(init?.headers).get("X-Amz-Target");
  if (url.startsWith("https://cognito-idp.") && target === "AWSCognitoIdentityProviderService.GetUser") {
    const token = JSON.parse(String(init?.body ?? "{}")).AccessToken as string;
    const account = testAccounts[token];
    if (!account) {
      return new Response(JSON.stringify({ __type: "NotAuthorizedException", message: "Invalid Access Token" }), { status: 400 });
    }
    return new Response(
      JSON.stringify({
        Username: account.sub,
        UserAttributes: [
          { Name: "sub", Value: account.sub },
          { Name: "email", Value: account.email },
          { Name: "name", Value: account.name },
          { Name: "custom:role", Value: account.role },
        ],
      }),
      { status: 200 },
    );
  }
  return originalFetch(input, init);
});

function tokenFor(method: string, path: string, body?: unknown): string | null {
  if (method === "GET" && path === "/shelter/drop-codes") return "token-shelter";
  if (method === "GET") return null;
  if (path.startsWith("/points/") || path.startsWith("/prices/") || /\/return$/.test(path)) return "token-coordinator";
  if (path === "/needs" || path.startsWith("/needs/") || path.startsWith("/appeals/") || /\/drop-code$/.test(path)) return "token-shelter";
  if (/\/(pickup|cancel)$/.test(path)) {
    const actor = body && typeof body === "object" ? (body as Record<string, unknown>).actorRole : undefined;
    return actor === "coordinator" ? "token-coordinator" : "token-volunteer";
  }
  if (path === "/claims" || /^\/claims\//.test(path)) return "token-volunteer";
  return null;
}

async function call(method: string, path: string, body?: unknown, token: string | null = tokenFor(method, path, body)) {
  const result = (await handler({
    rawPath: path,
    requestContext: { http: { method } },
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  } as any)) as { statusCode: number; body: string };
  return { status: result.statusCode, body: result.body ? JSON.parse(result.body) : null };
}

async function claimSuggestion(needId: string, key: string) {
  const board = await getBoard();
  const suggestion = board.suggestions.find((item) => item.needId === needId)!;
  expect(suggestion).toBeDefined();
  const result = await createClaim({
    suggestionId: suggestion.suggestionId,
    needId: suggestion.needId,
    pointId: suggestion.pointId,
    itemType: suggestion.itemType,
    qty: suggestion.qty,
    volunteerName: "Volunteer 1",
    idempotencyKey: key,
  });
  return result.claim;
}

async function shelterCode(claimId: string) {
  const result = await call("GET", "/shelter/drop-codes");
  return result.body.dropCodes.find((item: { claimId: string }) => item.claimId === claimId);
}

describe("phase 4 general items and checkpoints", () => {
  beforeEach(() => {
    tables.clear();
    failNextTransactionWithConflict = false;
    for (const item of SEED_POINTS) table("blanket-run-points").set(item.pointId, structuredClone(item));
    for (const item of SEED_NEEDS) table("blanket-run-needs").set(item.needId, structuredClone(item));
  });

  it("reports phase 4 and shows seed inventory for every item", async () => {
    expect((await call("GET", "/health")).body.phase).toBe(6);
    const board = (await call("GET", "/board")).body;
    const lajpat = board.points.find((item: { pointId: string }) => item.pointId === "lajpat-nagar");
    expect(lajpat.inventory.blanket.available).toBe(20);
    expect(lajpat.inventory.jacket.available).toBe(6);
    expect(lajpat.inventory.rice.available).toBe(15);
    expect(lajpat.inventory["soap bars"].available).toBe(10);
    expect(board.needs.map((item: { needId: string }) => item.needId).sort()).toEqual([
      "need-shelter-a-blanket",
      "need-shelter-a-rice",
      "need-shelter-b-jacket",
      "need-shelter-b-soap bars",
    ]);
  });

  it("keeps legacy blanket and jacket quantities visible", async () => {
    table("blanket-run-points").set("lajpat-nagar", {
      pointId: "lajpat-nagar",
      name: "Lajpat Nagar",
      area: "Lajpat Nagar",
      blanketAvailable: 20,
      blanketReserved: 0,
      jacketAvailable: 6,
      jacketReserved: 0,
      lat: 28.5677,
      lng: 77.2433,
    });
    const before = (await call("GET", "/board")).body.points.find((item: { pointId: string }) => item.pointId === "lajpat-nagar");
    expect(before.inventory.blanket.available).toBe(20);
    expect(before.inventory.jacket.available).toBe(6);

    await addPointStock("lajpat-nagar", { itemName: "Medicines", qty: 4 });
    const stored = point("lajpat-nagar");
    expect(stored.inventory.blanket.available).toBe(20);
    expect(stored.inventory.jacket.available).toBe(6);
    expect(stored.inventory.medicines).toEqual({ itemName: "Medicines", available: 4, reserved: 0, inTransit: 0 });

    await addPointStock("lajpat-nagar", { itemName: "medicines", qty: 1 });
    expect(point("lajpat-nagar").inventory.medicines).toMatchObject({ itemName: "Medicines", available: 5 });
  });

  it("matches a new item such as medicines only to a need for that item", async () => {
    await addPointStock("karol-bagh", { itemName: "Medicines", qty: 7 });
    await createNeed({ shelterId: "shelter-b", itemName: "medicines", required: 5, urgent: false });
    await expect(createNeed({ shelterId: "shelter-b", itemName: "MEDICINES", required: 2 })).rejects.toBeInstanceOf(ConflictError);
    const board = await getBoard();
    const medicine = board.suggestions.filter((item) => item.itemType === "medicines");
    expect(medicine).toHaveLength(1);
    expect(medicine[0]).toMatchObject({ pointId: "karol-bagh", qty: 5, itemName: "Medicines" });
    for (const suggestion of board.suggestions) {
      const target = board.needs.find((item) => item.needId === suggestion.needId)!;
      expect(suggestion.itemType).toBe(target.itemType);
    }
    expect(board.needs.find((item) => item.itemType === "medicines")?.itemName).toBe("Medicines");
  });

  it("moves blanket pickup from reserved to in transit and creates a hidden drop code", async () => {
    const claim = await claimSuggestion("need-shelter-a-blanket", "blanket");
    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(12);

    const pickup = await call("POST", `/claims/${claim.claimId}/pickup`, { actorRole: "coordinator" });
    expect(pickup.status).toBe(200);
    expect(pickup.body.claim.checkpoint).toBe("PickedUp");
    expect(pickup.body.claim.checkpointLabel).toBe("Picked up");
    expect(pickup.body.claim.pickedUpAt).toBeTruthy();
    expect(JSON.stringify(pickup.body)).not.toContain("codeHash");

    expect(point("lajpat-nagar").inventory.blanket.reserved).toBe(0);
    expect(point("lajpat-nagar").inventory.blanket.inTransit).toBe(12);
    expect(need("need-shelter-a-blanket").reserved).toBe(12);

    const code = await shelterCode(claim.claimId);
    expect(code.code).toMatch(/^\d{6}$/);

    const board = await call("GET", "/board");
    const claims = await call("GET", "/claims");
    for (const response of [JSON.stringify(board.body), JSON.stringify(claims.body)]) {
      expect(response).not.toContain("codeHash");
      expect(response).not.toContain(`"${code.code}"`);
    }
    expect(table("blanket-run-claims").get(claim.claimId)!.codeHash).toHaveLength(64);

    const repeated = await call("POST", `/claims/${claim.claimId}/pickup`);
    expect(repeated.status).toBe(409);
    expect(repeated.body.error).toContain("picked up");
    expect(point("lajpat-nagar").inventory.blanket.inTransit).toBe(12);
  });

  it("rejects checkpoints out of order and completes delivery for rice with the shelter code", async () => {
    const claim = await claimSuggestion("need-shelter-a-rice", "rice");
    const pointId = claim.pointId;
    const qty = claim.qty;

    const earlyArrival = await call("POST", `/claims/${claim.claimId}/arrive`);
    expect(earlyArrival.status).toBe(409);
    expect(earlyArrival.body.error).toBe("Cannot mark arrival while this run is reserved for pickup.");
    const earlyDelivery = await call("POST", `/claims/${claim.claimId}/deliver`, { code: "123456" });
    expect(earlyDelivery.status).toBe(409);
    expect(table("blanket-run-claims").get(claim.claimId)!.checkpoint).toBe("Reserved");

    expect((await call("POST", `/claims/${claim.claimId}/pickup`)).body.claim.checkpoint).toBe("PickedUp");
    expect(point(pointId).inventory.rice.reserved).toBe(0);
    expect(point(pointId).inventory.rice.inTransit).toBe(qty);

    const deliveryBeforeArrival = await call("POST", `/claims/${claim.claimId}/deliver`, { code: (await shelterCode(claim.claimId)).code });
    expect(deliveryBeforeArrival.status).toBe(409);

    expect((await call("POST", `/claims/${claim.claimId}/transit`)).body.claim).toMatchObject({
      checkpoint: "InTransit",
      checkpointLabel: "In transit",
    });
    expect((await call("POST", `/claims/${claim.claimId}/transit`)).status).toBe(409);
    expect((await call("POST", `/claims/${claim.claimId}/arrive`)).body.claim).toMatchObject({
      checkpoint: "Arrived",
      checkpointLabel: "Arrived at shelter",
    });

    const code = (await shelterCode(claim.claimId)).code;
    const delivered = await call("POST", `/claims/${claim.claimId}/deliver`, { code });
    expect(delivered.status).toBe(200);
    expect(delivered.body.claim).toMatchObject({ checkpoint: "Received", checkpointLabel: "Received by shelter" });
    expect(delivered.body.claim.receivedAt).toBeTruthy();

    expect(point(pointId).inventory.rice.inTransit).toBe(0);
    expect(need("need-shelter-a-rice").received).toBe(qty);
    expect(need("need-shelter-a-rice").reserved).toBe(0);

    const again = await call("POST", `/claims/${claim.claimId}/deliver`, { code });
    expect(again.status).toBe(409);
    expect(need("need-shelter-a-rice").received).toBe(qty);
    expect(await shelterCode(claim.claimId)).toBeUndefined();

    const actions = (await listActivity()).map((item) => item.action);
    for (const action of ["claim_reserved", "claim_picked_up", "claim_in_transit", "claim_arrived", "claim_received"]) {
      expect(actions).toContain(action);
    }
  });

  it("locks the drop code after five wrong attempts and accepts a new code from the shelter", async () => {
    const claim = await claimSuggestion("need-shelter-b-soap bars", "soap");
    const other = await claimSuggestion("need-shelter-b-jacket", "jacket");
    for (const id of [claim.claimId, other.claimId]) {
      await call("POST", `/claims/${id}/pickup`);
      await call("POST", `/claims/${id}/transit`);
      await call("POST", `/claims/${id}/arrive`);
    }

    const invalid = await call("POST", `/claims/${claim.claimId}/deliver`, { code: "12" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe("Drop code must be exactly 6 digits.");

    const otherCode = (await shelterCode(other.claimId)).code;
    const original = (await shelterCode(claim.claimId)).code;
    const wrong = original === "000000" ? "000001" : "000000";
    const wrongAttempts = otherCode !== original ? [otherCode, wrong, wrong, wrong] : [wrong, wrong, wrong, wrong];
    for (const code of wrongAttempts) {
      const response = await call("POST", `/claims/${claim.claimId}/deliver`, { code });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("That drop code is not correct.");
    }
    expect(need("need-shelter-b-soap bars").received).toBe(0);

    const fifth = await call("POST", `/claims/${claim.claimId}/deliver`, { code: wrong });
    expect(fifth.status).toBe(409);
    expect(fifth.body.error).toBe("This drop code is locked. Ask the shelter to issue a new code.");
    expect((await shelterCode(claim.claimId)).locked).toBe(true);

    const lockedCorrect = await call("POST", `/claims/${claim.claimId}/deliver`, { code: original });
    expect(lockedCorrect.status).toBe(409);
    expect(lockedCorrect.body.error).toContain("locked");
    expect(table("blanket-run-claims").get(claim.claimId)!.checkpoint).toBe("Arrived");

    const reissued = await call("POST", `/claims/${claim.claimId}/drop-code`);
    expect(reissued.status).toBe(200);
    expect(reissued.body.code).toMatch(/^\d{6}$/);
    expect(reissued.body.code).not.toBe(original);
    expect(reissued.body.codeVersion).toBe(2);
    expect((await shelterCode(claim.claimId))).toMatchObject({ code: reissued.body.code, locked: false, failedCodeAttempts: 0 });

    const oldCode = await call("POST", `/claims/${claim.claimId}/deliver`, { code: original });
    expect(oldCode.status).toBe(400);
    expect(need("need-shelter-b-soap bars").received).toBe(0);

    const delivered = await call("POST", `/claims/${claim.claimId}/deliver`, { code: reissued.body.code });
    expect(delivered.status).toBe(200);
    expect(need("need-shelter-b-soap bars").received).toBe(claim.qty);
    expect(point(claim.pointId).inventory["soap bars"].inTransit).toBe(0);
  });

  it("splits an in-transit rice claim and returns the leftover after delivery", async () => {
    const claim = await claimSuggestion("need-shelter-a-rice", "rice-return");
    await call("POST", `/claims/${claim.claimId}/pickup`);
    await call("POST", `/claims/${claim.claimId}/transit`);

    const changed = await call("PATCH", "/needs/need-shelter-a-rice", { required: 6 });
    expect(changed.status).toBe(200);
    expect(changed.body.reserved).toBe(6);
    expect(changed.body.adjustments[0].instruction).toBe("Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar");
    expect(point("lajpat-nagar").inventory.rice.inTransit).toBe(10);

    const current = (await listClaims()).find((item) => item.claimId === claim.claimId)!;
    expect(current).toMatchObject({
      checkpoint: "InTransit",
      qtyDeliver: 6,
      qtyReturn: 4,
      returnInstruction: "Deliver 6 kg of rice, return 4 kg of rice to Lajpat Nagar",
    });

    await call("POST", `/claims/${claim.claimId}/arrive`);
    const code = (await shelterCode(claim.claimId)).code;
    const delivered = await call("POST", `/claims/${claim.claimId}/deliver`, { code });
    expect(delivered.status).toBe(200);
    expect(delivered.body.claim).toMatchObject({ checkpoint: "ReturnPending", checkpointLabel: "Return to collection point" });
    expect(need("need-shelter-a-rice").received).toBe(6);
    expect(point("lajpat-nagar").inventory.rice.inTransit).toBe(4);
    const availableBefore = point("lajpat-nagar").inventory.rice.available;

    const returned = await call("POST", `/claims/${claim.claimId}/return`, { actorRole: "coordinator" });
    expect(returned.status).toBe(200);
    expect(returned.body.claim).toMatchObject({ checkpoint: "Returned", checkpointLabel: "Returned to collection point" });
    expect(point("lajpat-nagar").inventory.rice.available).toBe(availableBefore + 4);
    expect(point("lajpat-nagar").inventory.rice.inTransit).toBe(0);

    const repeated = await call("POST", `/claims/${claim.claimId}/return`);
    expect(repeated.status).toBe(409);
    expect(point("lajpat-nagar").inventory.rice.available).toBe(availableBefore + 4);

    const actions = (await listActivity()).map((item) => item.action);
    expect(actions).toContain("claim_return_assigned");
    expect(actions).toContain("claim_returned");
    expect(actions).toContain("need_updated");
  });

  it("rejects a need below received and returns a picked-up claim when nothing remains to deliver", async () => {
    const claim = await claimSuggestion("need-shelter-b-soap bars", "soap-return");
    await call("POST", `/claims/${claim.claimId}/pickup`);
    const reduced = await call("PATCH", "/needs/need-shelter-b-soap bars", { required: 0 });
    expect(reduced.status).toBe(200);
    const stored = (await listClaims()).find((item) => item.claimId === claim.claimId)!;
    expect(stored).toMatchObject({ checkpoint: "ReturnPending", qtyDeliver: 0, qtyReturn: 6 });
    expect(await shelterCode(claim.claimId)).toBeUndefined();
    const delivery = await call("POST", `/claims/${claim.claimId}/deliver`, { code: "123456" });
    expect(delivery.status).toBe(409);

    const returned = await call("POST", `/claims/${claim.claimId}/return`);
    expect(returned.body.claim.checkpoint).toBe("Returned");
    expect(point(claim.pointId).inventory["soap bars"].available).toBe(10);

    table("blanket-run-needs").get("need-shelter-a-blanket")!.received = 5;
    const below = await call("PATCH", "/needs/need-shelter-a-blanket", { required: 4 });
    expect(below.status).toBe(400);
    expect(below.body.error).toBe("Required quantity cannot be lower than the quantity already received.");
    expect(need("need-shelter-a-blanket").required).toBe(12);
  });

  it("cancels reserved claims and expires claims past the pickup deadline", async () => {
    const claim = await claimSuggestion("need-shelter-b-jacket", "cancel");
    const cancelled = await call("POST", `/claims/${claim.claimId}/cancel`, { actorRole: "volunteer" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.claim).toMatchObject({ checkpoint: "Cancelled", checkpointLabel: "Cancelled" });
    expect(point(claim.pointId).inventory.jacket.reserved).toBe(0);
    expect(need("need-shelter-b-jacket").reserved).toBe(0);

    const soap = await claimSuggestion("need-shelter-b-soap bars", "picked");
    await call("POST", `/claims/${soap.claimId}/pickup`);
    const refused = await call("POST", `/claims/${soap.claimId}/cancel`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("Cannot cancel while this run is picked up.");

    const medicineStock = await call("POST", "/points/karol-bagh/stock", { itemName: "Medicines", qty: 7 });
    expect(medicineStock.status).toBe(200);
    await createNeed({ shelterId: "shelter-b", itemName: "medicines", required: 5 });
    const medicine = await claimSuggestion("need-shelter-b-medicines", "medicine-expiry");
    table("blanket-run-claims").get(medicine.claimId)!.pickupBy = "2020-01-01T00:00:00.000Z";
    const board = await call("GET", "/board");
    const expired = board.body.claims.find((item: { claimId: string }) => item.claimId === medicine.claimId);
    expect(expired).toMatchObject({ checkpoint: "Expired", checkpointLabel: "Pickup window expired" });
    expect(point("karol-bagh").inventory.medicines.available).toBe(7);
    expect(point("karol-bagh").inventory.medicines.reserved).toBe(0);
    expect(need("need-shelter-b-medicines").reserved).toBe(0);
    const pickup = await call("POST", `/claims/${medicine.claimId}/pickup`);
    expect(pickup.status).toBe(409);

    const scheduled = (await handler({ source: "aws.events", "detail-type": "Scheduled Event" } as any)) as { ok: boolean };
    expect(scheduled.ok).toBe(true);

    const actions = (await listActivity()).map((item) => item.action);
    expect(actions).toContain("claim_cancelled");
    expect(actions).toContain("claim_expired");
  });

  it("colors needs and records a need that turned red through age", async () => {
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    table("blanket-run-needs").get("need-shelter-b-jacket")!.uncoveredSince = old;
    const board = (await call("GET", "/board")).body;
    const colors = Object.fromEntries(board.needs.map((item: { needId: string; color: string }) => [item.needId, item.color]));
    expect(colors["need-shelter-a-blanket"]).toBe("red");
    expect(colors["need-shelter-a-rice"]).toBe("amber");
    expect(colors["need-shelter-b-jacket"]).toBe("red");
    expect(board.needs[0].color).toBe("red");
    const jacketSuggestions = board.suggestions.filter((item: { itemType: string }) => item.itemType === "jacket");
    expect(jacketSuggestions.every((item: { color: string }) => item.color === "red")).toBe(true);

    const claim = await claimSuggestion("need-shelter-b-soap bars", "covered");
    await call("POST", `/claims/${claim.claimId}/pickup`);
    await call("POST", `/claims/${claim.claimId}/transit`);
    await call("POST", `/claims/${claim.claimId}/arrive`);
    await call("POST", `/claims/${claim.claimId}/deliver`, { code: (await shelterCode(claim.claimId)).code });
    const after = (await call("GET", "/board")).body;
    expect(after.needs.find((item: { needId: string }) => item.needId === "need-shelter-b-soap bars").color).toBe("green");

    const activity = await listActivity();
    expect(activity.some((item) => item.action === "need_aged_red" && item.detail.includes("Shelter B jacket need turned red"))).toBe(true);
    expect(activity.filter((item) => item.action === "need_aged_red")).toHaveLength(1);

    const text = JSON.stringify(board);
    expect(text).not.toContain("codeHash");
  });

  it("returns 404 for an unknown claim", async () => {
    for (const action of ["pickup", "transit", "arrive", "deliver", "drop-code"]) {
      const response = await call("POST", `/claims/missing/${action}`, { code: "123456" });
      expect(response.status).toBe(404);
    }
  });
});

describe("phase 6 alerts, appeals, and briefs", () => {
  beforeEach(() => {
    tables.clear();
    failNextTransactionWithConflict = false;
    delete process.env.GROQ_API_KEY;
    for (const item of SEED_POINTS) table("blanket-run-points").set(item.pointId, structuredClone(item));
    for (const item of SEED_NEEDS) table("blanket-run-needs").set(item.needId, structuredClone(item));
  });

  it("creates alerts for posted needs and for needs that turn red through age", async () => {
    const posted = await call("POST", "/needs", {
      shelterId: "shelter-b",
      itemName: "medicines",
      required: 5,
      urgent: false,
    });
    expect(posted.status).toBe(201);
    expect(table("blanket-run-alerts").has("posted#need-shelter-b-medicines")).toBe(true);

    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    table("blanket-run-needs").get("need-shelter-b-jacket")!.uncoveredSince = old;
    const scheduled = (await handler({ source: "aws.events", "detail-type": "Scheduled Event" } as any)) as { aged: number };
    expect(scheduled.aged).toBe(1);
    expect(table("blanket-run-alerts").has("red#need-shelter-b-jacket")).toBe(true);
    await handler({ source: "aws.events", "detail-type": "Scheduled Event" } as any);
    const redAlerts = [...table("blanket-run-alerts").keys()].filter((key) => key === "red#need-shelter-b-jacket");
    expect(redAlerts).toHaveLength(1);

    const alerts = (await call("GET", "/alerts")).body.alerts;
    expect(alerts[0].color).toBe("red");
    expect(alerts.some((alert: { needId: string }) => alert.needId === "need-shelter-b-medicines")).toBe(true);
    expect(JSON.stringify(alerts)).not.toContain("codeHash");
  });

  it("serves a public need whose id contains a space with current quantities and template text", async () => {
    const response = await call("GET", "/public/needs/need-shelter-b-soap%20bars");
    expect(response.status).toBe(200);
    expect(response.body.need.outstanding).toBe(6);
    expect(response.body.alert.publicPath).toBe("/needs/need-shelter-b-soap%20bars");
    expect(response.body.alert.source).toBe("template");
    expect(response.body.alert.text).toContain("Shelter B in Nizamuddin needs 6 soap bars.");
    expect(response.body.otherNeeds[0].color).toBe("red");
    expect(JSON.stringify(response.body)).not.toContain("dropCode");
    expect((await call("GET", "/public/needs/missing")).status).toBe(404);
  });

  it("calculates a rupee appeal for the uncovered gap and applies an edited price", async () => {
    await call("PATCH", "/needs/need-shelter-a-blanket", { required: 40 });
    const opened = await call("POST", "/appeals/need-shelter-a-blanket");
    expect(opened.status).toBe(201);
    expect(opened.body.gapQty).toBe(12);
    expect(opened.body.unitPrice).toBe(400);
    expect(opened.body.amountInr).toBe(4800);

    const edited = await call("PUT", "/prices/blanket", { unitPrice: 450 });
    expect(edited.status).toBe(200);
    const appeal = await call("GET", "/public/appeals/need-shelter-a-blanket");
    expect(appeal.body.appeal.amountInr).toBe(5400);
    expect(appeal.body.appeal.opened).toBe(true);

    expect((await call("PUT", "/prices/blanket", { unitPrice: 0 })).status).toBe(400);

    await call("PATCH", "/needs/need-shelter-a-blanket", { required: 12 });
    const covered = await call("GET", "/public/appeals/need-shelter-a-blanket");
    expect(covered.body.appeal.gapQty).toBe(0);
    expect(covered.body.appeal.covered).toBe(true);
    expect((await call("POST", "/appeals/need-shelter-a-blanket")).status).toBe(409);
  });

  it("returns template run briefs and leaves stock and claims unchanged", async () => {
    const before = JSON.stringify((await call("GET", "/board")).body.points);
    const claim = await claimSuggestion("need-shelter-a-rice", "brief");
    const pointsAfterClaim = JSON.stringify((await call("GET", "/board")).body.points);
    const claimsAfterClaim = table("blanket-run-claims").size;

    const brief = await call("GET", `/claims/${claim.claimId}/brief`);
    expect(brief.status).toBe(200);
    expect(brief.body.source).toBe("template");
    expect(brief.body.text).toContain("Pick up 10 kg of rice at Lajpat Nagar");
    expect(brief.body.facts.checkpointLabel).toBe("Reserved for pickup");

    const board = (await call("GET", "/board")).body;
    const suggestion = board.suggestions[0];
    const suggestionBrief = await call("GET", `/suggestions/${encodeURIComponent(suggestion.suggestionId)}/brief`);
    expect(suggestionBrief.status).toBe(200);
    expect(suggestionBrief.body.source).toBe("template");

    await call("GET", "/alerts");
    await call("GET", "/public/needs/need-shelter-a-blanket");
    await call("GET", "/public/appeals/need-shelter-b-jacket");
    expect(JSON.stringify((await call("GET", "/board")).body.points)).toBe(pointsAfterClaim);
    expect(table("blanket-run-claims").size).toBe(claimsAfterClaim);
    expect(pointsAfterClaim).not.toBe(before);
  });
});

describe("role accounts", () => {
  beforeEach(() => {
    tables.clear();
    failNextTransactionWithConflict = false;
    delete process.env.GROQ_API_KEY;
    for (const item of SEED_POINTS) table("blanket-run-points").set(item.pointId, structuredClone(item));
    for (const item of SEED_NEEDS) table("blanket-run-needs").set(item.needId, structuredClone(item));
  });

  async function claimAsVolunteer(token: string, key: string) {
    const board = (await call("GET", "/board")).body;
    const suggestion = board.suggestions.find((item: { needId: string }) => item.needId === "need-shelter-a-blanket");
    return call(
      "POST",
      "/claims",
      {
        suggestionId: suggestion.suggestionId,
        needId: suggestion.needId,
        pointId: suggestion.pointId,
        itemType: suggestion.itemType,
        qty: suggestion.qty,
        volunteerName: "Someone else",
        idempotencyKey: key,
      },
      token,
    );
  }

  it("keeps the shared board, alerts, suggestions, and public pages open without sign-in", async () => {
    for (const path of ["/health", "/board", "/alerts", "/suggestions", "/claims", "/prices", "/public/needs/need-shelter-a-blanket"]) {
      const response = await call("GET", path, undefined, null);
      expect(response.status, path).toBe(200);
    }
  });

  it("allows signed-in coordinator and shelter accounts to read activity", async () => {
    expect((await call("GET", "/activity", undefined, null)).status).toBe(401);
    expect((await call("GET", "/activity", undefined, "token-coordinator")).status).toBe(200);
    expect((await call("GET", "/activity", undefined, "token-volunteer")).status).toBe(403);
    expect((await call("GET", "/activity", undefined, "token-shelter")).status).toBe(200);
  });

  it("rejects protected actions without a sign-in", async () => {
    const requests: Array<[string, string]> = [
      ["POST", "/points/lajpat-nagar/stock"],
      ["PUT", "/prices/blanket"],
      ["POST", "/needs"],
      ["PATCH", "/needs/need-shelter-a-blanket"],
      ["POST", "/appeals/need-shelter-a-blanket"],
      ["GET", "/shelter/drop-codes"],
      ["POST", "/claims"],
      ["POST", "/claims/missing/pickup"],
      ["POST", "/claims/missing/deliver"],
      ["POST", "/claims/missing/drop-code"],
      ["POST", "/claims/missing/return"],
    ];
    for (const [method, path] of requests) {
      const response = await call(method, path, {}, null);
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    const invalid = await call("POST", "/points/lajpat-nagar/stock", { itemName: "blanket", qty: 1 }, "token-invalid");
    expect(invalid.status).toBe(401);
  });

  it("refuses actions that belong to another role", async () => {
    expect((await call("POST", "/points/lajpat-nagar/stock", { itemName: "blanket", qty: 1 }, "token-volunteer")).status).toBe(403);
    expect((await call("PATCH", "/needs/need-shelter-a-blanket", { urgent: true }, "token-volunteer")).status).toBe(403);
    expect((await call("GET", "/shelter/drop-codes", undefined, "token-volunteer")).status).toBe(403);
    expect((await call("POST", "/claims/missing/drop-code", {}, "token-volunteer")).status).toBe(403);
    expect((await call("POST", "/claims/missing/return", {}, "token-volunteer")).status).toBe(403);
    expect((await call("POST", "/claims", {}, "token-coordinator")).status).toBe(403);
    expect((await call("POST", "/claims/missing/transit", {}, "token-coordinator")).status).toBe(403);
    expect((await call("POST", "/claims/missing/deliver", { code: "123456" }, "token-shelter")).status).toBe(403);
    expect(point("lajpat-nagar").inventory.blanket.available).toBe(20);
  });

  it("allows each role to perform its own actions and reports the signed-in account", async () => {
    expect((await call("POST", "/points/lajpat-nagar/stock", { itemName: "blanket", qty: 2 }, "token-coordinator")).status).toBe(200);
    expect((await call("PUT", "/prices/blanket", { unitPrice: 410 }, "token-coordinator")).status).toBe(200);
    expect((await call("POST", "/needs", { shelterId: "shelter-b", itemName: "medicines", required: 2 }, "token-shelter")).status).toBe(201);
    expect((await call("GET", "/shelter/drop-codes", undefined, "token-shelter")).status).toBe(200);
    expect((await call("POST", "/needs", { shelterId: "shelter-b", itemName: "soap", required: 2 }, "token-coordinator")).status).not.toBe(403);
    expect((await call("GET", "/shelter/drop-codes", undefined, "token-coordinator")).status).toBe(200);
    expect((await call("POST", "/points/lajpat-nagar/stock", { itemName: "blanket", qty: 1 }, "token-shelter")).status).toBe(200);
    expect((await call("PUT", "/prices/blanket", { unitPrice: 450 }, "token-shelter")).status).toBe(200);
    const me = await call("GET", "/auth/me", undefined, "token-shelter");
    expect(me.body.account).toEqual({ name: "Demo Shelter", email: "shelter@donazon.demo", role: "shelter" });
  });

  it("records claims under the signed-in volunteer and lets only that volunteer change them", async () => {
    const created = await claimAsVolunteer("token-volunteer", "owner-claim");
    expect(created.status).toBe(201);
    expect(created.body.claim.volunteerName).toBe("Volunteer 1");
    const claimId = created.body.claim.claimId;
    expect(table("blanket-run-claims").get(claimId).volunteerId).toBe("sub-volunteer");

    const otherPickup = await call("POST", `/claims/${claimId}/pickup`, {}, "token-volunteer-2");
    expect(otherPickup.status).toBe(403);
    expect(otherPickup.body.error).toContain("another volunteer");
    expect((await call("POST", `/claims/${claimId}/cancel`, {}, "token-volunteer-2")).status).toBe(403);

    const pickup = await call("POST", `/claims/${claimId}/pickup`, {}, "token-volunteer");
    expect(pickup.status).toBe(200);
    expect(pickup.body.claim.checkpoint).toBe("PickedUp");
    expect((await call("POST", `/claims/${claimId}/transit`, {}, "token-volunteer-2")).status).toBe(403);
    expect((await call("POST", `/claims/${claimId}/transit`, {}, "token-volunteer")).status).toBe(200);

    const coordinatorPickup = await call("POST", `/claims/${claimId}/pickup`, { actorRole: "coordinator" }, "token-coordinator");
    expect(coordinatorPickup.status).toBe(409);
  });
});
