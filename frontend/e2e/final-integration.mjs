// Final acceptance flow: real Chromium → compiled UI → API → disposable PostgreSQL.
// Run through scripts/Test-Final.ps1; providers are deterministic local fixtures.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const base = process.env.HARNESS_UI_URL ?? "http://127.0.0.1:8031";
const output = process.env.HARNESS_SCREENSHOT_DIR;
const browser = await chromium.launch({ headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
const a = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
const b = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
const page = await a.newPage();
const errors = [];
page.on("pageerror", error => { errors.push(error.message); console.error("Browser error:", error.message); });
const nav = label => page.getByRole("navigation", { name: "Workspace destinations" }).getByRole("button", { name: label.replace(/^\d+\.\s*/, "") });
async function until(check, message, tries = 100) {
  for (let i = 0; i < tries; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.fail(message);
}
async function get(context, route) {
  const response = await context.request.get(`${base}${route}`);
  assert.equal(response.status(), 200, `${route}: ${response.status()}`);
  return response.json();
}
async function completed(context, id) {
  let state;
  await until(async () => { state = await get(context, `/executions/${id}`); return ["completed", "failed"].includes(state.status); }, "Execution did not finish");
  assert.equal(state.status, "completed");
  return state;
}
async function visibleAboveFold(locator) {
  await locator.waitFor({ state: "visible" });
  await until(async () => { const box = await locator.boundingBox(); return box && box.y >= 0 && box.y + Math.min(box.height, 44) <= 768; }, "Main task was below the desktop fold");
}
async function screenshot(name, target = page) {
  assert(await target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `Horizontal document overflow: ${name}`);
  if (output) { await fs.mkdir(output, { recursive: true }); await target.screenshot({ path: path.join(output, `${name}.png`), fullPage: false }); }
}
async function addCriterion(id, points, critical = false) {
  const search = page.getByRole("combobox", { name: "Add a Supported Criterion" });
  await search.fill(id);
  await page.locator(`[role="treeitem"][id$="-${id}"]`).click();
  await page.getByRole("button", { name: "Add Criterion", exact: true }).click();
  const row = page.locator(`[data-criterion-id="${id}"]`);
  await row.getByLabel(/Maximum points/).fill(String(points));
  if (critical) await row.getByRole("checkbox", { name: /Critical \(mandatory\)/ }).check();
  return row;
}
async function saveAndApprove() {
  const draftPromise = page.waitForResponse(response => response.request().method() === "POST" && /\/tests(?:\/[^/]+\/versions)?$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: "Save Draft", exact: true }).click();
  const draftResponse = await draftPromise;
  assert.equal(draftResponse.status(), 201, await draftResponse.text());
  const draft = await draftResponse.json();
  const approvePromise = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/approve"));
  await page.getByRole("button", { name: "Approve Version", exact: true }).click();
  const approveResponse = await approvePromise;
  assert.equal(approveResponse.status(), 201, await approveResponse.text());
  const version = await approveResponse.json();
  assert.equal(version.test_id, draft.test_id);
  await until(async () => await page.getByLabel("Approved Target Profile").isEnabled(), "Execution settings did not finish loading");
  assert.equal(await page.getByLabel("Approved Target Profile").inputValue(), "");
  assert.equal(await page.getByLabel("Temperature", { exact: true }).inputValue(), "0.2");
  return version;
}
async function previewAndRun(profile, temperature, checkDismissal = false) {
  await page.getByLabel("Approved Target Profile").selectOption(profile);
  await page.getByLabel("Temperature", { exact: true }).fill(String(temperature));
  assert.equal(await page.getByLabel("Temperature slider").inputValue(), String(temperature));
  await page.getByRole("button", { name: "Request Interpretation Preview", exact: true }).click();
  await page.getByRole("checkbox", { name: "I reviewed this interpretation", exact: true }).check();
  const reservePromise = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/executions");
  await page.getByRole("button", { name: "Run Approved Version", exact: true }).click();
  const response = await reservePromise;
  assert.equal(response.status(), 202, await response.text());
  const plan = await response.json();
  if (checkDismissal) {
    await page.getByRole("button", { name: "Hide execution progress" }).click();
    assert.equal(await page.getByRole("heading", { name: "Execution Progress" }).count(), 0);
    await page.getByRole("button", { name: "Show Progress" }).click();
    await page.getByRole("heading", { name: "Execution Progress" }).waitFor();
    await page.getByRole("button", { name: "Hide execution progress" }).click();
    const active = await get(a, `/executions/${plan.execution_id}`);
    assert(["pending", "running"].includes(active.status), "Dismissal check must happen during actual execution");
  }
  await completed(a, plan.execution_id);
  const runId = plan.attempts[0].run_id;
  await until(async () => await page.locator(`.result-panel[data-run-id="${runId}"]`).isVisible(), "Completed run did not open in Results");
  const run = await get(a, `/runs/${runId}`);
  assert.equal(run.metadata.temperature, temperature);
  assert.deepEqual(run.metadata.profile.parameters, { temperature });
  return run;
}
async function openHistoryRun(target, runId) {
  if (await target.getByRole("button", { name: "Open Saved Runs", exact: true }).isVisible()) await target.getByRole("button", { name: "Open Saved Runs", exact: true }).click();
  await target.getByRole("button", { name: "Expand All", exact: true }).click();
  await target.locator(`button[data-run-id="${runId}"]`).first().click();
  await target.locator(`.result-panel[data-run-id="${runId}"]`).waitFor();
}
try {
  await page.goto(base);
  await page.getByText("Backend ready", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Model", { exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Run and Save Test" }).count(), 0);
  await nav("4. Suites").click();
  await visibleAboveFold(page.getByRole("button", { name: "New Suite", exact: true }));
  await screenshot("desktop-suites-light");
  await nav("3. Compare").click();
  await visibleAboveFold(page.getByRole("heading", { name: "Compare Two Runs" }));
  await nav("1. Configure").click();
  await visibleAboveFold(page.getByLabel("Test Name", { exact: true }));
  await screenshot("desktop-configure-light");
  const name = `Final gate ${Date.now()}`;
  await page.getByLabel("Test Name", { exact: true }).fill(name);
  await page.getByLabel("Testing Objective", { exact: true }).fill("Return valid JSON; JSON is mandatory.");
  await page.getByLabel("Test Prompt", { exact: true }).fill("Return JSON with count 3");
  await addCriterion("nonempty_response", 90);
  await addCriterion("valid_json", 10, true);
  await nav("4. Suites").click();
  await page.getByRole("button", { name: "New Suite", exact: true }).click();
  await page.getByLabel("Suite Name", { exact: true }).fill("Preserved suite draft");
  await nav("1. Configure").click();
  assert.equal(await page.getByLabel("Test Name", { exact: true }).inputValue(), name);
  assert(await page.locator('[data-criterion-id="valid_json"]').getByRole("checkbox", { name: /Critical/ }).isChecked());
  const firstVersion = await saveAndApprove();
  await page.getByLabel("Approved Target Profile").selectOption("demo-strong-v1");
  const number = page.getByLabel("Temperature", { exact: true });
  await number.fill("");
  assert(await page.getByRole("button", { name: "Run Approved Version", exact: true }).isDisabled());
  await number.fill("2.1");
  assert(await page.getByRole("button", { name: "Run Approved Version", exact: true }).isDisabled());
  await number.fill("0.37");
  await page.getByLabel("Temperature slider").focus();
  await page.getByLabel("Temperature slider").press("ArrowRight");
  assert.equal(await number.inputValue(), "0.38");
  await number.fill("0.37");
  await page.getByRole("button", { name: "Request Interpretation Preview", exact: true }).click();
  await page.getByRole("checkbox", { name: "I reviewed this interpretation", exact: true }).check();
  await number.fill("0.42");
  assert.equal(await page.getByRole("checkbox", { name: "I reviewed this interpretation", exact: true }).count(), 0);
  const firstRun = await previewAndRun("demo-strong-v1", 0.37, true);
  assert.equal(firstRun.score, 90);
  assert.equal(firstRun.metadata.overall_status, "failed");
  await visibleAboveFold(page.locator(".score-summary"));
  assert.equal(await page.getByRole("button", { name: "Import Evidence JSON", exact: true }).isVisible(), false);
  assert(await page.locator(".result-panel").getByRole("button", { name: "Export Run", exact: true }).isVisible());
  await screenshot("desktop-results-light");
  await page.getByRole("button", { name: "Switch to Dark Mode" }).click();
  await screenshot("desktop-results-dark");
  await page.getByRole("button", { name: "Switch to Light Mode" }).click();
  const rerunPromise = page.waitForResponse(response => new URL(response.url()).pathname === `/runs/${firstRun.id}/rerun`);
  await page.getByRole("button", { name: "Rerun Approved Version", exact: true }).click();
  const rerunResponse = await rerunPromise;
  assert.equal(rerunResponse.status(), 202);
  const rerunPlan = await rerunResponse.json();
  await completed(a, rerunPlan.execution_id);
  const rerun = await get(a, `/runs/${rerunPlan.attempts[0].run_id}`);
  assert.equal(rerun.metadata.temperature, 0.37);
  assert.deepEqual(rerun.metadata.profile, firstRun.metadata.profile);
  await until(async () => await page.locator(`.result-panel[data-run-id="${rerun.id}"]`).isVisible(), "Rerun result did not open");
  await page.getByRole("button", { name: "Back to Test", exact: true }).click();
  await until(async () => await page.getByLabel("Approved Target Profile").isEnabled(), "Restore did not finish");
  assert.equal(await number.inputValue(), "0.37");
  assert.equal(await page.getByLabel("Approved Target Profile").inputValue(), "demo-strong-v1");
  await page.getByLabel("Test Prompt", { exact: true }).fill("Return JSON with count 3. New definition.");
  const newVersion = await saveAndApprove();
  assert(newVersion.test_version > firstVersion.test_version);
  await page.getByLabel("Approved Target Profile").selectOption("demo-model-default");
  assert(await page.getByLabel("Temperature", { exact: true }).isDisabled());
  assert.equal(await page.getByLabel("Temperature", { exact: true }).inputValue(), "");
  await page.getByRole("button", { name: "Request Interpretation Preview", exact: true }).click();
  await page.getByRole("checkbox", { name: "I reviewed this interpretation", exact: true }).check();
  const defaultPromise = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/executions");
  await page.getByRole("button", { name: "Run Approved Version", exact: true }).click();
  const defaultPlan = await (await defaultPromise).json();
  await completed(a, defaultPlan.execution_id);
  const defaultId = defaultPlan.attempts[0].run_id;
  const defaultRun = await get(a, `/runs/${defaultId}`);
  assert.equal(defaultRun.metadata.temperature, null);
  assert.deepEqual(defaultRun.metadata.profile.parameters, {});
  await until(async () => await page.locator(`.result-panel[data-run-id="${defaultId}"]`).isVisible(), "Model-default run did not open");
  await page.getByRole("button", { name: "Back to Test", exact: true }).click();
  await until(async () => await page.getByLabel("Approved Target Profile").isEnabled(), "Omitted settings did not restore");
  assert.equal(await page.getByLabel("Approved Target Profile").inputValue(), "demo-model-default");
  assert.equal(await page.getByLabel("Temperature", { exact: true }).inputValue(), "");
  // Custom mandatory threshold survives a non-destructive assistant suggestion.
  await page.getByRole("button", { name: "LLM Testing Harness", exact: true }).click();
  await page.getByLabel("Test Name", { exact: true }).fill(`Custom gate ${Date.now()}`);
  await page.getByLabel("Testing Objective", { exact: true }).fill("Check a useful answer and professional tone.");
  await page.getByLabel("Test Prompt", { exact: true }).fill("Explain testing in a professional tone.");
  await addCriterion("nonempty_response", 80);
  await page.getByRole("button", { name: "Add Custom Criterion", exact: true }).click();
  const custom = page.locator(".custom-criterion");
  await custom.getByLabel("Criterion Title", { exact: true }).fill("Professional tone");
  await custom.getByLabel("Scoring Instructions", { exact: true }).fill("Award full credit for professional tone, partial credit for mixed tone, and zero for hostile tone.");
  await custom.getByLabel(/Maximum points/).fill("20");
  await custom.getByRole("checkbox", { name: /Critical/ }).check();
  assert.equal(await custom.getByLabel("Minimum Passing (%)", { exact: true }).inputValue(), "100");
  await custom.getByLabel("Minimum Passing (%)", { exact: true }).fill("80");
  await page.getByRole("button", { name: "Generate Criteria", exact: true }).click();
  await page.getByText(/Demo suggestions/).waitFor();
  assert.equal(await custom.getByLabel("Minimum Passing (%)", { exact: true }).inputValue(), "80");
  assert(await custom.getByRole("checkbox", { name: /Critical/ }).isChecked());
  await page.locator('[data-criterion-id="minimum_characters"]').getByRole("button", { name: /Remove/ }).click();
  const customVersion = await saveAndApprove();
  const highThreshold = await previewAndRun("demo-json-v1", 0.61);
  assert.equal(highThreshold.score, 95);
  assert.equal(highThreshold.metadata.overall_status, "failed");
  await page.getByRole("button", { name: "Back to Test", exact: true }).click();
  await custom.getByLabel("Minimum Passing (%)", { exact: true }).fill("70");
  const lowVersion = await saveAndApprove();
  const lowThreshold = await previewAndRun("demo-json-v1", 0.72);
  assert.equal(lowThreshold.score, highThreshold.score);
  assert.equal(lowThreshold.metadata.overall_status, "passed");
  assert.deepEqual(await get(a, `/runs/${highThreshold.id}`), highThreshold);
  await nav("3. Compare").click();
  await page.getByLabel("Run A", { exact: true }).selectOption(firstRun.id);
  await page.getByLabel("Run B", { exact: true }).selectOption(highThreshold.id);
  await page.getByLabel("Comparison overview").waitFor();
  await page.getByText(/These totals are not directly comparable/).waitFor();
  await page.getByRole("button", { name: "Add Run C and compare three runs" }).click();
  await page.getByLabel("Run C", { exact: true }).selectOption(lowThreshold.id);
  await page.getByRole("button", { name: "Swap Run A and Run B" }).click();
  assert.equal(await page.getByLabel("Run A", { exact: true }).inputValue(), highThreshold.id);
  await nav("4. Suites").click();
  assert.equal(await page.getByLabel("Suite Name", { exact: true }).inputValue(), "Preserved suite draft");
  await nav("3. Compare").click();
  assert.equal(await page.getByLabel("Run C", { exact: true }).inputValue(), lowThreshold.id);
  await page.getByLabel("Comparison overview").waitFor();
  await screenshot("desktop-comparison-light");
  await page.getByRole("button", { name: "Switch to Dark Mode" }).click();
  await screenshot("desktop-comparison-dark");
  await page.getByRole("button", { name: "Switch to Light Mode" }).click();
  await nav("4. Suites").click();
  await page.getByLabel("Suite Name", { exact: true }).fill(`Final ordered suite ${Date.now()}`);
  for (const version of [firstVersion, lowVersion]) {
    await page.getByLabel("Suite Test", { exact: true }).selectOption(version.test_id);
    await page.getByLabel("Suite Test Version", { exact: true }).selectOption(String(version.test_version));
    await page.getByRole("button", { name: "Add to Suite", exact: true }).click();
  }
  await page.getByRole("button", { name: /Reorder.*item 2 of 2/ }).press("ArrowUp");
  const saveSuite = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/suites");
  await page.getByRole("button", { name: "Save Suite", exact: true }).click();
  assert.equal((await saveSuite).status(), 201);
  await page.getByLabel("Suite Target Profile").selectOption("demo-json-v1");
  await page.getByLabel("Temperature", { exact: true }).fill("0.55");
  const suitePromise = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/executions");
  await page.getByRole("button", { name: "Run Suite", exact: true }).click();
  const suitePlan = await (await suitePromise).json();
  await page.getByRole("button", { name: "Hide execution progress" }).click();
  const suiteState = await completed(a, suitePlan.execution_id);
  assert.deepEqual(suiteState.progress, { pending: 0, running: 0, completed: 2, failed: 0 });
  for (const attempt of suiteState.attempts) assert.equal((await get(a, `/runs/${attempt.run_id}`)).metadata.temperature, 0.55);
  await until(async () => (await page.locator(".progress-reopen").textContent())?.includes("2/2"), "Suite UI polling did not reach completion while hidden");
  await page.getByRole("button", { name: "Show Progress" }).click();
  await page.getByText("Attempt results (2)", { exact: true }).click();
  assert.equal(await page.getByRole("button", { name: /View item .* result/ }).count(), 2);
  await openHistoryRun(page, firstRun.id);
  await page.getByLabel("Rating (0–100)").fill("87");
  await page.getByLabel(/Rationale|Explanation/i).fill("Human review remains independent of the mandatory acceptance decision.");
  await page.getByLabel("Anonymous Browser Reviewer", { exact: true }).waitFor();
  const reviewPromise = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === `/runs/${firstRun.id}/reviews`);
  await page.getByRole("button", { name: "Save Review", exact: true }).click();
  assert.equal((await reviewPromise).status(), 201);
  await page.getByText(/Review saved as revision 1/).waitFor();
  assert.equal((await get(a, `/runs/${firstRun.id}`)).score, 90);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Run", exact: true }).click();
  const download = await downloadPromise;
  const file = await download.path();
  const second = await b.newPage();
  second.on("pageerror", error => errors.push(error.message));
  await second.goto(base);
  await second.getByText("Backend ready", { exact: true }).waitFor();
  assert.deepEqual((await get(b, "/history/runs")).items, []);
  assert.equal((await b.request.get(`${base}/runs/${firstRun.id}`)).status(), 404);
  const foreignVersion = `/tests/${firstVersion.test_id}/versions/${firstVersion.test_version}`;
  assert.equal((await b.request.get(`${base}${foreignVersion}/execution-settings`)).status(), 404);
  const importPromise = second.waitForResponse(response => new URL(response.url()).pathname === "/evidence/import");
  await second.locator('input[type="file"]').setInputFiles(file);
  const importedResponse = await importPromise;
  assert.equal(importedResponse.status(), 201, await importedResponse.text());
  const importedId = (await importedResponse.json()).imported_run_ids[0];
  const importedRun = await get(b, `/runs/${importedId}`);
  assert.equal(importedRun.score, 90);
  assert.equal(importedRun.metadata.overall_status, "failed");
  await openHistoryRun(second, importedId);
  await second.reload();
  assert((await get(b, "/history/runs")).items.some(run => run.id === importedId));
  const narrow = await a.newPage({ viewport: { width: 390, height: 844 } });
  await narrow.setViewportSize({ width: 390, height: 844 });
  await narrow.goto(base);
  await narrow.getByText("Backend ready", { exact: true }).waitFor();
  assert(await narrow.getByRole("button", { name: "Open Saved Runs", exact: true }).isVisible());
  await screenshot("mobile-configure-light", narrow);
  await openHistoryRun(narrow, firstRun.id);
  assert(await narrow.getByRole("button", { name: "Open Saved Runs", exact: true }).isVisible());
  await screenshot("mobile-results-light", narrow);
  await narrow.getByRole("button", { name: "Switch to Dark Mode" }).click();
  await screenshot("mobile-results-dark", narrow);
  await narrow.setViewportSize({ width: 320, height: 844 });
  await screenshot("mobile-results-320-dark", narrow);
  const identity = await get(a, "/auth/me");
  const otherIdentity = await get(b, "/auth/me");
  assert.notEqual(identity.project_id, otherIdentity.project_id);
  assert.equal(customVersion.test_id, lowVersion.test_id);
  assert.deepEqual(errors, []);
  console.log("PASS: final UI save/approve/profile/temperature/preview/run/results/comparison/suite/review/export/import; 90/100 mandatory FAIL; equal custom scores with differing gates; settings restore/new-version defaults/exact rerun; active progress dismissal; light/dark desktop and mobile; private contexts and reload persistence.");
} catch (error) {
  if (output) {
    await fs.mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, "failure.png"), fullPage: false });
    await fs.writeFile(path.join(output, "failure.html"), await page.content());
  }
  console.error("Captured browser errors:", errors);
  throw error;
} finally { await a.close(); await b.close(); await browser.close(); }
