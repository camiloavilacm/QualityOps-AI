import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const source = await readFile(new URL('../src/github-status.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const client = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)
const shaA = 'a'.repeat(40)
const shaB = 'b'.repeat(40)
const response = (body, status = 200, headers = {}) => new Response(body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const pull = (number, state, sha, updated = '2026-11-30T12:00:00Z') => ({ number, title: `Pull ${number}`, state, updated_at: updated, html_url: `https://github.com/camiloavilacm/QualityOps-AI/pull/${number}`, head: { sha } })

function storedZip(name, content) {
  const filename = new TextEncoder().encode(name)
  const payload = new TextEncoder().encode(content)
  const local = new Uint8Array(30 + filename.length + payload.length)
  const lv = new DataView(local.buffer)
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 0, true)
  lv.setUint32(18, payload.length, true); lv.setUint32(22, payload.length, true); lv.setUint16(26, filename.length, true)
  local.set(filename, 30); local.set(payload, 30 + filename.length)
  const central = new Uint8Array(46 + filename.length)
  const cv = new DataView(central.buffer)
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true)
  cv.setUint32(20, payload.length, true); cv.setUint32(24, payload.length, true); cv.setUint16(28, filename.length, true)
  central.set(filename, 46)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true)
  ev.setUint32(12, central.length, true); ev.setUint32(16, local.length, true)
  const archive = new Uint8Array(local.length + central.length + end.length)
  archive.set(local); archive.set(central, local.length); archive.set(end, local.length + central.length)
  return archive
}

test('orders all open PRs before ten recently updated closed PRs and binds checks and metrics to each head commit', async () => {
  const open = [pull(1, 'open', shaA), pull(2, 'open', shaB)]
  const closed = Array.from({ length: 10 }, (_, index) => pull(100 + index, 'closed', `${(index + 1).toString(16).repeat(40).slice(0, 40)}`, `2026-11-${String(30 - index).padStart(2, '0')}T12:00:00Z`))
  const calls = []
  const summary = {
    run_id: 9001, commit_sha: shaA, run_started_at: '2026-11-30T11:00:00Z', completed_at: '2026-11-30T11:04:00Z',
    duration_seconds: 240, conclusion: 'success',
    required_jobs: { 'python-contracts-and-eval': 'success', 'frontend-e2e': 'success', 'frontend-webmcp': 'success' },
    test_counts: { passed: 18, failed: 0, skipped: 1, total: 19 },
  }
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    const parsed = new URL(String(url))
    if (parsed.pathname.endsWith('/pulls')) return response(parsed.searchParams.get('state') === 'open' ? open : closed)
    if (parsed.pathname.includes('/check-runs')) {
      const sha = parsed.pathname.split('/').at(-2)
      return response({ check_runs: [
        { name: sha === shaA ? 'required-pass' : 'required-pending', status: sha === shaA ? 'completed' : 'in_progress', conclusion: sha === shaA ? 'success' : null, html_url: `https://github.com/camiloavilacm/QualityOps-AI/actions/runs/${sha === shaA ? 9001 : 9002}` },
        { name: 'required-fail', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
      ] })
    }
    if (parsed.pathname.endsWith('/actions/runs')) {
      const sha = parsed.searchParams.get('head_sha')
      return response({ workflow_runs: sha === shaA ? [{ id: 9001, head_sha: shaA, created_at: '2026-11-30T11:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' }] : [] })
    }
    if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: [{ id: 55, name: 'qualityops-ci-summary', expired: false }] })
    if (parsed.pathname.endsWith('/55/zip')) return response(storedZip('summary.json', JSON.stringify(summary)))
    throw new Error(`Unexpected request: ${url}`)
  }
  const snapshot = await client.fetchGitHubStatus()
  assert.deepEqual(snapshot.prs.map(pr => pr.number), [1, 2, ...closed.map(pr => pr.number)])
  assert.equal(snapshot.prs[0].checks[0].name, 'required-pass')
  assert.equal(snapshot.prs[0].checks[1].conclusion, 'failure')
  assert.equal(snapshot.prs[1].checks[0].name, 'required-pending')
  assert.equal(snapshot.prs[0].metrics.run_id, 9001)
  assert.equal(snapshot.prs[1].metrics, null)
  assert.equal(snapshot.prs[0].runUrl, 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001')
  assert.ok(calls.some(call => call.url.includes('/pulls?state=closed&sort=updated&direction=desc&per_page=10')))
  assert.ok(calls.every(call => call.options.credentials === 'omit'))
  assert.ok(calls.every(call => !Object.keys(call.options.headers ?? {}).some(key => key.toLowerCase() === 'authorization')))
})

