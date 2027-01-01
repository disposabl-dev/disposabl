import { SeoHead } from '@disposabl/kit/client/seo'
import { buildBreadcrumbLd, buildWebPageLd, toAbsoluteUrl } from '@disposabl/kit/client/seo/schema'
import { useConvexAuth, useQuery } from 'convex/react'
import { Link, useRouter } from 'one'
import { useMemo, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { AppGlyphTile } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PublicHero,
  PublicPageShell,
} from '../components/home/PublicPageShell'
import { MetaStack, SearchBox } from '../components/shared/SettingRow'
import { orderedAppPlatforms, PLATFORM_DISPLAY_NAMES } from '../lib/appDistribution'
import { app, features } from '../lib/features'
import { formatRelativeTime, type PlatformKey } from '../lib/types'
import { useCanUseLiveConvex } from '../lib/workspaceData'

const FILTERS = [
  ['all', 'All'],
  ['web', 'Web'],
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['macos', 'macOS'],
] as const
const GRID = 'grid w-full grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 min-[960px]:grid-cols-3'
const CARD =
  'flex flex-col justify-between overflow-hidden rounded-2xl border border-ds-border bg-ds-surface transition-[border-color] duration-[140ms] ease-ds hover:border-ds-border-strong motion-reduce:transition-none'
const FILTER_BTN =
  'inline-flex min-h-11 cursor-pointer items-center justify-center rounded-[10px] border border-ds-border bg-ds-surface px-3.5 font-sans text-[13px] font-medium whitespace-nowrap text-ds-ink-secondary transition-[background-color,border-color,color] duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink aria-[pressed=true]:border-ds-inverse aria-[pressed=true]:bg-ds-inverse aria-[pressed=true]:text-ds-inverse-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const SKEL = 'animate-pulse rounded-lg bg-ds-surface-2 motion-reduce:animate-none'
const PLAT_TAG =
  'inline-flex h-[26px] items-center gap-[5px] rounded-lg bg-ds-surface-2 px-2 text-xs font-medium whitespace-nowrap text-ds-ink-secondary'
const OPEN_LINK =
  'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-surface-2 px-3.5 text-[13px] font-medium whitespace-nowrap text-ds-ink no-underline transition-colors hover:bg-ds-hover'

type ShowcaseEntry = {
  appId: string
  name: string
  slug: string
  iconUrl?: string
  url?: string
  platforms: PlatformKey[]
  lastActivityAt: number
}

