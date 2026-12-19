import { One } from 'one'
import * as UI from 'one/ui'
import { useState } from 'react'
import type { AppDeployment, PlatformKey } from '../../lib/types'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph, PlatformIcon, PlatformStatusGlyph } from '../design/Icons'

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

/**
 * Interactive platform badge with zero sub-icon clutter on ready builds.
 * - Ready: pure icon button; click/tap opens link or install flow directly.
 * - Loading / Pending: orbiting ring; tap (phone) or click (web/desktop) opens a crisp Popover explaining it's pending.
 * - Error / Failed: red `!` sub-badge; tap (phone) or click (web/desktop) opens a crisp Popover showing the error + "Fix in Chat".
 */
export function PlatformStatusChip({
  platform,
  deployment,
  ariaLabel,
  size = 24,
  onReadyPress,
  onFixError,
}: {
  platform: PlatformKey
  deployment?: AppDeployment
  ariaLabel: string
  size?: number
  onReadyPress: () => void
  onFixError?: (dep: AppDeployment) => void
}) {
  const [open, setOpen] = useState(false)
  const status = deployment?.status
  const isPending = status === 'building' || status === 'pending'
  const isError = status === 'error' || status === 'failed'

  if (!isPending && !isError) {
    return (
      <button
        type="button"
        className="ds-btn ds-chip-btn"
        aria-label={ariaLabel}
        onClick={onReadyPress}
      >
        <PlatformStatusGlyph platform={platform} status={status} size={size} />
      </button>
    )
  }

  const label = PLATFORM_LABELS[platform] ?? platform

  return (
    <UI.Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) One.Haptics.selection()
        setOpen(next)
      }}
    >
      <UI.Popover.Trigger
        className="ds-btn ds-chip-btn"
        aria-label={ariaLabel}
        onClick={() => {
          One.Haptics.selection()
          setOpen((v) => !v)
        }}
      >
        <PlatformStatusGlyph platform={platform} status={status} size={size} />
      </UI.Popover.Trigger>
      {open ? (
        <UI.Popover.Viewport>
          <UI.Popover.Popup
            side="top"
            align="end"
            sideOffset={8}
            style={{
              width: 248,
              maxWidth: 'calc(100vw - 32px)',
              padding: '11px 13px',
              borderRadius: 14,
              backgroundColor: 'var(--ds-elevated)',
              border: isError
                ? '1px solid light-dark(rgba(185,28,46,0.28), rgba(255,107,122,0.34))'
                : '1px solid var(--ds-border-strong)',
              boxShadow: '0 12px 32px light-dark(rgba(21,36,30,0.16), rgba(0,0,0,0.68))',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              zIndex: 75,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <PlatformIcon platform={platform} size={14} />
                {isPending ? (
                  <DisposablInlineLoader />
                ) : (
                  <Glyph name="alert" size={14} color="var(--ds-error)" />
                )}
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 650,
                    color: isError ? 'var(--ds-error)' : 'var(--ds-ink)',
                  }}
                >
                  {label} · {isPending ? (status === 'pending' ? 'Pending' : 'Building') : 'Failed'}
                </span>
              </div>
              <UI.Popover.Close
                className="ds-btn ds-ghost-icon"
                aria-label="Close status"
                style={{ width: 24, height: 24, minWidth: 24, minHeight: 24 }}
              >
                <Glyph name="close" size={12.5} />
              </UI.Popover.Close>
            </div>

            <p
              style={{
                margin: 0,
                fontSize: 12.5,
                lineHeight: 1.45,
                color: 'var(--ds-ink-secondary)',
                overflowWrap: 'anywhere',
              }}
            >
              {isPending
                ? 'Build in progress. Link updates automatically when ready.'
                : deployment?.errorMessage || 'Build failed. Open Chat to inspect logs and fix.'}
            </p>

            {deployment?.commitSha ? (
              <span
                style={{
                  fontSize: 11,
                  fontFamily: 'var(--app-font-mono)',
                  color: 'var(--ds-ink-muted)',
                }}
              >
                commit {deployment.commitSha.slice(0, 7)}
              </span>
            ) : null}

            {isError && deployment && onFixError ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 2 }}>
                <UI.Popover.Close
                  className="ds-btn ds-primary-pill"
                  onClick={() => onFixError(deployment)}
                  style={{ minHeight: 30, padding: '0 11px', fontSize: 12 }}
                >
                  <span>Fix in Chat</span>
                </UI.Popover.Close>
              </div>
            ) : null}
          </UI.Popover.Popup>
        </UI.Popover.Viewport>
      ) : null}
    </UI.Popover.Root>
  )
}
