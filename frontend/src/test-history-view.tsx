import { useEffect, useMemo, useState } from 'react'
import { fetchTestHistory, type HistoryRun, type HistoryTest, type TestHistory, type TestOutcome } from './test-history'

type HistoryFilter = 'all' | 'unstable' | 'failed' | 'retried'

const outcomeLabels: Record<TestOutcome, string> = {
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped',
  timedOut: 'Timed out',
  interrupted: 'Interrupted',
  missing: 'Missing coverage',
}

function outcomeClass(status: TestOutcome): string {
  return status === 'passed' ? 'success' : status === 'failed' || status === 'timedOut' ? 'failure' : status === 'missing' ? 'incomplete' : 'neutral'
}

function runKey(run: Pick<HistoryRun, 'run_id' | 'run_attempt'>): string {
  return `${run.run_id}:${run.run_attempt}`
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString()
}

function TestRows({ tests, runs, flakySignals }: { tests: HistoryTest[]; runs: HistoryRun[]; flakySignals: Map<string, string> }) {
  const runDates = new Map(runs.map((run) => [runKey(run), run.started_at]))
  return (
    <div className="table-wrap">
      <table className="data-table test-history-table">
        <thead><tr><th>Test</th><th>Run</th><th>Outcome</th><th>Stability signal</th><th>Duration</th><th>Retries</th></tr></thead>
        <tbody>
          {tests.length === 0 ? <tr><td colSpan={6}>No tests match this filter.</td></tr> : tests.map((test) => (
            <tr key={`${runKey(test)}:${test.test_id}`}>
              <td><strong>{test.name}</strong><small>{test.project} · {test.suite}</small><small><code>{test.test_id}</code></small></td>
              <td><code>{test.run_id}</code><small>Attempt {test.run_attempt} · {formatTime(runDates.get(runKey(test)) ?? '')}</small></td>
              <td><span className={`pill ${outcomeClass(test.status)}`}>{outcomeLabels[test.status]}</span></td>
              <td>{flakySignals.has(test.test_id) ? <span className="pill unstable">{flakySignals.get(test.test_id)}</span> : <span className="muted">No variation observed</span>}</td>
              <td>{(test.duration_ms / 1000).toFixed(2)}s</td>
              <td>{test.retry_count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RunTrend({ runs }: { runs: HistoryRun[] }) {
  if (runs.length === 0) return <p className="empty-history">No workflow runs are present in this history snapshot.</p>
  return (
    <div className="run-trend-list">
      {runs.map((run) => {
        const total = Math.max(run.counts.total, 1)
        const passWidth = `${(run.counts.passed / total) * 100}%`
        const failWidth = `${(run.counts.failed / total) * 100}%`
        const skipWidth = `${(run.counts.skipped / total) * 100}%`
        const missingWidth = `${(run.counts.missing / total) * 100}%`
        const conclusionClass = run.conclusion === 'success' ? 'success' : run.conclusion === 'incomplete' ? 'incomplete' : 'failure'
        return (
          <div className="run-trend-row" key={runKey(run)}>
            <div className="run-trend-meta"><code>{run.run_id}</code><span>{formatTime(run.started_at)}</span><span className={`pill ${conclusionClass}`}>{run.conclusion}</span></div>
            <div className="run-trend-bar" role="img" aria-label={`${run.counts.passed} passed, ${run.counts.failed} failed, ${run.counts.skipped} skipped, ${run.counts.missing} missing coverage`}>
              <span className="run-bar-pass" style={{ width: passWidth }} title={`${run.counts.passed} passed`} />
              <span className="run-bar-fail" style={{ width: failWidth }} title={`${run.counts.failed} failed`} />
              <span className="run-bar-skip" style={{ width: skipWidth }} title={`${run.counts.skipped} skipped`} />
              <span className="run-bar-missing" style={{ width: missingWidth }} title={`${run.counts.missing} missing coverage`} />
            </div>
            <small>{run.counts.passed} passed · {run.counts.failed} failed · {run.counts.skipped} skipped · {run.counts.missing} missing coverage · {run.counts.total} total · commit <code>{run.commit_sha.slice(0, 12)}</code></small>
          </div>
        )
      })}
      <div className="run-trend-legend"><span><i className="run-bar-pass" /> Passed</span><span><i className="run-bar-fail" /> Failed</span><span><i className="run-bar-skip" /> Skipped</span><span><i className="run-bar-missing" /> Missing coverage</span></div>
    </div>
  )
}

function summarizeTests(tests: HistoryTest[]) {
  const grouped = new Map<string, HistoryTest[]>()
  for (const test of tests) grouped.set(test.test_id, [...(grouped.get(test.test_id) ?? []), test])
  return [...grouped.entries()].map(([testId, entries]) => {
    const observed = entries.filter((entry) => !['missing', 'skipped'].includes(entry.status))
    const hasPass = (statuses: TestOutcome[]) => statuses.includes('passed')
    const hasFailure = (statuses: TestOutcome[]) => statuses.some((status) => ['failed', 'timedOut', 'interrupted'].includes(status))
    const retryChanged = entries.some((entry) => hasPass(entry.attempt_statuses) && hasFailure(entry.attempt_statuses))
    const byRun = new Map<string, TestOutcome[]>()
    for (const entry of observed) byRun.set(runKey(entry), [...(byRun.get(runKey(entry)) ?? []), entry.status])
    const runOutcomes = [...byRun.values()].flat()
    const crossRunChanged = byRun.size > 1 && hasPass(runOutcomes) && hasFailure(runOutcomes)
    const signal = retryChanged && crossRunChanged ? 'Retries and runs varied' : retryChanged ? 'Retry changed outcome' : crossRunChanged ? 'Outcomes varied across runs' : null
    return { testId, entries, signal, unstable: signal !== null, failed: entries.some((entry) => entry.status !== 'passed'), retried: entries.some((entry) => entry.retry_count > 0) }
  })
}

export function TestHistoryView({ embedded = false }: { embedded?: boolean }) {
  const [history, setHistory] = useState<TestHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<HistoryFilter>('all')

  useEffect(() => {
    let active = true
    void fetchTestHistory().then((result) => {
      if (active) setHistory(result)
    }).catch((caught: unknown) => {
      if (active) setError(caught instanceof Error ? caught.message : 'Test history is unavailable.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const runs = useMemo(() => [...(history?.runs ?? [])].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)), [history])
  const summaries = useMemo(() => summarizeTests(history?.tests ?? []), [history])
  const unstableCount = summaries.filter((item) => item.unstable).length
  const flakySignals = useMemo(() => new Map(summaries.filter((item) => item.signal !== null).map((item) => [item.testId, item.signal as string])), [summaries])
  const filteredTests = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    const runDates = new Map((history?.runs ?? []).map((run) => [runKey(run), run.started_at]))
    const allowed = new Set(summaries.filter((summary) => {
      if (filter === 'unstable' && !summary.unstable) return false
      if (filter === 'failed' && !summary.failed) return false
      if (filter === 'retried' && !summary.retried) return false
      return true
    }).map((summary) => summary.testId))
    return [...(history?.tests ?? [])].filter((test) => allowed.has(test.test_id) &&
      (!needle || `${test.name} ${test.project} ${test.suite} ${test.test_id}`.toLocaleLowerCase().includes(needle)))
      .sort((a, b) => Date.parse(runDates.get(runKey(b)) ?? '') - Date.parse(runDates.get(runKey(a)) ?? '') || a.name.localeCompare(b.name))
  }, [filter, history, query, summaries])

  return (
    <div id={embedded ? 'test-history' : undefined}>
      {!embedded && <a className="back" href="?view=campaigns">← Campaigns and test history</a>}
      <section aria-labelledby="test-history-title">
        {embedded ? <h2 id="test-history-title">CI test history</h2> : <h1 id="test-history-title">Test history</h1>}
        <p className="lede">Playwright outcomes from recorded CI runs, grouped by stable test identity. These repository-level runs are not attributed to an individual campaign fixture.</p>
      </section>
      {loading && <section className="panel availability" aria-live="polite"><p>Loading published test history…</p></section>}
      {error && <section className="panel availability" role="status"><h2>Test history unavailable</h2><p>{error}</p></section>}
      {history && (
        <>
          <section className="history-summary" aria-label="Test history summary">
            <div className="panel"><span>Recorded runs</span><strong>{history.runs.length}</strong></div>
            <div className="panel"><span>Test identities</span><strong>{summaries.length}</strong></div>
            <div className="panel"><span>Possible flaky signals</span><strong>{unstableCount}</strong><small>Pass and failure observed across runs or retries</small></div>
          </section>
          <p className="history-note">Allure-style stability signals show possible flakiness, not proof: runs can differ by commit or environment. Retry counts are shown, but retries alone do not prove a flaky result.</p>
          {(history.history_window_days !== undefined || history.runs_without_history_artifacts !== undefined) && (
            <p className="history-note" role="note">
              {history.history_window_days !== undefined ? `History window: ${history.history_window_days} days.` : ''}{' '}
              {history.runs_without_history_artifacts !== undefined ? `${history.runs_without_history_artifacts} workflow run${history.runs_without_history_artifacts === 1 ? ' was' : 's were'} omitted because per-test artifacts were unavailable.` : ''}
            </p>
          )}
          <section className="panel checks-panel" aria-labelledby="run-trends-title">
            <h2 id="run-trends-title">Run outcome trend</h2>
            <p className="lede-sm">Each row is one recorded workflow run. Bars show aggregate test outcomes; test-level rows below show the supporting records.</p>
            <RunTrend runs={runs} />
          </section>
          <section className="panel checks-panel" aria-labelledby="individual-tests-title">
            <div className="panel-header">
              <div><h2 id="individual-tests-title">Individual test results</h2><p className="lede-sm">Generated {formatTime(history.generated_at)} · {filteredTests.length} matching records</p></div>
            </div>
            <div className="history-controls">
              <label>Search tests<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, suite, project, or ID" /></label>
              <label>Show<select value={filter} onChange={(event) => setFilter(event.target.value as HistoryFilter)}>
                <option value="all">All outcomes</option><option value="unstable">Variable across runs</option><option value="failed">Has a non-passing result</option><option value="retried">Has retries</option>
              </select></label>
            </div>
            <TestRows tests={filteredTests} runs={runs} flakySignals={flakySignals} />
          </section>
        </>
      )}
    </div>
  )
}
