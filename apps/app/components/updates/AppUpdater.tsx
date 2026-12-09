// App updater banner + dialog, ported from Exact's AppUpdater
// (apps/apps/updates.contract) onto One.Updates via hooks/useAppUpdates.
// Renders null unless an update is available (never on web/debug builds
// where One.Updates.isEnabled is false).
//
// Position: banner uses position:'fixed' (bottom-right, safe-area aware).
// One.CSSProperties accepts 'fixed'; on web it anchors to the viewport,
// on native release builds it anchors to the window frame. Visual
// verification on a native device is pending (no device in this slice).

import { useState } from 'react'
import * as UI from 'one/ui'
import { useAppUpdates } from '../../hooks/useAppUpdates'
import { RADII, TOKENS } from '../../lib/tokens'

const bannerStyle = {
  position: 'fixed',
  right: 18,
  bottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
  zIndex: 30,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 7,
  minHeight: 38,
  paddingLeft: 14,
  paddingRight: 14,
  borderRadius: RADII.pill,
  border: 'none',
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 12.5,
  fontWeight: 650,
  cursor: 'pointer',
  boxShadow: '0 10px 28px light-dark(#0000004d, #00000080)',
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

const primaryButtonStyle = {
  ...outlinedButtonStyle,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  border: `1px solid ${TOKENS.ink}`,
}

export function AppUpdater() {
  const { available, updating, applyUpdate, stagedVersion } = useAppUpdates()
  const [dismissed, setDismissed] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!available || dismissed) return null

  const skip = () => {
    setDismissed(true)
    setDialogOpen(false)
  }

  const apply = async () => {
    setError(null)
    try {
      await applyUpdate()
    } catch {
      setError('Could not install the update. Try again.')
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={updating}
        onClick={() => setDialogOpen(true)}
        style={{ ...bannerStyle, opacity: updating ? 0.7 : 1 }}
      >
        {updating ? 'Updating…' : 'Update available'}
      </button>
      <UI.Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen} presentation="adaptive">
        <UI.Dialog.Viewport>
          <UI.Dialog.Backdrop />
          <UI.Dialog.Popup
            style={{
              boxSizing: 'border-box',
              width: '100%',
              maxWidth: '24rem',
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
              <div>
                <UI.Dialog.Title style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>
                  Update available
                </UI.Dialog.Title>
                <UI.Dialog.Description style={{ fontSize: 13, color: TOKENS.muted, marginTop: 4 }}>
                  {stagedVersion
                    ? 'A downloaded update is ready to install. Restart to finish updating.'
                      : 'A new update is available to download.'}
                </UI.Dialog.Description>
              </div>
              {error ? (
                <p role="alert" style={{ color: TOKENS.dangerText, fontSize: 12.5, lineHeight: '18px', margin: 0 }}>
                  {error}
                </p>
              ) : null}
              <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  onClick={skip}
                  style={outlinedButtonStyle}
                >
                  Skip
                </button>
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => void apply()}
                  style={{ ...primaryButtonStyle, opacity: updating ? 0.6 : 1 }}
                >
                  {updating ? 'Updating…' : stagedVersion ? 'Restart to update' : 'Download update'}
                </button>
              </div>
            </div>
          </UI.Dialog.Popup>
        </UI.Dialog.Viewport>
      </UI.Dialog.Root>
    </>
  )
}
