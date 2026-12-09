// App detail page, ported from Exact's AppDetailPage
// (apps/apps/app-detail.contract:363-708): hero + actions, owner/non-owner
// branches, latest-stable release row, and the previews list (search,
// status filter pills, swipe-to-publish/discard rows, pagination).
//
// Data arrives via props (stub in S7 — see routes/apps/[slug]/index.tsx
// wiring note). Preview publish/discard/refresh and platform opens are
// callbacks; the route pulses until backend actions exist.

import { useState } from 'react'
import { Link } from 'one'
import { One } from 'one'
import * as UI from 'one/ui'
import { DisposablLoader } from '../brand/DisposablLoader'
import { pulse } from '../../lib/prefsStorage'
import {
  PREVIEW_FILTERS,
  canDiscard,
  canPublish,
  filterPreviews,
  formatAge,
  previewFilterCounts,
  statusColors,
  type AppPageData,
  type PlatformLink,
  type PreviewFilterId,
  type PreviewItem,
  type ReleaseInfo,
} from '../../lib/appDetail'
import { CONTENT_WIDTHS, RADII, TOKENS, TILE_PALETTE, ld } from '../../lib/tokens'

export type AppDetailStatus = 'loading' | 'failed' | 'notfound' | 'ready'

const PLATFORM_LABELS: Record<string, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  sdk: 'SDK',
  testflight: 'TestFlight',
  'google-play': 'Google Play',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

const PLATFORM_BADGES: Record<string, string> = {
  web: 'WEB',
  ios: 'IOS',
  android: 'AND',
  macos: 'MAC',
  windows: 'WIN',
  linux: 'LIN',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  sdk: 'SDK',
  testflight: 'TF',
  'google-play': 'GP',
  qr: 'QR',
}

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

function platformBadge(platform: string): string {
  return PLATFORM_BADGES[platform] ?? platform.slice(0, 3).toUpperCase()
}

function tileColorFor(key: string): string {
  let hash = 0
  for (let i = 0; i < key.length; i++) hash += key.charCodeAt(i)
  const index = hash % TILE_PALETTE.light.length
  return ld(TILE_PALETTE.light[index], TILE_PALETTE.dark[index])
}

const rootStyle = {
  width: '100%',
  maxWidth: CONTENT_WIDTHS.detail,
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 18,
  paddingBottom: 'calc(48px + env(safe-area-inset-bottom, 0px))',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  color: TOKENS.ink,
} satisfies One.CSSProperties

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  minHeight: 38,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: 10,
  border: 'none',
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 13.5,
  fontWeight: 600,
  textDecoration: 'none',
  cursor: 'pointer',
} satisfies One.CSSProperties

const secondaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  minHeight: 38,
  paddingLeft: 14,
  paddingRight: 14,
  borderRadius: 10,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 13.5,
  fontWeight: 600,
  textDecoration: 'none',
  cursor: 'pointer',
} satisfies One.CSSProperties

const badgeStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 30,
  height: 26,
  paddingLeft: 6,
  paddingRight: 6,
  boxSizing: 'border-box',
  borderRadius: 8,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.02em',
  textDecoration: 'none',
  cursor: 'pointer',
} satisfies One.CSSProperties

function previewStatusText(preview: PreviewItem): string {
  switch (preview.status) {
    case 'published':
      return 'Published'
    case 'closed':
      return 'Closed'
    case 'archived':
      return 'Archived'
    case 'building':
      return 'Building'
    default:
      return 'In review'
  }
}

