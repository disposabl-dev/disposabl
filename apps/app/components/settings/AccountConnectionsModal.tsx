import { Glyph } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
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
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      ariaLabel="Account connections and sign-in defaults"
      title="Connections"
      subtitle="Shared across all your apps"
      leading={<Glyph name="plug" size={16} color="var(--ds-ink-secondary)" />}
      closeLabel="Close connections"
      size="lg"
      scrollable
      tall
    >
      <SettingsView initialSection={initialSection} />
    </ModalShell>
  )
}
