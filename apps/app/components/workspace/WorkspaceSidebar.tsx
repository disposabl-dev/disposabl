// Workspace sidebar, ported from Exact's WorkspaceSidebar
// (apps/apps/workspace.contract:141-272): brand row, app picker menu,
// section nav (details/chat/data for an app; Apps/New chat when none),
// billing/connections/feedback rows, appearance toggle, profile card.

import { Link } from 'one'
import * as UI from 'one/ui'
import { DisposablMark } from '../brand/DisposablMark'
import { ModeToggle } from './ModeToggle'
import { TILE_PALETTE, TOKENS, ld } from '../../lib/tokens'

export interface SidebarApp {
  slug: string
  name: string
  status: string
}

export interface SidebarDraft {
  threadId: string
  label: string
  status: string
}

export type WorkspaceSection = 'details' | 'chat' | 'data' | null

const ACTIVE_BG = ld('#e5e2d9', '#222a26')

const rootStyle = {
  width: 252,
  flexShrink: 0,
  height: '100%',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  paddingTop: 14,
  paddingBottom: 12,
  paddingLeft: 12,
  paddingRight: 12,
  backgroundColor: TOKENS.sidebar,
  borderRight: `1px solid ${TOKENS.line}`,
  overflowY: 'auto',
} satisfies One.CSSProperties

const brandStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  paddingTop: 4,
  paddingBottom: 4,
  paddingLeft: 6,
  paddingRight: 6,
  color: TOKENS.ink,
  textDecoration: 'none',
} satisfies One.CSSProperties

const pickerStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 9,
  width: '100%',
  minHeight: 46,
  boxSizing: 'border-box',
  paddingTop: 7,
  paddingBottom: 7,
  paddingLeft: 9,
  paddingRight: 9,
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  cursor: 'pointer',
  textAlign: 'start',
} satisfies One.CSSProperties

const tileStyle = {
  width: 28,
  height: 28,
  borderRadius: 8,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  fontSize: 12,
  fontWeight: 700,
  color: ld('#24322c', '#e5eee7'),
} satisfies One.CSSProperties

