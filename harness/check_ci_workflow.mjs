import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function validateWorkflow(source, dependabot) {
  assert.match(source, /^name: Offline Verification CI$/m)
  assert.match(source, /^  pull_request:\s*$/m)
  assert.match(source, /^  push:\s*$/m)
  assert.match(source, /^permissions:\n  contents: read\s*$/m)
  assert.match(source, /^concurrency:\n  group: offline-.*\n  cancel-in-progress: true\s*$/m)
  assert.doesNotMatch(source, /^\s+paths(?:-ignore)?:/m, 'Verification triggers cannot filter paths')
  assert.doesNotMatch(source, /^\s+continue-on-error:\s*(?:true|\$\{)/m)
  assert.doesNotMatch(source, /^\s*pull_request_target\s*:/m, 'Privileged workflow trigger')
  assert.doesNotMatch(source, /(?:\|\|\s*(?:true|echo)|--pass-with-no-tests)/)
  const actionPins = [...source.matchAll(/^\s+uses:\s+[^\s@]+@([^\s#]+)(?:\s+#.*)?$/gm)]
  assert.ok(actionPins.length >= 4, 'Expected reviewed actions')
  assert.ok(actionPins.every(match => /^[0-9a-f]{40}$/.test(match[1])), 'Every action must use a full commit SHA')
  for (const action of ['actions/checkout@', 'actions/setup-python@', 'actions/setup-node@', 'actions/upload-artifact@'])
    assert.ok(source.includes(action), `Missing required action ${action}`)
  assert.equal((source.match(/^  python-contracts-and-eval:\s*$/gm) ?? []).length, 1)
  assert.equal((source.match(/^  frontend-e2e:\s*$/gm) ?? []).length, 1)
  assert.equal((source.match(/^  frontend-webmcp:\s*$/gm) ?? []).length, 1)
  const webmcpJob = source.split(/^  frontend-webmcp:\s*$/m)[1]?.split(/^  [a-z][a-z0-9-]*:\s*$/m)[0] || ''
  const summaryJob = source.split(/^  publish-ci-summary:\s*$/m)[1] || ''
  assert.match(webmcpJob, /run_pr_verification\.mjs --bootstrap --stage 4 --verifier-revision/)
  assert.match(webmcpJob, /path: harness\/artifacts\/container-stage4\/publication\//)
  assert.match(webmcpJob, /test_export_test_history\.mjs/)
  assert.match(webmcpJob, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/,
    'Per-test history is published only from trusted main-branch runs')
  assert.match(webmcpJob, /name: qualityops-test-history-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(webmcpJob, /retention-days: 90/)
  assert.match(summaryJob, /CI_COMMIT_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/,
    'Published test counts must bind to the exact PR head revision')
  assert.ok(source.includes('persist-credentials: false'), 'Checkout credentials must not persist')
  for (const command of [
    'python -B harness/checks.py contracts',
    'harness.test_collect_test_history',
    'frontend.scripts.test_ci_counting',
    'backend.ingestion.test_importer backend.gate.test_gate',
    'backend.investigator.test_investigator backend.investigator.test_retrieval',
    'discover -s evaluators -p test_evaluate.py',
    'tests/test_vertical_slice.py',
    'frontend/scripts/export_mixed.py --check',
    'frontend/scripts/export_showcase.py --check',
  ]) assert.ok(source.includes(command), `Missing offline check: ${command}`)
  assert.match(source, /run_counted_unittest\.py/)
  assert.match(source, /aggregate_test_counts\.py[\s\S]*?--count-file test-counts\/pr-verification\.json/)
  assert.match(source, /run_pr_verification\.mjs --bootstrap --stage 3/)
  assert.match(source, /id: stage3[\s\S]*?if: always\(\) && steps\.stage3\.outcome == 'success'/,
    'Red-team evidence upload must not fail a job when Stage 3 stops before producing it')
  assert.match(source, /run_pr_verification\.mjs --bootstrap --stage 4/)
  assert.match(source, /path: harness\/artifacts\/container-stage3\/publication\//)
  assert.match(source, /path: harness\/artifacts\/container-stage3\/publication\/container\/red-team\/publication\//)
  assert.match(source, /retention-days: 7/)
  assert.match(source, /if-no-files-found: error/)
  assert.match(dependabot, /^version: 2$/m)
  assert.match(dependabot, /package-ecosystem:\s*["']?github-actions["']?/)
  assert.match(dependabot, /schedule:\n\s+interval:\s*["']?weekly["']?/)
  return { result: 'PASS', action_count: actionPins.length }
}

export function validatePagesWorkflow(source) {
  assert.match(source, /^on:\n  workflow_dispatch:\s*$/m, 'Pages publication remains explicitly triggered')
  assert.match(source, /^    if: github\.ref == 'refs\/heads\/main'$/m, 'Pages build must be restricted to main')
  const buildJob = source.split(/^  build:\s*$/m)[1]?.split(/^  deploy:\s*$/m)[0] || ''
  const deployJob = source.split(/^  deploy:\s*$/m)[1] || ''
  assert.match(buildJob, /^    permissions:\n      actions: read\n      checks: read\n      contents: read$/m,
    'Artifact collection uses read-only job permissions')
  assert.match(buildJob, /collect_test_history\.py --output frontend\/public\/test-history\.json --days 90/)
  assert.match(buildJob, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/)
  assert.doesNotMatch(buildJob, /^\s+contents:\s*write\s*$/m, 'Build job must not have repository write access')
  assert.match(deployJob, /^    permissions:\n      pages: write\n      id-token: write$/m,
    'Only the protected Pages deployment job can publish the site')
  assert.ok(source.includes('npm --prefix frontend run build'), 'Static dashboard must be built after collecting sanitized data')
  return { result: 'PASS' }
}

async function main() {
  try {
    const result = validateWorkflow(await readFile(resolve(root, '.github/workflows/ci.yml'), 'utf8'),
      await readFile(resolve(root, '.github/dependabot.yml'), 'utf8'))
    console.log(JSON.stringify(result))
  } catch (error) {
    console.error(JSON.stringify({ result: 'FAIL', reason: error.message }))
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
