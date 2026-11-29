import type { RunResponse } from "./api";
import CriterionEvidence from "./CriterionEvidence";
import { ExportRunButton } from "./EvidenceTransfer";
import { capitalize } from "./titleCase";
const available = (x: unknown): number | undefined =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : undefined;
export default function RunResults({ run }: { run: RunResponse | null }) {
  if (!run)
    return (
      <section className="panel result-panel">
        <h2>Saved Result</h2>
        <p className="muted">
          Run a test or open a saved run to inspect its evidence.
        </p>
      </section>
    );
  const usage = run.metadata.usage;
  const input = available(usage?.input_tokens);
  const output = available(usage?.output_tokens);
  const total =
    available(usage?.total_tokens) ??
    (input !== undefined && output !== undefined ? input + output : undefined);
  const scored = run.criteria.filter(c => available(c.score) !== undefined);
  return (
    <section className="panel result-panel" aria-label="Selected run result" data-run-id={run.id}>
      <div className="result-heading">
        <div>
          <h2>{run.metadata.test_name || "Saved Result"}</h2>
          <p className="muted">
            Version {run.metadata.test_version ?? "unknown"} ·{" "}
            {new Date(run.created_at).toLocaleString()}
          </p>
        </div>
        <div className="result-status">
          <span className="execution-status">Execution: {capitalize(run.status)}</span>
          <ExportRunButton runId={run.id} />
        </div>
      </div>
      <p className="score-summary">
        Automated score{" "}
        <strong>
          {run.score === null
            ? "Unavailable"
            : `${run.score.toFixed(2)} / 100.00`}
        </strong>
      </p>
      <div className="analytics-grid">
        <div className="analytics-card">
          <span>Score attainment</span>
          {run.score !== null && Number.isFinite(run.score) ? (
            <><strong>{run.score.toFixed(1)}%</strong><progress aria-label="Automated score" max={100} value={Math.max(0, Math.min(100, run.score))} /></>
          ) : <strong>Unavailable</strong>}
        </div>
        <div className="analytics-card"><span>Criteria evaluated</span><strong>{scored.length} / {run.criteria.length}</strong></div>
        <div className="analytics-card"><span>Latency</span><strong>{run.latency_ms === null ? "Unavailable" : run.latency_ms + " ms"}</strong></div>
      </div>
      {run.error && (
        <p role="alert" className="error-text">
          {run.error.message}
        </p>
      )}
      {run.score === null && (
        <p className="muted">
          A total is available only when all selected criteria have valid
          results.
        </p>
      )}
      <dl className="execution-metrics-grid">
        <div>
          <dt>Model</dt>
          <dd>{run.model}</dd>
        </div>
        <div>
          <dt>Provider</dt>
          <dd>{run.provider === "local_demo" ? "Local demo" : run.provider}</dd>
        </div>
        <div>
          <dt>Latency</dt>
          <dd>{run.latency_ms === null ? "Unavailable" : `${run.latency_ms} ms`}</dd>
        </div>
        <div>
          <dt>Input Tokens</dt>
          <dd>{input ?? "Not reported"}</dd>
        </div>
        <div>
          <dt>Output Tokens</dt>
          <dd>{output ?? "Not reported"}</dd>
        </div>
        <div>
          <dt>Total Tokens</dt>
          <dd>{total ?? "Not reported"}</dd>
        </div>
      </dl>
      <div className="response-box">
        <h3>Model Response</h3>
        <p>{run.response || "No response was saved."}</p>
      </div>
      <h3>Criterion Evidence</h3>
      <div className="criteria-list">
        {run.criteria.map((c, i) => (
          <div
            className="criterion evidence-row"
            key={c.criterion_id ?? `${c.name}-${i}`}
          >
            <div>
              <strong>{c.name}</strong>
              <CriterionEvidence row={c} run={run} />
              {c.normalized_score !== null &&
                c.normalized_score !== undefined && (
                  <p>Completion value: {c.normalized_score.toFixed(4)}</p>
                )}
            </div>
            <div className="criterion-score"><span className="points">
              {c.score === null ? "Unavailable" : c.score.toFixed(2)}
              {c.maximum_points !== null && c.maximum_points !== undefined
                ? ` / ${c.maximum_points.toFixed(2)}`
                : " points (maximum unknown)"}
            </span>
            {typeof c.score === "number" && Number.isFinite(c.score) && typeof c.maximum_points === "number" && c.maximum_points > 0 && Number.isFinite(c.maximum_points) && (
              <progress aria-label={c.name + " points earned"} max={c.maximum_points} value={Math.max(0, Math.min(c.maximum_points, c.score))} />
            )}
            </div>
          </div>
        ))}
      </div>
      <details className="json-details">
        <summary>Saved Configuration</summary>
        <p>
          System instructions, approved criteria, and original suggestions are
          retained with this run.
        </p>
        <pre>
          {JSON.stringify(
            {
              objective: run.metadata.objective,
              base_system_prompt: run.metadata.base_system_prompt,
              custom_system_prompt: run.metadata.custom_system_prompt,
              resolved_system_prompt: run.metadata.resolved_system_prompt,
              criteria: run.metadata.criteria,
              scoring_weights: run.metadata.scoring_weights,
              profile: run.metadata.profile,
              configuration_state: run.metadata.configuration_state,
              generated_configuration: run.metadata.generated_configuration,
            },
            null,
            2,
          )}
        </pre>
      </details>
      <details className="json-details">
        <summary>Complete Run JSON</summary>
        <pre>{JSON.stringify(run, null, 2)}</pre>
      </details>
    </section>
  );
}
