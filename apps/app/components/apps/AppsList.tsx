// Apps library section, ported from Exact's AppsListSection
// (apps/apps/app.contract:1478-1589): draft threads, search + sort +
// platform filter chips, app rows with platform badges, pagination.
// Data is passed in as props (stubs until the backend lands — see
// routes/apps/index.tsx wiring note).

import { useState } from 'react'
import { Link } from 'one'
import * as UI from 'one/ui'
import { DisposablLoader } from '../brand/DisposablLoader'
import { ShowcaseStage } from '../showcase/ShowcaseStage'
import {
  PLATFORM_FILTERS,
  filterApps,
  formatAppDate,
  paginateApps,
  sortApps,
  type AppSort,
  type AppSummary,
  type DraftThread,
} from '../../lib/apps'
import { CONTENT_WIDTHS, RADII, TOKENS, TILE_PALETTE, ld } from '../../lib/tokens'

export type AppsListStatus = 'loading' | 'failed' | 'ready'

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
  claude: 'Claude',
  codex: 'Codex',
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
  claude: 'CLD',
  codex: 'CDX',
  'claude-plugin': 'CLD',
  'codex-plugin': 'CDX',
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
  maxWidth: CONTENT_WIDTHS.library,
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 18,
  paddingRight: 18,
  paddingTop: 18,
  paddingBottom: 'calc(32px + env(safe-area-inset-bottom, 0px))',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  color: TOKENS.ink,
} satisfies One.CSSProperties

const headingStyle = {
  fontSize: 28,
  fontWeight: 700,
  lineHeight: '34px',
  letterSpacing: '-0.02em',
  margin: 0,
} satisfies One.CSSProperties

const sectionLabelStyle = {
  fontSize: 12,
  fontWeight: 600,
  color: TOKENS.muted,
  paddingLeft: 2,
  paddingRight: 2,
} satisfies One.CSSProperties

const draftRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  minHeight: 52,
  boxSizing: 'border-box',
  paddingTop: 10,
  paddingBottom: 10,
  paddingLeft: 12,
  paddingRight: 12,
  borderRadius: 12,
  backgroundColor: ld('#edeae4', '#141618'),
  color: TOKENS.ink,
  textDecoration: 'none',
} satisfies One.CSSProperties

const searchRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  width: '100%',
} satisfies One.CSSProperties

const chipStyle = {
  display: 'inline-flex',
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 30,
  paddingLeft: 11,
  paddingRight: 11,
  boxSizing: 'border-box',
  border: 'none',
  borderRadius: RADII.pill,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.muted,
  fontSize: 12,
  fontWeight: 550,
  cursor: 'pointer',
  flexShrink: 0,
} satisfies One.CSSProperties

const chipSelectedStyle = {
  ...chipStyle,
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
} satisfies One.CSSProperties

const appRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 12,
  minHeight: 64,
  boxSizing: 'border-box',
  paddingTop: 10,
  paddingBottom: 10,
  paddingLeft: 8,
  paddingRight: 8,
  borderTop: `1px solid ${TOKENS.line}`,
  color: TOKENS.ink,
  textDecoration: 'none',
} satisfies One.CSSProperties

const badgeStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 30,
  paddingTop: 2,
  paddingBottom: 2,
  paddingLeft: 6,
  paddingRight: 6,
  borderRadius: 6,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.muted,
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.02em',
} satisfies One.CSSProperties

const pagerButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 34,
  paddingLeft: 13,
  paddingRight: 13,
  borderRadius: 10,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 13,
  fontWeight: 550,
  cursor: 'pointer',
} satisfies One.CSSProperties

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 7,
  minHeight: 44,
  paddingLeft: 24,
  paddingRight: 24,
  borderRadius: RADII.pill,
  border: 'none',
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const SORT_ITEMS = [
  { value: 'updated', label: 'Updated' },
  { value: 'created', label: 'Created' },
] as const

