import type { PullRequestStatus, StatusSnapshot } from './github-status'

export class GitHubStatusError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitHubStatusError'
  }
}

function githubUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com'
  } catch {
    return false
  }
}

function validCounts(value: unknown): boolean {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const counts = value as Record<string, unknown>
  const keys = ['passed', 'failed', 'skipped', 'total']
  if (!keys.every((key) => Number.isSafeInteger(counts[key]) && Number(counts[key]) >= 0)) return false
  return Number(counts.passed) + Number(counts.failed) + Number(counts.skipped) === Number(counts.total)
}

function validMetrics(value: unknown, sha: string): boolean {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const metrics = value as Record<string, unknown>
  const conclusions = ['success', 'failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required']
  if (!Number.isSafeInteger(metrics.run_id) || metrics.commit_sha !== sha ||
      typeof metrics.run_started_at !== 'string' || Number.isNaN(Date.parse(metrics.run_started_at)) ||
      typeof metrics.completed_at !== 'string' || Number.isNaN(Date.parse(metrics.completed_at)) ||
      typeof metrics.duration_seconds !== 'number' || !Number.isFinite(metrics.duration_seconds) || metrics.duration_seconds < 0 ||
      !conclusions.includes(String(metrics.conclusion)) || !metrics.required_jobs || typeof metrics.required_jobs !== 'object' ||
      Array.isArray(metrics.required_jobs) || !validCounts(metrics.test_counts)) return false
  const allowedJobs = ['python-contracts-and-eval', 'frontend-e2e', 'frontend-webmcp']
  const allowedResults = ['success', 'failure', 'cancelled', 'skipped']
  return Object.entries(metrics.required_jobs as Record<string, unknown>)
    .every(([name, result]) => allowedJobs.includes(name) && allowedResults.includes(String(result)))
}

function isPullStatus(value: unknown): value is PullRequestStatus {
  if (!value || typeof value !== 'object') return false
  const pr = value as Partial<PullRequestStatus>
  return Number.isSafeInteger(pr.number) && typeof pr.title === 'string' && pr.title.length <= 240 &&
    (pr.state === 'open' || pr.state === 'closed') && typeof pr.updated_at === 'string' &&
    !Number.isNaN(Date.parse(pr.updated_at)) && typeof pr.html_url === 'string' &&
    /^https:\/\/github\.com\/camiloavilacm\/QualityOps-AI\/pull\/\d+$/.test(pr.html_url) &&
    typeof pr.head_sha === 'string' && /^[0-9a-f]{40}$/i.test(pr.head_sha) &&
    Array.isArray(pr.checks) && pr.checks.every((check) => check && typeof check.name === 'string' && check.name.length <= 120 &&
      ['queued', 'in_progress', 'completed', 'unknown'].includes(check.status) &&
      (check.conclusion === null || typeof check.conclusion === 'string') && githubUrl(check.details_url)) &&
    validMetrics(pr.metrics, pr.head_sha) && typeof pr.metricsUnavailable === 'boolean' &&
    (pr.metrics === null ? pr.metricsUnavailable : !pr.metricsUnavailable) &&
    (pr.runUrl === null || githubUrl(pr.runUrl))
}

function isSnapshot(value: unknown): value is StatusSnapshot {
  if (!value || typeof value !== 'object') return false
  const snapshot = value as Partial<StatusSnapshot>
  return typeof snapshot.fetchedAt === 'string' && !Number.isNaN(Date.parse(snapshot.fetchedAt)) &&
    Array.isArray(snapshot.prs) && snapshot.prs.every(isPullStatus)
}

export async function fetchGitHubStatusSnapshot(): Promise<StatusSnapshot> {
  let response: Response
  try {
    response = await fetch(new URL('github-status.json', window.location.href), {
      credentials: 'omit',
      cache: 'no-store',
    })
  } catch {
    throw new GitHubStatusError('The published GitHub status snapshot could not be reached. Campaign and evaluation data remain available.')
  }
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  const body = await response.text().catch(() => '')
  if (response.status === 404 || contentType.includes('text/html')) {
    throw new GitHubStatusError('No GitHub status snapshot is available in this build. Generate one with the documented snapshot command or run the Pages workflow.')
  }
  if (!response.ok) {
    throw new GitHubStatusError(`GitHub status snapshot request failed (${response.status}). Campaign and evaluation data remain available.`)
  }
  let value: unknown = null
  try { value = JSON.parse(body) } catch { /* Invalid snapshot is reported below. */ }
  if (!isSnapshot(value)) {
    throw new GitHubStatusError('The GitHub status snapshot is invalid. Campaign and evaluation data remain available.')
  }
  return value
}