function ReleaseRow({
  release,
  now,
  onOpenPlatform,
}: {
  release: ReleaseInfo
  now: number
  onOpenPlatform?: (link: PlatformLink) => void
}) {
  const age = formatAge(release.updatedAt, now)
  const statusText =
    release.status === 'live'
      ? 'Live'
      : release.status === 'building'
        ? 'Building'
        : release.status === 'failed'
          ? 'Failed'
          : 'Native build'
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 58,
        boxSizing: 'border-box',
        paddingTop: 10,
        paddingBottom: 10,
        paddingLeft: 2,
        paddingRight: 2,
        borderTop: `1px solid ${TOKENS.line}`,
      }}
    >
      {release.status === 'building' ? (
        <UI.Spinner size="regular" color="#d97706" aria-label="Building" />
      ) : (
        <span
          aria-hidden="true"
          style={{
            width: 12,
            height: 12,
            borderRadius: 999,
            flexShrink: 0,
            backgroundColor:
              release.status === 'failed'
                ? ld('#dc2626', '#ef4444')
                : release.status === 'native'
                  ? ld('#2563eb', '#3b82f6')
                  : TOKENS.publishBg,
          }}
        />
      )}
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: 14, fontWeight: 650, color: TOKENS.ink }}>Latest stable</span>
        <span style={{ fontSize: 11, color: TOKENS.muted }}>
          {statusText}
          {age ? ` · ${age}` : ''}
        </span>
      </span>
      <span style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 4, flexShrink: 0 }}>
        {release.links.map((link) => {
          const label = `Open ${platformLabel(link.platform)}`
          if (link.kind === 'link' && link.url) {
            return (
              <a
                key={link.platform}
                href={link.url}
                aria-label={label}
                style={badgeStyle}
              >
                {platformBadge(link.platform)}
              </a>
            )
          }
          return (
            <button
              key={link.platform}
              type="button"
              aria-label={label}
              onClick={() => onOpenPlatform?.(link)}
              style={badgeStyle}
            >
              {platformBadge(link.platform)}
            </button>
          )
        })}
      </span>
    </div>
  )
}

