import { useConvexAuth, useQuery } from 'convex/react'
import { Head, Link, useRouter } from 'one'
import { useMemo, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import { orderedAppPlatforms, PLATFORM_DISPLAY_NAMES } from '../lib/appDistribution'
import { formatRelativeTime, type PlatformKey } from '../lib/types'
import { canUseLiveConvex } from '../lib/workspaceData'
import { AppGlyphTile } from '../components/design/Brand'
import { Glyph, PlatformIcon } from '../components/design/Icons'
import { PublicPageShell } from '../components/home/PublicPageShell'

const FILTER_OPTIONS: ReadonlyArray<{ id: PlatformKey | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'web', label: 'Web' },
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' },
  { id: 'macos', label: 'macOS' },
]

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
      <section className="ds-pub-showcase-controls" aria-label="Filter showcase apps">
        <div className="ds-pub-search">
          <Glyph name="search" size={16} color="var(--ds-ink-muted)" />
          <input
            type="search"
            aria-label="Search showcase apps"
            placeholder="Search apps"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="ds-pub-search-input"
          />
          {query ? (
            <button
              type="button"
              className="ds-pub-search-clear"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <Glyph name="close" size={14} />
            </button>
          ) : null}
        </div>

        <div className="ds-pub-filter-row" role="group" aria-label="Filter by platform">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="ds-pub-filter-chip"
              aria-pressed={platformFilter === opt.id}
              onClick={() => setPlatformFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {loading ? (
        <section className="ds-pub-showcase-grid" role="status" aria-label="Loading showcase apps">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="ds-pub-showcase-card is-skeleton" aria-hidden="true">
              <div className="ds-pub-card-head">
                <div
                  className="ds-pub-skeleton"
                  style={{ width: 48, height: 48, borderRadius: 12 }}
                />
                <div className="ds-pub-skel-lines">
                  <div className="ds-pub-skeleton" style={{ width: '64%', height: 15 }} />
                  <div className="ds-pub-skeleton" style={{ width: '36%', height: 12 }} />
                </div>
              </div>
              <div className="ds-pub-skeleton" style={{ width: '50%', height: 20 }} />
            </div>
          ))}
        </section>
      ) : filtered.length === 0 ? (
        <section className="ds-pub-showcase-empty" aria-label="No apps found">
          <Glyph name="apps" size={28} color="var(--ds-ink-muted)" />
          <h2 className="ds-pub-empty-title">
            {entries.length === 0 ? 'No public apps yet' : 'No matching apps'}
          </h2>
          <p className="ds-pub-empty-sub">
            {entries.length === 0
              ? 'Publish any app as Public from its Share menu to feature it here.'
              : 'Try a different search or platform filter.'}
          </p>
          {entries.length === 0 ? (
            <Link href="/" className="ds-pub-accent-cta">
              Build an app
            </Link>
          ) : (
            <button
              type="button"
              className="ds-pub-secondary-cta"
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
        <section className="ds-pub-showcase-grid" aria-label="Public apps">
          {filtered.map((item) => {
            const visiblePlatforms = orderedAppPlatforms(item.platforms).filter(
              (p) => p === 'web' || p === 'ios' || p === 'android' || p === 'macos',
            )
            const detailHref = `/apps/${encodeURIComponent(item.appId)}`
            return (
              <article key={item.appId} className="ds-pub-showcase-card">
                <a href={detailHref} className="ds-pub-card-link">
                  <div className="ds-pub-card-head">
                    <AppGlyphTile
                      name={item.name}
                      slug={item.slug}
                      iconUrl={item.iconUrl}
                      size={48}
                    />
                    <div className="ds-pub-card-meta">
                      <h2 className="ds-pub-card-title">{item.name}</h2>
                      <span className="ds-pub-card-time">
                        Updated {formatRelativeTime(item.lastActivityAt)}
                      </span>
                    </div>
                  </div>

                  <div className="ds-pub-card-platforms" aria-label="Available platforms">
                    {visiblePlatforms.map((plat) => (
                      <span key={plat} className="ds-pub-plat-tag">
                        <PlatformIcon platform={plat} size={13.5} monochrome />
                        <span>{PLATFORM_DISPLAY_NAMES[plat] ?? plat}</span>
                      </span>
                    ))}
                  </div>
                </a>

                <div className="ds-pub-card-footer">
                  <a href={detailHref} className="ds-pub-card-action">
                    <span>View app</span>
                    <Glyph name="chevron-right" size={14} />
                  </a>
                  {item.url ? (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ds-pub-card-open"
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
  const raw = useQuery(api.v2.apps.index.showcase, {})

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
      <section className="ds-pub-hero">
        <h1 className="ds-pub-h1">Made with Disposabl</h1>
        <p className="ds-pub-subtitle">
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
          <section className="ds-pub-hero">
            <h1 className="ds-pub-h1">Made with Disposabl</h1>
            <p className="ds-pub-subtitle">
              Public apps built from a prompt and shipped across web, iOS, Android, and macOS
            </p>
          </section>
          <ShowcaseGrid entries={[]} loading={false} />
        </PublicPageShell>
      )}
    </>
  )
}
