const API_ROOT = 'https://api.github.com/repos/camiloavilacm/QualityOps-AI'
const SUMMARY_ARTIFACT = 'qualityops-ci-summary'
const MAX_SUMMARY_BYTES = 64 * 1024
const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024
const MAX_CONCURRENT = 2

export type Summary = {
  run_id: number
  commit_sha: string
  run_started_at: string
  completed_at: string
  duration_seconds: number
  conclusion: 'success' | 'failure' | 'cancelled' | 'skipped' | 'neutral' | 'timed_out' | 'action_required'
  required_jobs: Record<string, 'success' | 'failure' | 'cancelled' | 'skipped'>
  test_counts: { passed: number; failed: number; skipped: number; total: number } | null
}

export type PullRequestStatus = {
  number: number
  title: string
  state: 'open' | 'closed'
  updated_at: string
  html_url: string
  head_sha: string
  checks: { name: string; status: string; conclusion: string | null; details_url: string }[]
  metrics: Summary | null
  metricsUnavailable: boolean
  runUrl: string | null
}

export type StatusSnapshot = {
  prs: PullRequestStatus[]
  fetchedAt: string
}

export class GitHubStatusError extends Error {
  constructor(message: string) { super(message); this.name = 'GitHubStatusError' }
}

async function api<T>(path: string, token?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch {
    throw new GitHubStatusError('GitHub status could not be reached. Recorded campaign and evaluation data is still available.')
  }
  if (!response.ok) {
    const message = await response.clone().json().catch(() => ({})) as { message?: unknown }
    const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0' ||
      /rate limit/i.test(String(message.message ?? ''))
    throw new GitHubStatusError(limited
      ? 'GitHub rate limit reached. Try refreshing later. Recorded campaign and evaluation data is still available.'
      : `GitHub status request failed (${response.status}). Recorded campaign and evaluation data is still available.`)
  }
  return response.json() as Promise<T>
}

async function allOpenPulls(token?: string): Promise<any[]> {
  const results: any[] = []
  for (let page = 1; ; page += 1) {
    const batch = await api<any[]>(`/pulls?state=open&per_page=100&page=${page}`, token)
    results.push(...batch)
    if (batch.length < 100) return results
  }
}

type Pull = { number: number; title: string; state: 'open' | 'closed'; updated_at: string; html_url: string; head: { sha: string } }

function safeGitHubUrl(value: unknown): string {
  if (typeof value !== 'string') return 'https://github.com/camiloavilacm/QualityOps-AI'
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com' ? url.href : 'https://github.com/camiloavilacm/QualityOps-AI'
  } catch { return 'https://github.com/camiloavilacm/QualityOps-AI' }
}

function validTestCounts(value: any): boolean {
  if (value === null) return true
  if (!value || !['passed', 'failed', 'skipped', 'total'].every((key) => Number.isSafeInteger(value[key]) && value[key] >= 0)) return false
  const sum = value.passed + value.failed + value.skipped
  return Number.isSafeInteger(sum) && sum === value.total
}

function validSummary(value: any, runId: number, sha: string): value is Summary {
  return value && Number.isSafeInteger(value.run_id) && value.run_id === runId && value.commit_sha === sha &&
    typeof value.run_started_at === 'string' && typeof value.completed_at === 'string' &&
    /^[0-9a-f]{40}$/i.test(value.commit_sha) && !Number.isNaN(Date.parse(value.run_started_at)) && !Number.isNaN(Date.parse(value.completed_at)) &&
    Number.isFinite(value.duration_seconds) && value.duration_seconds >= 0 &&
    ['success', 'failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required'].includes(value.conclusion) &&
    value.required_jobs && typeof value.required_jobs === 'object' && !Array.isArray(value.required_jobs) &&
    Object.entries(value.required_jobs).every(([name, result]) => ['python-contracts-and-eval', 'frontend-e2e', 'frontend-webmcp'].includes(name) && ['success', 'failure', 'cancelled', 'skipped'].includes(String(result))) &&
    validTestCounts(value.test_counts)
}

