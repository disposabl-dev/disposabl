import { expect, open, test } from 'one/test'

test('web landing page renders unified composer, developer platform switch, store links, and gates Studio behind sign-in', async () => {
  const app = await open({
    path: '/',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })

  await expect(app.getByRole('heading', { name: 'Build native apps from one prompt' })).toExist()
  await expect(app.getByRole('textbox', { name: 'Describe what you want to build' })).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()
  await expect(app.getByRole('button', { name: 'Target platforms: Web, iOS, Android' })).toExist()
  await expect(app.getByRole('button', { name: 'Build app from prompt' })).toExist()
  await expect(app.getByRole('link', { name: 'App Store' })).toExist()
  await expect(app.getByRole('link', { name: 'Google Play' })).toExist()
  await expect(app.getByRole('link', { name: 'Mac App' })).toExist()

  // Verify interactive icon-triggered platform selector hides dev targets until Developer switch is enabled
  const platformTrigger = app.getByRole('button', { name: 'Target platforms: Web, iOS, Android' })
  await platformTrigger.tap()
  await app.clock.advance(80)
  await expect(app.getByText('Developer')).toExist()
  expect(await app.getByText('MCP').count()).toBe(0)
  await app.getByText('Developer').tap()
  await app.clock.advance(80)
  await expect(app.getByText('MCP')).toExist()
  await platformTrigger.tap()
  await app.clock.advance(80)

  // Unauthenticated web users are gated by Sign in (no Open Studio bypass)
  await expect(app.getByRole('link', { name: 'Sign in' })).toExist()
  expect(await app.getByRole('button', { name: 'Open Studio' }).count()).toBe(0)
})

test('unified chat renders clean composer, attach, and plans modal', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  await app.getByRole('button', { name: 'Open Studio' }).tap()
  await app.clock.advance(80)

  await expect(app.getByRole('textbox', { name: 'Chat message' })).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()

  // Open Credits & Plans modal from the top bar credits pill
  const creditsPill = app.getByRole('button', { name: 'Plans and credits' })
  await expect(creditsPill).toExist()
  await creditsPill.tap()
  await app.clock.advance(80)

  await expect(app.getByRole('heading', { name: 'Plans & credits' })).toExist()

  const closeBtn = app.getByRole('button', { name: 'Close' })
  await expect(closeBtn).toExist()
  await closeBtn.tap()
  await app.clock.advance(80)
})

