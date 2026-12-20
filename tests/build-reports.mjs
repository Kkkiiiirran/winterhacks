import { readFileSync, writeFileSync } from "node:fs";

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const core = read("./.core-vitest.json");
const api = read("./.api-vitest.json");
const runs = [
  { run: 1, ...read("./.integration-results-run1.json") },
  { run: 2, ...read("./.integration-results-run2.json") },
  { run: 3, ...read("./.integration-results.json") },
];

const fileModules = {
  "packages/core/src/index.test.ts": { module: "Shared board: quantities, stock, and need ordering", phase: 1, layer: "core unit" },
  "packages/core/src/matching.test.ts": { module: "Nearby matching", phase: 2, layer: "core unit" },
  "apps/api/src/distances.test.ts": { module: "Road distances and distance cache", phase: 2, layer: "API unit" },
  "packages/core/src/claims.test.ts": { module: "Claim validation", phase: 3, layer: "core unit" },
  "packages/core/src/checkpoints.test.ts": { module: "General items, checkpoints, and drop codes", phase: 4, layer: "core unit" },
  "packages/core/src/reconcile.test.ts": { module: "Need changes, cancellation, expiry, returns, and need colors", phase: 5, layer: "core unit" },
  "packages/core/src/appeals.test.ts": { module: "Rupee appeals", phase: 6, layer: "core unit" },
  "packages/core/src/copy.test.ts": { module: "Alert and run-brief templates and validation", phase: 6, layer: "core unit" },
  "apps/api/src/groq.test.ts": { module: "Groq copy and template fallback", phase: 6, layer: "API unit" },
};

const apiSuiteModules = {
  "atomic claims": { module: "Atomic claims API", phase: 3 },
  "phase 4 general items and checkpoints": { module: "General items, checkpoint chain, drop codes, and need changes API", phase: 4 },
  "phase 6 alerts, appeals, and briefs": { module: "Alerts, public pages, appeals, and briefs API", phase: 6 },
};

function relative(name) {
  return name.replaceAll("\\", "/").split("/amazonhack/").at(-1);
}

const automated = new Map();
function addAutomated(info, file, test) {
  const key = info.module;
  if (!automated.has(key)) {
    automated.set(key, { module: key, phase: info.phase, layer: info.layer, sourceFiles: new Set(), tests: [] });
  }
  const entry = automated.get(key);
  entry.sourceFiles.add(file);
  entry.tests.push({
    suite: test.ancestorTitles.join(" > "),
    name: test.title,
    status: test.status,
    durationMs: Math.round((test.duration ?? 0) * 100) / 100,
    ...(test.failureMessages?.length ? { failures: test.failureMessages } : {}),
  });
}

for (const report of [core, api]) {
  for (const suite of report.testResults) {
    const file = relative(suite.name);
    for (const test of suite.assertionResults) {
      if (file === "apps/api/src/claims.test.ts") {
        const info = apiSuiteModules[test.ancestorTitles[0]] ?? { module: "API routes", phase: null };
        addAutomated({ ...info, layer: "API tests with mocked DynamoDB" }, file, test);
      } else {
        addAutomated(fileModules[file] ?? { module: file, phase: null, layer: "unit" }, file, test);
      }
    }
  }
}

const latest = runs.at(-1);
const liveByModule = new Map();
for (const check of latest.checks.filter((item) => item.kind === "module")) {
  if (!liveByModule.has(check.module)) liveByModule.set(check.module, []);
  const history = runs.map((run) => {
    const previous = run.checks.find((item) => item.id === check.id);
    return previous ? { run: run.run, status: previous.status, ...(previous.status === "failed" ? { actual: previous.actual } : {}) } : null;
  }).filter(Boolean);
  liveByModule.get(check.module).push({
    id: check.id,
    name: check.name,
    expected: check.expected,
    actual: check.actual,
    status: check.status,
    durationMs: check.durationMs,
    history,
  });
}

