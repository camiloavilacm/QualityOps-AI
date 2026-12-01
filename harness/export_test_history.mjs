import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_FILE_BYTES = 16 * 1024 * 1024
const SAFE_ID = /^[A-Z0-9][A-Z0-9._-]{0,63}$/
const SAFE_SHA = /^[0-9a-f]{40}$/

function readJson(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES)
    throw new Error('test report must be a bounded regular JSON file')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function parseArgs(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    if (!key?.startsWith('--') || !argv[index + 1] || values.has(key)) throw new Error('invalid arguments')
    values.set(key, argv[index + 1])
  }
  for (const key of ['--publication', '--output']) if (!values.has(key)) throw new Error(`${key} is required`)
  return values
}

function executions(report) {
  const rows = []
  function visit(suites, titles = [], file = '') {
    for (const suite of suites || []) {
      const nextFile = suite.file || file
      const nextTitles = suite.file && !file ? titles : [...titles, suite.title]
      for (const spec of suite.specs || []) {
        for (const test of spec.tests || []) rows.push({
          file: 'tests/' + (spec.file || nextFile).replaceAll('\\', '/').replace(/^.*\/tests\//, '').replace(/^tests\//, ''),
          titles: [...nextTitles, spec.title],
          project: test.projectName,
          test,
        })
      }
      visit(suite.suites, nextTitles, nextFile)
    }
  }
  if (!Array.isArray(report.suites) || !Array.isArray(report.errors))
    throw new Error('Playwright report is invalid')
  visit(report.suites)
  return { rows, hasRunnerErrors: report.errors.length > 0 }
}

function collectProject(publication, projectName, reportPath, contract) {
  const fullReportPath = path.join(publication, reportPath)
  const report = fs.existsSync(fullReportPath) ? readJson(fullReportPath) : null
  const { rows: reportRows, hasRunnerErrors } = report ? executions(report) : { rows: [], hasRunnerErrors: true }
  const expected = new Map(contract.map(test => [JSON.stringify([test.file, test.titles]), test]))
  const seen = new Set()
  const results = []
  for (const row of reportRows) {
    if (row.project !== projectName) continue
    const key = JSON.stringify([row.file, row.titles])
    const accepted = expected.get(key)
    if (!accepted || seen.has(key)) throw new Error('test report contains an unexpected or duplicate test identity')
    seen.add(key)
    const attempts = row.test.results
    if (!Array.isArray(attempts)) throw new Error('test result attempts are invalid')
    const final = attempts.at(-1)
    const allowed = new Set(['passed', 'failed', 'skipped', 'timedOut', 'interrupted'])
    if (final && (!allowed.has(final.status) || !Number.isSafeInteger(final.duration) || final.duration < 0))
      throw new Error('test result status or duration is invalid')
    results.push({
      test_id: accepted.id,
      name: accepted.titles.at(-1),
      project: projectName,
      suite: accepted.file,
      status: final?.status || 'missing',
      duration_ms: final?.duration || 0,
      retry_count: Math.max(0, attempts.length - 1),
      attempt_statuses: attempts.map(attempt => {
        if (!allowed.has(attempt.status)) throw new Error('test attempt status is invalid')
        return attempt.status
      }),
    })
  }
  for (const [key, accepted] of expected) if (!seen.has(key)) results.push({
    test_id: accepted.id,
    name: accepted.titles.at(-1),
    project: projectName,
    suite: accepted.file,
    status: 'missing',
    duration_ms: 0,
    retry_count: 0,
    attempt_statuses: [],
  })
  return { tests: results, incomplete: hasRunnerErrors || results.some(row => row.status === 'missing') }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const publication = path.resolve(args.get('--publication'))
  const output = path.resolve(args.get('--output'))
  const runId = process.env.GITHUB_RUN_ID
  const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT)
  const commitSha = process.env.TEST_HISTORY_COMMIT_SHA
  const startedAt = process.env.TEST_HISTORY_STARTED_AT
  if (!/^\d{1,20}$/.test(runId || '') || !Number.isSafeInteger(runAttempt) || runAttempt < 1 ||
      !SAFE_SHA.test(commitSha || '') || !Number.isFinite(Date.parse(startedAt || '')))
    throw new Error('run ID, attempt, exact commit SHA, and valid start time are required')

  const policy = readJson(path.join(ROOT, 'harness/pr-verification-policy.json'))
  const projects = [
    collectProject(publication, 'chromium', 'container/e2e/report.json', policy.projects.chromium),
    collectProject(publication, 'chromium-webmcp', 'container/webmcp/report.json', policy.projects['chromium-webmcp']),
  ]
  const tests = projects.flatMap(project => project.tests).sort((a, b) => a.test_id.localeCompare(b.test_id))
  const expectedTotal = policy.projects.chromium.length + policy.projects['chromium-webmcp'].length
  const counts = { passed: 0, failed: 0, skipped: 0, missing: 0, total: expectedTotal }
  for (const row of tests) {
    if (row.status === 'missing') counts.missing++
    else {
      if (row.status === 'passed') counts.passed++
      else if (row.status === 'skipped') counts.skipped++
      else counts.failed++
    }
  }
  const run = {
    run_id: runId,
    run_attempt: runAttempt,
    commit_sha: commitSha,
    started_at: new Date(startedAt).toISOString(),
    conclusion: projects.some(project => project.incomplete) ? 'incomplete' : counts.failed ? 'failure' : 'success',
    counts,
  }
  const value = {
    schema_version: '1.0',
    generated_at: new Date().toISOString(),
    runs: [run],
    tests: tests.map(row => ({ ...row, run_id: runId, run_attempt: runAttempt })),
  }
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, JSON.stringify(value, null, 2) + '\n', { mode: 0o644 })
  console.log(`Wrote sanitized outcomes for ${tests.length} tests from workflow run ${runId}.`)
}

try { main() } catch (error) {
  console.error(JSON.stringify({ result: 'FAIL', reason: error.message }))
  process.exitCode = 1
}
