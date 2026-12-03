import { useCallback, useEffect, useRef, useState } from "react";

import {
  checkHealth, getExecution, getRun, getVersion, initializeAccess, listHistory,
  type Attempt, type Execution, type RunResponse, type RunSummary, type SavedTestVersion,
} from "./api";
import HumanReviews from "./HumanReviews";
import RunComparison from "./RunComparison";
import RunForm from "./RunForm";
import RunResults from "./RunResults";
import { ExecutionProgress, RerunButton } from "./SavedExecution";
import SavedRuns from "./SavedRuns";
import SuiteRunner from "./SuiteRunner";

type HealthState = "checking" | "ok" | "unavailable";
type View = "configure" | "results" | "compare" | "suite";

// The chosen light or dark mode is kept in this browser. Storage can be blocked (for example by
// privacy settings), in which case the page simply starts in light mode.
const THEME_KEY = "llm-harness-theme";
function savedDarkMode() {
  try {
    return window.localStorage.getItem(THEME_KEY) === "dark";
  } catch {
    return false;
  }
}

function App() {
  const [dark, setDark] = useState(savedDarkMode);
  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {
      // Without storage the mode still works until the page is reloaded.
    }
  }, [dark]);
  const openSequence = useRef(0);
  const autoOpen = useRef<{ id: string; sequence: number } | null>(null);
  const [health, setHealth] = useState<HealthState>("checking");
  const [browserAccess, setBrowserAccess] = useState(false);
  const [accessLost, setAccessLost] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(() => window.matchMedia("(min-width: 761px)").matches);
  const [selectedRun, setSelectedRun] = useState<RunResponse | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<SavedTestVersion | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [view, setView] = useState<View>("configure");
  const [compareSeed, setCompareSeed] = useState<string | undefined>();
  const [treeKey, setTreeKey] = useState(0);

  useEffect(() => {
    let active = true;
    const lost = () => setAccessLost(true);
    window.addEventListener("harness-session-lost", lost);
    void initializeAccess().then(state => {
      if (active) setBrowserAccess(state.mode === "browser_session");
    }).catch(error => {
      if (active) setAccessError(error instanceof Error ? error.message : "Browser access is unavailable.");
    });
    return () => { active = false; window.removeEventListener("harness-session-lost", lost); };
  }, []);

  const refreshHistory = useCallback(async (signal?: AbortSignal) => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const saved = await listHistory(null, signal);
      if (!signal?.aborted) { setRuns(saved.items); setNextCursor(saved.next_cursor); }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setHistoryError(
        error instanceof Error ? error.message : "Could not load saved runs",
      );
    } finally {
      if (!signal?.aborted) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadHealth() {
      try {
        const isHealthy = await checkHealth(controller.signal);
        if (!controller.signal.aborted)
          setHealth(isHealthy ? "ok" : "unavailable");
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setHealth("unavailable");
      }
    }

    void loadHealth();
    void refreshHistory(controller.signal);
    return () => controller.abort();
  }, [refreshHistory]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);


  const openRun = useCallback(async (id: string, resumeProgress = false) => {
    const sequence = ++openSequence.current;
    setHistoryError("");
    try {
      const saved = await getRun(id);
      if (sequence !== openSequence.current) return;
      setView("results");
      if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
      setSelectedRun(saved);
      setSelectedVersion(null);
      setEditorKey((previous) => previous + 1);
      if (resumeProgress && saved.metadata.execution_id &&
        (saved.status === "pending" || saved.status === "running")) {
        const plan = await getExecution(saved.metadata.execution_id);
        if (sequence === openSequence.current) {
          autoOpen.current = { id: plan.execution_id, sequence };
          setExecution(plan);
        }
      }
    } catch (error) {
      if (sequence === openSequence.current)
        setHistoryError(
          error instanceof Error
            ? error.message
            : "Could not open the saved run",
        );
    }
  }, []);
  const reservationSequence = openSequence.current;
  function onReserved(plan: Execution) {
    autoOpen.current = { id: plan.execution_id, sequence: reservationSequence };
    setExecution(plan);
    void refreshHistory();
  }
  const onExecutionFinished = useCallback((plan: Execution) => {
    void refreshHistory();
    const intent = autoOpen.current;
    if (intent?.id !== plan.execution_id) return;
    autoOpen.current = null;
    if (intent.sequence === openSequence.current && plan.attempts.length === 1)
      void openRun(plan.attempts[0].run_id);
  }, [openRun, refreshHistory]);
  const onOpenAttempt = (attempt: Attempt) => void openRun(attempt.run_id);

  async function loadMore() {
    if (!nextCursor || historyLoading) return;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const page = await listHistory(nextCursor);
      setRuns(previous => [...previous, ...page.items.filter(item => !previous.some(r => r.id === item.id))]);
      setNextCursor(page.next_cursor);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Could not load more runs");
    } finally { setHistoryLoading(false); }
  }

  function navigate(next: View) {
    openSequence.current += 1;
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
    setView(next);
  }

  // The Home button: back to the main Configure page, at the top.
  function goHome() {
    navigate("configure");
    window.scrollTo({ top: 0 });
  }

  // The page title: start a fresh, empty test, at the top.
  function startNewTest() {
    handleNewTest();
    window.scrollTo({ top: 0 });
  }

  function openComparison(seedId?: string) {
    setCompareSeed(seedId);
    navigate("compare");
  }

  function handleNewTest() {
    openSequence.current += 1;
    setView("configure");
    setSelectedRun(null);
    setSelectedVersion(null);
    setEditorKey((previous) => previous + 1);
  }

  function handleOpenVersion(version: SavedTestVersion) {
    openSequence.current += 1;
    if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false);
    setSelectedVersion(version);
    setSelectedRun(null);
    setEditorKey((previous) => previous + 1);
    setView("configure");
  }

  async function backToTest() {
    const m = selectedRun?.metadata;
    if (!m?.execution_id || !m.test_id || !m.test_version) {
      navigate("configure");
      return;
    }
    const sequence = ++openSequence.current;
    setHistoryError("");
    try {
      const version = await getVersion({ test_id: m.test_id, test_version: m.test_version });
      if (sequence === openSequence.current) handleOpenVersion(version);
    } catch (e) {
      if (sequence === openSequence.current)
        setHistoryError(e instanceof Error ? e.message : "The saved test could not be opened.");
    }
  }

  return (
    <div
      className={`app-shell ${sidebarOpen ? "sidebar-open" : "sidebar-closed"}`}
      data-theme={dark ? "dark" : "light"}
    >
      <SavedRuns
        dark={dark}
        onToggleTheme={() => setDark((value) => !value)}
        runs={runs}
        selectedRunId={selectedRun?.id}
        open={sidebarOpen}
        loading={historyLoading}
        error={historyError}
        onToggle={() => setSidebarOpen((open) => !open)}
        onRefresh={() => {
          setTreeKey((key) => key + 1);
          void refreshHistory();
        }}
        onOpenRun={(run) => void openRun(run.id, true)}
        hasMore={!!nextCursor}
        onLoadMore={() => void loadMore()}
        reloadKey={treeKey}
        onHome={goHome}
        onOpenVersion={async (reference) => {
          handleOpenVersion(await getVersion(reference));
        }}
      />
      <main className="workspace">
        <header className="page-header">
          <div>
            <h1>
              <button type="button" className="title-home" onClick={startNewTest} title="New Test">
                LLM Testing Harness
              </button>
            </h1>
            <p className="subtitle">
              Run prompts, evaluate responses, and inspect structured test results.
            </p>
          </div>
          <div className="header-actions">
            <div className="status" data-status={health}>
              <span className="status-dot" aria-hidden="true" />
              Backend {health === "ok" ? "ready" : health}
            </div>
          </div>
        </header>
        <nav className="workspace-tabs" aria-label="Workspace destinations">
          {([ ["configure", "Configure"], ["results", "Results"], ["compare", "Compare"], ["suite", "Suites"] ] as const).map(([destination, label], index) => (
            <button type="button" key={destination} aria-current={view === destination ? "page" : undefined}
              onClick={() => navigate(destination)}><span aria-hidden="true">{index + 1}.</span> {label}</button>
          ))}
        </nav>
        {browserAccess && <details className="workspace-note"><summary>Private browser workspace</summary><p className="muted">
          Your work is linked to this browser. Clearing site data or letting access expire can remove
          access. Export results to keep a portable copy.
        </p></details>}
        {accessError && <p role="alert" className="error-text">{accessError}</p>}
        {accessLost && <p role="alert" className="error-text">
          Browser access was lost. Pending actions were not retried. Reload to open a fresh workspace.
          {" "}<button type="button" className="secondary-button"
            onClick={() => window.location.reload()}>Open a fresh workspace</button>
        </p>}

        {execution && <ExecutionProgress key={execution.execution_id} initial={execution}
          onFinished={onExecutionFinished} onOpen={onOpenAttempt} />}
        <div className="workspace-views">
          <div hidden={view !== "configure"}>
            <RunForm
              key={editorKey}
              initialRun={selectedRun}
              initialVersion={selectedVersion}
              onNewTest={handleNewTest}
              onOpenVersion={handleOpenVersion}
              onReserved={onReserved}
              onImported={() => { setTreeKey(key => key + 1); void refreshHistory(); }}
              libraryRevision={treeKey}
            />
          </div>
          <div hidden={view !== "results"}>
            <div className="result-actions">
              <button
                type="button"
                className="back-to-test"
                onClick={() => void backToTest()}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="m12 19-7-7 7-7M5 12h14" />
                </svg>
                Back to Test
              </button>
              {selectedRun && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => openComparison(selectedRun.id)}
                >
                  Compare with Another Run
                </button>
              )}
              {selectedRun?.metadata.execution_id &&
                (selectedRun.status === "completed" || selectedRun.status === "failed") && (
                  <RerunButton key={selectedRun.id} runId={selectedRun.id} onReserved={onReserved} />
                )}
            </div>
            <RunResults run={selectedRun} />
            {selectedRun && (
              <HumanReviews key={selectedRun.id} runId={selectedRun.id} />
            )}
          </div>
          <div hidden={view !== "compare"}>
            <RunComparison
              key={compareSeed ?? "none"}
              runs={runs}
              seedId={compareSeed}
              onBack={() => navigate(selectedRun ? "results" : "configure")}
            />
          </div>
          <div hidden={view !== "suite"}><SuiteRunner active={view === "suite"} onReserved={onReserved} onBack={() => navigate("configure")} /></div>
        </div>
      </main>
    </div>
  );
}

export default App;
