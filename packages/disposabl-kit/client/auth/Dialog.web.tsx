import './Web.web.css'
import { useRouter } from 'one'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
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
  const dialog = useRef<HTMLDialogElement>(null)
  const router = useRouter()
  const { action, dismiss } = useDialogClose(onClose ?? (() => router.replace('/')))
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    // The static page already shows the dialog. Promote it to a modal before paint.
    element.open = false
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      open
      className="auth-dialog"
      aria-label={label}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <div className="auth-card">
        <button
          className="auth-close"
          type="button"
          data-choice="close"
          aria-label="Close"
          onClick={dismiss}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.5 3.5l9 9m0-9-9 9"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <AppLogo />
        <CancelAction.Provider value={action}>{children}</CancelAction.Provider>
      </div>
    </dialog>
  )
}
