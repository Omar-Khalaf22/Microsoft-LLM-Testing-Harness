// Two actual isolated Chromium contexts → UI → API → disposable PostgreSQL.
// Start the backend in browser_session mode with the loopback development example.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const ui = process.env.HARNESS_UI_URL ?? "http://127.0.0.1:8031";
const api = process.env.HARNESS_API_URL ?? ui;
const browser = await chromium.launch({headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {})});
const a = await browser.newContext();
const b = await browser.newContext();
const pageA = await a.newPage();
const pageB = await b.newPage();
const errors = [];
const counts = new Map([[pageA, 0], [pageB, 0]]);
for (const page of [pageA, pageB]) {
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => {
    if (new URL(r.url()).pathname === "/auth/browser-session") counts.set(page, counts.get(page) + 1);
  });
}
async function bootstrap(context) {
  const response = await context.request.post(`${api}/auth/browser-session`, {headers: {Origin: ui}});
  assert.equal(response.status(), 200);
  return response.json();
}
async function post(context, identity, path, data, status) {
  const response = await context.request.post(`${api}${path}`, {
    headers: {Origin: ui, "X-CSRF-Token": identity.csrf_token}, data,
  });
  assert.equal(response.status(), status, `Unexpected status for ${path}`);
  return response.json();
}
async function get(context, path) {
  const response = await context.request.get(`${api}${path}`);
  assert.equal(response.status(), 200, `Unexpected status for ${path}`);
  return response.json();
}
async function completed(context, id) {
  for (let i = 0; i < 80; i++) {
    const state = await get(context, `/executions/${id}`);
    if (["completed", "failed"].includes(state.status)) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail("Demo execution did not finish");
}
try {
  await Promise.all([pageA.goto(ui), pageB.goto(ui)]);
  for (const page of [pageA, pageB]) {
    await page.getByText("Backend ready", {exact: true}).waitFor();
    await page.getByText("Private browser workspace", {exact: true}).waitFor();
    assert.equal(counts.get(page), 1, "Initial protected requests must share one bootstrap");
    assert(await page.getByLabel("Test Name", {exact: true}).isEnabled());
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ["llm-harness-theme"]);
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    assert.equal(await page.evaluate(() => document.cookie.includes("harness_session")), false);
  }
  const ia = await bootstrap(a);
  const ib = await bootstrap(b);
  assert.notEqual(ia.project_id, ib.project_id);
  assert.notEqual(ia.subject, ib.subject);
  assert.deepEqual((await get(b, "/tests")).items, []);
  const name = `Private browser ${Date.now()}`;
  const draft = await post(a, ia, "/tests", {name, objective: "Return JSON", prompt: "Return JSON with count 3",
    criteria: [{criterion_id: "valid_json", parameters: {}, weight: 100}],
    base_system_prompt: null, custom_system_prompt: null}, 201);
  const version = await post(a, ia, `/tests/${draft.test_id}/versions/1/approve`, undefined, 201);
  const test = {test_id: version.test_id, test_version: version.test_version};
  await post(a, ia, "/previews", {test, profile_id: "demo-json-v1"}, 201);
  const suite = await post(a, ia, "/suites", {name: `${name} suite`, items: [test]}, 201);
  const plan = await post(a, ia, "/executions", {suite: {suite_id: suite.suite_id, suite_revision: 1},
    profile_ids: ["demo-json-v1"], idempotency_key: `browser-${Date.now()}`}, 202);
  assert.equal((await completed(a, plan.execution_id)).status, "completed");
  const runId = plan.attempts[0].run_id;
  assert.equal((await get(a, `/runs/${runId}`)).score, 100);
  await pageA.reload();
  await pageA.getByRole("button", {name: "Expand All", exact: true}).click();
  await pageA.locator(`button[data-run-id="${runId}"]`).first().click();
  await pageA.getByLabel("Anonymous Browser Reviewer", {exact: true}).waitFor();
  await pageA.getByLabel("Rating (0–100)").fill("87");
  await pageA.getByLabel(/Rationale|Explanation/i).fill("Anonymous browser review");
  await pageA.getByRole("button", {name: /Save Review/i}).click();
  await pageA.getByText(/Review saved as revision 1/).waitFor();
  assert.equal((await get(a, `/runs/${runId}/reviews`))[0].reviewer_id, ia.subject);
  assert.deepEqual((await get(b, "/history/runs")).items, []);
  assert.deepEqual((await get(b, "/suites")).items, []);
  assert.equal((await b.request.get(`${api}/runs/${runId}`)).status(), 404);
  assert.equal((await b.request.get(`${api}/executions/${plan.execution_id}`)).status(), 404);
  const csrfRejected = await a.request.post(`${api}/tests`, {headers: {Origin: ui}, data: {}});
  assert.equal(csrfRejected.status(), 403);
  const foreignRejected = await a.request.post(`${api}/tests`, {
    headers: {Origin: "https://untrusted.test", "X-CSRF-Token": ia.csrf_token}, data: {}});
  assert.equal(foreignRejected.status(), 403);
  // Another tab bootstraps without invalidating the first tab's in-memory token.
  const tab = await a.newPage();
  await tab.goto(ui);
  await tab.getByText("Backend ready", {exact: true}).waitFor();
  await pageA.getByLabel("Rating (0–100)").fill("90");
  await pageA.getByLabel(/Rationale|Explanation/i).fill("Second tab retained access");
  await pageA.getByRole("button", {name: /Save Review/i}).click();
  await pageA.getByText(/Review saved as revision 2/).waitFor();
  const downloadPromise = pageA.waitForEvent("download");
  await pageA.getByRole("button", {name: "Export Run", exact: true}).click();
  const download = await downloadPromise;
  // The exported file carries user evidence, never session authority.
  const transfer = await download.path();
  const [received] = await Promise.all([
    pageB.waitForResponse(r => new URL(r.url()).pathname === "/evidence/import" &&
      r.request().method() === "POST"),
    pageB.locator('input[type="file"]').setInputFiles(transfer),
  ]);
  assert.equal(received.status(), 201, await received.text());
  await pageB.getByText(/Imported 1 run/).waitFor();
  const imported = (await get(b, "/history/runs")).items[0];
  assert.notEqual(imported.id, runId);
  assert.equal((await get(b, `/runs/${imported.id}`)).score, 100);
  // Clearing a cookie during an open page must stop a write and show the loss;
  // no implicit bootstrap/replay is allowed until the user reloads.
  await a.clearCookies();
  const bootstrapsBeforeLoss = counts.get(pageA);
  await pageA.getByLabel("Rating (0–100)").fill("91");
  await pageA.getByLabel(/Rationale|Explanation/i).fill("Must not be silently saved");
  await pageA.getByRole("button", {name: /Save Review/i}).click();
  await pageA.getByText(/Browser access was lost\. Pending actions were not retried/).waitFor();
  assert.equal(counts.get(pageA), bootstrapsBeforeLoss);
  await pageA.getByRole("button", {name: "Open a fresh workspace", exact: true}).click();
  await pageA.getByText("Backend ready", {exact: true}).waitFor();
  const fresh = await get(a, "/auth/me");
  assert.notEqual(fresh.project_id, ia.project_id);
  assert.deepEqual((await get(a, "/history/runs")).items, []);
  assert.equal((await a.request.get(`${api}/runs/${runId}`)).status(), 404);
  assert.deepEqual(errors, []);
  console.log("Browser sessions passed: independent contexts, single-flight UI, private saved suite/run, anonymous reviews, reload/multi-tab stability, CSRF/origins, uploaded evidence transfer, cookie loss without write replay, fresh isolated workspace.");
} finally {
  await a.close();
  await b.close();
  await browser.close();
}