async function readSummaryZip(response: Response, runId: number, sha: string): Promise<Summary | null> {
  try {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > MAX_ARTIFACT_BYTES || bytes.length < 22) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let end = -1
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break }
    }
    if (end < 0) return null
    const entries = view.getUint16(end + 10, true)
    let cursor = view.getUint32(end + 16, true)
    for (let i = 0; i < entries; i += 1) {
      if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) return null
      const method = view.getUint16(cursor + 10, true)
      const compressedSize = view.getUint32(cursor + 20, true)
      const size = view.getUint32(cursor + 24, true)
      const nameLength = view.getUint16(cursor + 28, true)
      const extraLength = view.getUint16(cursor + 30, true)
      const commentLength = view.getUint16(cursor + 32, true)
      const localOffset = view.getUint32(cursor + 42, true)
      const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
      if (name === 'summary.json' || name === 'summary/summary.json') {
        if (size > MAX_SUMMARY_BYTES || localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) return null
        const localNameLength = view.getUint16(localOffset + 26, true)
        const localExtraLength = view.getUint16(localOffset + 28, true)
        const dataStart = localOffset + 30 + localNameLength + localExtraLength
        const compressed = bytes.subarray(dataStart, dataStart + compressedSize)
        const data = method === 0 ? compressed : method === 8 && typeof DecompressionStream !== 'undefined'
          ? new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat))).arrayBuffer())
          : null
        if (!data || data.length !== size) return null
        const parsed = JSON.parse(new TextDecoder().decode(data))
        return validSummary(parsed, runId, sha) ? parsed : null
      }
      cursor += 46 + nameLength + extraLength + commentLength
    }
  } catch { return null }
  return null
}

async function getPullStatus(pull: Pull, token?: string): Promise<PullRequestStatus> {
  const sha = pull.head.sha
  const [checkData, runData] = await Promise.all([
    api<{ check_runs: any[] }>(`/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`, token),
    api<{ workflow_runs: any[] }>(`/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`, token),
  ])
  const checks = (Array.isArray(checkData.check_runs) ? checkData.check_runs : []).map((check) => ({
    name: String(check.name ?? 'Unnamed check').slice(0, 120),
    status: ['queued', 'in_progress', 'completed'].includes(check.status) ? check.status : 'unknown',
    conclusion: typeof check.conclusion === 'string' ? check.conclusion : null,
    details_url: safeGitHubUrl(check.html_url),
  }))
  const runs = Array.isArray(runData.workflow_runs) ? runData.workflow_runs
    .filter((run) => run.head_sha === sha && safeGitHubUrl(run.html_url) !== 'https://github.com/camiloavilacm/QualityOps-AI')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) : []
  let metrics: Summary | null = null
  let metricsUnavailable = true
  let runUrl: string | null = runs.length ? safeGitHubUrl(runs[0].html_url) : null
  for (const run of runs) {
    runUrl = safeGitHubUrl(run.html_url)
    try {
      const artifactData = await api<{ artifacts: any[] }>(`/actions/runs/${encodeURIComponent(String(run.id))}/artifacts?per_page=100`, token)
      const artifact = Array.isArray(artifactData.artifacts) ? artifactData.artifacts.find((item) => item.name === SUMMARY_ARTIFACT) : null
      if (!artifact || artifact.expired) continue
      const response = await fetch(`${API_ROOT}/actions/artifacts/${encodeURIComponent(String(artifact.id))}/zip`, {
        headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'omit', cache: 'no-store',
      })
      if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
        throw new GitHubStatusError('GitHub rate limit reached. Try refreshing later. Recorded campaign and evaluation data is still available.')
      }
      if (!response.ok) continue
      const summary = await readSummaryZip(response, Number(run.id), sha)
      if (summary) { metrics = summary; metricsUnavailable = false; break }
    } catch (error) {
      if (error instanceof GitHubStatusError && /request failed \(404\)/.test(error.message)) continue
      if (error instanceof GitHubStatusError) throw error
      throw new GitHubStatusError('GitHub status could not be reached. Recorded campaign and evaluation data is still available.')
    }
  }
  return {
    number: pull.number,
    title: String(pull.title ?? '').slice(0, 240),
    state: pull.state,
    updated_at: pull.updated_at,
    html_url: safeGitHubUrl(pull.html_url),
    head_sha: sha,
    checks,
    metrics,
    metricsUnavailable,
    runUrl,
  }
}

async function mapBounded<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const result = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      result[index] = await fn(items[index])
    }
  }))
  return result
}

export async function fetchGitHubStatus(token?: string): Promise<StatusSnapshot> {
  const [open, closed] = await Promise.all([
    allOpenPulls(token),
    api<Pull[]>('/pulls?state=closed&sort=updated&direction=desc&per_page=10', token),
  ])
  const pulls = [...open, ...(Array.isArray(closed) ? closed.slice(0, 10) : [])] as Pull[]
  const prs = await mapBounded(pulls, MAX_CONCURRENT, (pull) => getPullStatus(pull, token))
  return { prs, fetchedAt: new Date().toISOString() }
}
