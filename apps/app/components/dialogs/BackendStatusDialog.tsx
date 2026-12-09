// Backend/preview status dialog, ported from Exact's kit
// BackendStatusDialog (packages/disposabl-kit/client/backend-status.contract):
// ready / preview-asleep / prod-down variants with an optional refresh
// progress bar.
//
// Presentational only — exported, not mounted anywhere yet.
// WIRING: mount from Shell once a live() connection source exists
// (preview detection + wake flow), mapping steps to progressPct
// (contacting 25 / waking 60 / reconnecting 85 / ready 100).

import * as UI from 'one/ui'
import { RADII, TOKENS, ld } from '../../lib/tokens'

export type BackendStatusKind = 'ready' | 'preview' | 'prod-down'

const TITLES: Record<BackendStatusKind, string> = {
  ready: 'Preview is back online',
  preview: 'Preview backend is asleep',
  'prod-down': "Can't reach backend",
}

const DEFAULT_BODIES: Record<BackendStatusKind, string> = {
  ready: 'Preview is back online. Reconnecting app…',
  preview:
    'Preview environments pause automatically after 14 days of inactivity. Refresh to wake this preview back up.',
  'prod-down':
    "The app backend isn't responding right now. Check your internet connection or try reconnecting.",
}

const GLYPHS: Record<BackendStatusKind, string> = {
  ready: '✓',
  preview: '⏸',
  'prod-down': '!',
}

const GLYPH_BG: Record<BackendStatusKind, string> = {
  ready: ld('#16a34a', '#22c55e'),
  preview: ld('#fef3c7', '#451a03'),
  'prod-down': ld('#fee2e2', '#450a0a'),
}

const GLYPH_FG: Record<BackendStatusKind, string> = {
  ready: '#ffffff',
  preview: ld('#b45309', '#fbbf24'),
  'prod-down': ld('#b91c1c', '#f87171'),
}

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 38,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.ink}`,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const outlinedButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 38,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

export function BackendStatusDialog({
  open,
  onOpenChange,
  status,
  stepText,
  progressPct,
  error,
  onRefreshOrRetry,
  onDismiss,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: BackendStatusKind
  stepText?: string
  progressPct?: number
  error?: string
  onRefreshOrRetry: () => void
  onDismiss: () => void
}) {
  const pct = progressPct == null ? null : Math.min(100, Math.max(0, Math.round(progressPct)))
  const dismiss = () => {
    onDismiss()
    onOpenChange(false)
  }

  return (
    <UI.Dialog.Root open={open} onOpenChange={onOpenChange} presentation="adaptive">
      <UI.Dialog.Viewport>
        <UI.Dialog.Backdrop />
        <UI.Dialog.Popup
          style={{
            boxSizing: 'border-box',
            width: '100%',
            maxWidth: '25rem',
            paddingTop: 20,
            paddingBottom: 20,
            paddingLeft: 20,
            paddingRight: 20,
            borderRadius: RADII.dialog,
            border: `1px solid ${TOKENS.line}`,
            backgroundColor: TOKENS.surface,
            color: TOKENS.ink,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 999,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  backgroundColor: GLYPH_BG[status],
                  color: GLYPH_FG[status],
                  fontSize: 13,
                  fontWeight: 700,
                }}
              >
                {GLYPHS[status]}
              </span>
              <UI.Dialog.Title style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 700, margin: 0 }}>
                {TITLES[status]}
              </UI.Dialog.Title>
            </div>

            <UI.Dialog.Description style={{ fontSize: 13, lineHeight: '20px', color: TOKENS.muted, margin: 0 }}>
              {DEFAULT_BODIES[status]}
            </UI.Dialog.Description>

            {pct != null ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  boxSizing: 'border-box',
                  paddingTop: 10,
                  paddingBottom: 10,
                  paddingLeft: 12,
                  paddingRight: 12,
                  borderRadius: 12,
                  border: `1px solid ${TOKENS.line}`,
                  backgroundColor: TOKENS.surfaceSubtle,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <span role="status" style={{ fontSize: 12, fontWeight: 600, color: TOKENS.ink }}>
                    {stepText ?? ''}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 600, color: TOKENS.muted }}>{`${pct}%`}</span>
                </div>
                <div
                  aria-hidden="true"
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    width: '100%',
                    height: 6,
                    borderRadius: 999,
                    overflow: 'hidden',
                    backgroundColor: ld('#e5e2da', '#232926'),
                  }}
                >
                  {pct > 0 ? (
                    <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, backgroundColor: TOKENS.coral, flexShrink: 0 }} />
                  ) : null}
                </div>
              </div>
            ) : null}

            {error ? (
              <p role="alert" style={{ color: TOKENS.dangerText, fontSize: 12.5, lineHeight: '18px', margin: 0 }}>
                {error}
              </p>
            ) : null}

            <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={dismiss} style={outlinedButtonStyle}>
                Dismiss
              </button>
              <button type="button" onClick={onRefreshOrRetry} style={primaryButtonStyle}>
                {status === 'preview' ? 'Refresh preview' : status === 'ready' ? 'Retry' : 'Retry'}
              </button>
            </div>
          </div>
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
