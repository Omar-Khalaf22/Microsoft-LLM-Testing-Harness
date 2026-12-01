import type { RunSummary, TestReference } from "./api";
import SavedTestTree from "./SavedTestTree";
import InfoTip from "./InfoTip";

function SavedRuns({
  runs,
  selectedRunId,
  open,
  loading,
  error,
  onToggle,
  onRefresh,
  onOpenRun,
  hasMore,
  onLoadMore,
  reloadKey,
  onOpenVersion,
  onHome,
  dark,
  onToggleTheme,
}: {
  runs: RunSummary[];
  hasMore: boolean;
  onLoadMore: () => void;
  selectedRunId?: string;
  open: boolean;
  loading: boolean;
  error: string;
  onToggle: () => void;
  onRefresh: () => void;
  onOpenRun: (run: RunSummary) => void;
  reloadKey: number;
  onOpenVersion?: (version: TestReference) => Promise<void> | void;
  onHome: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  return (
    <aside className="history-sidebar" aria-label="Saved tests">
      <div className="sidebar-top">
        <button
          className="sidebar-toggle home-button"
          type="button"
          onClick={onHome}
          aria-label="Home"
          title="Home"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <path
              d="M3 11.5 12 4l9 7.5M5.5 10v9.5h4.5v-5.5h4v5.5h4.5V10"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        {/* Shows a moon in light mode and a sun in dark mode: the mode a click switches to. */}
        <button
          className="sidebar-toggle theme-toggle"
          type="button"
          onClick={onToggleTheme}
          aria-label={dark ? "Switch to Light Mode" : "Switch to Dark Mode"}
          title={dark ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {dark ? (
              <>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
              </>
            ) : (
              <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.500 10.500Z" />
            )}
          </svg>
        </button>
        <button
          className="sidebar-toggle"
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? "saved-run-list" : undefined}
          aria-label={open ? "Close Saved Runs" : "Open Saved Runs"}
          title={open ? "Close Saved Runs" : "Open Saved Runs"}
        >
          <span aria-hidden="true">☰</span>
        </button>
        {open && <span className="sidebar-brand">Run History</span>}
      </div>
      {open && (
        <div id="saved-run-list" className="sidebar-content">
          <div className="sidebar-heading">
            <div>
              <div className="title-row">
                <h2>Saved Tests</h2>
                <InfoTip label="About saved tests">
                  Suites contain tests, tests contain versions, and each version lists its runs, newest
                  first. Select a run to open its result.
                </InfoTip>
              </div>
            </div>
            <button
              type="button"
              className="refresh-button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh saved runs"
              title="Refresh Saved Tests and Runs"
            >
              ↻
            </button>
          </div>
          {error && (
            <p className="sidebar-error" role="alert">
              Could not load runs: {error}
            </p>
          )}
          <SavedTestTree
            runs={runs}
            selectedRunId={selectedRunId}
            hasMore={hasMore}
            reloadKey={reloadKey}
            onOpenRun={onOpenRun}
            onOpenVersion={onOpenVersion}
          />
          {hasMore && (
            <button type="button" className="secondary-button" disabled={loading} onClick={onLoadMore}>
              {loading ? "Loading…" : "Load More Runs"}
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

export default SavedRuns;
