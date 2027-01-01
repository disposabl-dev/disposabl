import { describe, expect, test as base } from 'e2e'
import type config from '../e2e.config.ts'

const test = base.extend<{}, {}, typeof config>()

describe('public site', () => {
  test('landing page renders primary hero heading', async ({ screen }) => {
    await screen.navigate('/')

    await expect(
      screen.getByRole('heading', { name: /Build native apps from one prompt/i }),
    ).toBeVisible()
  })

  test('docs page navigates to agent docs index', async ({ screen }) => {
    await screen.navigate('/docs')
    await screen.getByRole('heading', { name: /Disposabl Documentation/i }).waitFor()

    await screen.getByRole('link', { name: /Agent docs index/i }).tap()

    await expect(
      screen.getByRole('heading', { name: /Disposabl Kit Documentation/i }),
    ).toBeVisible()
  })

  test('agent docs index renders directly', async ({ screen }) => {
    await screen.navigate('/docs/agent')

    await expect(
      screen.getByRole('heading', { name: /Disposabl Kit Documentation/i }),
    ).toBeVisible()
  })

  test('pricing page renders plan heading', async ({ screen }) => {
    await screen.navigate('/pricing')

    await expect(screen.getByRole('heading', { name: /Simple credit plans/i })).toBeVisible()
  })

  test('changelog page renders release heading', async ({ screen }) => {
    await screen.navigate('/changelog')

    await expect(screen.getByRole('heading', { name: /^What['’]s new$/i })).toBeVisible()
  })

  test('changelog and public routes emit unique SEO tags, OG cards, and discovery files', async ({
    request,
  }) => {
    const robots = await (await request.get('/robots.txt')).text()
    const isPreview = robots.includes('Preview deployment')

    const changelogRes = await request.get('/changelog')
    expect(changelogRes.status).toBe(200)
    const changelogHtml = await changelogRes.text()
    expect(changelogHtml.match(/property="og:title"/g)?.length).toBe(1)
    expect(changelogHtml).toContain('property="og:title" content="What’s new · Disposabl"')
    expect(changelogHtml).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/og\/changelog\.png\?v=[0-9a-f]{8}"/,
    )
    expect(changelogHtml).toContain('application/ld+json')
    expect(changelogHtml).not.toContain('content="/app-icon.png"')

    const homeHtml = await (await request.get('/')).text()
    expect(homeHtml.match(/property="og:title"/g)?.length).toBe(1)
    expect(homeHtml).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/og\/home\.png\?v=[0-9a-f]{8}"/,
    )

    const pricingHtml = await (await request.get('/pricing')).text()
    expect(pricingHtml).toContain('property="og:title" content="Pricing · Disposabl"')
    expect(pricingHtml).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/og\/pricing\.png\?v=[0-9a-f]{8}"/,
    )

    if (isPreview) {
      expect(changelogHtml).toContain('content="noindex, nofollow"')
    } else {
      expect(robots).toContain('User-agent: OAI-SearchBot')
      expect(robots).toContain('Disallow: /apps')
      expect(robots).toContain('Disallow: /download$')
      expect(robots).not.toMatch(/Disallow: \/download\r?\n/)
      expect(robots).toContain('Sitemap: https://www.disposabl.dev/sitemap.xml')

      const sitemap = await (await request.get('/sitemap.xml')).text()
      expect(sitemap).toContain('<loc>https://www.disposabl.dev/changelog</loc>')
      expect(sitemap).toContain('<loc>https://www.disposabl.dev/pricing</loc>')
      expect(sitemap).not.toContain('<loc>https://www.disposabl.dev/login</loc>')
    }

    for (const asset of [
      '/llms.txt',
      '/llms-full.txt',
      '/changelog/rss.xml',
      '/manifest.webmanifest',
      '/favicon.svg',
      '/og/changelog.png',
      '/og/home.png',
      '/og/pricing.png',
    ]) {
      const res = await request.get(asset)
      expect(res.status).toBe(200)
    }
  })

  test('unknown route returns 404', async ({ request }) => {
    const response = await request.get('/__missing_route__')

    expect(response.status).toBe(404)
  })

  test('local GitHub emulator service responds', async ({ request, services }) => {
    const response = await request.get(`${services.github.url}/meta`)

    expect(response.status).toBe(200)
  })
})
