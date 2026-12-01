export type TestOutcome = 'passed' | 'failed' | 'skipped' | 'timedOut' | 'interrupted' | 'missing'
export type RunConclusion = 'success' | 'failure' | 'incomplete' | 'cancelled' | 'timed_out' | 'action_required' | 'neutral' | 'skipped' | 'stale'

export type HistoryRun = {
  run_id: string
  run_attempt: number
  commit_sha: string
  started_at: string
  conclusion: RunConclusion
  counts: { passed: number; failed: number; skipped: number; missing: number; total: number }
}

export type HistoryTest = {
  run_id: string
  run_attempt: number
  test_id: string
  name: string
  project: string
  suite: string
  status: TestOutcome
  duration_ms: number
  retry_count: number
  attempt_statuses: TestOutcome[]
}

export type TestHistory = {
  schema_version: 'qualityops-test-history/1'
  generated_at: string
  runs: HistoryRun[]
  tests: HistoryTest[]
  history_window_days?: number
  runs_without_history_artifacts?: number
}

const outcomes = new Set<TestOutcome>(['passed', 'failed', 'skipped', 'timedOut', 'interrupted', 'missing'])
const conclusions = new Set<RunConclusion>(['success', 'failure', 'incomplete', 'cancelled', 'timed_out', 'action_required', 'neutral', 'skipped', 'stale'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

export function parseTestHistory(value: unknown): TestHistory | null {
  if (!isRecord(value) || value.schema_version !== 'qualityops-test-history/1' || !isString(value.generated_at) ||
      Number.isNaN(Date.parse(value.generated_at)) || !Array.isArray(value.runs) || !Array.isArray(value.tests)) return null
  if ((value.history_window_days !== undefined && (!isNonNegativeInteger(value.history_window_days) || value.history_window_days === 0)) ||
      (value.runs_without_history_artifacts !== undefined && !isNonNegativeInteger(value.runs_without_history_artifacts))) return null

  const runKeys = new Set<string>()
  const runs: HistoryRun[] = []
  for (const raw of value.runs) {
    if (!isRecord(raw) || !isString(raw.run_id) || !isNonNegativeInteger(raw.run_attempt) ||
        !isString(raw.commit_sha) || !isString(raw.started_at) || Number.isNaN(Date.parse(raw.started_at)) ||
        !conclusions.has(raw.conclusion as RunConclusion) || !isRecord(raw.counts)) return null
    const { passed, failed, skipped, missing, total } = raw.counts
    if (![passed, failed, skipped, missing, total].every(isNonNegativeInteger) ||
        (passed as number) + (failed as number) + (skipped as number) + (missing as number) > (total as number)) return null
    const key = `${raw.run_id}:${raw.run_attempt}`
    if (runKeys.has(key)) return null
    runKeys.add(key)
    runs.push({
      run_id: raw.run_id,
      run_attempt: raw.run_attempt,
      commit_sha: raw.commit_sha,
      started_at: raw.started_at,
      conclusion: raw.conclusion as RunConclusion,
      counts: { passed: passed as number, failed: failed as number, skipped: skipped as number, missing: missing as number, total: total as number },
    })
  }

  const tests: HistoryTest[] = []
  for (const raw of value.tests) {
    if (!isRecord(raw) || !isString(raw.run_id) || !isNonNegativeInteger(raw.run_attempt) ||
        !isString(raw.test_id) || !isString(raw.name) || !isString(raw.project) || !isString(raw.suite) ||
        !outcomes.has(raw.status as TestOutcome) || !isNonNegativeInteger(raw.duration_ms) ||
        !isNonNegativeInteger(raw.retry_count) || !Array.isArray(raw.attempt_statuses) ||
        !raw.attempt_statuses.every((status) => outcomes.has(status as TestOutcome)) ||
        (raw.status === 'missing' ? raw.attempt_statuses.length !== 0 || raw.retry_count !== 0 :
          raw.attempt_statuses.length !== raw.retry_count + 1 || raw.attempt_statuses.at(-1) !== raw.status) ||
        !runKeys.has(`${raw.run_id}:${raw.run_attempt}`)) return null
    tests.push({
      run_id: raw.run_id,
      run_attempt: raw.run_attempt,
      test_id: raw.test_id,
      name: raw.name,
      project: raw.project,
      suite: raw.suite,
      status: raw.status as TestOutcome,
      duration_ms: raw.duration_ms,
      retry_count: raw.retry_count,
      attempt_statuses: raw.attempt_statuses as TestOutcome[],
    })
  }

  return {
    schema_version: 'qualityops-test-history/1', generated_at: value.generated_at, runs, tests,
    ...(value.history_window_days === undefined ? {} : { history_window_days: value.history_window_days as number }),
    ...(value.runs_without_history_artifacts === undefined ? {} : { runs_without_history_artifacts: value.runs_without_history_artifacts as number }),
  }
}

export async function fetchTestHistory(): Promise<TestHistory> {
  let response: Response
  try {
    response = await fetch(new URL('test-history.json', document.baseURI), { cache: 'no-store' })
  } catch {
    throw new Error('Test history could not be reached. Recorded campaign data remains available.')
  }
  if (!response.ok) throw new Error('No test history has been published for this build yet.')
  let raw: unknown
  try { raw = await response.json() } catch {
    throw new Error('The published test history is not valid JSON.')
  }
  const parsed = parseTestHistory(raw)
  if (!parsed) throw new Error('The published test history has an unsupported or invalid format.')
  return parsed
}
