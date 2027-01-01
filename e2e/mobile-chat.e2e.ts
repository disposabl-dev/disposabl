import { describe, expect, test as base } from 'e2e'
import type config from '../e2e.config.ts'

const test = base.extend<{}, {}, typeof config>()

describe('mobile chat and responsive web layout', () => {
  test('zero horizontal overflow across core routes and no legacy model names on landing', async ({
    screen,
  }) => {
    for (const route of ['/', '/?demo=1', '/apps?demo=1', '/guides?demo=1', '/start', '/login']) {
      await screen.navigate(route)
      const metrics = await screen.evaluate(() => {
        const doc = document.documentElement
        const body = document.body
        const scrollW = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0)
        const clientW = doc.clientWidth
        const vw = window.innerWidth
        const header = document.querySelector('header')
        const headerClipped = header
          ? Array.from(header.querySelectorAll('button, a')).some((el) => {
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.height > 0 && (r.right > vw + 1 || r.left < -1)
            })
          : false
        return {
          route: location.pathname + location.search,
          vw,
          scrollW,
          clientW,
          headerClipped,
          bodyText: body ? body.innerText : '',
        }
      })

      expect(metrics.scrollW).toBeLessThanOrEqual(metrics.clientW + 1)
      expect(metrics.headerClipped).toBe(false)
      if (route === '/') {
        expect(metrics.bodyText).not.toContain('Astra 6.3')
        expect(metrics.bodyText).not.toContain('Opus 5.6')
      }
    }
  })

  test('landing prompt persists draft to sessionStorage before navigating to /login', async ({
    screen,
  }) => {
    await screen.navigate('/')
    const input = screen.getByLabel('Describe what you want to build')
    await input.fill('Build a mobile flashcards app')
    await screen.getByRole('button', { name: 'Build app from prompt' }).tap()

    await expect(screen.getByRole('heading', { name: /Sign in to Disposabl/i })).toBeVisible()
    const savedDraft = await screen.evaluate(() =>
      window.sessionStorage.getItem('disposabl.pending_prompt.v1'),
    )
    expect(savedDraft).toBe('Build a mobile flashcards app')
  })

  test('mobile chat renders visible in-viewport composer, prevents iOS auto-zoom, preserves demo tabs, and opens preview & settings cleanly', async ({
    screen,
  }) => {
    await screen.navigate('/?demo=1')

    const composer = screen.getByLabel('Chat message')
    await expect(composer).toBeVisible()
    await expect(screen.getByRole('button', { name: 'Create App' })).toBeVisible()

    const initialLayout = await screen.evaluate(() => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const ta = document.querySelector('textarea[aria-label="Chat message"]')
      const sendBtn = document.querySelector('button[aria-label="Send message"]')
      const header = document.querySelector('header')
      if (!ta || !sendBtn) return { ok: false, vw, vh }
      const taRect = ta.getBoundingClientRect()
      const sendRect = sendBtn.getBoundingClientRect()
      const headerRect = header ? header.getBoundingClientRect() : null
      return {
        ok: true,
        vw,
        vh,
        isMobile: vw < 768,
        fontSize: parseFloat(getComputedStyle(ta).fontSize),
        taInViewport:
          taRect.width > 120 &&
          taRect.height >= 44 &&
          taRect.top >= 0 &&
          taRect.bottom <= vh &&
          taRect.left >= 0 &&
          taRect.right <= vw,
        sendInViewport:
          sendRect.width >= 38 &&
          sendRect.height >= 38 &&
          sendRect.top >= 0 &&
          sendRect.bottom <= vh &&
          sendRect.right <= vw,
        headerFits: !headerRect || headerRect.right <= vw + 1,
      }
    })

    expect(initialLayout.ok).toBe(true)
    expect(initialLayout.taInViewport).toBe(true)
    expect(initialLayout.sendInViewport).toBe(true)
    expect(initialLayout.headerFits).toBe(true)
    if (initialLayout.isMobile) {
      expect(initialLayout.fontSize).toBeGreaterThanOrEqual(16)
    }

    // Typing into composer activates the send button without breaking layout
    await composer.fill('Build a clean habit tracker')
    const sendBtn = screen.getByRole('button', { name: 'Send message' })
    await expect(sendBtn).toBeEnabled()

    if (initialLayout.isMobile) {
      // Open mobile preview sheet and verify DemoAppCanvas checklist does not collide with filter tabs
      await screen.getByRole('button', { name: /Open live app preview/i }).tap()
      await expect(screen.getByRole('button', { name: 'Close preview' })).toBeVisible()
      await expect(screen.getByText('Glass dome refraction')).toBeVisible()

      const previewNoOverlap = await screen.evaluate(() => {
        const items = Array.from(document.querySelectorAll('button')).filter((b) =>
          (b.textContent || '').includes('Swirling snow shaders'),
        )
        const filterBtn = Array.from(document.querySelectorAll('button')).find(
          (b) => (b.textContent || '').trim().toLowerCase() === 'all',
        )
        if (!items.length || !filterBtn) return false
        const itemRect = items[items.length - 1]!.getBoundingClientRect()
        const filterRect = filterBtn.getBoundingClientRect()
        return itemRect.bottom <= filterRect.top + 2
      })
      expect(previewNoOverlap).toBe(true)

      await screen.getByRole('button', { name: 'Close preview' }).tap()
      await expect(screen.getByRole('button', { name: 'Close preview' })).not.toBeVisible()

      // Open Settings & connections directly from mobile top bar -> Back
      await screen.getByRole('button', { name: 'Settings and connections' }).tap()
      await expect(screen.getByRole('heading', { name: 'Settings' })).toBeVisible()
      await expect(screen.getByText('GitHub')).toBeVisible()
      await expect(screen.getByText('Convex')).toBeVisible()
      await screen.getByRole('button', { name: 'Back' }).tap()
      await expect(screen.getByLabel('Chat message')).toBeVisible()

      // Switch between Chat, Apps, and Guides via mobile bottom nav and confirm ?demo=1 sample apps stay intact
      const bottomNav = screen.getByRole('navigation', { name: 'Primary navigation' })
      await bottomNav.getByRole('button', { name: 'Apps' }).tap()
      await expect(screen.getByLabel('Search apps')).toBeVisible()
      await expect(screen.getByText('SnowGlobe 3D')).toBeVisible()
      await bottomNav.getByRole('button', { name: 'Guides' }).tap()
      await expect(screen.getByRole('button', { name: /Open First App guide/i })).toBeVisible()
      await bottomNav.getByRole('button', { name: 'Chat' }).tap()
      await expect(screen.getByLabel('Chat message')).toBeVisible()
    }
  })
})
