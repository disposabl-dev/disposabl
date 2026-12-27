import { useConvexAuth, useQuery } from 'convex/react'
import { Head, Link, useRouter } from 'one'
import { useMemo, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { orderedAppPlatforms, PLATFORM_DISPLAY_NAMES } from '../lib/appDistribution'
import { formatRelativeTime, type PlatformKey } from '../lib/types'
import { canUseLiveConvex } from '../lib/workspaceData'
import { AppGlyphTile } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'
import {
  PUB_ACCENT_CTA_CLASS,
  PUB_H1_CLASS,
  PUB_HERO_CLASS,
  PUB_SECONDARY_CTA_CLASS,
  PUB_SUBTITLE_CLASS,
  PublicPageShell,
} from '../components/home/PublicPageShell'

const FILTER_OPTIONS: ReadonlyArray<{ id: PlatformKey | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'web', label: 'Web' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'macOS' },
]

const SHOWCASE_GRID_CLASS =
  'w-full grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 min-[960px]:grid-cols-3'
const SHOWCASE_CARD_CLASS =
  'flex flex-col justify-between rounded-2xl bg-ds-surface border border-ds-border overflow-hidden transition-[border-color] duration-[140ms] ease-ds hover:border-ds-border-strong motion-reduce:transition-none'
const CARD_HEAD_CLASS = 'flex flex-row items-center gap-3 min-w-0'
const SKELETON_CLASS = 'rounded-lg bg-ds-surface-2 animate-pulse motion-reduce:animate-none'

type ShowcaseEntry = {
  appId: string
  name: string
  slug: string
  iconUrl?: string
  url?: string
  platforms: PlatformKey[]
  lastActivityAt: number
}

