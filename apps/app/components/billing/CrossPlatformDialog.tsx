// Cross-platform subscription dialog, ported from Exact's
// cross-platform-billing alert dialog (apps/apps/app.contract:1442-1446,
// copy adapted to the S12 brief). Shown from Settings when a web-managed
// subscription is tapped on native mobile.

import * as UI from 'one/ui'
import { RADII, TOKENS } from '../../lib/tokens'

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 38,
  paddingLeft: 18,
  paddingRight: 18,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.ink}`,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 13.5,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

export function CrossPlatformDialog({
  open,
  onOpenChange,
  host,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  host: string
}) {
  return (
    <UI.Dialog.Root open={open} onOpenChange={onOpenChange} presentation="adaptive">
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <UI.Dialog.Title style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>
              Subscription managed on web
            </UI.Dialog.Title>
            <UI.Dialog.Description style={{ fontSize: 13.5, lineHeight: '20px', color: TOKENS.muted, margin: 0 }}>
              {`You can't change your subscription in this app. Visit ${host}/dashboard/billing to manage it.`}
            </UI.Dialog.Description>
            <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'flex-end' }}>
              <UI.Dialog.Close style={primaryButtonStyle}>OK</UI.Dialog.Close>
            </div>
          </div>
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
