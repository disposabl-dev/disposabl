import { describe, expect, test as base } from 'e2e'
import type config from '../e2e.config.ts'

const test = base.extend<{}, {}, typeof config>()

describe('store previews and publishing docs', () => {
  test('publishing guide renders at /docs/publishing', async ({ app, screen }) => {
    await app.open('/docs/publishing')

    await expect(
      screen.getByRole('heading', { name: /App Store & Google Play Publishing/i }),
    ).toBeVisible()
  })

  test('live App Store preview hides unsubmitted caution and opens/closes pending ! diff popover', async ({
    app,
    screen,
  }) => {
    await app.open('/apps/snowglobe-3d/stores/app-store?demo=1')

    await expect(screen.getByRole('heading', { name: /SnowGlobe 3D/i })).toBeVisible()
    await expect(screen.getByText(/Live on App Store/i)).toBeVisible()
    await expect(screen.getByText(/This app needs to be submitted to make it live/i)).not.toBeVisible()

    // Interactive check: open & close the pending ! indicator popover
    const pendingBtn = screen.getByRole('button', { name: /Pending update for Promotional Text/i })
    await expect(pendingBtn).toBeVisible()
    await pendingBtn.tap()

    const popover = screen.getByRole('dialog', {
      name: /Pending update details for Promotional Text/i,
    })
    await expect(popover).toBeVisible()
    await expect(popover.getByText(/^Dry-run passed$/i)).toBeVisible()

    // Click again to toggle closed
    await pendingBtn.tap()
    await expect(popover).not.toBeVisible()
  })

  test('unsubmitted Play Store preview shows caution callout and opens Submission Guide dialog', async ({
    app,
    screen,
  }) => {
    await app.open('/apps/snowglobe-3d/stores/play-store?demo=1')

    await expect(screen.getByRole('heading', { name: /SnowGlobe 3D/i })).toBeVisible()
    await expect(
      screen.getByText(/This app needs to be submitted to make it live/i),
    ).toBeVisible()

    // Interactive check: open Submission Guide dialog
    await screen.getByRole('button', { name: /Submit to Google Play/i }).tap()
    await expect(screen.getByRole('heading', { name: /Submit to Google Play/i })).toBeVisible()
    await expect(screen.getByText(/disposabl publish connect/i)).toBeVisible()
  })
})
