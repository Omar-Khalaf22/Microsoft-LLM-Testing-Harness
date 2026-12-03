export const apiBaseUrl =
  import.meta.env.DEV ? (import.meta.env.VITE_API_BASE_URL ?? "") : "";
export interface ScoringWeights {
  keyword: number;
  relevance: number;
  length: number;
  sentences: number;
  forbidden: number;
  valid: number;
}
export const defaultWeights: ScoringWeights = {
  keyword: 30,
  relevance: 20,
  length: 15,
  sentences: 15,
  forbidden: 10,
  valid: 10,
};
export const scoringLabels: Record<keyof ScoringWeights, string> = {
  keyword: "Keyword coverage",
  relevance: "Prompt relevance",
  length: "Minimum length",
  sentences: "Sentence structure",
  forbidden: "Forbidden terms",
  valid: "Valid response",
};
export interface CriterionConfiguration {
  criterion_id: string;
  parameters: Record<string, unknown>;
  weight: number;
  method?: string;
  critical?: boolean;
  critical_minimum_percent?: number;
}
export const customRubricMethod = "custom_rubric_v1";
export interface CustomRules {
  title: string;
  instructions: string;
  reference_evidence: string;
  requires_reference: boolean;
}
export interface CriterionDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
  evaluator_type: string;
  parameter_schema: Record<string, unknown>;
  example_parameters: Record<string, unknown>;
}
export interface Suggestion {
  criterion_id: string;
  parameters: Record<string, unknown>;
  maximum_points: number;
  reason: string;
}
export interface Recommendation {
  recommendation_id: string;
  suggestions: Suggestion[];
  objective: string;
  test_prompt: string;
  provider: string;
  assistant_model: string;
  status: "generated";
  requires_approval: true;
}
export interface RunCreateRequest {
  test_name: string;
  prompt: string;
  model: string;
  temperature: number;
  base_system_prompt?: string | null;
  custom_system_prompt?: string | null;
  objective?: string;
  criteria?: CriterionConfiguration[];
  configuration_state?: "approved";
  recommendation_id?: string;
  weights?: ScoringWeights;
  expected_keywords?: string[];
  forbidden_terms?: string[];
  minimum_length?: number;
  minimum_sentences?: number;
  test_id?: string;
  test_version?: number;
}
export interface CriterionResult {
  name: string;
  criterion_id?: string | null;
  passed: boolean | null;
  score: number | null;
  detail: string;
  maximum_points?: number | null;
  normalized_score?: number | null;
  status?: string;
  // Present for rubric (LLM-judged) criteria; see docs/lina-prototype3.md on lina-prototype-3.
  evaluator_model?: string | null;
  rationale?: string | null;
  evidence?: string[] | null;
  evidence_excerpts?: { source: "reference" | "answer"; excerpt: string }[] | null;
}
export interface RunResponse {
  id: string;
  status: string;
  prompt: string;
  model: string;
  provider: string;
  response: string;
  score: number | null;
  criteria: CriterionResult[];
  latency_ms: number | null;
  created_at: string;
  error?: { code: string; message: string } | null;
  metadata: {
    requested_model?: string;
    temperature?: number | null;
    overall_status?: "passed" | "failed" | "incomplete";
    failed_critical_criteria?: string[];
    expected_keywords?: string[];
    minimum_length?: number;
    minimum_sentences?: number;
    forbidden_terms?: string[];
    usage?: {
      input_tokens?: number | null;
      output_tokens?: number | null;
      total_tokens?: number | null;
    };
    base_system_prompt?: string | null;
    custom_system_prompt?: string | null;
    resolved_system_prompt?: string | null;
    objective?: string;
    criteria?: CriterionConfiguration[] | null;
    catalog_revision?: string;
    configuration_state?: string;
    recommendation_id?: string | null;
    generated_configuration?: Recommendation | null;
    schema_version?: string;
    scoring_weights?: ScoringWeights | null;
    started_at?: string;
    test_id?: string;
    test_version?: number;
    test_name?: string;
    execution_id?: string | null;
    rerun_of_run_id?: string | null;
    profile?: ModelProfile;
    criterion_definitions?: { id: string; name: string; evaluator_type: string; method?: string }[];
    judge_profile_id?: string | null;
    judge_profile_revision?: number | null;
    judge_endpoint?: string | null;
  };
}
async function detail(
  response: Response,
): Promise<{ message: string; run_id?: string }> {
  try {
    const body = await response.json();
    const d = body.detail;
    if (typeof d === "string") return { message: d };
    if (Array.isArray(d))
      return {
        message: d
          .map((x) => `${x.loc?.slice(1).join(".") ?? "Input"}: ${x.msg}`)
          .join("; "),
      };
    if (d && typeof d === "object")
      return {
        message: String(d.message ?? "Request could not be completed"),
        run_id: d.run_id,
      };
  } catch {
    /* Preserve a useful message for non-JSON failures. */
  }
  return {
    message: `Request failed (${response.status}). Retry after checking the backend.`,
  };
}
async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(`${apiBaseUrl}${path}`, { signal });
  if (!response.ok) throw new Error((await detail(response)).message);
  return response.json() as Promise<T>;
}
async function post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(`${apiBaseUrl}${path}`, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error((await detail(response)).message);
  return response.json() as Promise<T>;
}