test('treats expired and malformed report artifacts as unavailable metrics', async () => {
  const one = pull(3, 'open', shaA)
  globalThis.fetch = async url => {
    const parsed = new URL(String(url))
    if (parsed.pathname.endsWith('/pulls')) return response(parsed.searchParams.get('state') === 'open' ? [one] : [])
    if (parsed.pathname.includes('/check-runs')) return response({ check_runs: [] })
    if (parsed.pathname.endsWith('/actions/runs')) return response({ workflow_runs: [{ id: 9001, head_sha: shaA, created_at: '2026-11-30T11:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' }] })
    if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: [{ id: 55, name: 'qualityops-ci-summary', expired: true }] })
    throw new Error(`Expired artifact should not be downloaded: ${url}`)
  }
  const expired = await client.fetchGitHubStatus()
  assert.equal(expired.prs[0].metricsUnavailable, true)

  globalThis.fetch = async url => {
    const parsed = new URL(String(url))
    if (parsed.pathname.endsWith('/pulls')) return response(parsed.searchParams.get('state') === 'open' ? [one] : [])
    if (parsed.pathname.includes('/check-runs')) return response({ check_runs: [] })
    if (parsed.pathname.endsWith('/actions/runs')) return response({ workflow_runs: [{ id: 9001, head_sha: shaA, created_at: '2026-11-30T11:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' }] })
    if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: [{ id: 55, name: 'qualityops-ci-summary', expired: false }] })
    if (parsed.pathname.endsWith('/55/zip')) return response(new Uint8Array([1, 2, 3]))
    throw new Error(`Unexpected request: ${url}`)
  }
  const malformed = await client.fetchGitHubStatus()
  assert.equal(malformed.prs[0].metrics, null)
  assert.equal(malformed.prs[0].metricsUnavailable, true)

  const inconsistentSummary = {
    run_id: 9001, commit_sha: shaA, run_started_at: '2026-11-30T11:00:00Z', completed_at: '2026-11-30T11:00:03Z',
    duration_seconds: 3, conclusion: 'success', required_jobs: {},
    test_counts: { passed: 2, failed: 0, skipped: 0, total: 3 },
  }
  globalThis.fetch = async url => {
    const parsed = new URL(String(url))
    if (parsed.pathname.endsWith('/pulls')) return response(parsed.searchParams.get('state') === 'open' ? [one] : [])
    if (parsed.pathname.includes('/check-runs')) return response({ check_runs: [] })
    if (parsed.pathname.endsWith('/actions/runs')) return response({ workflow_runs: [{ id: 9001, head_sha: shaA, created_at: '2026-11-30T11:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' }] })
    if (parsed.pathname.endsWith('/artifacts')) return response({ artifacts: [{ id: 55, name: 'qualityops-ci-summary', expired: false }] })
    if (parsed.pathname.endsWith('/55/zip')) return response(storedZip('summary.json', JSON.stringify(inconsistentSummary)))
    throw new Error(`Unexpected request: ${url}`)
  }
  const inconsistent = await client.fetchGitHubStatus()
  assert.equal(inconsistent.prs[0].metrics, null)
  assert.equal(inconsistent.prs[0].metricsUnavailable, true)
})

test('surfaces GitHub rate limiting without hiding the distinction from a missing report', async () => {
  globalThis.fetch = async () => response({ message: 'rate limit' }, 403, { 'x-ratelimit-remaining': '0' })
  await assert.rejects(client.fetchGitHubStatus(), /rate limit reached/i)
})

test('uses an optional read-only token for snapshot generation while keeping the default unauthenticated', async () => {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    return response([])
  }
  const snapshot = await client.fetchGitHubStatus('snapshot-test-token')
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.options.headers.Authorization === 'Bearer snapshot-test-token'))
  assert.ok(calls.every(call => call.options.credentials === 'omit'))
  assert.ok(!JSON.stringify(snapshot).includes('snapshot-test-token'))
})

test('does not label an unrelated forbidden response as a rate limit', async () => {
  globalThis.fetch = async () => response({ message: 'resource access denied' }, 403, { 'x-ratelimit-remaining': '12' })
  await assert.rejects(client.fetchGitHubStatus(), /request failed \(403\)/i)
})

test('snapshot generator stops without a token before making requests', () => {
  const script = fileURLToPath(new URL('./generate-github-status.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_TOKEN: '' },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /GITHUB_TOKEN is required/i)
  assert.doesNotMatch(result.stdout + result.stderr, /snapshot-test-token/)
})
