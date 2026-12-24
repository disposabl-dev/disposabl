import './Web.web.css'
import { useRouter } from 'one'
import { Dialog } from 'one/ui'
import type { ReactNode } from 'react'
import { CancelAction, useDialogClose } from './client'
import { AppLogo } from '../AppLogo'

export function AccountDialog({
  label,
  children,
  onClose,
}: {
  label: string
  children: ReactNode
  onClose?: () => void
}) {
  const router = useRouter()
  const { action, dismiss } = useDialogClose(onClose ?? (() => router.replace('/')))
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
      initialFocus="popup"
    >
      <Dialog.Viewport className="auth-overlay" aria-label={label}>
        <Dialog.Backdrop className="auth-backdrop" />
        <Dialog.Popup className="auth-dialog">
          <Dialog.Close className="auth-close" data-choice="close" aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.5 3.5l9 9m0-9-9 9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </Dialog.Close>
          <AppLogo />
          <CancelAction.Provider value={action}>{children}</CancelAction.Provider>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
