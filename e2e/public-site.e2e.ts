import { describe, expect, test as base } from 'e2e'
import type config from '../e2e.config.ts'

const test = base.extend<{}, {}, typeof config>()

describe('public site', () => {
  test('landing page renders primary hero heading and agent start strip', async ({ screen }) => {
    await screen.navigate('/')

    await expect(
      screen.getByRole('heading', { name: /Build native apps from one prompt/i }),
    ).toBeVisible()
    await expect(screen.getByText('Follow https://disposabl.dev/start')).toBeVisible()
    await expect(screen.getByRole('link', { name: /^Guide$/i })).toBeVisible()
  })

  test('start page updates prompt live and exposes raw start.md', async ({ screen }) => {
    await screen.navigate('/start')

    await expect(
      screen.getByRole('heading', { name: /Start with your coding agent/i }),
    ).toBeVisible()
    const copyCard = screen.getByRole('region', { name: /Copy agent prompt/i })
    await expect(copyCard.getByText(/^Follow https:\/\/disposabl\.dev\/start$/)).toBeVisible()
    await expect(screen.getByRole('link', { name: /View raw \/start\.md/i })).toBeVisible()

    const ideaInput = screen.getByLabel(/What are you building/i)
    await ideaInput.fill('a habit tracker')
    await expect(
      copyCard.getByText(/^Follow https:\/\/disposabl\.dev\/start and build me a habit tracker$/),
    ).toBeVisible()
    await expect(screen.getByRole('heading', { name: /1\. Disambiguation/i })).toBeVisible()
  })

  test('start routes negotiate HTML vs raw Markdown and preserve /docs landing order', async ({
    request,
  }) => {
    const startMd = await request.get('/start.md')
    expect(startMd.status).toBe(200)
    expect(startMd.headers.get('content-type')).toContain('text/markdown')
    expect(startMd.headers.get('access-control-allow-origin')).toBe('*')
    const startMdText = await startMd.text()
    expect(startMdText).toContain('create-disposabl-app@latest')
    expect(startMdText).toContain('npx --yes create-disposabl-app@latest')
    expect(startMdText).toContain('disposabl whoami')
    expect(startMdText).not.toContain('--no-update')
    expect(startMdText).toContain('Disposabl Canvas')

    const startHtml = await request.get('/start', {
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    })
    expect(startHtml.status).toBe(200)
    expect(startHtml.headers.get('content-type')).toContain('text/html')
    expect(startHtml.headers.get('vary')).toBe('Accept')
    const startHtmlText = await startHtml.text()
    expect(startHtmlText).toContain('rel="alternate"')
    expect(startHtmlText).toContain('type="text/markdown"')
    expect(startHtmlText).toContain('href="/start.md"')

    for (const accept of ['*/*', 'text/markdown', 'text/plain']) {
      const startAgent = await request.get('/start', { headers: { Accept: accept } })
      expect(startAgent.status).toBe(200)
      expect(startAgent.headers.get('content-type')).toContain('text/markdown')
      expect(startAgent.headers.get('vary')).toBe('Accept')
      expect(startAgent.headers.get('access-control-allow-origin')).toBe('*')
      expect(await startAgent.text()).toContain('# Build an App with Disposabl')
    }

    const docsMd = await (await request.get('/docs.md')).text()
    expect(docsMd).toContain('# Disposabl Documentation')

    const llmsTxt = await (await request.get('/llms.txt')).text()
    expect(llmsTxt).toContain('## Start Here')
    expect(llmsTxt).toContain('/start.md')
    expect(llmsTxt.indexOf('## Start Here')).toBeLessThan(llmsTxt.indexOf('## Site'))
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

  test('pricing page renders Free local development tier alongside cloud plans', async ({
    screen,
  }) => {
    await screen.navigate('/pricing')

    await expect(screen.getByRole('heading', { name: /Simple credit plans/i })).toBeVisible()
    await expect(screen.getByRole('heading', { name: /^Free$/i })).toBeVisible()
    await expect(screen.getByText('Local development')).toBeVisible()
    await expect(screen.getByText('$0')).toBeVisible()
    await expect(screen.getByText('Follow https://disposabl.dev/start')).toBeVisible()
    await expect(screen.getByRole('heading', { name: /^Lite$/i })).toBeVisible()
    await expect(screen.getByRole('heading', { name: /^Factory$/i })).toBeVisible()
    await expect(screen.getByRole('link', { name: /^Choose Lite$/i })).toHaveAttribute(
      'href',
      '/login?billing=1',
    )
    await expect(screen.getByRole('link', { name: /^Choose Factory$/i })).toHaveAttribute(
      'href',
      '/login?billing=1',
    )
    await expect(screen.getByRole('link', { name: /^Buy 500 credits$/i })).toHaveAttribute(
      'href',
      '/login?billing=1',
    )

    // Controlled clipboard success path
    await screen.evaluate(() => {
      ;(window as unknown as { __copiedPrompt?: string }).__copiedPrompt = undefined
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            ;(window as unknown as { __copiedPrompt?: string }).__copiedPrompt = text
          },
        },
      })
    })
    const copyBtn = screen.getByRole('button', { name: /Copy local development prompt/i })
    await expect(copyBtn).toBeVisible()
    await copyBtn.tap()
    await expect(
      screen.getByRole('button', { name: /Copied local development prompt/i }),
    ).toBeVisible()
    const copiedPrompt = await screen.evaluate(
      () => (window as unknown as { __copiedPrompt?: string }).__copiedPrompt,
    )
    expect(copiedPrompt).toBe('Follow https://disposabl.dev/start')

    // Controlled clipboard failure path
    await screen.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('Clipboard permission denied')
          },
        },
      })
    })
    await screen.getByRole('button', { name: /Copied local development prompt/i }).tap()
    await expect(
      screen.getByRole('button', { name: /Copy failed — select prompt manually/i }),
    ).toBeVisible()
    await expect(
      screen.getByText(/Couldn’t copy automatically\. Select the prompt above to copy\./i),
    ).toBeVisible()

    const hasHorizontalOverflow = await screen.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    expect(hasHorizontalOverflow).toBe(false)

    const guideLink = screen.getByRole('link', { name: /^Setup guide$/i })
    await expect(guideLink).toBeVisible()
    await guideLink.tap()
    await expect(
      screen.getByRole('heading', { name: /Start with your coding agent/i }),
    ).toBeVisible()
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
    expect(changelogHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1)
    expect(changelogHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"')

    const homeHtml = await (await request.get('/')).text()
    expect(homeHtml.match(/property="og:title"/g)?.length).toBe(1)
    expect(homeHtml).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/og\/home\.png\?v=[0-9a-f]{8}"/,
    )
    expect(homeHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1)
    expect(homeHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"')

    const pricingHtml = await (await request.get('/pricing')).text()
    expect(pricingHtml).toContain('property="og:title" content="Pricing · Disposabl"')
    expect(pricingHtml).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/og\/pricing\.png\?v=[0-9a-f]{8}"/,
    )
    expect(pricingHtml.match(/name="apple-itunes-app"/g)?.length).toBe(1)
    expect(pricingHtml).toContain('<meta name="apple-itunes-app" content="app-id=6805446871"')
    expect(pricingHtml).toContain('Free (Local development)')
    expect(pricingHtml).toContain('"price":"0"')
    expect(pricingHtml).toContain('Free local development with your own coding agent')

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