function ShowcaseGrid({
  entries,
  loading,
}: {
  entries: readonly ShowcaseEntry[]
  loading: boolean
}) {
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | 'all'>('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(
      (item) =>
        (!q || item.name.toLowerCase().includes(q)) &&
        (platformFilter === 'all' || item.platforms.includes(platformFilter)),
    )
  }, [entries, platformFilter, query])

  return (
    <>
      <section
        className="w-full flex flex-col gap-3 min-[720px]:flex-row min-[720px]:items-center min-[720px]:justify-between min-[720px]:gap-4"
        aria-label="Filter showcase apps"
      >
        <div className="flex flex-row items-center gap-2 w-full max-w-[360px] min-h-11 px-3 rounded-[10px] bg-ds-surface border border-ds-border-strong focus-within:border-ds-ink">
          <Glyph name="search" size={16} color="var(--ds-ink-muted)" />
          <input
            type="search"
            aria-label="Search showcase apps"
            placeholder="Search apps"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="flex-1 min-w-0 min-h-[42px] border-0 outline-none focus:outline-none focus-visible:outline-none bg-transparent text-ds-ink font-sans text-sm placeholder:text-ds-ink-muted"
          />
          {query ? (
            <button
              type="button"
              className="inline-flex items-center justify-center w-11 h-11 -mr-2 border-0 rounded-lg bg-transparent text-ds-ink-muted cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : null}
        </div>

        <div
          className="flex flex-row items-center flex-wrap gap-2"
          role="group"
          aria-label="Filter by platform"
        >
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="inline-flex items-center justify-center min-h-11 px-3.5 rounded-[10px] border border-ds-border bg-ds-surface text-ds-ink-secondary font-sans text-[13px] font-medium whitespace-nowrap cursor-pointer transition-[background-color,border-color,color] duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink aria-[pressed=true]:bg-ds-inverse aria-[pressed=true]:border-ds-inverse aria-[pressed=true]:text-ds-inverse-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              aria-pressed={platformFilter === opt.id}
              onClick={() => setPlatformFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {loading ? (
        <section className={SHOWCASE_GRID_CLASS} role="status" aria-label="Loading showcase apps">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className={`${SHOWCASE_CARD_CLASS} p-5 gap-4`} aria-hidden="true">
              <div className={CARD_HEAD_CLASS}>
                <div className={`${SKELETON_CLASS} w-12 h-12 rounded-xl`} />
                <div className="flex flex-col gap-2 flex-1 min-w-0">
                  <div className={`${SKELETON_CLASS} w-[64%] h-[15px]`} />
                  <div className={`${SKELETON_CLASS} w-[36%] h-3`} />
                </div>
              </div>
              <div className={`${SKELETON_CLASS} w-1/2 h-5`} />
            </div>
          ))}
        </section>
      ) : filtered.length === 0 ? (
        <section
          className="w-full py-14 px-5 rounded-2xl border border-ds-border bg-ds-surface flex flex-col items-center text-center gap-3"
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
                setPlatformFilter('all')
              }}
            >
              Clear filters
            </button>
          )}
        </section>
      ) : (
        <section className={SHOWCASE_GRID_CLASS} aria-label="Public apps">
          {filtered.map((item) => {
            const visiblePlatforms = orderedAppPlatforms(item.platforms).filter(
              (p) => p === 'web' || p === 'ios' || p === 'android' || p === 'macos',
            )
            const detailHref = `/apps/${encodeURIComponent(item.appId)}`
            return (
              <article key={item.appId} className={SHOWCASE_CARD_CLASS}>
                <a
                  href={detailHref}
                  className="flex flex-col gap-4 p-5 no-underline text-inherit flex-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                >
                  <div className={CARD_HEAD_CLASS}>
                    <AppGlyphTile
                      name={item.name}
                      slug={item.slug}
                      iconUrl={item.iconUrl}
                      size={48}
                    />
                    <div className="flex flex-col gap-1 min-w-0 flex-1">
                      <h2 className="m-0 text-base font-semibold tracking-[-0.015em] text-ds-ink truncate">
                        {item.name}
                      </h2>
                      <span className="text-xs text-ds-ink-muted tabular-nums">
                        Updated {formatRelativeTime(item.lastActivityAt)}
                      </span>
                    </div>
                  </div>

                  <div
                    className="flex flex-row items-center flex-wrap gap-1.5"
                    aria-label="Available platforms"
                  >
                    {visiblePlatforms.map((plat) => (
                      <span
                        key={plat}
                        className="inline-flex items-center gap-[5px] h-[26px] px-2 rounded-lg bg-ds-surface-2 text-ds-ink-secondary text-xs font-medium whitespace-nowrap"
                      >
                        <PlatformIcon platform={plat} size={13.5} monochrome />
                        <span>{PLATFORM_DISPLAY_NAMES[plat] ?? plat}</span>
                      </span>
                    ))}
                  </div>
                </a>

                <div className="flex flex-row items-center justify-between gap-2 py-2 px-4 border-t border-ds-border">
                  <a
                    href={detailHref}
                    className="inline-flex items-center gap-1 min-h-11 no-underline text-[13px] font-medium text-ds-ink-secondary transition-colors duration-[140ms] ease-ds hover:text-ds-ink motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                  >
                    <span>View app</span>
                    <Glyph name="chevron-right" size={14} />
                  </a>
                  {item.url ? (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-lg bg-ds-surface-2 border border-ds-border text-ds-ink text-[13px] font-medium no-underline whitespace-nowrap transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                      aria-label={`Open ${item.name}`}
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

function LiveShowcaseContent() {
  const router = useRouter()
  const { isAuthenticated } = useConvexAuth()
  const raw = useQuery(api.apps.index.showcase, {})

  const entries = useMemo<ShowcaseEntry[]>(
    () =>
      (raw ?? []).map((entry) => ({
        appId: String(entry.app.appId),
        name: entry.app.name,
        slug: entry.app.slug,
        ...(entry.app.iconUrl ? { iconUrl: entry.app.iconUrl } : {}),
        ...(entry.app.url ? { url: entry.app.url } : {}),
        platforms: entry.app.platforms as PlatformKey[],
        lastActivityAt: entry.lastActivityAt,
      })),
    [raw],
  )

  return (
    <PublicPageShell
      activePage="showcase"
      isSignedIn={isAuthenticated}
      onBackToStudio={isAuthenticated ? () => router.push('/') : undefined}
    >
      <section className={PUB_HERO_CLASS}>
        <h1 className={PUB_H1_CLASS}>Made with Disposabl</h1>
        <p className={PUB_SUBTITLE_CLASS}>
          Public apps built from a prompt and shipped across web, iOS, Android, and macOS
        </p>
      </section>

      <ShowcaseGrid entries={entries} loading={raw === undefined} />
    </PublicPageShell>
  )
}

export default function ShowcasePage() {
  return (
    <>
      <Head>
        <title>Showcase · Disposabl</title>
        <meta
          name="description"
          content="Explore public web, iOS, Android, and macOS apps built with Disposabl."
        />
      </Head>
      {canUseLiveConvex() ? (
        <LiveShowcaseContent />
      ) : (
        <PublicPageShell activePage="showcase">
          <section className={PUB_HERO_CLASS}>
            <h1 className={PUB_H1_CLASS}>Made with Disposabl</h1>
            <p className={PUB_SUBTITLE_CLASS}>
              Public apps built from a prompt and shipped across web, iOS, Android, and macOS
            </p>
          </section>
          <ShowcaseGrid entries={[]} loading={false} />
        </PublicPageShell>
      )}
    </>
  )
}
