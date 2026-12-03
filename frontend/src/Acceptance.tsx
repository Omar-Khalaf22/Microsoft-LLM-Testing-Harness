import type { RunResponse } from "./api";

export function acceptanceLabel(run: RunResponse) {
  return ({ passed: "PASS", failed: "FAIL", incomplete: "INCOMPLETE" } as const)[run.metadata.overall_status!] ?? "Not recorded";
}
export default function Acceptance({ run, compact = false }: { run: RunResponse; compact?: boolean }) {
  const failed = run.metadata.failed_critical_criteria ?? [];
  const name = (id: string) => run.criteria.find(row => row.criterion_id === id)?.name ??
    run.metadata.criterion_definitions?.find(row => row.id === id)?.name ?? id;
  return <div className={`acceptance${compact ? " compact" : ""}`} data-decision={run.metadata.overall_status ?? "unknown"}>
    <span>Mandatory acceptance</span><strong>{acceptanceLabel(run)}</strong>
    {failed.length > 0 && <p>Failed mandatory criteria: {failed.map((id, index) =>
      <span key={id} title={id}>{index ? ", " : ""}{name(id)}</span>)}</p>}
    {!compact && !run.metadata.overall_status && <small className="muted">No mandatory acceptance decision was recorded in this evidence.</small>}
  </div>;
}
