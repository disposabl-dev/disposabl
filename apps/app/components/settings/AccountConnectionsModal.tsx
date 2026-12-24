import { ModalClose } from '@disposabl/legacy-ui/client/ui'
import { Dialog, SafeArea, Scroll } from 'one/ui'
import { Glyph } from '../design/Icons'
import { SettingsView, type SettingsFocusSection } from './SettingsView'

export function AccountConnectionsModal({
  open,
  onOpenChange,
  initialSection = 'overview',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialSection?: SettingsFocusSection
}) {
  return (
    <Dialog.Root open={open} presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label="Account connections and sign-in defaults"
          style={{
            maxWidth: 560,
            height: 'min(700px, 88vh)',
            maxHeight: '88vh',
            padding: 0,
            gap: 0,
            overflow: 'hidden',
          }}
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div className="ds-row-between" style={{ padding: '16px 20px 12px', flexShrink: 0 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <Glyph name="plug" size={16} color="var(--ds-ink-secondary)" />
                <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                  <Dialog.Title className="ds-modal-title">Connections</Dialog.Title>
                  <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                    Shared across all your apps
                  </span>
                </div>
              </div>
              <ModalClose onClose={() => onOpenChange(false)} label="Close connections" />
            </div>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-col" style={{ padding: '0 20px 24px', gap: 16 }}>
                <SettingsView initialSection={initialSection} />
              </div>
            </Scroll>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