const uiChecks = [
  {
    id: "UI-01",
    module: "Shared board",
    name: "Hosted board shows seed stock, needs, colors, suggestions, and activity",
    expected: "Collection points show seed quantities; Shelter A blanket need is red and urgent; five suggested runs show road distances",
    actual: "Karol Bagh showed 8 blankets, 10 jackets, 5 kg of rice, and 12 soap bars. Lajpat Nagar showed 20 blankets, 6 jackets, 15 kg of rice, and 10 soap bars. Shelter A blanket need showed Red and Urgent first. Five suggestions showed road distances of 4.3, 4.3, 5.4, 11.1, and 5.4 km.",
    status: "passed",
  },
  {
    id: "UI-02",
    module: "Map",
    name: "Leaflet map loads OpenStreetMap tiles and draws points, shelters, and suggested runs",
    expected: "Tiles load from OpenStreetMap, collection points and shelters have markers, shelter markers use need colors, and suggestions are dashed lines",
    actual: "6 of 6 tiles loaded from a.tile.openstreetmap.org, b.tile.openstreetmap.org, and c.tile.openstreetmap.org. The map had 2 collection-point markers, a red Shelter A marker, an amber Shelter B marker, and 5 dashed suggestion lines. Attribution links for Leaflet and OpenStreetMap were present.",
    status: "passed",
  },
  {
    id: "UI-03",
    module: "Map",
    name: "Layout fits a narrow viewport",
    expected: "No horizontal overflow at 500 pixels wide",
    actual: "At a 500-pixel viewport, the page had no horizontal overflow.",
    status: "passed",
  },
  {
    id: "UI-04",
    module: "Shareable alerts",
    name: "Copy link provides the public need link",
    expected: "Copy link copies the link or shows it in a selected field",
    actual: "Copy link showed “Copy this link:” and a focused read-only field containing https://main.d2djn7fofpnemq.amplifyapp.com/needs/need-shelter-a-blanket.",
    status: "passed",
  },
  {
    id: "UI-05",
    module: "Shareable alerts",
    name: "Public need page opens for an id containing a space",
    expected: "/needs/need-shelter-b-soap%20bars shows the need, nearest collection point, sharing controls, and other needs with red first",
    actual: "The page showed “Shelter B : 6 soap bars”, “Nearest collection point with soap bars: Lajpat Nagar, 5.4 km away, 10 available.”, Share alert, Copy link, and other needs beginning with the red Shelter A blanket need. Text source was template.",
    status: "passed",
  },
  {
    id: "UI-06",
    module: "Rupee appeals",
    name: "Public appeal page opens and states that it does not take payments",
    expected: "/appeals/need-shelter-a-blanket loads the appeal and says no payments are taken",
    actual: "The page showed “Shelter A : blanket appeal”, “The gap is covered.”, Share appeal, Copy link, and “This page does not take payments.” The seed blanket need is covered by donated stock.",
    status: "passed",
  },
  {
    id: "UI-07",
    module: "Rupee appeals",
    name: "Shelter desk shows an appeal action only when a gap exists",
    expected: "Covered seed needs show no “Raise funds for this gap” button",
    actual: "Shelter A needs were covered by matching stock, and the shelter desk showed no appeal button. The appeal calculation for an uncovered gap passed in API check P6-A1.",
    status: "passed",
  },
  {
    id: "UI-08",
    module: "Coordinator desk",
    name: "Coordinator desk shows stock entry, pickup, returns, and unit prices",
    expected: "Add stock form, reserved claims, returns, and default unit prices are visible",
    actual: "The desk showed the collection point and item fields with Add stock, reserved claims, returns, and unit prices: blanket ₹400, jacket ₹700, medicines ₹50, rice ₹60, soap bars ₹30.",
    status: "passed",
  },
  {
    id: "UI-09",
    module: "Shelter desk",
    name: "Shelter desk shows need entry, quantity updates, urgent controls, and drop codes",
    expected: "Post need form, quantity and urgent controls, drop-code section, and incoming claims are visible",
    actual: "The desk showed Post need, Update quantity, Clear urgent, Mark urgent, Share alert, Copy link, Open page, Drop codes, and Incoming claims.",
    status: "passed",
  },
  {
    id: "UI-10",
    module: "Volunteer view",
    name: "Volunteer view shows suggested runs with claim buttons and My Run",
    expected: "Volunteer name field, five Claim this run buttons, and My Run are visible",
    actual: "The view showed volunteer name “Volunteer 1”, five “Claim this run” buttons, and “You have no claimed runs yet.”",
    status: "passed",
  },
  {
    id: "UI-11",
    module: "Groq copy",
    name: "Run briefs show their text source",
    expected: "Each run brief is labelled Groq or template",
    actual: "During the browser check, after the Groq daily request limit was reached, all five suggestion briefs were labelled “Run brief · template” and showed template text.",
    status: "passed",
    note: "The label correctly reported the fallback. Groq-written text was unavailable at that time because of the daily limit.",
  },
];

const uiByModule = new Map();
for (const check of uiChecks) {
  if (!uiByModule.has(check.module)) uiByModule.set(check.module, []);
  const { module, ...rest } = check;
  uiByModule.get(module).push(rest);
}

const moduleNames = [...new Set([...automated.keys(), ...liveByModule.keys(), ...uiByModule.keys()])];
const phaseOf = (name) => {
  if (automated.has(name)) return automated.get(name).phase ?? 99;
  const live = liveByModule.get(name)?.[0]?.id ?? "";
  const match = live.match(/^P(\d)/);
  if (match) return Number(match[1]);
  return { Map: 6, "Coordinator desk": 1, "Shelter desk": 1, "Volunteer view": 3 }[name] ?? 99;
};