export interface TestReference { test_id: string; test_version: number }
type SavedState = "draft" | "approved" | "historical";
interface LegacyChecks {
  weights: ScoringWeights;
  expected_keywords: string[];
  forbidden_terms: string[];
  minimum_length: number;
  minimum_sentences: number;
}
export interface DraftDefinition {
  name: string;
  objective: string;
  prompt: string;
  base_system_prompt: string | null;
  custom_system_prompt: string | null;
  criteria?: CriterionConfiguration[] | null;
  legacy?: LegacyChecks | null;
}
interface VersionSummary extends TestReference {
  name: string;
  state: SavedState;
}
export interface SavedTestVersion extends VersionSummary {
  definition: DraftDefinition & { resolved_system_prompt: string };
}
interface TestSummary {
  test_id: string;
  name: string;
  latest_version: number;
  state: SavedState;
}
export interface ModelProfile {
  profile_id: string;
  profile_revision: number;
  provider: string;
  requested_model: string;
  parameters: { temperature?: number };
  parameter_schema: { type?: string; properties?: { temperature?: { type?: string; minimum?: number; maximum?: number } }; additionalProperties?: boolean };
}
export interface Preview {
  preview_id: string;
  status: "completed" | "technical_error";
  actual_model: string | null;
  error_category: "timeout" | "provider_unavailable" | "invalid_response" | null;
  interpretation: Record<string, string>;
}
export interface SuiteReference { suite_id: string; suite_revision: number }
export interface SuiteSummary extends SuiteReference { name: string }
export interface SavedSuite extends SuiteSummary { items: TestReference[] }
export type AttemptStatus = "pending" | "running" | "completed" | "failed";
export interface Attempt extends TestReference {
  run_id: string;
  status: AttemptStatus;
  suite_position: number;
  model_position: number;
}
export interface Execution {
  execution_id: string;
  status: AttemptStatus;
  progress: Record<AttemptStatus, number>;
  attempts: Attempt[];
}
interface PreviewChoice {
  preview_id: string;
  confirmed?: boolean;
  acknowledge_error?: boolean;
}
export type ExecutionSelection = ({ test: TestReference } | { suite: SuiteReference }) & {
  profile_ids: string[];
  profile_parameters?: Record<string, { temperature?: number }>;
  previews?: Record<string, PreviewChoice>;
};