export function AppDetail({
  slug,
  data,
  status,
  showMyApps,
  notice,
  onRetry,
  onPublish,
  onDiscard,
  onRefresh,
  onOpenPreview,
  onOpenPlatform,
}: {
  slug: string
  data: AppPageData | null
  status: AppDetailStatus
  showMyApps?: boolean
  notice?: { kind: 'error' | 'success'; text: string }
  onRetry?: () => void
  onPublish?: (id: string) => void
  onDiscard?: (id: string) => void
  onRefresh?: (id: string) => void
  onOpenPreview: (preview: PreviewItem, mode?: 'preview-review' | 'preview-qr') => void
  onOpenPlatform?: (link: PlatformLink) => void
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<PreviewFilterId>('all')
  const [page, setPage] = useState(0)
  const [copied, setCopied] = useState(false)
  const [now] = useState(() => Date.now())

  if (status === 'loading' || (status === 'ready' && !data)) {
    return (
      <section data-testid="app-detail" style={rootStyle}>
        <div
          role="status"
          aria-label="Loading app"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: 56,
            paddingBottom: 56,
          }}
        >
          <DisposablLoader />
        </div>
      </section>
    )
  }

  if (status === 'failed') {
    return (
      <section data-testid="app-detail" style={rootStyle}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <p role="alert" style={{ color: TOKENS.dangerText, fontSize: 14, lineHeight: '21px', margin: 0 }}>
            Could not load this app.
          </p>
          <button type="button" onClick={() => onRetry?.()} style={secondaryButtonStyle}>
            Try again
          </button>
        </div>
      </section>
    )
  }

  if (status === 'notfound' || !data) {
    return (
      <section data-testid="app-detail" style={rootStyle}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
          <p style={{ color: TOKENS.muted, fontSize: 15, lineHeight: '23px', margin: 0 }}>
            This app could not be found.
          </p>
          {showMyApps ? (
            <Link href="/apps" style={secondaryButtonStyle}>
              My Apps
            </Link>
          ) : null}
        </div>
      </section>
    )
  }

  const webLink = data.releases
    .flatMap((r) => r.links)
    .find((l) => l.platform === 'web' && l.url)
  const copyUrl = webLink?.url ?? `https://disposabl.dev/apps/${slug}`
  const heroPlatforms = [...new Set(data.releases.flatMap((r) => r.links.map((l) => l.platform)))]
  const counts = previewFilterCounts(data.previews)
  const filtered = filterPreviews(data.previews, { search, filter })
  const pageCount = Math.max(1, Math.ceil(filtered.length / 10))
  const currentPage = Math.min(page, pageCount - 1)
  const shownPreviews = filtered.slice(currentPage * 10, currentPage * 10 + 10)

  const copyAppUrl = async () => {
    try {
      await One.Clipboard.setString(copyUrl)
    } catch {
      // Clipboard unavailable — leave the label unchanged.
      return
    }
    setCopied(true)
    pulse('selection')
    setTimeout(() => setCopied(false), 2000)
  }

  const renderPreviewRow = (preview: PreviewItem) => {
    const colors = statusColors(preview.status)
    const isClosed = preview.status === 'closed'
    const isMuted = isClosed || preview.status === 'archived'
    const age = formatAge(preview.createdAt, now)
    const row = (
      <div
        data-testid={`preview-row-${preview.id}`}
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 10,
          width: '100%',
          minHeight: 58,
          boxSizing: 'border-box',
          paddingTop: 10,
          paddingBottom: 10,
          paddingLeft: 2,
          paddingRight: 2,
          backgroundColor: TOKENS.workspaceGround,
          borderTop: `1px solid ${TOKENS.line}`,
        }}
      >
        <span style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 0 }}>
          <button
            type="button"
            aria-label={`Review ${preview.title}`}
            onClick={() => onOpenPreview(preview, 'preview-review')}
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: 10,
              width: '100%',
              padding: 0,
              border: 'none',
              backgroundColor: 'transparent',
              textAlign: 'start',
              cursor: 'pointer',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 12,
                height: 12,
                borderRadius: 999,
                flexShrink: 0,
                marginTop: 3,
                backgroundColor: colors.fg,
              }}
            />
            <span
              style={{
                fontSize: 14,
                fontWeight: preview.status === 'open' || preview.status === 'in-review' ? 650 : 600,
                color: isMuted ? TOKENS.muted : TOKENS.ink,
                textDecoration: isClosed ? 'line-through' : 'none',
              }}
            >
              {preview.title}
            </span>
          </button>
            <span style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: TOKENS.muted }}>{previewStatusText(preview)}</span>
              {age ? <span style={{ fontSize: 11, color: TOKENS.muted }}>{age}</span> : null}
              {preview.mediaKind === 'video' ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: ld('#15803d', '#4ade80'),
                    backgroundColor: ld('#e3f1e8', '#12261c'),
                    borderRadius: 999,
                    paddingTop: 1,
                    paddingBottom: 1,
                    paddingLeft: 7,
                    paddingRight: 7,
                  }}
                >
                  Video
                </span>
              ) : preview.mediaKind === 'screenshots' ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: TOKENS.muted,
                    backgroundColor: TOKENS.surfaceSubtle,
                    borderRadius: 999,
                    paddingTop: 1,
                    paddingBottom: 1,
                    paddingLeft: 7,
                    paddingRight: 7,
                  }}
                >
                  Screenshots
                </span>
              ) : null}
              {preview.prNumber ? (
                <span style={{ fontSize: 11, fontWeight: 550, color: TOKENS.muted }}>
                  {`#${preview.prNumber}`}
                </span>
              ) : null}
            </span>
            {preview.summary ? (
              <span
                style={{
                  fontSize: 12,
                  lineHeight: '17px',
                  color: TOKENS.muted,
                  lineClamp: 2,
                  overflow: 'hidden',
                }}
              >
                {preview.summary}
              </span>
            ) : null}
            {preview.status === 'archived' ? (
              <button
                type="button"
                aria-label={`Refresh ${preview.title}`}
                onClick={() => onRefresh?.(preview.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  alignSelf: 'flex-start',
                  minHeight: 24,
                  paddingLeft: 9,
                  paddingRight: 9,
                  borderRadius: 999,
                  border: `1px solid ${TOKENS.line}`,
                  backgroundColor: 'transparent',
                  color: TOKENS.muted,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Refresh
              </button>
            ) : null}
          </span>
        <span style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 4, flexShrink: 0 }}>
          {preview.platforms.map((platform) => (
            <span key={platform} aria-label={platformLabel(platform)} style={badgeStyle}>
              {platformBadge(platform)}
            </span>
          ))}
          {preview.webUrl ? (
            <button
              type="button"
              aria-label={`Show QR for ${preview.title}`}
              onClick={() => onOpenPreview(preview, 'preview-qr')}
              style={badgeStyle}
            >
              QR
            </button>
          ) : null}
        </span>
      </div>
    )

    if (canPublish(preview) && canDiscard(preview)) {
      return (
        <UI.Swipeable.Root key={preview.id}>
          {row}
          <UI.Swipeable.Actions edge="trailing">
            <UI.Swipeable.Action color="#15803d" onAction={() => onPublish?.(preview.id)}>
              {`Publish ${preview.title}`}
            </UI.Swipeable.Action>
            <UI.Swipeable.Action
              destructive
              color="#dc2626"
              onAction={() => onDiscard?.(preview.id)}
            >
              {`Discard ${preview.title}`}
            </UI.Swipeable.Action>
          </UI.Swipeable.Actions>
        </UI.Swipeable.Root>
      )
    }
    return <div key={preview.id}>{row}</div>
  }

  return (
    <section data-testid="app-detail" style={rootStyle}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {data.iconUrl ? (
          <img
            src={data.iconUrl}
            alt=""
            aria-hidden="true"
            style={{
              width: 48,
              height: 48,
              borderRadius: 13,
              objectFit: 'cover',
              flexShrink: 0,
              display: 'block',
              border: `1px solid ${TOKENS.line}`,
            }}
          />
        ) : (
          <span
            aria-hidden="true"
            style={{
              width: 48,
              height: 48,
              borderRadius: 13,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              backgroundColor: tileColorFor(slug),
              border: `1px solid ${TOKENS.line}`,
              color: ld('#152520', '#e5eee7'),
              fontSize: 18,
              fontWeight: 700,
            }}
          >
            {data.name.charAt(0).toUpperCase() || 'D'}
          </span>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
          <h1
            style={{
              fontSize: 20,
              fontWeight: 700,
              letterSpacing: '-0.02em',
              color: TOKENS.ink,
              margin: 0,
            }}
          >
            {data.name}
          </h1>
          {heroPlatforms.length > 0 ? (
            <span style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {heroPlatforms.map((platform) => {
                const link = data.releases
                  .flatMap((r) => r.links)
                  .find((l) => l.platform === platform)
                const label = platformLabel(platform)
                if (data.owner && link) {
                  return (
                    <button
                      key={platform}
                      type="button"
                      aria-label={`Open ${label}`}
                      onClick={() => onOpenPlatform?.(link)}
                      style={badgeStyle}
                    >
                      {platformBadge(platform)}
                    </button>
                  )
                }
                if (link?.kind === 'link' && link.url) {
                  return (
                    <a key={platform} href={link.url} aria-label={`Open ${label}`} style={badgeStyle}>
                      {platformBadge(platform)}
                    </a>
                  )
                }
                return (
                  <span key={platform} aria-label={label} style={badgeStyle}>
                    {platformBadge(platform)}
                  </span>
                )
              })}
            </span>
          ) : null}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Link href={`/apps/${slug}/chat`} style={primaryButtonStyle}>
          Chat
        </Link>
        {webLink?.url ? (
          <a href={webLink.url} style={secondaryButtonStyle}>
            Open
          </a>
        ) : (
          <button type="button" disabled aria-disabled="true" style={{ ...secondaryButtonStyle, opacity: 0.55, cursor: 'default' }}>
            Open
          </button>
        )}
        <button type="button" onClick={() => void copyAppUrl()} style={secondaryButtonStyle}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      {!data.owner ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            boxSizing: 'border-box',
            paddingTop: 12,
            paddingBottom: 12,
            paddingLeft: 14,
            paddingRight: 14,
            borderRadius: 14,
            border: `1px solid ${TOKENS.line}`,
            backgroundColor: TOKENS.surface,
          }}
        >
          <span style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '19px', color: TOKENS.muted }}>
            {data.signedOut ? "Sign in if this app is yours." : "This app isn't yours."}
          </span>
          <Link href="/sign-in" style={secondaryButtonStyle}>
            {data.signedOut ? 'Sign in' : 'Switch account'}
          </Link>
        </div>
      ) : data.releases.length === 0 && data.previews.length === 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            boxSizing: 'border-box',
            paddingTop: 24,
            paddingBottom: 24,
            paddingLeft: 16,
            paddingRight: 16,
            borderRadius: 14,
            border: `1px solid ${TOKENS.line}`,
            backgroundColor: TOKENS.surface,
          }}
        >
          <p style={{ color: TOKENS.muted, fontSize: 13, lineHeight: '19px', textAlign: 'center', margin: 0 }}>
            No builds yet. Chat to create the first version.
          </p>
          <Link href={`/apps/${slug}/chat`} style={primaryButtonStyle}>
            Chat
          </Link>
        </div>
      ) : (
        <>
          {data.releases.length > 0 ? (
            <div>
              <h2 style={{ fontSize: 15, fontWeight: 700, marginTop: 4, marginBottom: 2 }}>Latest stable</h2>
              {data.releases.map((release) => (
                <ReleaseRow key={release.id} release={release} now={now} onOpenPlatform={onOpenPlatform} />
              ))}
            </div>
          ) : null}

          {data.previewTotal > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                <h2 style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>Previews</h2>
                <span style={{ fontSize: 12, color: TOKENS.muted }}>{data.previewTotal}</span>
              </div>

              {data.previewTotal > 5 ? (
                <UI.Input
                  aria-label="Search previews"
                  value={search}
                  onValueChange={(value) => {
                    setSearch(value)
                    setPage(0)
                  }}
                  placeholder="Search previews"
                  style={{
                    height: 32,
                    boxSizing: 'border-box',
                    paddingLeft: 10,
                    paddingRight: 10,
                    borderRadius: 9,
                    border: `1px solid ${TOKENS.line}`,
                    backgroundColor: TOKENS.surface,
                    color: TOKENS.ink,
                    fontSize: 13,
                  }}
                />
              ) : null}

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  gap: 6,
                  alignItems: 'center',
                  overflowX: 'auto',
                  paddingTop: 2,
                  paddingBottom: 2,
                }}
              >
                {PREVIEW_FILTERS.map((f) => {
                  const selected = filter === f.id
                  const colors = f.id === 'all' ? null : statusColors(f.id === 'in-review' ? 'in-review' : f.id)
                  return (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`preview-filter-${f.id}`}
                      onClick={() => {
                        setFilter(f.id)
                        setPage(0)
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                        height: 30,
                        paddingLeft: 11,
                        paddingRight: 11,
                        boxSizing: 'border-box',
                        borderRadius: RADII.pill,
                        border: selected ? `1px solid ${colors ? colors.fg : TOKENS.ink}` : `1px solid ${TOKENS.line}`,
                        backgroundColor: selected && colors ? colors.bg : 'transparent',
                        color: selected && colors ? colors.fg : TOKENS.muted,
                        fontSize: 12,
                        fontWeight: selected ? 650 : 550,
                        cursor: 'pointer',
                        flexShrink: 0,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {f.label} {counts[f.id]}
                    </button>
                  )
                })}
              </div>

              {notice ? (
                <p
                  role={notice.kind === 'error' ? 'alert' : 'status'}
                  data-testid="preview-notice"
                  style={{
                    fontSize: 12,
                    fontWeight: 550,
                    margin: 0,
                    color: notice.kind === 'error' ? TOKENS.dangerText : ld('#15803d', '#4ade80'),
                  }}
                >
                  {notice.text}
                </p>
              ) : null}

              {filtered.length === 0 ? (
                <p style={{ color: TOKENS.muted, fontSize: 13, lineHeight: '19px', margin: 0 }}>
                  No previews match.
                </p>
              ) : (
                <div>{shownPreviews.map(renderPreviewRow)}</div>
              )}

              {pageCount > 1 ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingTop: 6,
                  }}
                >
                  <button
                    type="button"
                    aria-label="Previous page"
                    disabled={currentPage === 0}
                    onClick={() => setPage(Math.max(0, currentPage - 1))}
                    style={{
                      ...secondaryButtonStyle,
                      opacity: currentPage === 0 ? 0.45 : 1,
                      cursor: currentPage === 0 ? 'default' : 'pointer',
                    }}
                  >
                    Previous
                  </button>
                  <span style={{ fontSize: 12, color: TOKENS.muted }}>
                    {`Page ${currentPage + 1} of ${pageCount}`}
                  </span>
                  <button
                    type="button"
                    aria-label="Next page"
                    disabled={currentPage >= pageCount - 1}
                    onClick={() => setPage(Math.min(pageCount - 1, currentPage + 1))}
                    style={{
                      ...secondaryButtonStyle,
                      opacity: currentPage >= pageCount - 1 ? 0.45 : 1,
                      cursor: currentPage >= pageCount - 1 ? 'default' : 'pointer',
                    }}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