const dashedTileStyle = {
  ...tileStyle,
  border: `1px dashed ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.muted,
} satisfies One.CSSProperties

function navLinkStyle(active: boolean): One.CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    width: '100%',
    minHeight: 36,
    boxSizing: 'border-box',
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 10,
    textDecoration: 'none',
    fontSize: 14,
    fontWeight: active ? 650 : 550,
    color: TOKENS.ink,
    backgroundColor: active ? ACTIVE_BG : 'transparent',
  }
}

const actionRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 9,
  width: '100%',
  minHeight: 36,
  boxSizing: 'border-box',
  paddingTop: 6,
  paddingBottom: 6,
  paddingLeft: 10,
  paddingRight: 10,
  borderRadius: 10,
  border: 'none',
  backgroundColor: 'transparent',
  color: TOKENS.ink,
  fontSize: 14,
  fontWeight: 550,
  textAlign: 'start',
  cursor: 'pointer',
} satisfies One.CSSProperties

const statusPillStyle = {
  fontSize: 10,
  fontWeight: 600,
  paddingTop: 2,
  paddingBottom: 2,
  paddingLeft: 6,
  paddingRight: 6,
  borderRadius: 999,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.muted,
  flexShrink: 0,
} satisfies One.CSSProperties

function tileColorFor(key: string): string {
  let hash = 0
  for (let i = 0; i < key.length; i++) hash += key.charCodeAt(i)
  const index = hash % TILE_PALETTE.light.length
  return ld(TILE_PALETTE.light[index], TILE_PALETTE.dark[index])
}

export function WorkspaceSidebar({
  appName,
  slug,
  section,
  apps,
  drafts,
  onOpenApp,
  onOpenDraft,
  onNewApp,
  onBilling,
  onConnections,
  onFeedback,
}: {
  appName?: string
  slug?: string
  section: WorkspaceSection
  apps: SidebarApp[]
  drafts: SidebarDraft[]
  onOpenApp?: (slug: string) => void
  onOpenDraft?: (threadId: string) => void
  onNewApp?: () => void
  onBilling?: () => void
  onConnections?: () => void
  onFeedback?: () => void
}) {
  const current = slug ? apps.find((a) => a.slug === slug) : undefined
  const hasSelection = Boolean(appName || slug || current)
  const displayName = appName ?? current?.name ?? slug ?? 'No app'
  const statusText = current?.status ?? (hasSelection ? 'Draft' : 'No apps yet')
  const initial = displayName.charAt(0).toUpperCase() || 'D'
  const tileBg = tileColorFor(slug ?? displayName)
  const bothEmpty = apps.length === 0 && drafts.length === 0

  return (
    <aside aria-label="Workspace" style={rootStyle}>
      <Link href="/" style={brandStyle}>
        <DisposablMark size={26} />
        <span style={{ fontSize: 16, fontWeight: 750, letterSpacing: '-0.02em' }}>Disposabl</span>
      </Link>

      <UI.Menu.Root>
        <UI.Menu.Trigger style={pickerStyle} aria-label="Select app">
          {hasSelection ? (
            <span style={{ ...tileStyle, backgroundColor: tileBg }}>{initial}</span>
          ) : (
            <span style={dashedTileStyle} aria-hidden="true">
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.9}
                aria-hidden="true"
              >
                <rect x={4} y={4} width={16} height={16} rx={4} strokeDasharray="3 3" />
              </svg>
            </span>
          )}
          <span
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 1,
              flex: 1,
              minWidth: 0,
            }}
          >
            <span
              style={{
                fontSize: 13,
                fontWeight: 650,
                color: TOKENS.ink,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: '100%',
              }}
            >
              {displayName}
            </span>
            <span style={{ fontSize: 11, fontWeight: 550, color: TOKENS.muted }}>{statusText}</span>
          </span>
          <svg
            width={13}
            height={13}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ color: TOKENS.muted, flexShrink: 0 }}
          >
            <path d="m8 9 4-4 4 4" />
            <path d="m8 15 4 4 4-4" />
          </svg>
        </UI.Menu.Trigger>
        <UI.Menu.Popup
          side="bottom"
          align="start"
          style={{
            boxSizing: 'border-box',
            paddingTop: 6,
            paddingBottom: 6,
            paddingLeft: 6,
            paddingRight: 6,
            borderRadius: 12,
            border: `1px solid ${TOKENS.line}`,
            backgroundColor: TOKENS.surface,
            color: TOKENS.ink,
            minWidth: 220,
          }}
        >
          {drafts.length > 0 ? (
            <>
              <UI.Menu.Group>
                <UI.Menu.GroupLabel>Draft chats</UI.Menu.GroupLabel>
                {drafts.map((draft) => (
                  <UI.Menu.Item key={draft.threadId} onClick={() => onOpenDraft?.(draft.threadId)}>
                    {draft.label}
                  </UI.Menu.Item>
                ))}
              </UI.Menu.Group>
              <UI.Menu.Separator />
            </>
          ) : null}
          {apps.length > 0 ? (
            <>
              {apps.map((app) => (
                <UI.Menu.Item key={app.slug} onClick={() => onOpenApp?.(app.slug)}>
                  <span style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <span style={{ flex: 1, minWidth: 0 }}>{app.name}</span>
                    <span style={statusPillStyle}>{app.status}</span>
                  </span>
                </UI.Menu.Item>
              ))}
              <UI.Menu.Separator />
            </>
          ) : null}
          {bothEmpty ? (
            <div style={{ paddingTop: 8, paddingBottom: 8, paddingLeft: 10, paddingRight: 10, color: TOKENS.muted, fontSize: 12 }}>
              No apps yet
            </div>
          ) : null}
          <UI.Menu.Item onClick={() => onNewApp?.()}>New app</UI.Menu.Item>
        </UI.Menu.Popup>
      </UI.Menu.Root>

      <nav aria-label="Workspace" style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 6 }}>
        {slug ? (
          <>
            <Link
              href={`/apps/${slug}`}
              aria-current={section === 'details' ? 'page' : undefined}
              style={navLinkStyle(section === 'details')}
            >
              Details
            </Link>
            <Link
              href={`/apps/${slug}/chat`}
              aria-current={section === 'chat' ? 'page' : undefined}
              style={navLinkStyle(section === 'chat')}
            >
              Chat
            </Link>
            <Link
              href={`/apps/${slug}/data`}
              aria-current={section === 'data' ? 'page' : undefined}
              style={navLinkStyle(section === 'data')}
            >
              Data
            </Link>
          </>
        ) : (
          <>
            <Link href="/apps" style={navLinkStyle(false)}>
              Apps
            </Link>
            <Link href="/chat" style={navLinkStyle(false)}>
              New chat
            </Link>
          </>
        )}
      </nav>

      <div style={{ flex: 1 }} />
      <div style={{ height: 1, width: '100%', backgroundColor: TOKENS.line }} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <button type="button" onClick={() => onBilling?.()} style={actionRowStyle}>
          Billing
        </button>
        <button type="button" onClick={() => onConnections?.()} style={actionRowStyle}>
          Connections
        </button>
        <button type="button" onClick={() => onFeedback?.()} style={actionRowStyle}>
          Feedback
        </button>
      </div>

      <ModeToggle />

      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          paddingTop: 9,
          paddingBottom: 9,
          paddingLeft: 10,
          paddingRight: 10,
          borderRadius: 12,
          backgroundColor: TOKENS.surface,
          border: `1px solid ${TOKENS.line}`,
        }}
      >
        <span
          style={{
            width: 32,
            height: 32,
            borderRadius: 9,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            backgroundColor: ld(TILE_PALETTE.light[0], TILE_PALETTE.dark[0]),
            color: ld('#24322c', '#e5eee7'),
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          G
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', gap: 1, flex: 1, minWidth: 0 }}>
          <span
            style={{
              fontSize: 13,
              fontWeight: 650,
              color: TOKENS.ink,
            }}
          >
            Guest
          </span>
          <span
            aria-label="email hidden"
            style={{ fontSize: 11, color: TOKENS.muted, filter: 'blur(3.5px)' }}
          >
            signed out
          </span>
        </span>
        <Link
          href="/sign-in"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            minHeight: 30,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: 999,
            border: `1px solid ${TOKENS.line}`,
            color: TOKENS.ink,
            fontSize: 12.5,
            fontWeight: 600,
            textDecoration: 'none',
            flexShrink: 0,
          }}
        >
          Sign out
        </Link>
      </div>
    </aside>
  )
}
