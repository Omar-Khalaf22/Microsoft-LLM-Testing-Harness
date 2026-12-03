import { useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addReview, getExecution, getIdentity, listCriteria, listProfiles, listReviews, listTests } from "./api";
import type { CriterionDefinition, Execution, ModelProfile } from "./api";
import CriterionPicker from "./CriterionPicker";
import ParameterFields, { parameterProblem } from "./ParameterFields";
import TargetSettings, { executionParameters, restoredChoice, unrunChoice } from "./TargetSettings";
import { ExecutionProgress } from "./SavedExecution";
import CriteriaSuggestions, { criterionDraft, rowProblems } from "./CriteriaSuggestions";
import RunForm from "./RunForm";
import HumanReviews from "./HumanReviews";
const catalogSource: unknown = JSON.parse(readFileSync(
  resolve(process.cwd(), "../backend/app/evaluation/criteria_catalog.json"), "utf8",
));

vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(),
  listProfiles: vi.fn(), getExecution: vi.fn(), listCriteria: vi.fn(), listTests: vi.fn(),
  getIdentity: vi.fn(), listReviews: vi.fn(), addReview: vi.fn(),
}));
const profiles: ModelProfile[] = [
  { profile_id: "target", requested_model: "demo-model", profile_revision: 8, provider: "local_demo",
    parameters: { temperature: 0.8 }, parameter_schema: { properties: { temperature: { type: "number", minimum: 0, maximum: 2 } } } },
  { profile_id: "default", requested_model: "no-temperature-model", profile_revision: 1, provider: "local_demo",
    parameters: {}, parameter_schema: { properties: {} } },
];
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listProfiles).mockResolvedValue(profiles);
  vi.mocked(listTests).mockResolvedValue([]);
  vi.mocked(listCriteria).mockResolvedValue({ catalog_revision: "test", criteria: [] });
  vi.mocked(listReviews).mockResolvedValue([]);
});
it("waits for review identity before permitting a single saved review", async () => {
  let identify!: (identity: Awaited<ReturnType<typeof getIdentity>>) => void;
  vi.mocked(getIdentity).mockImplementation(() => new Promise(resolve => { identify = resolve; }));
  vi.mocked(addReview).mockResolvedValue({ id: 1, run_id: "run", reviewer_id: "browser:test", rating: 87,
    rationale: "Reviewed", revision: 1, created_at: "2026-12-03T12:00:00Z" });
  render(<HumanReviews runId="run" />);
  expect(screen.getByRole("button", { name: "Save Review" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Rating (0–100)"), { target: { value: "87" } });
  fireEvent.change(screen.getByLabelText("Rationale"), { target: { value: "Reviewed" } });
  await act(async () => identify({ subject: "browser:test", project_id: "private", mode: "browser_session" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Review" }));
  await screen.findByText(/Review saved as revision 1/);
  expect(addReview).toHaveBeenCalledExactlyOnceWith("run", { rating: 87, rationale: "Reviewed" });
});
function SettingsHarness() {
  const [choice, setChoice] = useState(unrunChoice);
  return <><TargetSettings choice={choice} onChange={setChoice} disabled={false} />
    <output data-testid="settings">{JSON.stringify(executionParameters(choice))}</output></>;
}
describe("Execution settings", () => {
  it("keeps a real unselected default, clean model labels and synchronized decimal inputs", async () => {
    render(<SettingsHarness />);
    await screen.findByRole("option", { name: "demo-model" });
    const select = screen.getByLabelText("Approved Target Profile");
    expect(select).toHaveValue("");
    expect(screen.getByLabelText("Temperature")).toHaveValue(0.2);
    expect(screen.getByTestId("settings")).toHaveTextContent("null");
    fireEvent.change(select, { target: { value: "target" } });
    fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.37" } });
    expect(screen.getByLabelText("Temperature slider")).toHaveValue("0.37");
    expect(screen.getByTestId("settings")).toHaveTextContent('{"temperature":0.37}');
    fireEvent.change(screen.getByLabelText("Temperature"), { target: { value: "0.333" } });
    expect(screen.getByLabelText("Temperature slider")).toHaveValue("0.333");
    fireEvent.keyDown(screen.getByLabelText("Temperature slider"), { key: "ArrowRight" });
    expect(screen.getByLabelText("Temperature")).toHaveValue(0.343);
    fireEvent.change(screen.getByLabelText("Temperature slider"), { target: { value: "0.42" } });
    expect(screen.getByLabelText("Temperature")).toHaveValue(0.42);
    expect(screen.getByRole("option", { name: "demo-model" })).not.toHaveTextContent(/revision|temperature/);
  });
  it("blocks empty and out-of-range edits without retaining the previous valid value", async () => {
    render(<SettingsHarness />);
    await screen.findByRole("option", { name: "demo-model" });
    fireEvent.change(screen.getByLabelText("Approved Target Profile"), { target: { value: "target" } });
    for (const value of ["", "-1", "2.1"]) {
      fireEvent.change(screen.getByLabelText("Temperature"), { target: { value } });
      expect(screen.getByLabelText("Temperature")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByTestId("settings")).toHaveTextContent("null");
    }
  });
  it("omits unsupported temperature and retains intentional omission on restore", async () => {
    render(<SettingsHarness />);
    await screen.findByRole("option", { name: "no-temperature-model" });
    fireEvent.change(screen.getByLabelText("Approved Target Profile"), { target: { value: "default" } });
    expect(screen.getByLabelText("Temperature")).toBeDisabled();
    expect(screen.getByTestId("settings")).toHaveTextContent("{}");
    const archived = restoredChoice({ run_id: "run", profile: profiles[0], parameters: {}, compatibility_error: null });
    expect(archived.useDefault).toBe(true);
    expect(executionParameters(archived)).toEqual({});
    expect(restoredChoice({ run_id: null, profile: null, parameters: { temperature: 0.2 }, compatibility_error: null })).toEqual(unrunChoice());
  });
});

describe("Typed parameter controls", () => {
  it("can validate all 112 catalog example parameter schemas in the browser validator", () => {
    const catalog = catalogSource as unknown as CriterionDefinition[];
    expect(catalog).toHaveLength(112);
    expect(catalog.filter(row => parameterProblem(JSON.stringify(row.example_parameters), row.parameter_schema)).map(row => row.id)).toEqual([]);
    expect(parameterProblem('{"date":"2026-02-30"}', { type: "object", properties: { date: { type: "string", format: "date" } } })).toBeTruthy();
  });
  const schema = { type: "object", properties: { value: {}, count: { type: "number" } }, required: ["value", "count"], additionalProperties: false };
  function ParametersHarness() {
    const [text, setText] = useState('{"value":false,"count":0}');
    return <><ParameterFields id="row" text={text} schema={schema} onChange={setText} />
      <output data-testid="parameters">{text}</output><button disabled={!!parameterProblem(text, schema)}>Save</button></>;
  }
  it.each(["0", "null", "false", '"false"', '[0,null,false]', '{"a":0,"b":false}'])("preserves JSON value %s", value => {
    render(<ParametersHarness />);
    fireEvent.change(screen.getByLabelText("Value (required)"), { target: { value } });
    expect(JSON.parse(screen.getByTestId("parameters").textContent!)).toEqual({ value: JSON.parse(value), count: 0 });
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
  it("invalidates the parent while a structured edit is incomplete", () => {
    render(<ParametersHarness />);
    fireEvent.change(screen.getByLabelText("Count (required)"), { target: { value: "" } });
    expect(screen.getByLabelText("Count (required)")).toHaveValue("");
    expect(screen.getByTestId("parameters")).toHaveTextContent("");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Count (required)"), { target: { value: "1.25" } });
    expect(JSON.parse(screen.getByTestId("parameters").textContent!).count).toBe(1.25);
  });
  it("enforces the server schema and safely rejects non-object advanced JSON", () => {
    expect(parameterProblem('{"count":false}', { type: "object", properties: { count: { type: "number" } } })).toMatch(/number/);
    expect(parameterProblem("null", schema)).toBeTruthy();
    expect(() => render(<ParameterFields id="invalid" text="null" schema={schema} onChange={() => {}} />)).not.toThrow();
  });
});

const definition = (id: string, name: string, category: string): CriterionDefinition => ({
  id, name, category, description: name, evaluator_type: "structured", example_parameters: {}, parameter_schema: { type: "object", additionalProperties: false },
});
it("retains stable accessible labels when reopening a prefilled saved definition", async () => {
  render(<RunForm initialRun={null} initialVersion={{ test_id: "saved", test_version: 1, name: "Saved", state: "draft",
    definition: { name: "Saved", objective: "Original objective", prompt: "Original prompt", base_system_prompt: null,
      custom_system_prompt: null, resolved_system_prompt: "Instructions", criteria: [{ criterion_id: "valid_json", parameters: {}, weight: 100 }] } }}
    onNewTest={() => {}} onOpenVersion={() => {}} onReserved={() => {}} onImported={() => {}} />);
  await waitFor(() => expect(listCriteria).toHaveBeenCalled());
  expect(screen.getByRole("textbox", { name: "Testing Objective" })).toHaveValue("Original objective");
  const prompt = screen.getByRole("textbox", { name: "Test Prompt" });
  expect(prompt).toHaveValue("Original prompt");
  fireEvent.change(prompt, { target: { value: "Edited prompt" } });
  expect(screen.getByRole("textbox", { name: "Test Prompt" })).toHaveValue("Edited prompt");
});
describe("Criterion hierarchy", () => {
  const options = [definition("valid_json", "Valid JSON", "structure"), definition("json_object", "JSON Object", "structure"),
    definition("mathematical_correctness", "Mathematical Correctness", "numerical")];
  it("starts collapsed and supports keyboard expansion and selection", () => {
    const select = vi.fn();
    render(<CriterionPicker options={options} selectedId="" onSelect={select} disabled={false} />);
    const search = screen.getByRole("combobox");
    fireEvent.focus(search);
    expect(screen.getAllByRole("treeitem")).toHaveLength(2);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(screen.getByRole("treeitem", { name: /Valid JSON/ })).toBeVisible();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(select).toHaveBeenCalledWith("valid_json");
    expect(search).toHaveAttribute("aria-expanded", "false");
  });
  it("finds expanded evaluator IDs and category matches without opening parents", () => {
    render(<CriterionPicker options={options} selectedId="" onSelect={() => {}} disabled={false} />);
    const search = screen.getByRole("combobox");
    fireEvent.change(search, { target: { value: "mathematical_correctness" } });
    expect(screen.getByRole("treeitem", { name: /Mathematical Correctness/ })).toBeVisible();
    fireEvent.change(search, { target: { value: "JSON Evaluators" } });
    expect(screen.getByText("Valid JSON")).toBeVisible();
    expect(screen.getByText("JSON Object")).toBeVisible();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveAttribute("aria-expanded", "false");
  });
});

it("keeps mandatory custom thresholds reviewable, valid and distinct from point allocations", () => {
  const initial = criterionDraft({ criterion_id: "custom_" + "a".repeat(32), method: "custom_rubric_v1",
    parameters: { title: "Tone", instructions: "Grade tone", reference_evidence: "", requires_reference: false }, weight: 100, critical: true });
  expect(initial.criticalMinimumText).toBe("100");
  expect(rowProblems({ ...initial, criticalMinimumText: "80.001" }).critical).toBeTruthy();
  expect(rowProblems({ ...initial, criticalMinimumText: "0" }).critical).toBeUndefined();
  const change = vi.fn();
  render(<CriteriaSuggestions catalog={[]} rows={[initial]} onChange={change} disabled={false} />);
  expect(screen.getByLabelText("Minimum Passing (%)")).toHaveValue(100);
  fireEvent.change(screen.getByLabelText("Minimum Passing (%)"), { target: { value: "75" } });
  expect(change.mock.calls[0][0][0]).toMatchObject({ critical: true, criticalMinimumText: "75", weightText: "100", manual: true });
});

it("continues active progress polling while dismissed, then reopens completed attempt links", async () => {
  const initial: Execution = { execution_id: "exec", status: "running", progress: { pending: 0, running: 1, completed: 0, failed: 0 },
    attempts: [{ run_id: "run", status: "running", test_id: "test", test_version: 2, model_position: 1, suite_position: 1 }] };
  let finish!: (execution: Execution) => void;
  vi.mocked(getExecution).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const onFinished = vi.fn();
  render(<ExecutionProgress initial={initial} onFinished={onFinished} onOpen={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Hide execution progress" }));
  expect(screen.queryByRole("heading", { name: "Execution Progress" })).toBeNull();
  expect(getExecution).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ...initial, status: "completed", progress: { pending: 0, running: 0, failed: 0, completed: 1 },
    attempts: [{ ...initial.attempts[0], status: "completed" }] }));
  await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Show Progress" }));
  fireEvent.click(screen.getByText("Attempt results (1)"));
  expect(screen.getByRole("button", { name: /View item 1 model 1 result/ })).toBeVisible();
  expect(getExecution).toHaveBeenCalledTimes(1);
});
