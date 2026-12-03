import { useEffect, useRef, useState } from "react";
import {
  getExecution, getExecutionSettings, requestPreview, reserveExecution, rerunVersion, testReference,
} from "./api";
import type {
  Attempt, Execution, ExecutionSelection, Preview, SavedTestVersion,
} from "./api";
import { capitalize } from "./titleCase";
import TargetSettings, { executionParameters, restoredChoice, unrunChoice } from "./TargetSettings";

export function useReservation(onReserved: (execution: Execution) => void) {
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const active = useRef(false);
  const [reserving, setReserving] = useState(false);
  const [error, setError] = useState("");
  async function reserve(fingerprint: string, submit: (key: string) => Promise<Execution>) {
    if (active.current) return;
    active.current = true;
    setReserving(true);
    setError("");
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const plan = await submit(request.current.key);
      request.current = null;
      onReserved(plan);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The execution could not be reserved.");
    } finally {
      active.current = false;
      setReserving(false);
    }
  }
  const start = (selection: ExecutionSelection) =>
    reserve(JSON.stringify(selection), (key) => reserveExecution(selection, key));
  return { reserving, error, reserve, start };
}

const previewFields = [
  ["purpose", "Purpose"], ["deliverable", "Deliverable"],
  ["constraints", "Constraints"], ["success_conditions", "Success Conditions"],
];
const previewErrors = {
  timeout: "The target timed out.",
  provider_unavailable: "The target provider could not return a preview.",
  invalid_response: "The target did not return all four interpretation fields.",
};

