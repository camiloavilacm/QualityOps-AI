import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const policy = JSON.parse(fs.readFileSync(path.join(root, 'harness/pr-verification-policy.json'), 'utf8'))
const script = path.join(root, 'harness/export_test_history.mjs')

function reportFor(projectName, rows, status = 'passed') {
  const grouped = new Map()
  for (const test of rows) {
    const suiteTitle = test.titles.length > 1 ? test.titles[0] : ''
    const testTitle = test.titles.at(-1)
    if (!grouped.has(test.file)) grouped.set(test.file, new Map())
    const files = grouped.get(test.file)
    if (!files.has(suiteTitle)) files.set(suiteTitle, [])
    files.get(suiteTitle).push({
      title: testTitle,
      file: `/repo/frontend/${test.file}`,
      tests: [{ projectName, results: [{ status, retry: 0, duration: 123 }], status: 'expected' }],
    })
  }
  return {
    errors: [],
    suites: [...grouped].map(([file, suites]) => ({
      title: path.basename(file),
      file: `/repo/frontend/tests/${file}`,
      specs: suites.get('') || [],
      suites: [...suites].filter(([title]) => title).map(([title, specs]) => ({ title, specs })),
    })),
  }
}

function runExport({ project = 'chromium', rows = policy.projects.chromium, status = 'passed', omitWebmcp = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualityops-test-history-'))
  try {
    const publication = path.join(dir, 'publication')
    fs.mkdirSync(path.join(publication, 'container/e2e'), { recursive: true })
    fs.mkdirSync(path.join(publication, 'container/webmcp'), { recursive: true })
    fs.writeFileSync(path.join(publication, 'container/e2e/report.json'), JSON.stringify(reportFor(
      'chromium', project === 'chromium' ? rows : policy.projects.chromium, status)))
    if (!omitWebmcp) fs.writeFileSync(path.join(publication, 'container/webmcp/report.json'), JSON.stringify(reportFor(
      'chromium-webmcp', project === 'chromium-webmcp' ? rows : policy.projects['chromium-webmcp'], status)))
    const output = path.join(dir, 'out/test-history.json')
    const env = {
      ...process.env,
      GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '2',
      TEST_HISTORY_COMMIT_SHA: 'a'.repeat(40), TEST_HISTORY_STARTED_AT: '2026-01-02T03:04:05Z',
    }
    const result = spawnSync(process.execPath, [script, '--publication', publication, '--output', output],
      { cwd: root, env, encoding: 'utf8' })
    return { result, output: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

const passing = runExport()
assert.equal(passing.result.status, 0, passing.result.stderr)
assert.equal(passing.output.schema_version, '1.0')
assert.equal(passing.output.runs[0].counts.total,
  policy.projects.chromium.length + policy.projects['chromium-webmcp'].length)
assert.equal(passing.output.runs[0].counts.passed, passing.output.runs[0].counts.total)
assert.equal(passing.output.tests[0].test_id, 'DASH-001')
assert.deepEqual(Object.keys(passing.output.tests[0]).sort(),
  ['attempt_statuses', 'duration_ms', 'name', 'project', 'retry_count', 'run_attempt', 'run_id', 'status', 'suite', 'test_id'].sort())
assert.equal(JSON.stringify(passing.output).includes('attachments'), false)
assert.equal(JSON.stringify(passing.output).includes('error'), false)

const failure = runExport({ status: 'failed' })
assert.equal(failure.result.status, 0, failure.result.stderr)
assert.equal(failure.output.runs[0].conclusion, 'failure')
assert.equal(failure.output.runs[0].counts.failed, passing.output.runs[0].counts.total)

const unexpected = runExport({ rows: [...policy.projects.chromium, {
  id: 'UNAPPROVED', file: 'tests/other.spec.ts', titles: ['Unreviewed', 'must be rejected'],
}] })
assert.notEqual(unexpected.result.status, 0)
assert.match(unexpected.result.stderr, /unexpected or duplicate test identity/)

const missing = runExport({ rows: policy.projects.chromium.slice(1) })
assert.equal(missing.result.status, 0, missing.result.stderr)
assert.equal(missing.output.runs[0].conclusion, 'incomplete')
assert.equal(missing.output.runs[0].counts.missing, 1)

const missingProject = runExport({ omitWebmcp: true })
assert.equal(missingProject.result.status, 0, missingProject.result.stderr)
assert.equal(missingProject.output.runs[0].conclusion, 'incomplete')
assert.equal(missingProject.output.runs[0].counts.missing, policy.projects['chromium-webmcp'].length)

console.log('PASS sanitized history export, failed-result preservation, and identity completeness checks')
