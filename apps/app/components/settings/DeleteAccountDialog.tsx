// Delete-account confirmation, ported from Exact's settings action
// (settings.deleteTitle / settings.deleteBody, apps/apps/strings/en.json).
// One/ui AlertDialog: as a card it does not dismiss on outside press
// (Escape/Cancel do); on iOS it presents as the system alert/action sheet.

import * as UI from 'one/ui'
import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'

export interface DeleteAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}

const popupStyle = {
  width: '100%',
  maxWidth: '24rem',
  boxSizing: 'border-box',
  borderRadius: 22,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  padding: 24,
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 18,
  fontWeight: 700,
  lineHeight: '24px',
  margin: 0,
} satisfies One.CSSProperties

const descriptionStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '20px',
  marginTop: 8,
  marginBottom: 0,
} satisfies One.CSSProperties

const actionsStyle = {
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'flex-end',
  gap: 12,
  marginTop: 20,
} satisfies One.CSSProperties

const cancelButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 42,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const deleteButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 42,
  paddingLeft: 16,
  paddingRight: 16,
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.dangerBg,
  color: TOKENS.dangerText,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 700,
  lineHeight: '20px',
  cursor: 'pointer',
} satisfies One.CSSProperties

export function DeleteAccountDialog({ open, onOpenChange, onConfirm }: DeleteAccountDialogProps) {
  function confirm() {
    pulse('error')
    onConfirm()
    onOpenChange(false)
  }

  return (
    <UI.AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <UI.AlertDialog.Viewport>
        <UI.AlertDialog.Backdrop />
        <UI.AlertDialog.Popup style={popupStyle}>
          <UI.AlertDialog.Title style={titleStyle}>Delete account?</UI.AlertDialog.Title>
          <UI.AlertDialog.Description style={descriptionStyle}>
            This permanently deletes your account and signs you out on all devices. This cannot
            be undone.
          </UI.AlertDialog.Description>
          <div style={actionsStyle}>
            <UI.AlertDialog.Close style={cancelButtonStyle}>Cancel</UI.AlertDialog.Close>
            <button type="button" style={deleteButtonStyle} onClick={confirm}>
              Delete account
            </button>
          </div>
        </UI.AlertDialog.Popup>
      </UI.AlertDialog.Viewport>
    </UI.AlertDialog.Root>
  )
}