function ShowcaseBody({
  entries,
  loading,
}: {
  entries: readonly ShowcaseEntry[]
  loading: boolean
}) {
  const [query, setQuery] = useState('')
  const [platFilter, setPlatFilter] = useState<PlatformKey | 'all'>('all')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(
      (i) =>
        (!q || i.name.toLowerCase().includes(q)) &&
        (platFilter === 'all' || i.platforms.includes(platFilter)),
    )
  }, [entries, platFilter, query])

  return (
    <>
      <PublicHero
        title="Made with Disposabl"
        subtitle="Public apps built from a prompt and shipped across web, iOS, Android, and macOS"
      />
      <section
        className="flex w-full flex-col gap-3 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between min-[720px]:gap-4"
        aria-label="Filter showcase apps"
      >
        <SearchBox
          value={query}
          onChange={setQuery}
          ariaLabel="Search showcase apps"
          placeholder="Search apps"
          iconSize={16}
          className="min-h-11 w-full max-w-[360px] rounded-[10px] border-ds-border-strong bg-ds-surface focus-within:border-ds-ink"
          inputCls="min-h-[42px] text-ds-ink"
          clearCls="-mr-2 h-11 w-11 sm:h-11 sm:w-11"
        />
        <div
          className="flex flex-row flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter by platform"
        >
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={platFilter === id}
              onClick={() => setPlatFilter(id)}
              className={FILTER_BTN}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {loading ? (
        <section className={GRID} role="status" aria-label="Loading showcase apps">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className={`${CARD} gap-4 p-5`} aria-hidden="true">
              <div className="flex min-w-0 items-center gap-3">
                <div className={`${SKEL} h-12 w-12 rounded-xl`} />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className={`${SKEL} h-[15px] w-[64%]`} />
                  <div className={`${SKEL} h-3 w-[36%]`} />
                </div>
              </div>
              <div className={`${SKEL} h-5 w-1/2`} />
            </div>
          ))}
        </section>
      ) : !filtered.length ? (
        <section
          className="flex w-full flex-col items-center gap-3 rounded-2xl border border-ds-border bg-ds-surface px-5 py-14 text-center"
          aria-label="No apps found"
        >
          <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
          <h2 className="m-0 font-display text-xl font-semibold tracking-[-0.02em] text-ds-ink">
            {entries.length === 0 ? 'No public apps yet' : 'No matching apps'}
          </h2>
          <p className="m-0 max-w-[44ch] text-sm leading-normal text-ds-ink-secondary">
            {entries.length === 0
              ? 'Publish any app as Public from its Share menu to feature it here.'
              : 'Try a different search or platform filter.'}
          </p>
          {entries.length === 0 ? (
            <Link href="/" className={PUB_ACCENT_CTA_CLASS}>
              Build an app
            </Link>
          ) : (
            <button
              type="button"
              className={PUB_SECONDARY_CTA_CLASS}
              onClick={() => {
                setQuery('')
                setPlatFilter('all')
              }}
            >
              Clear filters
            </button>
          )}
        </section>
      ) : (
        <section className={GRID} aria-label="Public apps">
          {filtered.map((item) => {
            const plats = orderedAppPlatforms(item.platforms).filter(
              (p) => p === 'web' || p === 'ios' || p === 'android' || p === 'macos',
            )
            const href = `/apps/${encodeURIComponent(item.appId)}`
            return (
              <article key={item.appId} className={CARD}>
                <a
                  href={href}
                  className="flex flex-1 flex-col gap-4 p-5 text-inherit no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <AppGlyphTile
                      name={item.name}
                      slug={item.slug}
                      iconUrl={item.iconUrl}
                      size={48}
                    />
                    <MetaStack
                      title={
                        <h2 className="m-0 truncate text-base font-semibold tracking-[-0.015em] text-ds-ink">
                          {item.name}
                        </h2>
                      }
                      sub={`Updated ${formatRelativeTime(item.lastActivityAt)}`}
                      subCls="text-ds-ink-muted tabular-nums"
                    />
                  </div>
                  <div
                    className="flex flex-row flex-wrap items-center gap-1.5"
                    aria-label="Available platforms"
                  >
                    {plats.map((plat) => (
                      <span key={plat} className={PLAT_TAG}>
                        <PlatformIcon platform={plat} size={13.5} />
                        <span>{PLATFORM_DISPLAY_NAMES[plat] ?? plat}</span>
                      </span>
                    ))}
                  </div>
                </a>
                <div className="flex flex-row items-center justify-between gap-2 border-t border-ds-border px-4 py-2">
                  <a
                    href={href}
                    className="inline-flex min-h-11 items-center gap-1 text-[13px] font-medium text-ds-ink-secondary no-underline transition-colors hover:text-ds-ink"
                  >
                    <span>View app</span>
                    <Glyph name="chevron-right" size={14} />
                  </a>
                  {item.url ? (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${item.name}`}
                      className={OPEN_LINK}
                    >
                      <span>Open</span>
                      <Glyph name="external" size={13} />
                    </a>
                  ) : null}
                </div>
              </article>
            )
          })}
        </section>
      )}
    </>
  )
}

function LiveShowcase() {
  const router = useRouter()
  const { isAuthenticated } = useConvexAuth()
  const raw = useQuery(api.apps.index.showcase, {})
  const entries = useMemo<ShowcaseEntry[]>(
    () =>
      (raw ?? []).map(({ app, lastActivityAt }) => ({
        appId: String(app.appId),
        name: app.name,
        slug: app.slug,
        ...(app.iconUrl && { iconUrl: app.iconUrl }),
        ...(app.url && { url: app.url }),
        platforms: app.platforms as PlatformKey[],
        lastActivityAt,
      })),
    [raw],
  )
  return (
    <PublicPageShell
      activePage="showcase"
      isSignedIn={isAuthenticated}
      onBackToStudio={isAuthenticated ? () => router.push('/') : undefined}
    >
      <ShowcaseBody entries={entries} loading={raw === undefined} />
    </PublicPageShell>
  )
}

export default function ShowcasePage() {
  const liveConvex = useCanUseLiveConvex()
  const siteUrl = features.siteUrl
  const description = 'Explore public web, iOS, Android, and macOS apps built with Disposabl.'
  return (
    <>
      <SeoHead
        title={`Showcase · ${app.name}`}
        description={description}
        path="/showcase"
        siteUrl={siteUrl}
        siteName={app.name}
        jsonLd={[
          buildWebPageLd({
            name: `Showcase · ${app.name}`,
            description,
            url: toAbsoluteUrl('/showcase', siteUrl),
            image: toAbsoluteUrl('/og/showcase.png', siteUrl),
            type: 'CollectionPage',
          }),
          buildBreadcrumbLd(
            [
              { name: app.name, path: '/' },
              { name: 'Showcase', path: '/showcase' },
            ],
            siteUrl,
          ),
        ]}
      />
      {liveConvex ? (
        <LiveShowcase />
      ) : (
        <PublicPageShell activePage="showcase">
          <ShowcaseBody entries={[]} loading={false} />
        </PublicPageShell>
      )}
    </>
  )
}
