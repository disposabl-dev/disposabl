// Workspace header, ported from Exact's WorkspaceHeader
// (apps/apps/workspace.contract:274-315), simplified for the sidebar frame:
// large = "AppName / Section" breadcrumb (no sidebar toggle in this slice);
// small = back button + title. Rendered by WorkspaceFrame above content.

import type { ReactNode } from 'react'
import { Link } from 'one'
import { TOKENS } from '../../lib/tokens'

const backButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 36,
  height: 36,
  flexShrink: 0,
  padding: 0,
  borderRadius: 999,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  textDecoration: 'none',
  cursor: 'pointer',
} satisfies One.CSSProperties

function BackGlyph() {
  return (
    <svg
      width={17}
      height={17}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  )
}

export function WorkspaceHeader({
  large,
  appName,
  sectionLabel,
  showBack = false,
  onBack,
  rightActions,
}: {
  large: boolean
  appName?: string
  sectionLabel?: string
  showBack?: boolean
  onBack?: () => void
  rightActions?: ReactNode
}) {
  if (large) {
    return (
      <header
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 54,
          flexShrink: 0,
          boxSizing: 'border-box',
          paddingTop: 8,
          paddingBottom: 8,
          paddingLeft: 20,
          paddingRight: 20,
          borderBottom: `1px solid ${TOKENS.line}`,
          backgroundColor: TOKENS.workspaceGround,
        }}
      >
        <span style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
          {appName ? (
            <span
              style={{
                fontSize: 16,
                fontWeight: 700,
                color: TOKENS.ink,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {appName}
            </span>
          ) : null}
          {appName && sectionLabel ? <span style={{ color: TOKENS.muted }}>/</span> : null}
          {sectionLabel ? (
            <span style={{ fontSize: 14, fontWeight: 550, color: TOKENS.muted }}>{sectionLabel}</span>
          ) : null}
        </span>
        {rightActions}
      </header>
    )
  }

  const title = appName ?? sectionLabel ?? 'Disposabl'
  return (
    <header
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 58,
        flexShrink: 0,
        boxSizing: 'border-box',
        paddingTop: 10,
        paddingBottom: 8,
        paddingLeft: 14,
        paddingRight: 14,
        backgroundColor: TOKENS.workspaceGround,
      }}
    >
      {showBack ? (
        onBack ? (
          <button type="button" aria-label="Back to apps" onClick={onBack} style={backButtonStyle}>
            <BackGlyph />
          </button>
        ) : (
          <Link href="/apps" aria-label="Back to apps" style={backButtonStyle}>
            <BackGlyph />
          </Link>
        )
      ) : null}
      <span
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 18,
          fontWeight: 700,
          color: TOKENS.ink,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {title}
      </span>
      {rightActions}
    </header>
  )
}