const modules = moduleNames
  .map((name) => {
    const unit = automated.get(name);
    const tests = [
      ...(unit?.tests ?? []).map((test) => ({ type: unit.layer, ...test })),
      ...(liveByModule.get(name) ?? []).map((test) => ({ type: "deployed API", ...test })),
      ...(uiByModule.get(name) ?? []).map((test) => ({ type: "hosted browser", ...test })),
    ];
    return {
      module: name,
      phase: phaseOf(name),
      ...(unit ? { sourceFiles: [...unit.sourceFiles] } : {}),
      total: tests.length,
      passed: tests.filter((test) => test.status === "passed").length,
      failed: tests.filter((test) => test.status !== "passed").length,
      tests,
    };
  })
  .sort((a, b) => a.phase - b.phase || a.module.localeCompare(b.module));

const observations = [
  {
    area: "Groq copy",
    observation: "Groq returned HTTP 429: “Rate limit reached for model `openai/gpt-oss-20b` ... on requests per day (RPD): Limit 100, Used 100”. After that, alerts and run briefs used template text and reported source template.",
  },
  {
    area: "Groq copy",
    observation: "Before the limit was reached, generated alert text included “We need 10 bags”, while rice is measured in kilograms, and “urgently needs 8 amber jackets” for a routine amber need.",
  },
  {
    area: "Groq copy",
    observation: "In run 2, a Groq claim brief said “Deliver 6 kg of rice to Shelter A at Lajpat Nagar.” Lajpat Nagar is the collection point, so the destination wording is confusing.",
  },
  {
    area: "Run-brief template",
    observation: "The suggestion brief template says “4.3 km by road from Shelter A”, repeating the shelter name as the origin of the distance.",
  },
  {
    area: "Scheduled maintenance",
    observation: "In run 2, the manual scheduled-event invocation returned expired 0 and aged 0. The EventBridge rule runs every minute and can process expiry or aging before the manual invocation. Run 3 checked the resulting claim and need state and passed.",
  },
];

const count = (items) => ({
  total: items.length,
  passed: items.filter((item) => item.status === "passed").length,
  failed: items.filter((item) => item.status !== "passed").length,
});

const moduleTests = modules.flatMap((module) => module.tests);
writeFileSync(
  new URL("./module-tests.json", import.meta.url),
  JSON.stringify(
    {
      project: "Blanket Run",
      description: "Module-wise tests: automated unit and API tests, checks against the deployed API, and checks in the hosted browser.",
      generatedAt: new Date().toISOString(),
      environment: {
        api: latest.api,
        site: latest.site,
        unitTestCommand: "npm test",
        deployedCheckCommand: "node tests/run-integration.mjs",
      },
      summary: {
        ...count(moduleTests),
        automated: count(moduleTests.filter((test) => ["core unit", "API unit", "API tests with mocked DynamoDB"].includes(test.type))),
        deployedApi: count(moduleTests.filter((test) => test.type === "deployed API")),
        hostedBrowser: count(moduleTests.filter((test) => test.type === "hosted browser")),
      },
      modules,
      observations,
    },
    null,
    2,
  ) + "\n",
);

const integrationChecks = latest.checks
  .filter((item) => item.kind === "integration")
  .map((check) => ({
    id: check.id,
    module: check.module,
    name: check.name,
    expected: check.expected,
    actual: check.actual,
    status: check.status,
    durationMs: check.durationMs,
    history: runs.map((run) => {
      const previous = run.checks.find((item) => item.id === check.id);
      return previous ? { run: run.run, status: previous.status, ...(previous.status === "failed" ? { actual: previous.actual } : {}) } : null;
    }).filter(Boolean),
  }));

writeFileSync(
  new URL("./integration-tests.json", import.meta.url),
  JSON.stringify(
    {
      project: "Blanket Run",
      description: "Integration tests across modules on the deployed API, hosted Amplify app, and AWS resources. Each run restored the seed data at the end.",
      generatedAt: new Date().toISOString(),
      environment: { api: latest.api, site: latest.site, command: "node tests/run-integration.mjs", region: "us-east-1" },
      runs: runs.map((run) => ({
        run: run.run,
        finishedAt: run.finishedAt,
        ...count(run.checks),
        failedChecks: run.checks.filter((item) => item.status !== "passed").map((item) => ({ id: item.id, name: item.name, actual: item.actual })),
      })),
      summary: count(integrationChecks),
      integrationTests: integrationChecks,
      observations,
    },
    null,
    2,
  ) + "\n",
);

console.log(JSON.stringify({ modules: modules.map((module) => `${module.module}: ${module.passed}/${module.total}`), moduleSummary: count(moduleTests), integrationSummary: count(integrationChecks) }, null, 2));