export default function SavedExecution({
  test, onReserved,
}: {
  test: SavedTestVersion;
  onReserved: (execution: Execution) => void;
}) {
  const [choice, setChoice] = useState(unrunChoice);
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState("");
  const [restoreRetry, setRestoreRetry] = useState(0);
  const parameters = executionParameters(choice);
  useEffect(() => {
    const controller = new AbortController();
    setRestoring(true);
    setRestoreError("");
    getExecutionSettings(test, controller.signal).then(settings => {
      if (!controller.signal.aborted) setChoice(restoredChoice(settings));
    }).catch((error: Error) => { if (!controller.signal.aborted) setRestoreError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setRestoring(false); });
    return () => controller.abort();
  }, [test.test_id, test.test_version, restoreRetry]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const previewRequest = useRef<AbortController | null>(null);
  const { start, error, reserving } = useReservation(onReserved);
  const busy = reserving || previewing || restoring;
  useEffect(() => () => previewRequest.current?.abort(), []);

  async function interpret() {
    if (previewRequest.current || parameters === null) return;
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreviewing(true);
    setPreview(null);
    setReviewed(false);
    setPreviewError("");
    try {
      setPreview(await requestPreview(test, choice.profileId, parameters, controller.signal));
    } catch (e) {
      if (!controller.signal.aborted)
        setPreviewError(e instanceof Error ? e.message : "The preview could not be loaded.");
    } finally {
      previewRequest.current = null;
      if (!controller.signal.aborted) setPreviewing(false);
    }
  }
  const startRun = () => start({
    test: testReference(test),
    profile_ids: [choice.profileId],
    profile_parameters: { [choice.profileId]: parameters! },
    ...(preview ? {
      previews: {
        "1:1": {
          preview_id: preview.preview_id,
          confirmed: preview.status === "completed",
          acknowledge_error: preview.status === "technical_error",
        },
      },
    } : {}),
  });
  return (
    <section className="saved-execution" aria-label="Execute approved test">
      <h3>Execute Version {test.test_version}</h3>
      {restoring && <p role="status">Restoring this version’s latest execution settings…</p>}
      {restoreError && <p role="alert" className="error-text">{restoreError} <button type="button"
        onClick={() => setRestoreRetry(value => value + 1)}>Retry Settings</button></p>}
      <TargetSettings choice={choice} disabled={busy} onChange={(value) => {
        setChoice(value);
        setPreview(null);
        setPreviewError("");
        setReviewed(false);
      }} />
      <button type="button" className="secondary-button" onClick={() => void interpret()} disabled={parameters === null || busy || !!restoreError}>
        {previewing ? "Requesting Preview…" : preview || previewError ? "Retry Preview" : "Request Interpretation Preview"}
      </button>
      {previewError && <p role="alert" className="error-text">{previewError}</p>}
      {preview && <div className="preview-card">
        <div className="response-box">
          <h4>Original Task</h4>
          <p>{test.definition.prompt}</p>
          <details>
            <summary>Effective System Instructions</summary>
            <p>{test.definition.resolved_system_prompt}</p>
          </details>
        </div>
        {preview.status === "completed" ? (
          <>
            <h4>Interpretation from {preview.actual_model}</h4>
            <dl className="execution-metrics-grid">
              {previewFields.map(([key, label]) => (
                <div key={key}><dt>{label}</dt><dd>{preview.interpretation[key]}</dd></div>
              ))}
            </dl>
          </>
        ) : (
          <p role="alert" className="error-text">
            {preview.error_category ? previewErrors[preview.error_category] : "The preview could not complete."}
          </p>
        )}
        <label className="check-field">
          <input type="checkbox" checked={reviewed} disabled={busy}
            onChange={(e) => setReviewed(e.target.checked)} />
          {preview.status === "completed"
            ? "I reviewed this interpretation"
            : "I acknowledge the preview error and want to continue"}
        </label>
      </div>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <button type="button" className="primary-button" onClick={() => void startRun()}
        disabled={parameters === null || busy || !!restoreError || !!previewError || (!!preview && !reviewed)}>
        {reserving ? "Reserving Run…" : "Run Approved Version"}
      </button>
    </section>
  );
}

export function RerunButton({ runId, onReserved }: {
  runId: string; onReserved: (execution: Execution) => void;
}) {
  const { reserve, reserving, error } = useReservation(onReserved);
  return (
    <>
      <button type="button" className="secondary-button" disabled={reserving}
        onClick={() => void reserve(runId, (key) => rerunVersion(runId, key))}>
        {reserving ? "Reserving Rerun…" : "Rerun Approved Version"}
      </button>
      {error && <p role="alert" className="error-text">{error}</p>}
    </>
  );
}

export function ExecutionProgress({ initial, onFinished, onOpen }: {
  initial: Execution;
  onFinished: (execution: Execution) => void;
  onOpen: (attempt: Attempt) => void;
}) {
  const [plan, setPlan] = useState(initial);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function poll(current: Execution) {
      if (controller.signal.aborted) return;
      if (current.status === "completed" || current.status === "failed") {
        setPlan(current);
        setDismissed(true);
        onFinished(current);
        return;
      }
      try {
        const next = await getExecution(current.execution_id, controller.signal);
        if (controller.signal.aborted) return;
        setPlan(next);
        setError("");
        if (next.status === "completed" || next.status === "failed") {
          setDismissed(true);
          onFinished(next);
          return;
        }
        timer = window.setTimeout(() => void poll(next), 750);
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "Progress is temporarily unavailable.");
        timer = window.setTimeout(() => void poll(current), 2000);
      }
    }
    void poll(initial);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [initial, onFinished]);
  const { pending, running, completed, failed } = plan.progress;
  if (dismissed) return <div className="progress-reopen">
    <button type="button" className="text-button" onClick={() => setDismissed(false)}>Show Progress</button>
    <span role="status">{completed + failed}/{plan.attempts.length} finished · {capitalize(plan.status)}</span>
  </div>;
  return (
    <section className="panel execution-progress" aria-label="Execution progress"
      data-execution-id={plan.execution_id}>
      <button type="button" className="progress-dismiss icon-button" aria-label="Hide execution progress"
        title="Hide progress; execution continues" onClick={() => setDismissed(true)}>×</button>
      <h2>Execution Progress</h2>
      <p role="status">{completed} completed · {failed} failed · {running} running · {pending} pending</p>
      {error && <p role="alert" className="error-text">{error}</p>}
      <details><summary>Attempt results ({plan.attempts.length})</summary><ol className="attempt-list">
        {plan.attempts.map((attempt) => <li key={attempt.run_id}>
          <span>Item {attempt.suite_position} · model {attempt.model_position} · version {attempt.test_version} · {capitalize(attempt.status)}</span>
          {(attempt.status === "completed" || attempt.status === "failed") &&
            <button type="button" className="text-button" onClick={() => onOpen(attempt)}>
              View item {attempt.suite_position} model {attempt.model_position} result
            </button>}
        </li>)}
      </ol></details>
    </section>
  );
}
