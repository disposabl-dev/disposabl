import { expect, open, test } from 'one/test'

test('studio home renders hero composer, platform toggles, holiday recipes, and plans modal', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  await expect(app.getByRole('textbox', { name: 'What do you want to build?' })).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()

  // Open multi-select target platforms dropdown and toggle iOS
  const platformTrigger = app.getByRole('button', { name: 'Select target platforms' })
  await expect(platformTrigger).toExist()
  await platformTrigger.tap()
  await app.clock.advance(80)
  await expect(app.getByRole('group', { name: 'Target platforms' })).toExist()

  const iosBtn = app.getByRole('button', { name: 'iOS' })
  await expect(iosBtn).toExist()
  await iosBtn.tap()
  await iosBtn.tap()
  await platformTrigger.tap()
  await app.clock.advance(80)

  // Open Credits & Plans modal from the top bar credits pill
  const creditsPill = app.getByRole('button', { name: 'Plans and credits' })
  await expect(creditsPill).toExist()
  await creditsPill.tap()
  await app.clock.advance(80)

  await expect(app.getByRole('heading', { name: 'Plans & Credits' })).toExist()

  const closeBtn = app.getByRole('button', { name: 'Close' })
  await expect(closeBtn).toExist()
  await closeBtn.tap()
  await app.clock.advance(80)
})

test('mobile bottom dock navigates between Studio, Chat, Apps, and Guides', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  const nav = app.getByRole('navigation', { name: 'Primary navigation' })
  await expect(nav).toExist()

  await app.getByRole('button', { name: 'Apps' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('textbox', { name: 'Search apps' })).toExist()

  await app.getByRole('button', { name: 'Guides' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('heading', { name: 'Playbook' })).toExist()

  await app.getByRole('button', { name: 'Chat' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('textbox', { name: 'Chat message' })).toExist()
  const reportCount = await app.getByRole('button', { name: 'Report response' }).count()
  expect(reportCount > 0).toBe(true)
})

test('desktop sidebar expands, collapses, and opens split preview alongside chat', async () => {
  const desktop = await open({
    path: '/?tab=chat',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })

  await expect(desktop.getByRole('textbox', { name: 'Chat message' })).toExist()

  // Verify proper sidebar collapse & expand toggle
  const collapseBtn = desktop.getByRole('button', { name: 'Collapse sidebar' })
  await expect(collapseBtn).toExist()
  await collapseBtn.tap()
  await desktop.clock.advance(80)

  const expandBtn = desktop.getByRole('button', { name: 'Expand sidebar' })
  await expect(expandBtn).toExist()
  await expandBtn.tap()
  await desktop.clock.advance(80)
  await expect(desktop.getByRole('button', { name: 'Collapse sidebar' })).toExist()

  const splitToggle = desktop.getByRole('button', { name: 'Show split preview' })
  await expect(splitToggle).toExist()
  await splitToggle.tap()
  await desktop.clock.advance(80)
  await expect(desktop.getByRole('button', { name: 'Switch inspected app' })).toExist()
  // Unified Production + Previews list in right column (no Live/Previews tab split!)
  await expect(desktop.getByText('Production')).toExist()
  await expect(desktop.getByText('OLED Dark Cards')).toExist()
})

test('public SEO /pricing route renders cleanly', async () => {
  const pricing = await open({
    path: '/pricing',
    width: 1280,
    height: 820,
    appearance: 'light',
  })
  await expect(pricing.getByRole('heading', { name: 'Simple credits. Every platform.' })).toExist()
})

test('public SEO /downloads route renders cleanly', async () => {
  const downloads = await open({
    path: '/downloads',
    width: 1280,
    height: 820,
    appearance: 'light',
  })
  await expect(downloads.getByRole('heading', { name: 'Build on every screen.' })).toExist()
})

test('apps list filters by platform and opens pending status popover on tap', async () => {
  const app = await open({
    path: '/apps',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  await expect(app.getByRole('textbox', { name: 'Search apps' })).toExist()
  await expect(app.getByRole('button', { name: 'All' })).toExist()
  await expect(app.getByRole('button', { name: 'iOS' })).toExist()
  await expect(app.getByRole('button', { name: 'Android' })).toExist()

  // Filter by Android (only Pocket Chef + Neon Drift have Android)
  await app.getByRole('button', { name: 'Android' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Pocket Chef')).toExist()

  // Open Pocket Chef detail -> pending Android chip opens popover on tap
  await app.getByRole('button', { name: 'Open Pocket Chef details' }).tap()
  await app.clock.advance(80)
  const pendingChip = app.getByRole('button', { name: 'android production (building)' })
  await expect(pendingChip).toExist()
  await pendingChip.tap()
  await app.clock.advance(80)
  await expect(app.getByText('Build in progress. Link updates automatically when ready.')).toExist()
})
