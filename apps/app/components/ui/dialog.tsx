import { Dialog as OneDialog } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName, type HostProps } from '../../lib/utils'

export const Dialog = OneDialog.Root
export const DialogTrigger = OneDialog.Trigger
export const DialogViewport = OneDialog.Viewport
export const DialogBackdrop = OneDialog.Backdrop
export const DialogClose = OneDialog.Close
export const useDialogPresentation = OneDialog.useDialogPresentation
export const useDialogScrollIntoView = OneDialog.useDialogScrollIntoView

export type DialogContentProps = ComponentProps<typeof OneDialog.Popup> & {
  showCloseButton?: boolean
  keepMounted?: boolean
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  keepMounted,
  ...props
}: DialogContentProps) {
  return (
    <OneDialog.Viewport
      keepMounted={keepMounted}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 data-[presentation=cover]:p-0 data-[presentation=sheet]:items-end data-[presentation=sheet]:p-0"
    >
      <OneDialog.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.4),rgba(1,7,22,0.68))] opacity-100 transition-opacity duration-150 ease-out starting:opacity-0 data-[closed]:opacity-0 motion-reduce:transition-none" />
      <OneDialog.Popup
        className={partClassName(
          'relative z-10 flex max-h-[calc(100dvh-2rem)] w-[min(460px,100%)] flex-col gap-4 overflow-auto overscroll-contain rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl outline-none transition-[opacity,scale,translate,transform] duration-150 ease-out starting:scale-[0.97] starting:opacity-0 data-[closed]:scale-[0.97] data-[closed]:opacity-0 data-[presentation=cover]:h-dvh data-[presentation=cover]:max-h-dvh data-[presentation=cover]:w-full data-[presentation=cover]:rounded-none data-[presentation=cover]:border-0 data-[presentation=cover]:starting:scale-100 data-[presentation=cover]:data-[closed]:scale-100 data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-t-xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:pb-[calc(24px+env(safe-area-inset-bottom,0px))] data-[presentation=sheet]:duration-200 data-[presentation=sheet]:starting:translate-y-4 data-[presentation=sheet]:starting:scale-100 data-[presentation=sheet]:data-[closed]:translate-y-4 data-[presentation=sheet]:data-[closed]:scale-100 motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        {showCloseButton && (
          <OneDialog.Close
            aria-label="Close"
            className="absolute top-2 right-2 grid h-11 w-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.5 3.5l9 9m0-9-9 9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </OneDialog.Close>
        )}
        {children}
      </OneDialog.Popup>
    </OneDialog.Viewport>
  )
}

export function DialogHeader({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />
}

export function DialogFooter({ className, ...props }: HostProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof OneDialog.Title>) {
  return (
    <OneDialog.Title
      className={partClassName(
        'm-0 text-lg leading-tight font-semibold tracking-tight text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof OneDialog.Description>) {
  return (
    <OneDialog.Description
      className={partClassName('m-0 text-sm leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}
