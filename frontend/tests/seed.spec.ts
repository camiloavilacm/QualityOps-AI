import { expect, test } from './fixtures/dashboard'

test.describe('Test group', () => {
  test('seed', async ({ page }) => {
    await page.route('**/github-status.json', async statusRoute => await statusRoute.fulfill({ json: { fetchedAt: '2026-11-30T12:00:00Z', prs: [] } }))
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Project overview' })).toBeVisible()
    await expect(page.locator('.overview-link')).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Reload snapshot' })).toBeVisible()
  })
})
