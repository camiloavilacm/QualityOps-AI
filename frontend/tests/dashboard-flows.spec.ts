import { expect, test } from './fixtures/dashboard'

test.describe('Dashboard multi-view showcase flows', () => {
  test('overview loads public PR checks and refreshes status manually', async ({ page }) => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/pulls?state=open**', async openRoute => await openRoute.fulfill({ json: [{ number: 41, title: 'Dashboard status', state: 'open', updated_at: '2026-11-30T12:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/pull/41', head: { sha } }] }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/pulls?state=closed**', async closedRoute => await closedRoute.fulfill({ json: [] }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/check-runs**', async checksRoute => await checksRoute.fulfill({ json: { check_runs: [
      { name: 'required-pass', status: 'completed', conclusion: 'success', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/41' },
      { name: 'required-pending', status: 'in_progress', conclusion: null, html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/42' },
    ] } }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/actions/runs?head_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa**', async runsRoute => await runsRoute.fulfill({ json: { workflow_runs: [] } }))

    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Project overview' })).toBeVisible()
    const row = page.getByRole('row').filter({ hasText: 'Dashboard status' })
    await expect(row).toContainText('required-pass')
    await expect(row).toContainText('required-pending')
    await expect(row).toContainText('Metrics unavailable')
    await expect(page.getByText(/Last fetched/)).toBeVisible()
    await page.getByRole('button', { name: 'Refresh status' }).click()
    await expect(row).toContainText('required-pass')
  })

  test('overview renders commit-matched summary metrics and pass, fail, and pending checks', async ({ page }) => {
    const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/pulls?state=open**', async openRoute => await openRoute.fulfill({ json: [{ number: 42, title: 'Report-backed run', state: 'open', updated_at: '2026-11-30T12:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/pull/42', head: { sha } }] }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/pulls?state=closed**', async closedRoute => await closedRoute.fulfill({ json: [] }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/check-runs**', async checksRoute => await checksRoute.fulfill({ json: { check_runs: [
      { name: 'passing-check', status: 'completed', conclusion: 'success', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
      { name: 'failing-check', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
      { name: 'pending-check', status: 'in_progress', conclusion: null, html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' },
    ] } }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/actions/runs?head_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa**', async runsRoute => await runsRoute.fulfill({ json: { workflow_runs: [{ id: 9001, head_sha: sha, created_at: '2026-11-30T11:00:00Z', html_url: 'https://github.com/camiloavilacm/QualityOps-AI/actions/runs/9001' }] } }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/actions/runs/9001/artifacts**', async artifactsRoute => await artifactsRoute.fulfill({ json: { artifacts: [{ id: 500, name: 'qualityops-ci-summary', expired: false }] } }))
    await page.route('https://api.github.com/repos/camiloavilacm/QualityOps-AI/actions/artifacts/500/zip', async zipRoute => await zipRoute.fulfill({ path: 'scripts/fixtures/github-summary.zip', contentType: 'application/zip' }))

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

  test('GitHub rate limit leaves recorded campaign and evaluation views available', async ({ page }) => {
    await page.route('https://api.github.com/**', async limitedRoute => await limitedRoute.fulfill({
      status: 403,
      headers: { 'x-ratelimit-remaining': '0' },
      json: { message: 'rate limit' },
    }))
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText('rate limit reached')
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
})
