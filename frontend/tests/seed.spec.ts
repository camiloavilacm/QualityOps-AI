import { expect, test } from './fixtures/dashboard'

test.describe('Test group', () => {
  test('seed', async ({ page }) => {
    await page.route('https://api.github.com/**', async statusRoute => await statusRoute.fulfill({ json: [] }))
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Project overview' })).toBeVisible()
    await expect(page.locator('.overview-link')).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Refresh status' })).toBeVisible()
  })
})