export function AppsList({
  apps,
  drafts,
  status,
  onRetry,
  onOpenApp,
  onOpenDraft,
  onCreateApp,
}: {
  apps: AppSummary[]
  drafts: DraftThread[]
  status: AppsListStatus
  onRetry?: () => void
  onOpenApp: (slug: string) => void
  onOpenDraft: (id: string) => void
  onCreateApp: () => void
}) {
  const [search, setSearch] = useState('')
  const [platformFilters, setPlatformFilters] = useState<string[]>([])
  const [sort, setSort] = useState<AppSort>('updated')
  const [page, setPage] = useState(0)

  const filtered = sortApps(filterApps(apps, { search, platforms: platformFilters }), sort)
  const { items, page: currentPage, pageCount } = paginateApps(filtered, page)

  const togglePlatform = (platform: string) => {
    setPlatformFilters((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    )
    setPage(0)
  }

  const showEmptyShowcase = status === 'ready' && apps.length === 0 && drafts.length === 0

  // Exactly one <h1> per state: the showcase owns it in the empty state.
  const heading = showEmptyShowcase ? null : <h1 style={headingStyle}>Apps</h1>

  if (status === 'loading') {
    return (
      <section style={rootStyle}>
        {heading}
        <div
          role="status"
          aria-label="Loading apps"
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
      <section style={rootStyle}>
        {heading}
        <div
          data-testid="apps-failed"
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}
        >
          <p role="alert" style={{ color: TOKENS.dangerText, fontSize: 14, lineHeight: '21px', margin: 0 }}>
            Could not load your apps.
          </p>
          <button type="button" onClick={() => onRetry?.()} style={pagerButtonStyle}>
            Try again
          </button>
        </div>
      </section>
    )
  }

  if (showEmptyShowcase) {
    return (
      <section style={rootStyle}>
        <div
          data-testid="apps-empty"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 22,
            paddingTop: 10,
          }}
        >
          <ShowcaseStage mobile={false} onSelect={() => onCreateApp()} />
          <button type="button" onClick={() => onCreateApp()} style={primaryButtonStyle}>
            Create app
          </button>
        </div>
      </section>
    )
  }

  return (
    <section style={rootStyle}>
      {heading}

      {drafts.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={sectionLabelStyle}>Draft chats</span>
          {drafts.map((draft) => {
            const label = draft.label || 'New app'
            const date = formatAppDate(draft.updatedAt)
            return (
              <Link
                key={draft._id}
                href={`/chat/${draft._id}`}
                data-testid={`apps-draft-${draft._id}`}
                onClick={() => onOpenDraft(draft._id)}
                style={draftRowStyle}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 9,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: ld('#e1ddd5', '#22262a'),
                    color: TOKENS.muted,
                    fontSize: 13,
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {label.charAt(0).toUpperCase() || 'C'}
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: TOKENS.ink }}>{label}</span>
                  <span style={{ fontSize: 12, color: TOKENS.muted }}>
                    {draft.status === 'setting-up' ? 'Setting up' : 'New chat'}
                  </span>
                </span>
                {date ? (
                  <span style={{ fontSize: 12, color: TOKENS.muted, flexShrink: 0 }}>{date}</span>
                ) : null}
              </Link>
            )
          })}
        </div>
      ) : null}

      {apps.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={searchRowStyle}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                flex: 1,
                minWidth: 0,
                height: 38,
                boxSizing: 'border-box',
                paddingLeft: 12,
                paddingRight: 12,
                borderRadius: 12,
                backgroundColor: TOKENS.surfaceSubtle,
              }}
            >
              <svg
                width={15}
                height={15}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{ color: TOKENS.muted, flexShrink: 0 }}
              >
                <circle cx={11} cy={11} r={7} />
                <line x1={20} y1={20} x2={16.65} y2={16.65} />
              </svg>
              <UI.Input
                aria-label="Search apps"
                data-testid="apps-search"
                value={search}
                onValueChange={(value) => {
                  setSearch(value)
                  setPage(0)
                }}
                placeholder="Search apps"
                style={{ flex: 1, minWidth: 0, height: '100%', fontSize: 15, color: TOKENS.ink }}
              />
            </div>
            <UI.Select.Root
              items={SORT_ITEMS}
              value={sort}
              onValueChange={(value) => {
                if (value === 'updated' || value === 'created') {
                  setSort(value)
                  setPage(0)
                }
              }}
            >
              <UI.Select.Trigger
                aria-label="Sort apps"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: 38,
                  paddingLeft: 10,
                  paddingRight: 10,
                  boxSizing: 'border-box',
                  borderRadius: 12,
                  border: `1px solid ${TOKENS.line}`,
                  backgroundColor: TOKENS.surfaceSubtle,
                  color: TOKENS.ink,
                  fontSize: 13,
                  fontWeight: 550,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <UI.Select.Value />
              </UI.Select.Trigger>
              <UI.Select.Popup>
                {SORT_ITEMS.map((item) => (
                  <UI.Select.Item key={item.value} value={item.value} label={item.label}>
                    {item.label}
                  </UI.Select.Item>
                ))}
              </UI.Select.Popup>
            </UI.Select.Root>
          </div>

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
            <button
              type="button"
              aria-pressed={platformFilters.length === 0}
              onClick={() => {
                setPlatformFilters([])
                setPage(0)
              }}
              style={platformFilters.length === 0 ? chipSelectedStyle : chipStyle}
            >
              All
            </button>
            {PLATFORM_FILTERS.map((platform) => {
              const selected = platformFilters.includes(platform)
              return (
                <button
                  key={platform}
                  type="button"
                  aria-pressed={selected}
                  aria-label={platformLabel(platform)}
                  onClick={() => togglePlatform(platform)}
                  style={selected ? chipSelectedStyle : chipStyle}
                >
                  {platformLabel(platform)}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {apps.length > 0 && filtered.length === 0 ? (
        <p style={{ color: TOKENS.muted, fontSize: 14, lineHeight: '21px', margin: 0 }}>
          No apps match your filters.
        </p>
      ) : null}

      {items.length > 0 ? (
        <div data-testid="apps-list" style={{ display: 'flex', flexDirection: 'column' }}>
          {items.map((app) => {
            const date = formatAppDate(app.updatedAt)
            return (
              <Link
                key={app._id}
                href={`/apps/${app.slug}`}
                data-testid={`apps-row-${app.slug}`}
                onClick={() => onOpenApp(app.slug)}
                style={appRowStyle}
              >
                {app.iconUrl ? (
                  <img
                    src={app.iconUrl}
                    alt=""
                    aria-hidden="true"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 9,
                      objectFit: 'cover',
                      flexShrink: 0,
                      display: 'block',
                    }}
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 9,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      backgroundColor: tileColorFor(app.slug),
                      color: ld('#24322c', '#e5eee7'),
                      fontSize: 15,
                      fontWeight: 700,
                    }}
                  >
                    {app.name.charAt(0).toUpperCase() || 'D'}
                  </span>
                )}
                <span style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 15, fontWeight: 650, color: TOKENS.ink }}>{app.name}</span>
                  <span style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {app.platforms.slice(0, 5).map((platform) => (
                      <span key={platform} aria-label={platformLabel(platform)} style={badgeStyle}>
                        {platformBadge(platform)}
                      </span>
                    ))}
                    {app.platforms.length > 5 ? (
                      <span aria-label={`${app.platforms.length - 5} more platforms`} style={badgeStyle}>
                        {`+${app.platforms.length - 5}`}
                      </span>
                    ) : null}
                    {app.platforms.length === 0 ? (
                      <span style={{ fontSize: 12, color: TOKENS.muted }}>Draft</span>
                    ) : null}
                  </span>
                </span>
                {date ? (
                  <span style={{ fontSize: 12, color: TOKENS.muted, flexShrink: 0 }}>{date}</span>
                ) : null}
              </Link>
            )
          })}
        </div>
      ) : null}

      {pageCount > 1 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
          }}
        >
          <button
            type="button"
            aria-label="Previous page"
            disabled={currentPage === 0}
            onClick={() => setPage(Math.max(0, currentPage - 1))}
            style={{
              ...pagerButtonStyle,
              opacity: currentPage === 0 ? 0.45 : 1,
              cursor: currentPage === 0 ? 'default' : 'pointer',
            }}
          >
            Previous
          </button>
          <span style={{ color: TOKENS.muted, fontSize: 13 }}>{`Page ${currentPage + 1} of ${pageCount}`}</span>
          <button
            type="button"
            aria-label="Next page"
            disabled={currentPage >= pageCount - 1}
            onClick={() => setPage(Math.min(pageCount - 1, currentPage + 1))}
            style={{
              ...pagerButtonStyle,
              opacity: currentPage >= pageCount - 1 ? 0.45 : 1,
              cursor: currentPage >= pageCount - 1 ? 'default' : 'pointer',
            }}
          >
            Next
          </button>
        </div>
      ) : null}
    </section>
  )
}
