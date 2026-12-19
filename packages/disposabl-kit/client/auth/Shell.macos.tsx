import { project } from '../../features'
import { macOS } from 'one/macos'
import { Slot } from 'one'
import { Dialog } from 'one/ui'
import type { PanelProps } from './Native'

export function Layout() {
  return <Slot />
}

if (project.platforms?.includes('macos')) {
  void import('@disposabl/kit/macos').then(({ AppMenu }) => AppMenu.install())
}

// Leave the mobile screens and their assets out of the desktop bundle.
export const mobile = undefined
export { DesktopWelcome } from '../welcome/DesktopWelcome'

export function CloseButton({ onClose }: { onClose: () => void; scheme?: string }) {
  return (
    <macOS.Button
      title=""
      accessibilityLabel="Close"
      systemImage="xmark"
      bordered={false}
      onPress={onClose}
      style={{ position: 'absolute', width: 48, height: 48, top: 0, right: 0 }}
    />
  )
}

export function Panel({ children }: PanelProps) {
  return (
    <Dialog.Viewport style={{ backgroundColor: 'var(--app-background)' }}>
      <Dialog.Backdrop />
      <Dialog.Popup style={{ overflowY: 'auto', backgroundColor: 'var(--app-background)' }}>
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  )
}
