import type { RunResponse, RunSummary } from "../api";

export function makeRun(overrides: Partial<RunResponse> & { metadata?: Partial<RunResponse["metadata"]> } = {}): RunResponse {
  const { metadata, ...rest } = overrides;
  return {
    id: "run-1",
    status: "completed",
    prompt: "Return JSON with count 3",
    model: "demo-json-v1",
    provider: "local_demo",
    response: '{"count": 3}',
    score: 100,
    criteria: [
      {
        criterion_id: "valid_json",
        name: "Valid JSON",
        score: 100,
        maximum_points: 100,
        normalized_score: 1,
        status: "passed",
      },
    ],
    latency_ms: 12,
    created_at: "2026-11-18T07:00:00Z",
    error: null,
    metadata: {
      test_id: "test-a",
      test_version: 1,
      test_name: "Alpha test",
      requested_model: "demo-json-v1",
      temperature: 0.2,
      objective: "Produce a JSON object",
      base_system_prompt: "Return precise JSON.",
      custom_system_prompt: "",
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      ...metadata,
    },
    ...rest,
  } as unknown as RunResponse;
}

export function makeSummary(
  id: string,
  testId: string,
  version: number,
  createdAt: string,
  extra: Partial<RunSummary["metadata"]> = {},
  status = "completed",
): RunSummary {
  return {
    id,
    status,
    created_at: createdAt,
    model: "demo-json-v1",
    provider: "local_demo",
    score: 100,
    latency_ms: 5,
    metadata: { test_id: testId, test_version: version, test_name: `Test ${testId}`, ...extra },
  } as RunSummary;
}
