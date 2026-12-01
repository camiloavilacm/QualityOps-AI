import { expect, test } from './fixtures/dashboard'

test.describe('Dashboard multi-view showcase flows', () => {
  test('overview loads public PR snapshot and reloads it manually', async ({ page }) => {
    await page.route('**/github-status.json', async snapshotRoute => await snapshotRoute.fulfill({ json: {
      fetchedAt: '2026-11-30T12:00:00Z', prs: [{
        number: 41,
        title: 'Dashboard status',
        state: 'open',
        updated_at: '2026-11-30T12:00:00Z',
        html_url: 'https://github.com/camiloavilacm/QualityOps-AI/pull/41',
        head_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        checks: [
          { name: 'required-pass', status: 'completed', conclusion: 'success', details_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/41' },
          { name: 'required-pending', status: 'in_progress', conclusion: null, details_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/42' },
        ],
        metrics: null,
        metricsUnavailable: true,
        runUrl: null,
      }],
    } }))

    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Project overview' })).toBeVisible()
    const row = page.getByRole('row').filter({ hasText: 'Dashboard status' })
    await expect(row).toContainText('required-pass')
    await expect(row).toContainText('required-pending')
    await expect(row).toContainText('Metrics unavailable')
    await expect(page.getByText(/Snapshot generated/)).toBeVisible()
    await page.getByRole('button', { name: 'Reload snapshot' }).click()
    await expect(row).toContainText('required-pass')
  })

  test('overview renders commit-matched summary metrics and pass, fail, and pending checks', async ({ page }) => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    await page.route('**/github-status.json', async snapshotRoute => await snapshotRoute.fulfill({ json: {
      fetchedAt: '2026-11-30T12:00:00Z',
      prs: [{
        number: 42,
        title: 'Report-backed run',
        state: 'open',
        updated_at: '2026-11-30T12:00:00Z',
        html_url: 'https://github.com/camiloavilacm/QualityOps-AI/pull/42',
        head_sha: sha,
        checks: [
          { name: 'passing-check', status: 'completed', conclusion: 'success', details_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
          { name: 'failing-check', status: 'completed', conclusion: 'failure', details_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
          { name: 'pending-check', status: 'in_progress', conclusion: null, details_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
        ],
        metrics: {
        run_id: 9001,
        commit_sha: sha,
        run_started_at: '2026-11-30T11:00:00Z',
        completed_at: '2026-11-30T11:04:00Z',
        duration_seconds: 240,
        conclusion: 'failure',
        required_jobs: { 'python-contracts-and-eval': 'success', 'frontend-e2e': 'failure', 'frontend-webmcp': 'success' },
        test_counts: { passed: 8, failed: 1, skipped: 0, total: 9 },
      },
      metricsUnavailable: false,
      runUrl: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001',
      }],
    } }))

    await page.goto('/')
    const row = page.getByRole('row').filter({ hasText: 'Report-backed run' })
    await expect(row).toContainText('passing-check')
    await expect(row).toContainText('failing-check')
    await expect(row).toContainText('pending-check')
    await expect(row).toContainText('failure')
    await expect(row).toContainText('240s')
    await expect(row).toContainText('8 passed, 1 failed, 0 skipped')
    await expect(row.getByRole('link', { name: 'View workflow run ↗' })).toHaveAttribute('href', 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001')
  })

  test('published status snapshot avoids GitHub API rate limits and recorded views remain available', async ({ page }) => {
    await page.route('**/github-status.json', async snapshotRoute => await snapshotRoute.fulfill({ json: {
      fetchedAt: '2026-11-30T12:00:00Z',
      prs: [{
        number: 41,
        title: 'Dashboard status',
        state: 'open',
        updated_at: '2026-11-30T12:00:00Z',
        html_url: 'https://github.com/camiloavilacm/QualityOps-AI/pull/41',
        head_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        checks: [],
        metrics: null,
        metricsUnavailable: true,
        runUrl: null,
      }],
    } }))
    await page.goto('/')
    await expect(page.getByRole('row').filter({ hasText: 'Dashboard status' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Generate a fresh snapshot ↗' })).toHaveAttribute('href', 'https://github.com/camiloavilacm/QualityOps-AI/actions/workflows/pages.yml')
    await page.getByRole('link', { name: /Campaigns and CI test history/ }).click()
    await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'CI test history' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Evaluation' }).click()
    await expect(page.getByRole('heading', { name: 'Investigator Evaluation Comparison' })).toBeVisible()
  })

  test('local dev HTML fallback shows snapshot setup and keeps recorded views available', async ({ page }) => {
    await page.route('**/github-status.json', async snapshotRoute => await snapshotRoute.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body>Vite app fallback</body></html>',
    }))
    await page.goto('/')
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('No GitHub status snapshot is available in this build')
    await expect(alert).toContainText('documented snapshot command')
    await expect(page.getByRole('link', { name: 'Generate a fresh snapshot ↗' }))
      .toHaveAttribute('href', 'https://github.com/camiloavilacm/QualityOps-AI/actions/workflows/pages.yml')
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Campaigns' }).click()
    await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Evaluation' }).click()
    await expect(page.getByRole('heading', { name: 'Investigator Evaluation Comparison' })).toBeVisible()
  })

  test('missing status JSON 404 shows snapshot setup and keeps recorded views available', async ({ page }) => {
    await page.route('**/github-status.json', async snapshotRoute => await snapshotRoute.fulfill({
      status: 404,
      json: { message: 'Not found' },
    }))
    await page.goto('/')
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('No GitHub status snapshot is available in this build')
    await expect(page.getByRole('link', { name: 'Generate a fresh snapshot ↗' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Campaigns' }).click()
    await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible()
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Evaluation' }).click()
    await expect(page.getByRole('heading', { name: 'Investigator Evaluation Comparison' })).toBeVisible()
  })

  test('passing campaign displays ELIGIBLE with complete evidence and absent investigation', async ({ page }) => {
    await page.goto('/?view=campaigns')
    await page.getByRole('link', { name: /fixture-pass/i }).click()
    await expect(page).toHaveURL(/\?campaign=fixture-pass$/)

    await expect(page.locator('.decision-value')).toHaveText('ELIGIBLE')
    const reasons = page.getByRole('region', { name: 'Decision reasons' }).getByRole('listitem')
    await expect(reasons).toHaveCount(2)
    await expect(reasons.nth(0)).toContainText('ALL_REQUIRED_PASSED')
    await expect(reasons.nth(1)).toContainText('ALL_REQUIRED_PASSED')

    await expect(page.getByRole('region', { name: 'Investigation and evaluation' }))
      .toContainText('No investigation or evaluation record is available for this fixture.')
  })

  test('partial campaign displays INCONCLUSIVE gate and INCONCLUSIVE investigation abstention', async ({ page }) => {
    await page.goto('/?campaign=fixture-partial')
    await expect(page.locator('.decision-value')).toHaveText('INCONCLUSIVE')

    const inv = page.getByRole('region', { name: 'AI failure investigation (read-only)' })
    await expect(inv.locator('.pill')).toHaveText('INCONCLUSIVE')
    await expect(inv).toContainText('Offline authored replay')
    await expect(inv).toContainText('insufficient_causal_evidence')
  })

  test('failing campaign keeps BLOCKED gate decision when investigator returns ERROR', async ({ page }) => {
    await page.goto('/?campaign=fixture-fail')
    await expect(page.locator('.decision-value')).toHaveText('BLOCKED')

    const inv = page.getByRole('region', { name: 'AI failure investigation (read-only)' })
    await expect(inv.locator('.pill')).toHaveText('ERROR')
    await expect(inv).toContainText('backend_unavailable')
  })

  test('projected defect campaign displays DIAGNOSED finding with working evidence citation anchors', async ({ page }) => {
    await page.goto('/?campaign=c-5125ee1591d8d901')
    await expect(page.locator('.decision-value')).toHaveText('NOT APPLICABLE')

    const inv = page.getByRole('region', { name: 'AI failure investigation (read-only)' })
    await expect(inv.locator('.pill')).toHaveText('DIAGNOSED')
    await expect(inv).toContainText('soft-delete-filter')
    await expect(inv).toContainText('The generated listing query had no deletion predicate')

    const citeA1 = inv.getByRole('link', { name: 'Evidence a1' })
    const citeA2 = inv.getByRole('link', { name: 'Evidence a2' })
    await expect(citeA1).toHaveAttribute('href', '#evidence-a1')
    await expect(citeA2).toHaveAttribute('href', '#evidence-a2')
    await citeA1.click()
    await expect(page).toHaveURL(/#evidence-a1$/)
  })

  test('evaluation view displays 120-trial live benchmark (BLOCKED FAIL) and offline authored comparison', async ({ page }) => {
    await page.goto('/?view=campaigns')
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Evaluation' }).click()
    await expect(page).toHaveURL(/\?view=evaluation$/)

    await expect(page.locator('.decision-value')).toHaveText('BLOCKED (FAIL)')
    await expect(page.locator('.decision')).toContainText('120 (60 baseline + 60 candidate)')

    const liveSection = page.getByRole('region', { name: /Measured Live Bedrock Benchmark/i })
    await expect(liveSection).toContainText('eu.amazon.nova-lite-v1:0')
    await expect(liveSection).toContainText('eu.anthropic.claude-haiku-4-5-20251001-v1:0')

    const offlineSection = page.getByRole('region', { name: /Offline Authored Replay/i })
    await expect(offlineSection).toContainText('authored-baseline')
    await expect(offlineSection).toContainText('authored-candidate')
  })

  test('unknown campaign query displays unavailable fallback and navigates back', async ({ page }) => {
    await page.goto('/?campaign=nonexistent')
    await expect(page.getByRole('heading', { name: 'Campaign unavailable' })).toBeVisible()
    await page.getByRole('link', { name: '← All campaigns' }).click()
    await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible()
  })

  test('test history shows per-run outcomes and flags only status changes across runs', async ({ page }) => {
    await page.route('**/test-history.json', async route => await route.fulfill({ json: {
      schema_version: 'qualityops-test-history/1',
      generated_at: '2026-12-01T10:00:00Z',
      history_window_days: 90,
      runs_without_history_artifacts: 1,
      runs: [
        { run_id: '1001', run_attempt: 1, commit_sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', started_at: '2026-11-30T10:00:00Z', conclusion: 'success', counts: { passed: 3, failed: 0, skipped: 0, missing: 0, total: 3 } },
        { run_id: '1002', run_attempt: 1, commit_sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', started_at: '2026-12-01T10:00:00Z', conclusion: 'incomplete', counts: { passed: 2, failed: 1, skipped: 0, missing: 1, total: 4 } },
      ],
      tests: [
        { run_id: '1001', run_attempt: 1, test_id: 'checkout:loads', name: 'Checkout page loads', project: 'chromium', suite: 'Checkout', status: 'passed', duration_ms: 420, retry_count: 0, attempt_statuses: ['passed'] },
        { run_id: '1002', run_attempt: 1, test_id: 'checkout:loads', name: 'Checkout page loads', project: 'chromium', suite: 'Checkout', status: 'failed', duration_ms: 800, retry_count: 1, attempt_statuses: ['failed', 'failed'] },
        { run_id: '1001', run_attempt: 1, test_id: 'search:filters', name: 'Search filters results', project: 'chromium', suite: 'Search', status: 'passed', duration_ms: 160, retry_count: 0, attempt_statuses: ['passed'] },
        { run_id: '1002', run_attempt: 1, test_id: 'search:filters', name: 'Search filters results', project: 'chromium', suite: 'Search', status: 'passed', duration_ms: 170, retry_count: 0, attempt_statuses: ['passed'] },
        { run_id: '1001', run_attempt: 1, test_id: 'login:session', name: 'Login session persists', project: 'chromium', suite: 'Login', status: 'passed', duration_ms: 520, retry_count: 1, attempt_statuses: ['failed', 'passed'] },
        { run_id: '1002', run_attempt: 1, test_id: 'login:session', name: 'Login session persists', project: 'chromium', suite: 'Login', status: 'passed', duration_ms: 310, retry_count: 0, attempt_statuses: ['passed'] },
        { run_id: '1002', run_attempt: 1, test_id: 'webmcp:report', name: 'WebMCP report published', project: 'chromium-webmcp', suite: 'WebMCP', status: 'missing', duration_ms: 0, retry_count: 0, attempt_statuses: [] },
      ],
    } }))

    await page.goto('/?view=test-history')
    await expect(page.getByRole('heading', { name: 'Test history' })).toBeVisible()
    await expect(page.getByRole('note')).toContainText('History window: 90 days. 1 workflow run was omitted because per-test artifacts were unavailable.')
    await expect(page.getByText('Possible flaky signals').locator('..')).toContainText('2')
    await expect(page.getByRole('img', { name: '2 passed, 1 failed, 0 skipped, 1 missing coverage' })).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: 'Checkout page loads' })).toHaveCount(2)
    await expect(page.getByRole('row').filter({ hasText: 'Checkout page loads' }).first()).toContainText('Outcomes varied across runs')
    await expect(page.getByRole('row').filter({ hasText: 'Login session persists' }).first()).toContainText('Retry changed outcome')
    await expect(page.getByRole('row').filter({ hasText: 'WebMCP report published' })).toContainText('Missing coverage')
    await page.getByLabel('Show').selectOption('unstable')
    await expect(page.getByRole('row').filter({ hasText: 'Checkout page loads' })).toHaveCount(2)
    await expect(page.getByRole('row').filter({ hasText: 'Search filters results' })).toHaveCount(0)
    await page.getByLabel('Search tests').fill('Search filters')
    await expect(page.getByText('No tests match this filter.')).toBeVisible()

    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Campaigns' }).click()
    await expect(page.getByRole('heading', { name: 'CI test history' })).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: 'Checkout page loads' })).toHaveCount(2)
    await expect(page.getByText('These repository-level runs are not attributed to an individual campaign fixture.')).toBeVisible()
  })

  test('missing test history shows an explicit unavailable state', async ({ page }) => {
    await page.route('**/test-history.json', async route => await route.fulfill({ status: 404, body: 'not published' }))
    await page.goto('/?view=test-history')
    await expect(page.getByRole('heading', { name: 'Test history unavailable' })).toBeVisible()
    await expect(page.getByText('No test history has been published for this build yet.')).toBeVisible()
  })
})