async function allPages<T>(path: string, cursorName: string, signal?: AbortSignal) {
  const items: T[] = [];
  let cursor: string | number | null = null;
  do {
    const page: { items: T[]; next_cursor: string | number | null } = await get(
      cursor === null ? path : `${path}?${cursorName}=${encodeURIComponent(cursor)}`,
      signal,
    );
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

const testPath = (id: string) => `/tests/${encodeURIComponent(id)}/versions`;
const versionPath = (test: TestReference) => `${testPath(test.test_id)}/${test.test_version}`;
export const testReference = ({ test_id, test_version }: TestReference): TestReference =>
  ({ test_id, test_version });
export const listTests = (signal?: AbortSignal) => allPages<TestSummary>("/tests", "after", signal);
export const listVersions = (id: string, signal?: AbortSignal) =>
  allPages<VersionSummary>(testPath(id), "after_version", signal);
export const getVersion = (test: TestReference, signal?: AbortSignal) =>
  get<SavedTestVersion>(versionPath(test), signal);
export function saveDraft(definition: DraftDefinition, previous?: TestReference) {
  return previous
    ? post<SavedTestVersion>(testPath(previous.test_id), {
        definition, expected_version: previous.test_version,
      })
    : post<SavedTestVersion>("/tests", definition);
}
export const approveVersion = (test: TestReference) =>
  post<SavedTestVersion>(`${versionPath(test)}/approve`);
export const listProfiles = (signal?: AbortSignal) => get<ModelProfile[]>("/model-profiles", signal);
export interface ExecutionSettings {
  run_id: string | null;
  profile: ModelProfile | null;
  parameters: { temperature?: number };
  compatibility_error: string | null;
}
export const getExecutionSettings = (test: TestReference, signal?: AbortSignal) =>
  get<ExecutionSettings>(`${versionPath(test)}/execution-settings`, signal);
export const requestPreview = (test: TestReference, profile_id: string, parameters: { temperature?: number }, signal?: AbortSignal) =>
  post<Preview>("/previews", { test: testReference(test), profile_id, parameters }, signal);
export const reserveExecution = (selection: ExecutionSelection, idempotency_key: string) =>
  post<Execution>("/executions", { ...selection, idempotency_key });
export const getExecution = (id: string, signal?: AbortSignal) =>
  get<Execution>(`/executions/${encodeURIComponent(id)}`, signal);
export const rerunVersion = (runId: string, idempotency_key: string) =>
  post<Execution>(`/runs/${encodeURIComponent(runId)}/rerun`, { idempotency_key });
export const listSuites = (signal?: AbortSignal) => allPages<SuiteSummary>("/suites", "after", signal);
export const getSuite = (s: SuiteReference) =>
  get<SavedSuite>(`/suites/${encodeURIComponent(s.suite_id)}/revisions/${s.suite_revision}`);
export function saveSuite(name: string, items: TestReference[], previous: SuiteReference | null) {
  return previous
    ? post<SavedSuite>(`/suites/${encodeURIComponent(previous.suite_id)}/revisions`, {
        name, items, expected_revision: previous.suite_revision,
      })
    : post<SavedSuite>("/suites", { name, items });
}

export function listRuns(signal?: AbortSignal) {
  return get<RunResponse[]>("/runs?limit=100", signal);
}
export function getRun(id: string, signal?: AbortSignal) {
  return get<RunResponse>(`/runs/${encodeURIComponent(id)}`, signal);
}
export async function checkHealth(signal?: AbortSignal) {
  return (await get<{ status: string }>("/health", signal)).status === "ok";
}
export function listCriteria(signal?: AbortSignal) {
  return get<{ catalog_revision: string; criteria: CriterionDefinition[] }>(
    "/evaluation/criteria",
    signal,
  );
}
export async function suggestCriteria(
  objective: string,
  test_prompt: string,
  signal?: AbortSignal,
): Promise<Recommendation> {
  const response = await apiFetch(`${apiBaseUrl}/assistant/suggest-criteria`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ objective, test_prompt }),
    signal,
  });
  if (!response.ok) throw new Error((await detail(response)).message);
  return response.json();
}
// Human reviews: a separate 0-100 rating that never changes the automated score.
// Contract: POST/GET /runs/{run_id}/reviews (docs/lina-prototype3.md on lina-prototype-3).
// Reviewer identity comes from the server authenticated subject.
export interface HumanReview {
  id: number;
  run_id: string;
  reviewer_id: string;
  rating: number;
  rationale: string;
  revision: number;
  created_at: string;
  attribution?: { source?: string; imported_by?: string; source_review_id?: number } | null;
}
export interface HumanReviewInput {
  rating: number;
  rationale: string;
}
export function listReviews(runId: string, signal?: AbortSignal) {
  return get<HumanReview[]>(`/runs/${encodeURIComponent(runId)}/reviews`, signal);
}
export async function addReview(
  runId: string,
  input: HumanReviewInput,
  signal?: AbortSignal,
): Promise<HumanReview> {
  const response = await apiFetch(
    `${apiBaseUrl}/runs/${encodeURIComponent(runId)}/reviews`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    },
  );
  if (!response.ok) throw new Error((await detail(response)).message);
  return response.json();
}
export async function runEvaluation(
  request: RunCreateRequest,
  signal?: AbortSignal,
): Promise<RunResponse> {
  const response = await apiFetch(`${apiBaseUrl}/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) {
    const d = await detail(response);
    if (d.run_id) return getRun(d.run_id, signal);
    throw new Error(d.message);
  }
  return response.json();
}

// Pranjal's browser-login adapter supplies the current access token in memory.
// Do not put credentials or bearer tokens into exports or localStorage.
let accessToken: string | null = null;
export function setAccessToken(token: string | null) { accessToken = token; }
export interface AccessState { mode: "browser_session" | "oidc" | "development" }
let accessInitialization: Promise<AccessState> | null = null;
let csrfToken: string | null = null;
let sessionLost = false;
export function initializeAccess(): Promise<AccessState> {
  // Shared across StrictMode effects and parallel initial API requests. An aborted
  // component request cannot cancel establishment for the rest of the page.
  accessInitialization ??= (async () => {
    const config = await fetch(`${apiBaseUrl}/auth/config`, {
      credentials: "include", cache: "no-store",
    });
    if (!config.ok) throw new Error((await detail(config)).message);
    const state = await config.json() as AccessState;
    if (state.mode === "browser_session") {
      const response = await fetch(`${apiBaseUrl}/auth/browser-session`, {
        method: "POST", credentials: "include", cache: "no-store",
      });
      if (!response.ok) throw new Error((await detail(response)).message);
      const session = await response.json() as { csrf_token: string };
      csrfToken = session.csrf_token;
    }
    return state;
  })();
  return accessInitialization;
}
async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const state = await initializeAccess();
  if (state.mode === "browser_session" && sessionLost)
    throw new Error("Browser access was lost. Reload to open a fresh workspace. This action was not retried.");
  const headers = new Headers(init.headers);
  if (state.mode === "browser_session") {
    if (!["GET", "HEAD", "OPTIONS"].includes((init.method ?? "GET").toUpperCase()) && csrfToken)
      headers.set("X-CSRF-Token", csrfToken);
  } else if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(input, { ...init, headers, credentials: "include", cache: "no-store" });
  if (state.mode === "browser_session" && response.status === 401) {
    sessionLost = true;
    csrfToken = null;
    window.dispatchEvent(new Event("harness-session-lost"));
  }
  return response;
}
export type RunSummary = Pick<RunResponse,
  "id" | "status" | "created_at" | "model" | "provider" | "score" | "latency_ms"> & {
    metadata: { test_id?: string; test_version?: number; test_name?: string; run_number?: number;
      execution_id?: string | null; rerun_of_run_id?: string | null };
  };
export interface HistoryPage { items: RunSummary[]; next_cursor: string | null }
export function listHistory(cursor?: string | null, signal?: AbortSignal) {
  return get<HistoryPage>(`/history/runs?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, signal);
}
export function getIdentity(signal?: AbortSignal) {
  return get<{ subject: string; project_id: string; mode: AccessState["mode"] }>("/auth/me", signal);
}
export async function exportEvidence(runId: string) {
  const response = await apiFetch(`${apiBaseUrl}/evidence/export`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ run_ids: [runId] }),
  });
  if (!response.ok) throw new Error((await detail(response)).message);
  // Preserve numeric JSON lexemes used by archived canonical hashes (100.0 and
  // 100 have the same JavaScript Number value but different archived bytes).
  return response.text();
}
export async function importEvidence(bundle: unknown) {
  const response = await apiFetch(`${apiBaseUrl}/evidence/import`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: typeof bundle === "string" ? bundle : JSON.stringify(bundle),
  });
  if (!response.ok) throw new Error((await detail(response)).message);
  return response.json() as Promise<{ imported_run_ids: string[] }>;
}
