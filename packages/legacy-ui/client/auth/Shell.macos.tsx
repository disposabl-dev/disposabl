import { project } from '../../features'
import { Slot } from 'one'
import { Dialog } from 'one/ui'
import { ModalClose } from '../ui/ModalClose'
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
    <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 2 }}>
      <ModalClose onClose={onClose} />
    </div>
  )
}

export function Panel({ children }: PanelProps) {
  return (
    <Dialog.Viewport
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        zIndex: 61,
      }}
    >
      <Dialog.Backdrop
        style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(11, 12, 14, 0.52)',
        }}
      />
      <Dialog.Popup
        className="ds-desktop-surface"
        style={{
          position: 'relative',
          zIndex: 62,
          width: 'min(440px, calc(100% - 48px))',
          maxHeight: '84vh',
          overflowY: 'auto',
          borderRadius: 16,
          border: '1px solid var(--ds-border-strong, var(--separator))',
          backgroundColor: 'var(--ds-surface, var(--app-background))',
          color: 'var(--ds-ink, var(--app-foreground))',
          padding: 24,
          boxSizing: 'border-box',
        }}
      >
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  )
}
