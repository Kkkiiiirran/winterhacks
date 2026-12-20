import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const API = process.env.API_URL || "https://cqlc4odbeb.execute-api.us-east-1.amazonaws.com";
const SITE = process.env.SITE_URL || "https://main.d2djn7fofpnemq.amplifyapp.com";
const REGION = "us-east-1";

const checks = [];

const COGNITO_CLIENT_ID = "1p98cq40co994ab5p7lp53ti3p";
const DEMO_PASSWORD = "DonazonDemo2026!";
const tokens = {};

async function signInDemo(role) {
  if (tokens[role]) return tokens[role];
  const response = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-amz-json-1.1",
      "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth",
    },
    body: JSON.stringify({
      ClientId: COGNITO_CLIENT_ID,
      AuthFlow: "USER_PASSWORD_AUTH",
      AuthParameters: { USERNAME: `${role}@donazon.demo`, PASSWORD: DEMO_PASSWORD },
    }),
  });
  const data = await response.json();
  if (!response.ok || !data.AuthenticationResult?.AccessToken) {
    throw new Error(`Demo ${role} sign-in failed: ${response.status} ${JSON.stringify(data)}`);
  }
  tokens[role] = data.AuthenticationResult.AccessToken;
  return tokens[role];
}

function roleForRequest(method, path, body) {
  if (method === "GET" && (path === "/shelter/drop-codes" || path === "/activity")) return "shelter";
  if (method === "GET") return null;
  if (path.startsWith("/points/") || path.startsWith("/prices/") || /\/return$/.test(path)) return "coordinator";
  if (path === "/needs" || path.startsWith("/needs/") || path.startsWith("/appeals/") || /\/drop-code$/.test(path)) return "shelter";
  if (/\/(pickup|cancel)$/.test(path)) return body?.actorRole === "coordinator" ? "coordinator" : "volunteer";
  if (path === "/claims" || /^\/claims\//.test(path)) return "volunteer";
  return null;
}

async function request(method, path, body, base = API, auth = "auto") {
  const started = Date.now();
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (base === API) {
    const role = auth === "auto" ? roleForRequest(method, path, body) : auth;
    if (role) headers.Authorization = `Bearer ${await signInDemo(role)}`;
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await response.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  return {
    status: response.status,
    body: data,
    text,
    ms: Date.now() - started,
    headers: Object.fromEntries(response.headers.entries()),
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(kind, module, id, name, expected, fn) {
  const started = Date.now();
  try {
    const actual = await fn();
    checks.push({ kind, module, id, name, expected, actual: actual ?? "As expected", status: "passed", durationMs: Date.now() - started });
  } catch (error) {
    checks.push({
      kind,
      module,
      id,
      name,
      expected,
      actual: error instanceof Error ? error.message : String(error),
      status: "failed",
      durationMs: Date.now() - started,
    });
  }
}

async function board() {
  return (await request("GET", "/board")).body;
}

function pointItem(data, pointId, item) {
  return data.points.find((point) => point.pointId === pointId)?.inventory?.[item] ?? {};
}

function needOf(data, needId) {
  return data.needs.find((need) => need.needId === needId);
}

async function suggestionFor(needId, pointId) {
  const data = await board();
  return data.suggestions.find(
    (suggestion) => suggestion.needId === needId && (!pointId || suggestion.pointId === pointId),
  );
}

async function claimSuggestion(suggestion, volunteerName, idempotencyKey) {
  return request("POST", "/claims", {
    suggestionId: suggestion.suggestionId,
    needId: suggestion.needId,
    pointId: suggestion.pointId,
    itemType: suggestion.itemType,
    qty: suggestion.qty,
    volunteerName,
    idempotencyKey,
  });
}

async function dropCode(claimId) {
  const response = await request("GET", "/shelter/drop-codes");
  return response.body.dropCodes.find((item) => item.claimId === claimId);
}

function aws(args) {
  return execFileSync("aws", [...args, "--region", REGION, "--output", "json"], {
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
  });
}

function resetSeed() {
  const output = execFileSync("npm", ["run", "seed"], {
    encoding: "utf8",
    shell: true,
    env: { ...process.env, SEED_RESET: "1", AWS_REGION: REGION },
  });
  return output.trim().split(/\r?\n/).at(-1);
}

const hiddenCodes = new Set();

async function run() {
  resetSeed();

  // Phase 1: shared board
  await check("module", "Shared board", "P1-01", "Health endpoint reports the deployed phase", "HTTP 200 with service blanket-run and phase 6", async () => {
    const response = await request("GET", "/health");
    assert(response.status === 200, `status ${response.status}`);
    assert(response.body.ok === true && response.body.service === "blanket-run" && response.body.phase === 6, JSON.stringify(response.body));
    return response.body;
  });

  await check("module", "Shared board", "P1-02", "Seed board lists collection points and shelter needs", "Lajpat Nagar 20 blankets, 6 jackets, 15 kg rice, 10 soap bars; Karol Bagh 8 blankets, 10 jackets, 5 kg rice, 12 soap bars; 4 seed needs", async () => {
    const data = await board();
    const expected = {
      "lajpat-nagar": { blanket: 20, jacket: 6, rice: 15, "soap bars": 10 },
      "karol-bagh": { blanket: 8, jacket: 10, rice: 5, "soap bars": 12 },
    };
    for (const [pointId, items] of Object.entries(expected)) {
      for (const [item, qty] of Object.entries(items)) {
        const stock = pointItem(data, pointId, item);
        assert(stock.available === qty && stock.reserved === 0 && stock.inTransit === 0, `${pointId} ${item}: ${JSON.stringify(stock)}`);
      }
    }
    assert(data.needs.length === 4, `needs ${data.needs.length}`);
    assert(needOf(data, "need-shelter-a-blanket").urgent === true, "Shelter A blanket need is not urgent");
    assert(data.needs[0].color === "red", `first need color ${data.needs[0].color}`);
    assert(data.claims.length === 0, `claims ${data.claims.length}`);
    return { points: data.points.length, needs: data.needs.map((need) => `${need.needId}: ${need.outstanding} ${need.color}`) };
  });

  await check("module", "Shared board", "P1-03", "Coordinator adds donated stock", "Adding 3 blankets at Karol Bagh changes available blankets from 8 to 11 and writes activity", async () => {
    const response = await request("POST", "/points/karol-bagh/stock", { itemName: "blanket", qty: 3 });
    assert(response.status === 200, `status ${response.status} ${response.text}`);
    const data = await board();
    assert(pointItem(data, "karol-bagh", "blanket").available === 11, JSON.stringify(pointItem(data, "karol-bagh", "blanket")));
    const activity = (await request("GET", "/activity")).body.activity;
    assert(activity.some((entry) => entry.action === "stock_added" && entry.detail.includes("Karol Bagh")), "stock_added activity missing");
    return { karolBaghBlanketsAvailable: 11 };
  });

  await check("module", "Shared board", "P1-04", "Invalid stock quantity is rejected", "Quantity 0 and quantity 1.5 return HTTP 400 and stock stays unchanged", async () => {
    const statuses = [];
    for (const qty of [0, 1.5, -2]) {
      const response = await request("POST", "/points/karol-bagh/stock", { itemName: "blanket", qty });
      statuses.push(response.status);
      assert(response.status === 400, `qty ${qty} returned ${response.status}`);
    }
    const data = await board();
    assert(pointItem(data, "karol-bagh", "blanket").available === 11, "stock changed after invalid input");
    return { statuses };
  });

  await check("module", "Shared board", "P1-05", "Shelter posts a need and duplicate needs are rejected", "Shelter B medicines need for 5 is created with HTTP 201; repeating it as MEDICINES returns HTTP 409", async () => {
    const created = await request("POST", "/needs", { shelterId: "shelter-b", itemName: "medicines", required: 5, urgent: false });
    assert(created.status === 201, `status ${created.status} ${created.text}`);
    const duplicate = await request("POST", "/needs", { shelterId: "shelter-b", itemName: "MEDICINES", required: 2, urgent: false });
    assert(duplicate.status === 409, `duplicate status ${duplicate.status}`);
    return { created: created.status, duplicate: duplicate.status, duplicateError: duplicate.body.error };
  });

  await check("module", "Shared board", "P1-06", "Shelter updates quantity and urgent flag", "Shelter B medicines need changes to required 4 and urgent true, and becomes red", async () => {
    const quantity = await request("PATCH", "/needs/need-shelter-b-medicines", { required: 4 });
    assert(quantity.status === 200 && quantity.body.required === 4, `quantity update ${quantity.status} ${quantity.text}`);
    const urgent = await request("PATCH", "/needs/need-shelter-b-medicines", { urgent: true });
    assert(urgent.status === 200 && urgent.body.urgent === true, `urgent update ${urgent.status} ${urgent.text}`);
    const need = needOf(await board(), "need-shelter-b-medicines");
    assert(need.color === "red", `color ${need.color}`);
    return { required: need.required, urgent: need.urgent, color: need.color };
  });

  await check("module", "Shared board", "P1-07", "Unknown routes return 404", "GET /unknown returns HTTP 404", async () => {
    const response = await request("GET", "/unknown");
    assert(response.status === 404, `status ${response.status}`);
    return { status: response.status, error: response.body.error };
  });

  await check("module", "Shared board", "P1-08", "CORS preflight allows browser requests", "OPTIONS returns 204 and allows GET, POST, PATCH, PUT", async () => {
    const started = Date.now();
    const preflight = await fetch(`${API}/board`, {
      method: "OPTIONS",
      headers: {
        Origin: SITE,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    const response = {
      status: preflight.status,
      headers: Object.fromEntries(preflight.headers.entries()),
      ms: Date.now() - started,
    };
    const methods = response.headers["access-control-allow-methods"] || "";
    assert(response.status === 204, `status ${response.status}`);
    for (const method of ["GET", "POST", "PATCH", "PUT"]) assert(methods.includes(method), `methods ${methods}`);
    assert(response.headers["access-control-allow-origin"] === "*", "origin header missing");
    return { status: response.status, methods, origin: response.headers["access-control-allow-origin"] };
  });

  resetSeed();

  // Phase 2: matching
  await check("module", "Nearby matching", "P2-01", "Seed suggestions use road distances", "Shelter A gets 12 blankets from Lajpat Nagar about 4.3 km by road; every suggestion is labelled road", async () => {
    const response = await request("GET", "/suggestions");
    assert(response.status === 200, `status ${response.status}`);
    const suggestions = response.body.suggestions;
    const blanket = suggestions.find((item) => item.needId === "need-shelter-a-blanket");
    assert(blanket && blanket.pointId === "lajpat-nagar" && blanket.qty === 12, JSON.stringify(blanket));
    assert(Math.abs(blanket.distanceKm - 4.3) < 0.2, `distance ${blanket.distanceKm}`);
    for (const suggestion of suggestions) assert(suggestion.distanceSource === "road", `${suggestion.suggestionId} source ${suggestion.distanceSource}`);
    return suggestions.map((item) => `${item.needId} <- ${item.pointName}: ${item.qty} ${item.itemType}, ${item.distanceKm} km ${item.distanceSource}`);
  });

  await check("module", "Nearby matching", "P2-02", "Suggestions only use the same item as the need", "No suggestion has an item type different from its shelter need", async () => {
    const data = await board();
    const mismatches = data.suggestions.filter((suggestion) => needOf(data, suggestion.needId).itemType !== suggestion.itemType);
    assert(mismatches.length === 0, `${mismatches.length} mismatches`);
    const jackets = data.suggestions.filter((item) => item.needId === "need-shelter-b-jacket");
    assert(jackets.reduce((sum, item) => sum + item.qty, 0) === 8, `jacket quantity ${JSON.stringify(jackets.map((item) => item.qty))}`);
    return { suggestions: data.suggestions.length, mismatches: 0, jacketSuggestions: jackets.map((item) => `${item.pointName} ${item.qty}`) };
  });

  await check("module", "Nearby matching", "P2-03", "Urgent red needs are suggested first", "The first suggestion belongs to the urgent Shelter A blanket need", async () => {
    const suggestions = (await request("GET", "/suggestions")).body.suggestions;
    assert(suggestions[0].needId === "need-shelter-a-blanket", `first ${suggestions[0].needId}`);
    return { first: suggestions[0].needId };
  });

  await check("module", "Nearby matching", "P2-04", "Reading suggestions does not change stock", "Two suggestion reads return the same allocation and leave inventory and activity unchanged", async () => {
    const before = await board();
    const first = (await request("GET", "/suggestions")).body.suggestions;
    const second = (await request("GET", "/suggestions")).body.suggestions;
    const after = await board();
    assert(JSON.stringify(first) === JSON.stringify(second), "suggestions changed between reads");
    assert(JSON.stringify(before.points) === JSON.stringify(after.points), "stock changed");
    return { suggestions: first.length, stockUnchanged: true };
  });

  await check("module", "Nearby matching", "P2-05", "Uncovered quantity is reported when stock is insufficient", "Raising Shelter A blanket need to 40 allocates the 20 + 8 available blankets and leaves 12 uncovered", async () => {
    const update = await request("PATCH", "/needs/need-shelter-a-blanket", { required: 40 });
    assert(update.status === 200, `update ${update.status}`);
    const suggestions = (await request("GET", "/suggestions")).body;
    const allocated = suggestions.suggestions.filter((item) => item.needId === "need-shelter-a-blanket").reduce((sum, item) => sum + item.qty, 0);
    assert(allocated === 28, `allocated ${allocated}`);
    const uncovered = (suggestions.uncovered || []).find((item) => item.needId === "need-shelter-a-blanket");
    assert(uncovered && JSON.stringify(uncovered).includes("12"), `uncovered ${JSON.stringify(suggestions.uncovered)}`);
    return { allocated, uncovered };
  });

  // Phase 6 appeals while gap exists
  await check("module", "Rupee appeals", "P6-A1", "Appeal calculates the rupee gap", "With Shelter A blanket need at 40, gap is 12, unit price ₹400, amount ₹4,800", async () => {
    const response = await request("POST", "/appeals/need-shelter-a-blanket");
    assert(response.status === 201, `status ${response.status} ${response.text}`);
    assert(response.body.gapQty === 12 && response.body.unitPrice === 400 && response.body.amountInr === 4800, JSON.stringify(response.body));
    return { gapQty: response.body.gapQty, unitPrice: response.body.unitPrice, amountInr: response.body.amountInr };
  });

  await check("module", "Rupee appeals", "P6-A2", "Edited unit price changes the appeal amount", "Blanket price ₹450 changes the appeal to ₹5,400", async () => {
    const edited = await request("PUT", "/prices/blanket", { unitPrice: 450 });
    assert(edited.status === 200, `price ${edited.status} ${edited.text}`);
    const appeal = await request("GET", "/public/appeals/need-shelter-a-blanket");
    assert(appeal.status === 200 && appeal.body.appeal.amountInr === 5400, JSON.stringify(appeal.body.appeal));
    return { unitPrice: appeal.body.appeal.unitPrice, amountInr: appeal.body.appeal.amountInr, opened: appeal.body.appeal.opened };
  });

  await check("module", "Rupee appeals", "P6-A3", "Invalid unit prices are rejected", "Prices 0, -5, and 10.5 return HTTP 400", async () => {
    const statuses = [];
    for (const unitPrice of [0, -5, 10.5]) {
      const response = await request("PUT", "/prices/blanket", { unitPrice });
      statuses.push(response.status);
      assert(response.status === 400, `price ${unitPrice} returned ${response.status}`);
    }
    return { statuses };
  });

  await check("module", "Rupee appeals", "P6-A4", "Default prices cover every item", "GET /prices lists blanket 400, jacket 700, rice 60, soap bars 30, and the other-item default", async () => {
    await request("PUT", "/prices/blanket", { unitPrice: 400 });
    const response = await request("GET", "/prices");
    const prices = Object.fromEntries((response.body.prices || []).map((price) => [price.itemType, price.unitPrice]));
    for (const [item, price] of Object.entries({ blanket: 400, jacket: 700, rice: 60, "soap bars": 30 })) {
      assert(prices[item] === price, `${item} price ${prices[item]}`);
    }
    return prices;
  });

  await check("module", "Rupee appeals", "P6-A5", "Covered needs cannot open a new appeal", "After restoring the blanket need to 12, the appeal shows gap 0 and opening it returns HTTP 409", async () => {
    await request("PATCH", "/needs/need-shelter-a-blanket", { required: 12 });
    const appeal = await request("GET", "/public/appeals/need-shelter-a-blanket");
    assert(appeal.body.appeal.gapQty === 0 && appeal.body.appeal.covered === true, JSON.stringify(appeal.body.appeal));
    const opened = await request("POST", "/appeals/need-shelter-b-jacket");
    assert(opened.status === 409, `covered appeal status ${opened.status}`);
    return { gapQty: 0, covered: true, coveredOpenStatus: opened.status, message: appeal.body.appeal.message };
  });

  await check("module", "Rupee appeals", "P6-A6", "Unknown appeal returns 404", "GET /public/appeals/missing returns HTTP 404", async () => {
    const response = await request("GET", "/public/appeals/missing");
    assert(response.status === 404, `status ${response.status}`);
    return { status: response.status };
  });

  resetSeed();

  // Phase 3: claims
  let blanketClaim;
  await check("module", "Atomic claims", "P3-01", "Claiming reserves stock atomically", "Claiming 12 blankets for Shelter A leaves Lajpat Nagar with 8 available and 12 reserved", async () => {
    const suggestion = await suggestionFor("need-shelter-a-blanket");
    const response = await claimSuggestion(suggestion, "Volunteer 1", "integration-blanket-1");
    assert(response.status === 201, `status ${response.status} ${response.text}`);
    blanketClaim = response.body.claim;
    const data = await board();
    const stock = pointItem(data, "lajpat-nagar", "blanket");
    assert(stock.available === 8 && stock.reserved === 12, JSON.stringify(stock));
    assert(blanketClaim.checkpoint === "Reserved", blanketClaim.checkpoint);
    const window = new Date(blanketClaim.pickupBy) - new Date(blanketClaim.claimedAt);
    assert(window === 2 * 60 * 60 * 1000, `pickup window ${window}`);
    assert(needOf(data, "need-shelter-a-blanket").outstanding === 0, "need outstanding not 0");
    return { claimCheckpoint: blanketClaim.checkpointLabel, available: stock.available, reserved: stock.reserved, pickupWindowHours: window / 3600000 };
  });

  await check("module", "Atomic claims", "P3-02", "Repeated idempotency key returns the original claim", "Same request returns HTTP 200, replayed true, and the same claim ID", async () => {
    const suggestion = { suggestionId: blanketClaim.suggestionId, needId: blanketClaim.needId, pointId: blanketClaim.pointId, itemType: blanketClaim.itemType, qty: blanketClaim.qty };
    const response = await claimSuggestion(suggestion, "Volunteer 1", "integration-blanket-1");
    assert(response.status === 200 && response.body.replayed === true, `status ${response.status} ${response.text}`);
    assert(response.body.claim.claimId === blanketClaim.claimId, "different claim returned");
    const claims = (await request("GET", "/claims")).body.claims;
    assert(claims.length === 1, `claims ${claims.length}`);
    return { status: response.status, replayed: response.body.replayed, claims: claims.length };
  });

  await check("module", "Atomic claims", "P3-03", "Stale suggestion is rejected", "Claiming the already claimed blanket suggestion again returns HTTP 409", async () => {
    const suggestion = { suggestionId: blanketClaim.suggestionId, needId: blanketClaim.needId, pointId: blanketClaim.pointId, itemType: blanketClaim.itemType, qty: blanketClaim.qty };
    const response = await claimSuggestion(suggestion, "Volunteer 2", "integration-blanket-2");
    assert(response.status === 409, `status ${response.status}`);
    return { status: response.status, error: response.body.error };
  });

  await check("module", "Atomic claims", "P3-04", "Concurrent claims reserve stock once", "Two simultaneous claims for 6 jackets from Lajpat Nagar return one 201 and one 409", async () => {
    const suggestion = await suggestionFor("need-shelter-b-jacket", "lajpat-nagar");
    const [a, b] = await Promise.all([
      claimSuggestion(suggestion, "Volunteer 3", "integration-jacket-a"),
      claimSuggestion(suggestion, "Volunteer 4", "integration-jacket-b"),
    ]);
    const statuses = [a.status, b.status].sort();
    assert(statuses[0] === 201 && statuses[1] === 409, `statuses ${statuses}`);
    const stock = pointItem(await board(), "lajpat-nagar", "jacket");
    assert(stock.available === 0 && stock.reserved === 6, JSON.stringify(stock));
    return { statuses, lajpatNagarJackets: stock };
  });

  await check("module", "Atomic claims", "P3-05", "Claim item must match the shelter need", "A jacket claim against the rice need returns HTTP 409", async () => {
    const suggestion = await suggestionFor("need-shelter-a-rice");
    const response = await claimSuggestion({ ...suggestion, itemType: "jacket" }, "Volunteer 5", "integration-mismatch");
    assert(response.status === 409, `status ${response.status} ${response.text}`);
    return { status: response.status, error: response.body.error };
  });

  await check("module", "Atomic claims", "P3-06", "Claims can be listed by volunteer", "Demo Volunteer has the claims made by the demo volunteer account and Volunteer 9 has none", async () => {
    const one = (await request("GET", "/claims?volunteerName=Demo%20Volunteer")).body.claims;
    const none = (await request("GET", "/claims?volunteerName=Volunteer%209")).body.claims;
    assert(one.length >= 1 && none.length === 0, `counts ${one.length}, ${none.length}`);
    assert(one.every((claim) => claim.volunteerName === "Demo Volunteer"), "claim stored under a name other than the signed-in volunteer");
    return { demoVolunteer: one.length, volunteer9: none.length };
  });

  await check("module", "Atomic claims", "P3-07", "Invalid claim request is rejected", "A claim without a suggestion returns HTTP 400", async () => {
    const response = await request("POST", "/claims", { needId: "need-shelter-a-rice", pointId: "lajpat-nagar", itemType: "rice", qty: 1, idempotencyKey: "integration-invalid" });
    assert(response.status === 400, `status ${response.status}`);
    return { status: response.status, error: response.body.error };
  });

  // Phase 4: checkpoints
  await check("module", "Checkpoints and drop-code proof", "P4-01", "Pickup moves reserved stock to in transit and hides the drop code", "Pickup sets PickedUp, in transit 12, and the code is absent from board and claims", async () => {
    const response = await request("POST", `/claims/${blanketClaim.claimId}/pickup`, { actorRole: "coordinator" });
    assert(response.status === 200 && response.body.claim.checkpoint === "PickedUp", `pickup ${response.status} ${response.text}`);
    const stock = pointItem(await board(), "lajpat-nagar", "blanket");
    assert(stock.reserved === 0 && stock.inTransit === 12, JSON.stringify(stock));
    const code = await dropCode(blanketClaim.claimId);
    assert(/^\d{6}$/.test(code.code), "drop code is not 6 digits");
    hiddenCodes.add(code.code);
    const visible = JSON.stringify([(await request("GET", "/board")).body, (await request("GET", "/claims")).body, response.body]);
    assert(!visible.includes("codeHash") && !visible.includes(`"${code.code}"`), "drop code leaked");
    return { checkpoint: response.body.claim.checkpointLabel, inTransit: stock.inTransit, dropCodeHidden: true };
  });

  await check("module", "Checkpoints and drop-code proof", "P4-02", "Checkpoints must happen in order", "Repeating pickup and delivering before arrival return HTTP 409", async () => {
    const repeated = await request("POST", `/claims/${blanketClaim.claimId}/pickup`);
    assert(repeated.status === 409, `repeat pickup ${repeated.status}`);
    const code = await dropCode(blanketClaim.claimId);
    const early = await request("POST", `/claims/${blanketClaim.claimId}/deliver`, { code: code.code });
    assert(early.status === 409, `early delivery ${early.status}`);
    return { repeatedPickup: repeated.status, earlyDelivery: early.status, errors: [repeated.body.error, early.body.error] };
  });

  await check("module", "Checkpoints and drop-code proof", "P4-03", "Trip and arrival advance the checkpoint", "Start trip gives In transit and mark arrived gives Arrived at shelter", async () => {
    const transit = await request("POST", `/claims/${blanketClaim.claimId}/transit`);
    assert(transit.body.claim.checkpoint === "InTransit", `transit ${transit.status} ${transit.text}`);
    const earlyArrivalRepeat = await request("POST", `/claims/${blanketClaim.claimId}/transit`);
    assert(earlyArrivalRepeat.status === 409, "repeated transit accepted");
    const arrived = await request("POST", `/claims/${blanketClaim.claimId}/arrive`);
    assert(arrived.body.claim.checkpoint === "Arrived", `arrive ${arrived.status} ${arrived.text}`);
    return { transit: transit.body.claim.checkpointLabel, arrived: arrived.body.claim.checkpointLabel };
  });

  await check("module", "Checkpoints and drop-code proof", "P4-04", "Wrong and malformed drop codes are rejected", "A 5-digit code returns 400, and a wrong 6-digit code returns 400 without receiving items", async () => {
    const short = await request("POST", `/claims/${blanketClaim.claimId}/deliver`, { code: "12345" });
    assert(short.status === 400, `short code ${short.status}`);
    const code = (await dropCode(blanketClaim.claimId)).code;
    const wrong = code === "000000" ? "000001" : "000000";
    const incorrect = await request("POST", `/claims/${blanketClaim.claimId}/deliver`, { code: wrong });
    assert(incorrect.status === 400, `wrong code ${incorrect.status}`);
    assert(needOf(await board(), "need-shelter-a-blanket").received === 0, "received changed");
    return { shortCode: short.status, wrongCode: incorrect.status, errors: [short.body.error, incorrect.body.error] };
  });

  await check("module", "Checkpoints and drop-code proof", "P4-05", "Correct drop code completes delivery", "Shelter A receives 12 blankets and the claim becomes Received by shelter", async () => {
    const code = (await dropCode(blanketClaim.claimId)).code;
    const delivered = await request("POST", `/claims/${blanketClaim.claimId}/deliver`, { code });
    assert(delivered.status === 200 && delivered.body.claim.checkpoint === "Received", `delivery ${delivered.status} ${delivered.text}`);
    const data = await board();
    const need = needOf(data, "need-shelter-a-blanket");
    assert(need.received === 12 && need.reserved === 0 && need.color === "green", JSON.stringify(need));
    assert(pointItem(data, "lajpat-nagar", "blanket").inTransit === 0, "in transit not cleared");
    const again = await request("POST", `/claims/${blanketClaim.claimId}/deliver`, { code });
    assert(again.status === 409, `repeat delivery ${again.status}`);
    return { checkpoint: delivered.body.claim.checkpointLabel, received: need.received, color: need.color, repeatedDelivery: again.status };
  });

  await check("module", "Checkpoints and drop-code proof", "P4-06", "Unknown claim returns 404", "Pickup on an unknown claim returns HTTP 404", async () => {
    const response = await request("POST", "/claims/missing-claim/pickup");
    assert(response.status === 404, `status ${response.status}`);
    return { status: response.status, error: response.body.error };
  });

  await check("module", "General donated items", "P4-07", "New item types are stocked, needed, and matched", "Adding 7 medicines at Karol Bagh suggests 4 medicines to Shelter B's medicines need", async () => {
    const stock = await request("POST", "/points/karol-bagh/stock", { itemName: "Medicines", qty: 7 });
    assert(stock.status === 200, `stock ${stock.status}`);
    const need = await request("POST", "/needs", { shelterId: "shelter-b", itemName: "medicines", required: 4, urgent: false });
    assert(need.status === 201, `need ${need.status} ${need.text}`);
    const suggestion = await suggestionFor("need-shelter-b-medicines");
    assert(suggestion && suggestion.pointId === "karol-bagh" && suggestion.qty === 4 && suggestion.itemType === "medicines", JSON.stringify(suggestion));
    return { point: suggestion.pointName, qty: suggestion.qty, itemName: suggestion.itemName };
  });

  // Phase 5: cancellation
  await check("module", "Cancellation, expiry, returns, and aging", "P5-01", "Cancelling a reserved claim releases stock", "Cancelling the medicines claim returns 4 medicines to Karol Bagh and marks the claim Cancelled", async () => {
    const suggestion = await suggestionFor("need-shelter-b-medicines");
    const created = await claimSuggestion(suggestion, "Volunteer 6", "integration-medicines");
    assert(created.status === 201, `claim ${created.status} ${created.text}`);
    assert(pointItem(await board(), "karol-bagh", "medicines").available === 3, "reservation missing");
    const cancelled = await request("POST", `/claims/${created.body.claim.claimId}/cancel`, { actorRole: "volunteer" });
    assert(cancelled.status === 200 && cancelled.body.claim.checkpoint === "Cancelled", `cancel ${cancelled.status} ${cancelled.text}`);
    const available = pointItem(await board(), "karol-bagh", "medicines").available;
    assert(available === 7, `available ${available}`);
    return { checkpoint: cancelled.body.claim.checkpointLabel, medicinesAvailable: available };
  });

  await check("module", "Cancellation, expiry, returns, and aging", "P5-02", "Lowering a reserved need releases unneeded stock", "Shelter B jacket need lowered to 5 reduces the reserved claim to deliver 5 and returns 1 jacket to stock", async () => {
    const claims = (await request("GET", "/claims")).body.claims;
    const jacket = claims.find((claim) => claim.needId === "need-shelter-b-jacket" && claim.checkpoint === "Reserved");
    assert(jacket, "reserved jacket claim missing");
    const before = pointItem(await board(), jacket.pointId, "jacket").available;
    const update = await request("PATCH", "/needs/need-shelter-b-jacket", { required: 5 });
    assert(update.status === 200, `update ${update.status} ${update.text}`);
    const stored = (await request("GET", "/claims")).body.claims.find((claim) => claim.claimId === jacket.claimId);
    assert(stored.qtyDeliver === 5, `qtyDeliver ${stored.qtyDeliver}`);
    const after = pointItem(await board(), jacket.pointId, "jacket").available;
    assert(after === before + 1, `available ${before} -> ${after}`);
    return { qtyDeliver: stored.qtyDeliver, availableBefore: before, availableAfter: after };
  });

  await check("integration", "Need change during delivery", "INT-01", "In-transit need reduction splits delivery and return, then return restores stock", "Rice claim of 10 in transit, need lowered to 6: deliver 6, return 4; delivery receives 6; return confirmation restores 4 to Lajpat Nagar", async () => {
    const suggestion = await suggestionFor("need-shelter-a-rice");
    const created = await claimSuggestion(suggestion, "Volunteer 7", "integration-rice");
    assert(created.status === 201, `claim ${created.status} ${created.text}`);
    const id = created.body.claim.claimId;
    await request("POST", `/claims/${id}/pickup`);
    await request("POST", `/claims/${id}/transit`);

    const briefBefore = await request("GET", `/claims/${id}/brief`);
    const changed = await request("PATCH", "/needs/need-shelter-a-rice", { required: 6 });
    assert(changed.status === 200, `change ${changed.status} ${changed.text}`);
    const stored = (await request("GET", "/claims")).body.claims.find((claim) => claim.claimId === id);
    assert(stored.qtyDeliver === 6 && stored.qtyReturn === 4, JSON.stringify({ deliver: stored.qtyDeliver, ret: stored.qtyReturn }));

    const briefAfter = await request("GET", `/claims/${id}/brief`);
    assert(briefAfter.status === 200 && briefAfter.body.text.includes("4"), `brief ${briefAfter.text}`);

    await request("POST", `/claims/${id}/arrive`);
    const code = await dropCode(id);
    hiddenCodes.add(code.code);
    const publicViews = JSON.stringify([
      (await request("GET", "/board")).body,
      (await request("GET", "/claims")).body,
      (await request("GET", "/alerts")).body,
      (await request("GET", "/public/needs/need-shelter-a-rice")).body,
    ]);
    assert(!publicViews.includes(`"${code.code}"`) && !publicViews.includes("codeHash"), "drop code visible publicly");

    const delivered = await request("POST", `/claims/${id}/deliver`, { code: code.code });
    assert(delivered.body.claim.checkpoint === "ReturnPending", `delivery ${delivered.status} ${delivered.text}`);
    assert(needOf(await board(), "need-shelter-a-rice").received === 6, "received is not 6");

    const below = await request("PATCH", "/needs/need-shelter-a-rice", { required: 5 });
    assert(below.status === 400, `below received ${below.status}`);

    const before = pointItem(await board(), "lajpat-nagar", "rice").available;
    const returned = await request("POST", `/claims/${id}/return`, { actorRole: "coordinator" });
    assert(returned.body.claim.checkpoint === "Returned", `return ${returned.status} ${returned.text}`);
    const data = await board();
    assert(pointItem(data, "lajpat-nagar", "rice").available === before + 4, "returned rice not restored");
    assert(pointItem(data, "lajpat-nagar", "rice").inTransit === 0, "in transit not cleared");
    const repeated = await request("POST", `/claims/${id}/return`);
    assert(repeated.status === 409, `repeat return ${repeated.status}`);

    const cancelPicked = await request("POST", `/claims/${id}/cancel`);
    assert(cancelPicked.status === 409, `cancel returned ${cancelPicked.status}`);
    return {
      instruction: stored.returnInstruction,
      briefSourceBefore: briefBefore.body.source,
      briefSourceAfter: briefAfter.body.source,
      briefAfter: briefAfter.body.text,
      received: 6,
      riceAvailableBeforeReturn: before,
      riceAvailableAfterReturn: pointItem(data, "lajpat-nagar", "rice").available,
      belowReceivedStatus: below.status,
      repeatedReturnStatus: repeated.status,
    };
  });

  await check("module", "Cancellation, expiry, returns, and aging", "P5-03", "Drop code locks after five wrong attempts and can be reissued", "Five wrong codes lock the soap claim; the shelter issues version 2 and delivery succeeds with the new code", async () => {
    const suggestion = await suggestionFor("need-shelter-b-soap bars");
    const created = await claimSuggestion(suggestion, "Volunteer 8", "integration-soap");
    assert(created.status === 201, `claim ${created.status} ${created.text}`);
    const id = created.body.claim.claimId;
    await request("POST", `/claims/${id}/pickup`);
    const cancel = await request("POST", `/claims/${id}/cancel`);
    assert(cancel.status === 409, `cancel picked up ${cancel.status}`);
    await request("POST", `/claims/${id}/transit`);
    await request("POST", `/claims/${id}/arrive`);
    const original = (await dropCode(id)).code;
    hiddenCodes.add(original);
    const wrong = original === "111111" ? "222222" : "111111";
    const statuses = [];
    for (let attempt = 1; attempt <= 5; attempt++) statuses.push((await request("POST", `/claims/${id}/deliver`, { code: wrong })).status);
    assert(statuses.slice(0, 4).every((status) => status === 400) && statuses[4] === 409, `statuses ${statuses}`);
    assert((await dropCode(id)).locked === true, "code not locked");
    const locked = await request("POST", `/claims/${id}/deliver`, { code: original });
    assert(locked.status === 409, `locked correct code ${locked.status}`);
    const reissued = await request("POST", `/claims/${id}/drop-code`);
    assert(reissued.status === 200 && reissued.body.codeVersion === 2 && reissued.body.code !== original, `reissue ${reissued.status}`);
    hiddenCodes.add(reissued.body.code);
    const old = await request("POST", `/claims/${id}/deliver`, { code: original });
    assert(old.status === 400, `old code ${old.status}`);
    const delivered = await request("POST", `/claims/${id}/deliver`, { code: reissued.body.code });
    assert(delivered.body.claim.checkpoint === "Received", `delivery ${delivered.status} ${delivered.text}`);
    return { wrongAttemptStatuses: statuses, lockedCorrectCode: locked.status, newCodeVersion: reissued.body.codeVersion, oldCodeAfterReissue: old.status, finalCheckpoint: delivered.body.claim.checkpointLabel };
  });

  await check("module", "Cancellation, expiry, returns, and aging", "P5-04", "Reserved claim past its pickup deadline expires", "Moving pickupBy into the past and running the scheduled event expires the claim and releases its stock", async () => {
    resetSeed();
    const suggestion = await suggestionFor("need-shelter-b-jacket", "karol-bagh");
    const chosen = suggestion || (await suggestionFor("need-shelter-b-jacket"));
    const created = await claimSuggestion(chosen, "Volunteer 10", "integration-expiry");
    assert(created.status === 201, `claim ${created.status} ${created.text}`);
    const id = created.body.claim.claimId;
    const past = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    aws(["dynamodb", "update-item", "--table-name", "blanket-run-claims", "--key", JSON.stringify({ claimId: { S: id } }), "--update-expression", "SET pickupBy = :p", "--expression-attribute-values", JSON.stringify({ ":p": { S: past } })]);
    const payload = writePayload({ source: "aws.events", "detail-type": "Scheduled Event" });
    const result = JSON.parse(aws(["lambda", "invoke", "--function-name", "blanket-run-api", "--payload", `fileb://${payload}`, `${process.env.TEMP}/blanket-run-maintenance.json`]) && (await import("node:fs")).readFileSync(`${process.env.TEMP}/blanket-run-maintenance.json`, "utf8"));
    const stored = (await request("GET", "/claims")).body.claims.find((claim) => claim.claimId === id);
    assert(stored.checkpoint === "Expired", `checkpoint ${stored.checkpoint}; manual maintenance ${JSON.stringify(result)}`);
    const pickup = await request("POST", `/claims/${id}/pickup`);
    assert(pickup.status === 409, `pickup expired ${pickup.status}`);
    const stock = pointItem(await board(), chosen.pointId, "jacket");
    assert(stock.reserved === 0, JSON.stringify(stock));
    return {
      manualMaintenance: result,
      expiredBy: result.expired >= 1 ? "manual scheduled-event invocation" : "EventBridge invocation that ran before the manual invocation",
      checkpoint: stored.checkpointLabel,
      pickupAfterExpiry: pickup.status,
    };
  });

  await check("module", "Cancellation, expiry, returns, and aging", "P5-05", "Long-uncovered need turns red and creates one red alert", "Shelter B jacket need uncovered for 7 hours becomes red, is listed first, and gets one red alert", async () => {
    resetSeed();
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    aws(["dynamodb", "update-item", "--table-name", "blanket-run-needs", "--key", JSON.stringify({ needId: { S: "need-shelter-b-jacket" } }), "--update-expression", "SET uncoveredSince = :u", "--expression-attribute-values", JSON.stringify({ ":u": { S: old } })]);
    const payload = writePayload({ source: "aws.events", "detail-type": "Scheduled Event" });
    const fs = await import("node:fs");
    const invoke = () => {
      aws(["lambda", "invoke", "--function-name", "blanket-run-api", "--payload", `fileb://${payload}`, `${process.env.TEMP}/blanket-run-maintenance.json`]);
      return JSON.parse(fs.readFileSync(`${process.env.TEMP}/blanket-run-maintenance.json`, "utf8"));
    };
    const first = invoke();
    const second = invoke();
    assert(first.aged <= 1 && second.aged === 0, `aged ${first.aged}, ${second.aged}`);
    const activity = (await request("GET", "/activity")).body.activity.filter((entry) => entry.action === "need_aged_red" && entry.entityId === "need-shelter-b-jacket");
    assert(activity.length === 1, `aging activity rows ${activity.length}`);
    const redAlerts = JSON.parse(aws(["dynamodb", "scan", "--table-name", "blanket-run-alerts"])).Items.filter((item) => item.alertId?.S === "red#need-shelter-b-jacket");
    assert(redAlerts.length === 1, `red alert records ${redAlerts.length}`);
    const data = await board();
    const need = needOf(data, "need-shelter-b-jacket");
    assert(need.color === "red", `color ${need.color}`);
    assert(data.needs[0].needId === "need-shelter-b-jacket", `first need ${data.needs[0].needId}`);
    const alerts = (await request("GET", "/alerts")).body.alerts;
    const red = alerts.find((alert) => alert.needId === "need-shelter-b-jacket");
    assert(red && red.reason === "red", JSON.stringify(red));
    return { firstRun: first, secondRun: second, agingActivityRows: activity.length, redAlertRecords: redAlerts.length, color: need.color, firstNeed: data.needs[0].needId, alertReason: red.reason };
  });

  resetSeed();

  // Phase 6: alerts, public pages, briefs, Groq
  await check("module", "Shareable alerts", "P6-S1", "Alerts exist for every seed need with share links", "Four alerts, red first, each with a public URL and text", async () => {
    const response = await request("GET", "/alerts");
    assert(response.status === 200, `status ${response.status}`);
    const alerts = response.body.alerts;
    assert(alerts.length === 4, `alerts ${alerts.length}`);
    assert(alerts[0].color === "red", `first color ${alerts[0].color}`);
    for (const alert of alerts) {
      assert(alert.publicUrl.includes("/needs/"), `link ${alert.publicUrl}`);
      assert(alert.text.includes(alert.publicUrl), "text lacks link");
    }
    assert(!response.text.includes("codeHash"), "code hash present");
    return alerts.map((alert) => ({ needId: alert.needId, color: alert.color, source: alert.source, publicUrl: alert.publicUrl }));
  });

  await check("module", "Shareable alerts", "P6-S2", "Public need page data works for an id containing a space", "GET /public/needs/need-shelter-b-soap%20bars returns outstanding 6 and its public path", async () => {
    const response = await request("GET", "/public/needs/need-shelter-b-soap%20bars");
    assert(response.status === 200, `status ${response.status}`);
    assert(response.body.need.outstanding === 6, `outstanding ${response.body.need.outstanding}`);
    assert(response.body.alert.publicPath === "/needs/need-shelter-b-soap%20bars", response.body.alert.publicPath);
    assert(response.body.otherNeeds[0].color === "red", "other needs not red first");
    return { outstanding: response.body.need.outstanding, publicPath: response.body.alert.publicPath, source: response.body.alert.source, nearestPoint: response.body.alert.nearestPoint };
  });

  await check("module", "Shareable alerts", "P6-S3", "Unknown public need returns 404", "GET /public/needs/missing returns HTTP 404", async () => {
    const response = await request("GET", "/public/needs/missing");
    assert(response.status === 404, `status ${response.status}`);
    return { status: response.status };
  });

  await check("module", "Groq copy", "P6-G1", "Alert text is written by Groq", "Every alert reports source groq", async () => {
    const alerts = (await request("GET", "/alerts")).body.alerts;
    const sources = alerts.map((alert) => alert.source);
    assert(sources.every((source) => source === "groq"), `sources ${sources}`);
    return alerts.map((alert) => ({ needId: alert.needId, source: alert.source, text: alert.text }));
  });

  await check("module", "Groq copy", "P6-G2", "Suggestion run brief is written by Groq", "Suggestion brief returns source groq and mentions the quantity", async () => {
    const suggestion = await suggestionFor("need-shelter-a-blanket");
    const response = await request("GET", `/suggestions/${encodeURIComponent(suggestion.suggestionId)}/brief`);
    assert(response.status === 200, `status ${response.status}`);
    assert(response.body.source === "groq", `source ${response.body.source}: ${response.body.text}`);
    assert(response.body.text.includes(String(suggestion.qty)), response.body.text);
    assert(response.ms < 3000, `took ${response.ms} ms`);
    return { source: response.body.source, text: response.body.text, durationMs: response.ms };
  });

  await check("module", "Groq copy", "P6-G3", "Unknown brief targets return 404", "Unknown suggestion and claim briefs return HTTP 404", async () => {
    const suggestion = await request("GET", "/suggestions/missing/brief");
    const claim = await request("GET", "/claims/missing/brief");
    assert(suggestion.status === 404 && claim.status === 404, `statuses ${suggestion.status}, ${claim.status}`);
    return { suggestion: suggestion.status, claim: claim.status };
  });

  await check("module", "Groq copy", "P6-G4", "Reading generated text leaves stock and claims unchanged", "Alerts, public pages, appeals, and briefs do not change inventory or claims", async () => {
    const before = await board();
    await request("GET", "/alerts");
    await request("GET", "/public/needs/need-shelter-a-blanket");
    await request("GET", "/public/appeals/need-shelter-a-blanket");
    const suggestion = before.suggestions[0];
    await request("GET", `/suggestions/${encodeURIComponent(suggestion.suggestionId)}/brief`);
    const after = await board();
    assert(JSON.stringify(before.points) === JSON.stringify(after.points), "stock changed");
    assert(before.claims.length === after.claims.length, "claims changed");
    return { stockUnchanged: true, claims: after.claims.length };
  });

  // Integration: hosted app and infrastructure
  await check("integration", "Hosted web app", "INT-02", "Amplify serves the app and nested public routes", "/, /needs/..., and /appeals/... return HTTP 200 HTML; /api/health returns phase 6", async () => {
    const results = {};
    for (const path of ["/", "/needs/need-shelter-a-blanket", "/needs/need-shelter-b-soap%20bars", "/appeals/need-shelter-a-blanket"]) {
      const response = await request("GET", path, undefined, SITE);
      assert(response.status === 200 && response.text.includes('id="root"'), `${path} status ${response.status}`);
      results[path] = response.status;
    }
    const health = await request("GET", "/api/health", undefined, SITE);
    assert(health.status === 200 && health.body.phase === 6, `/api/health ${health.status}`);
    results["/api/health"] = health.body;
    const proxied = await request("GET", "/api/board", undefined, SITE);
    const direct = await board();
    assert(JSON.stringify(proxied.body.points) === JSON.stringify(direct.points), "hosted board differs from API");
    results.hostedBoardMatchesApi = true;
    return results;
  });

  await check("integration", "Hosted web app", "INT-03", "Hosted bundle contains the map, sharing, appeal, home sections, and volunteer wording", "JavaScript bundle includes Leaflet, OpenStreetMap attribution, Share alert, Copy link, the home introduction, polaroid photos, the drop-code dialog, the share panel, volunteer wording, and shelter activity", async () => {
    const html = (await request("GET", "/", undefined, SITE)).text;
    const asset = html.match(/assets\/index-[^"]+\.js/)?.[0];
    assert(asset, "bundle not found");
    const js = (await request("GET", `/${asset}`, undefined, SITE)).text;
    const expected = ["leaflet", "OpenStreetMap", "contributors", "Share alert", "Copy link", "Welcome to Donazon", "/polaroids/delivery-doorway.jpg", "Confirm delivery", "Message copied", "Kindness, delivered.", "Create a ", "Account verification code", "coordinator@donazon.demo", "Donazon connects people who give", "Volunteer for this run", "Volunteer for a run", "Cancel my run", "Shelter activity"];
    assert(!js.includes("A donation counts when it arrives.") && !js.includes("दान तभी पूरा"), "rejected slogan is still in the bundle");
    const removed = ["Claim this run", "Claim as volunteer", "Cancel claim", "Text source:", "Red needs are matched first. Suggestions do not reserve stock.", "aria-label\":\"Claimed runs\"", "Each claimed run shows its current checkpoint", "legend-line claim"];
    const remaining = removed.filter((text) => js.includes(text));
    assert(remaining.length === 0, `removed text still present: ${remaining.join(", ")}`);
    const missing = expected.filter((text) => !js.includes(text));
    assert(missing.length === 0, `missing ${missing.join(", ")}`);
    return { asset, found: expected };
  });

  await check("integration", "Map", "INT-04", "OpenStreetMap tiles are reachable and map data has coordinates", "A tile request returns an image, and all points and needs have latitude and longitude", async () => {
    const tile = await fetch("https://tile.openstreetmap.org/12/2926/1710.png", { headers: { "User-Agent": "blanket-run-integration-test" } });
    assert(tile.status === 200 && (tile.headers.get("content-type") || "").includes("image"), `tile ${tile.status}`);
    const data = await board();
    for (const item of [...data.points, ...data.needs]) {
      assert(Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng)), `${item.name} lacks coordinates`);
    }
    return { tileStatus: tile.status, tileType: tile.headers.get("content-type"), locations: data.points.length + data.needs.length };
  });

  await check("integration", "AWS infrastructure", "INT-05", "DynamoDB tables, EventBridge schedule, and Lambda are active", "Seven tables are ACTIVE, the schedule runs every minute, and Lambda uses nodejs20.x with the Groq key configured", async () => {
    const tables = [
      "blanket-run-points",
      "blanket-run-needs",
      "blanket-run-activity",
      "blanket-run-distances",
      "blanket-run-claims",
      "blanket-run-alerts",
      "blanket-run-appeals",
    ];
    const statuses = {};
    for (const table of tables) {
      statuses[table] = JSON.parse(aws(["dynamodb", "describe-table", "--table-name", table])).Table.TableStatus;
      assert(statuses[table] === "ACTIVE", `${table} ${statuses[table]}`);
    }
    const rule = JSON.parse(aws(["events", "describe-rule", "--name", "blanket-run-expiry-and-aging"]));
    assert(rule.State === "ENABLED" && rule.ScheduleExpression === "rate(1 minute)", JSON.stringify(rule));
    const lambda = JSON.parse(aws(["lambda", "get-function-configuration", "--function-name", "blanket-run-api"]));
    assert(lambda.Runtime === "nodejs20.x" && lambda.State === "Active", `lambda ${lambda.Runtime} ${lambda.State}`);
    const variables = Object.keys(lambda.Environment?.Variables || {});
    assert(variables.includes("GROQ_API_KEY"), "GROQ_API_KEY missing");
    return { tables: statuses, schedule: { state: rule.State, expression: rule.ScheduleExpression }, lambda: { runtime: lambda.Runtime, state: lambda.State, groqKeyConfigured: true, groqModel: lambda.Environment.Variables.GROQ_MODEL } };
  });

  await check("integration", "End-to-end delivery", "INT-06", "Donation to shelter receipt across board, matching, claim, checkpoints, activity, and alerts", "New stock and need produce a suggestion; claim, pickup, trip, arrival, and drop code mark it received; activity records each step; need turns green", async () => {
    const stock = await request("POST", "/points/karol-bagh/stock", { itemName: "Water bottles", qty: 9 });
    assert(stock.status === 200, `stock ${stock.status}`);
    const need = await request("POST", "/needs", { shelterId: "shelter-a", itemName: "water bottles", required: 6, urgent: true });
    assert(need.status === 201, `need ${need.status} ${need.text}`);
    const needId = need.body.needId || need.body.need?.needId;
    const alerts = (await request("GET", "/alerts")).body.alerts;
    assert(alerts.some((alert) => alert.needId === needId), "alert for new need missing");
    const suggestion = await suggestionFor(needId);
    assert(suggestion && suggestion.qty === 6 && suggestion.pointId === "karol-bagh", JSON.stringify(suggestion));
    const created = await claimSuggestion(suggestion, "Volunteer 11", "integration-water");
    assert(created.status === 201, `claim ${created.status}`);
    const id = created.body.claim.claimId;
    const claimBrief = await request("GET", `/claims/${id}/brief`);
    assert(claimBrief.status === 200 && claimBrief.body.text.length > 0, "claim brief missing");
    for (const action of ["pickup", "transit", "arrive"]) {
      const step = await request("POST", `/claims/${id}/${action}`);
      assert(step.status === 200, `${action} ${step.status} ${step.text}`);
    }
    const code = await dropCode(id);
    hiddenCodes.add(code.code);
    const delivered = await request("POST", `/claims/${id}/deliver`, { code: code.code });
    assert(delivered.body.claim.checkpoint === "Received", `deliver ${delivered.status}`);
    const data = await board();
    const stored = needOf(data, needId);
    assert(stored.received === 6 && stored.color === "green", JSON.stringify(stored));
    assert(pointItem(data, "karol-bagh", "water bottles").available === 3, "remaining stock wrong");
    const actions = (await request("GET", "/activity")).body.activity.filter((entry) => entry.entityId === id || entry.entityId === needId || entry.detail.includes("Water bottles") || entry.detail.includes("water bottles")).map((entry) => entry.action);
    for (const action of ["stock_added", "need_posted", "claim_reserved", "claim_picked_up", "claim_in_transit", "claim_arrived", "claim_received"]) {
      assert(actions.includes(action), `activity missing ${action}: ${actions}`);
    }
    return { suggestion: `${suggestion.qty} from ${suggestion.pointName}`, claimBriefSource: claimBrief.body.source, finalCheckpoint: delivered.body.claim.checkpointLabel, received: stored.received, color: stored.color, remainingAvailable: 3, activityActions: [...new Set(actions)] };
  });

  await check("module", "Role accounts", "AUTH-01", "Demo accounts sign in with their own roles", "Coordinator, shelter, and volunteer demo accounts sign in and /auth/me reports the matching role", async () => {
    const roles = {};
    for (const role of ["coordinator", "shelter", "volunteer"]) {
      await signInDemo(role);
      const response = await request("GET", "/auth/me", undefined, API, role);
      assert(response.status === 200 && response.body.account.role === role, `${role}: ${response.status} ${response.text}`);
      assert(response.body.account.email === `${role}@donazon.demo`, `${role} email ${response.body.account.email}`);
      roles[role] = response.body.account;
    }
    return roles;
  });

  await check("module", "Role accounts", "AUTH-02", "Protected actions reject requests without sign-in", "Stock, needs, prices, appeals, claims, checkpoints, and drop codes return HTTP 401 without a token", async () => {
    const requests = [
      ["POST", "/points/karol-bagh/stock", { itemName: "blanket", qty: 1 }],
      ["PUT", "/prices/blanket", { unitPrice: 450 }],
      ["POST", "/needs", { shelterId: "shelter-b", itemName: "medicines", required: 2 }],
      ["PATCH", "/needs/need-shelter-a-blanket", { urgent: true }],
      ["POST", "/appeals/need-shelter-a-blanket", {}],
      ["GET", "/shelter/drop-codes", undefined],
      ["POST", "/claims", {}],
      ["POST", "/claims/missing/pickup", {}],
      ["POST", "/claims/missing/deliver", { code: "123456" }],
      ["POST", "/claims/missing/drop-code", {}],
      ["POST", "/claims/missing/return", {}],
    ];
    const statuses = {};
    for (const [method, path, body] of requests) {
      const response = await request(method, path, body, API, null);
      statuses[`${method} ${path}`] = response.status;
      assert(response.status === 401, `${method} ${path} returned ${response.status}`);
    }
    const invalid = await fetch(`${API}/shelter/drop-codes`, { headers: { Authorization: "Bearer not-a-token" } });
    assert(invalid.status === 401, `invalid token returned ${invalid.status}`);
    return statuses;
  });

  await check("module", "Role accounts", "AUTH-03", "Signed-in accounts cannot use another role's actions", "Wrong-role requests return HTTP 403 and leave stock unchanged", async () => {
    const before = JSON.stringify((await board()).points);
    const cases = [
      ["POST", "/points/karol-bagh/stock", { itemName: "blanket", qty: 1 }, "volunteer"],
      ["POST", "/points/karol-bagh/stock", { itemName: "blanket", qty: 1 }, "volunteer"],
      ["PUT", "/prices/blanket", { unitPrice: 450 }, "volunteer"],
      ["POST", "/needs", { shelterId: "shelter-b", itemName: "medicines", required: 2 }, "volunteer"],
      ["PATCH", "/needs/need-shelter-a-blanket", { urgent: true }, "volunteer"],
      ["GET", "/shelter/drop-codes", undefined, "volunteer"],
      ["GET", "/activity", undefined, "volunteer"],
      ["POST", "/claims/missing/drop-code", {}, "volunteer"],
      ["POST", "/claims/missing/return", {}, "volunteer"],
      ["POST", "/claims", {}, "coordinator"],
      ["POST", "/claims/missing/transit", {}, "coordinator"],
      ["POST", "/claims/missing/deliver", { code: "123456" }, "shelter"],
    ];
    const statuses = {};
    for (const [method, path, body, role] of cases) {
      const response = await request(method, path, body, API, role);
      statuses[`${method} ${path} as ${role}`] = response.status;
      assert(response.status === 403, `${method} ${path} as ${role} returned ${response.status}`);
    }
    assert(JSON.stringify((await board()).points) === before, "stock changed after refused requests");
    return statuses;
  });

  await check("module", "Role accounts", "AUTH-04", "Public pages and the shared board stay open without sign-in", "Board, alerts, suggestions, claims, prices, and public need and appeal pages return HTTP 200 without a token", async () => {
    const statuses = {};
    for (const path of ["/health", "/board", "/alerts", "/suggestions", "/claims", "/prices", "/public/needs/need-shelter-a-blanket", "/public/appeals/need-shelter-a-blanket"]) {
      const response = await request("GET", path, undefined, API, null);
      statuses[path] = response.status;
      assert(response.status === 200, `${path} returned ${response.status}`);
    }
    return statuses;
  });

  await check("module", "Role accounts", "AUTH-06", "Activity is available to signed-in coordinator and shelter accounts", "GET /activity returns 401 without sign-in, 403 for a volunteer account, and 200 for coordinator and shelter accounts", async () => {
    const statuses = {
      anonymous: (await request("GET", "/activity", undefined, API, null)).status,
      coordinator: (await request("GET", "/activity", undefined, API, "coordinator")).status,
      volunteer: (await request("GET", "/activity", undefined, API, "volunteer")).status,
      shelter: (await request("GET", "/activity", undefined, API, "shelter")).status,
    };
    assert(statuses.anonymous === 401, `anonymous returned ${statuses.anonymous}`);
    assert(statuses.coordinator === 200, `coordinator returned ${statuses.coordinator}`);
    assert(statuses.volunteer === 403, `volunteer returned ${statuses.volunteer}`);
    assert(statuses.shelter === 200, `shelter returned ${statuses.shelter}`);
    return statuses;
  });

  await check("module", "Role accounts", "AUTH-05", "Cognito user pool sends verification codes by email and keeps roles fixed", "Pool uses email sign-in and Cognito email delivery, and custom:role cannot be changed after signup", async () => {
    const pool = JSON.parse(aws(["cognito-idp", "describe-user-pool", "--user-pool-id", "us-east-1_xwzni9nUp"])).UserPool;
    const role = pool.SchemaAttributes.find((item) => item.Name === "custom:role");
    assert(pool.UsernameAttributes?.includes("email"), "email sign-in missing");
    assert(pool.AutoVerifiedAttributes?.includes("email"), "email verification missing");
    assert(pool.EmailConfiguration?.EmailSendingAccount === "COGNITO_DEFAULT", JSON.stringify(pool.EmailConfiguration));
    assert(pool.VerificationMessageTemplate?.DefaultEmailOption === "CONFIRM_WITH_CODE", "verification code email missing");
    assert(role && role.Mutable === false, "custom:role is mutable");
    const users = JSON.parse(aws(["cognito-idp", "list-users", "--user-pool-id", "us-east-1_xwzni9nUp"])).Users;
    const demo = ["coordinator", "shelter", "volunteer"].map((wanted) => {
      const user = users.find((item) => item.Attributes.some((attribute) => attribute.Name === "email" && attribute.Value === `${wanted}@donazon.demo`));
      const userRole = user?.Attributes.find((attribute) => attribute.Name === "custom:role")?.Value;
      assert(user && user.UserStatus === "CONFIRMED" && userRole === wanted, `${wanted} demo account missing or unconfirmed`);
      return { email: `${wanted}@donazon.demo`, status: user.UserStatus, role: userRole };
    });
    const preflight = await fetch(`${API}/shelter/drop-codes`, {
      method: "OPTIONS",
      headers: { Origin: SITE, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization,content-type" },
    });
    const allowed = preflight.headers.get("access-control-allow-headers") || "";
    assert(allowed.toLowerCase().includes("authorization"), `CORS headers ${allowed}`);
    return { pool: pool.Name, emailDelivery: pool.EmailConfiguration.EmailSendingAccount, roleMutable: role.Mutable, demo, corsAllowHeaders: allowed };
  });

  const seedOutput = resetSeed();
  await check("integration", "Seed reset", "INT-07", "Seed data is restored after testing", "Seed quantities restored, no claims, default prices", async () => {
    const data = await board();
    assert(pointItem(data, "lajpat-nagar", "blanket").available === 20, "Lajpat Nagar blankets");
    assert(pointItem(data, "karol-bagh", "blanket").available === 8, "Karol Bagh blankets");
    assert(!pointItem(data, "karol-bagh", "water bottles").available, "test item remains");
    assert(data.needs.length === 4, `needs ${data.needs.length}`);
    assert(data.claims.length === 0, `claims ${data.claims.length}`);
    const prices = (await request("GET", "/prices")).body.prices;
    assert(prices.find((price) => price.itemType === "blanket").unitPrice === 400, "blanket price");
    return { seed: seedOutput, needs: data.needs.length, claims: data.claims.length, blanketPrice: 400 };
  });
}

function writePayload(value) {
  const path = `${process.env.TEMP}/blanket-run-event.json`;
  writeFileSync(path, JSON.stringify(value));
  return path;
}

try {
  await run();
} catch (error) {
  checks.push({ kind: "integration", module: "Test runner", id: "RUN", name: "Integration run completed", expected: "No unexpected error", actual: String(error?.stack || error), status: "failed" });
  try {
    resetSeed();
  } catch {}
}

const serialized = JSON.stringify(checks);
for (const code of hiddenCodes) {
  if (serialized.includes(code)) {
    checks.push({ kind: "integration", module: "Drop-code privacy", id: "PRIV", name: "Report excludes drop codes", expected: "No drop code in report", actual: "A drop code appeared", status: "failed" });
  }
}

writeFileSync(new URL("./.integration-results.json", import.meta.url), JSON.stringify({ api: API, site: SITE, finishedAt: new Date().toISOString(), checks }, null, 2));
const passed = checks.filter((item) => item.status === "passed").length;
console.log(`integration checks: ${passed}/${checks.length} passed`);
for (const item of checks) console.log(`${item.status === "passed" ? "PASS" : "FAIL"} ${item.id} ${item.name}${item.status === "failed" ? ` -> ${item.actual}` : ""}`);
process.exit(checks.every((item) => item.status === "passed") ? 0 : 1);