test('mobile bottom dock navigates between Chat, Apps, and Guides and New App opens slide-up sheet', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  await app.getByRole('button', { name: 'Open Studio' }).tap()
  await app.clock.advance(80)

  const nav = app.getByRole('navigation', { name: 'Primary navigation' })
  await expect(nav).toExist()

  const reportCount = await app.getByRole('button', { name: 'Report response' }).count()
  expect(reportCount > 0).toBe(true)

  // Sends a message, then verifies both Stop and Send/Steer work while processing
  const chatInput = app.getByRole('textbox', { name: 'Chat message' })
  await chatInput.fill('Add a dark timer widget')
  await app.clock.advance(40)
  await app.getByRole('button', { name: 'Send message' }).tap()
  await app.clock.advance(80)

  // While processing, Stop button is shown
  await expect(app.getByRole('button', { name: 'Stop response' })).toExist()

  // Typing a follow-up while processing keeps Stop visible AND shows Send to steer
  await chatInput.fill('Make it pulse green at zero')
  await app.clock.advance(40)
  await expect(app.getByRole('button', { name: 'Stop response' })).toExist()
  await expect(app.getByRole('button', { name: 'Send message' })).toExist()
  await app.getByRole('button', { name: 'Send message' }).tap()
  await app.clock.advance(80)

  // Tapping Stop cancels active processing cleanly
  await app.getByRole('button', { name: 'Stop response' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('button', { name: 'Send message' })).toExist()

  await app.getByRole('button', { name: 'Apps' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('textbox', { name: 'Search apps' })).toExist()

  // Tapping Create new app opens adaptive New App modal with compact platform dropdown
  await app.getByRole('button', { name: 'Create new app' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('textbox', { name: 'Describe your app' })).toExist()
  await expect(app.getByRole('button', { name: 'Target platforms: Web, iOS, Android' })).toExist()
  await expect(app.getByRole('button', { name: 'Dinner timer & grocery list' })).toExist()
  await expect(app.getByRole('button', { name: 'Start building' })).toExist()
})

test('desktop sidebar expands, collapses, and opens split preview alongside chat', async () => {
  const desktop = await open({
    path: '/',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })

  await desktop.getByRole('button', { name: 'Open Studio' }).tap()
  await desktop.clock.advance(80)

  await expect(desktop.getByRole('textbox', { name: 'Chat message' })).toExist()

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
  await expect(pricing.getByRole('heading', { name: 'Simple credit plans' })).toExist()
})

test('public SEO /downloads route renders cleanly', async () => {
  const downloads = await open({
    path: '/downloads',
    width: 1280,
    height: 820,
    appearance: 'light',
  })
  await expect(downloads.getByRole('heading', { name: 'Disposabl on every device' })).toExist()
})

test('public /showcase route renders cleanly on desktop and mobile', async () => {
  const desktop = await open({
    path: '/showcase',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })
  await expect(desktop.getByRole('heading', { name: 'Made with Disposabl' })).toExist()
  await expect(desktop.getByRole('searchbox', { name: 'Search showcase apps' })).toExist()
  await expect(desktop.getByRole('button', { name: 'iOS' })).toExist()

  const mobile = await open({
    path: '/showcase',
    width: 390,
    height: 844,
    appearance: 'light',
  })
  await expect(mobile.getByRole('heading', { name: 'Made with Disposabl' })).toExist()
})

test('public /changelog and /changelog-full share layout and developer platforms toggle', async () => {
  const clean = await open({
    path: '/changelog',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })
  await expect(clean.getByRole('heading', { name: 'What’s new' })).toExist()
  await expect(clean.getByRole('switch', { name: 'Developer' })).toExist()

  const full = await open({
    path: '/changelog-full',
    width: 1280,
    height: 820,
    appearance: 'dark',
  })
  await expect(full.getByRole('heading', { name: 'What’s new' })).toExist()
  await expect(full.getByRole('button', { name: 'API' })).toExist()
  await expect(full.getByRole('button', { name: 'MCP' })).toExist()
  await expect(full.getByRole('button', { name: 'CLI' })).toExist()
  await expect(full.getByRole('button', { name: 'SDK' })).toExist()
  await expect(full.getByRole('button', { name: 'Claude Plugin' })).toExist()
  await expect(full.getByRole('button', { name: 'Codex Plugin' })).toExist()
})

test('apps list filters by platform and opens pending status popover on tap', async () => {
  const app = await open({
    path: '/apps',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  await expect(app.getByRole('textbox', { name: 'Search apps' })).toExist()
  const filterBtn = app.getByRole('button', { name: 'Filter by platform: All platforms' })
  await expect(filterBtn).toExist()
  await filterBtn.tap()
  await app.clock.advance(80)
  await app.getByRole('menuitemradio', { name: 'Android' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('SnowGlobe 3D')).toExist()

  // Verify Apps list shows clickable platform icons and opens clean 3-choice install modals
  const iosQuickBtn = app.getByRole('button', { name: 'Install or open SnowGlobe 3D on iOS' })
  await expect(iosQuickBtn).toExist()
  await iosQuickBtn.tap()
  await app.clock.advance(350)
  await expect(app.getByText('No Mac needed')).toExist()
  await expect(app.getByText('With your Mac')).toExist()
  await expect(app.getByText('App Store & TestFlight')).toExist()
  await expect(app.getByRole('button', { name: 'Open AppDrop' })).toExist()
  await app.getByRole('button', { name: 'Close' }).tap()
  await app.clock.advance(350)

  const androidQuickBtn = app.getByRole('button', {
    name: 'Install or open SnowGlobe 3D on Android',
  })
  await expect(androidQuickBtn).toExist()
  await androidQuickBtn.tap()
  await app.clock.advance(350)
  await expect(app.getByText('Direct install')).toExist()
  await expect(app.getByText('With your Mac')).toExist()
  await expect(app.getByText('Google Play')).toExist()
  await expect(app.getByRole('button', { name: 'Download for Android' })).toExist()
  await app.getByRole('button', { name: 'Close' }).tap()
  await app.clock.advance(350)

  await app.getByRole('button', { name: 'Open SnowGlobe 3D details' }).tap()
  await app.clock.advance(80)
  const pendingChip = app.getByRole('button', { name: 'android production (building)' })
  await expect(pendingChip).toExist()
  await pendingChip.tap()
  await app.clock.advance(80)
  await expect(app.getByText('Build in progress. Link updates automatically when ready.')).toExist()
})
