import { Toast as OneToast } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export const ToastProvider = OneToast.Provider
export const createToastManager = OneToast.createToastManager
export const useToastManager = OneToast.useToastManager

export function ToastViewport({ className, ...props }: ComponentProps<typeof OneToast.Viewport>) {
  return (
    <OneToast.Viewport
      data-toast-deck=""
      className={partClassName(
        'fixed right-4 bottom-4 z-50 flex w-[min(360px,calc(100vw-2rem))] flex-col-reverse gap-2 outline-none transition-[gap] duration-200 ease-out motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function Toast({ className, ...props }: ComponentProps<typeof OneToast.Root>) {
  return (
    <OneToast.Root
      className={partClassName(
        'relative z-30 flex w-full origin-bottom items-start gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-lg outline-none transition-[transform,translate,scale,opacity,margin] duration-200 ease-out starting:translate-y-2 starting:scale-[0.97] starting:opacity-0 data-[ending-style]:translate-y-2 data-[ending-style]:opacity-0 data-[swiping]:transition-none data-[type=error]:border-destructive/40 motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function ToastContent({ className, ...props }: ComponentProps<typeof OneToast.Content>) {
  return (
    <OneToast.Content
      className={partClassName(
        'flex min-w-0 flex-1 flex-col gap-1 transition-opacity duration-150 ease-out motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function ToastTitle({ className, ...props }: ComponentProps<typeof OneToast.Title>) {
  return (
    <OneToast.Title
      className={partClassName(
        'm-0 text-sm leading-snug font-semibold text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function ToastDescription({
  className,
  ...props
}: ComponentProps<typeof OneToast.Description>) {
  return (
    <OneToast.Description
      className={partClassName('m-0 text-xs leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export function ToastAction({ className, ...props }: ComponentProps<typeof OneToast.Action>) {
  return (
    <OneToast.Action
      className={partClassName(
        'inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-sm border border-border bg-secondary px-2.5 text-xs font-medium text-secondary-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-8',
        className,
      )}
      {...props}
    />
  )
}

export function ToastClose({ className, ...props }: ComponentProps<typeof OneToast.Close>) {
  return (
    <OneToast.Close
      aria-label="Dismiss"
      className={partClassName(
        'grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-sm border-0 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:h-8 sm:w-8',
        className,
      )}
      {...props}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path
          d="M3.5 3.5l7 7m0-7-7 7"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </OneToast.Close>
  )
}

export function Toaster({
  className,
  ...props
}: Omit<ComponentProps<typeof OneToast.Viewport>, 'children'>) {
  return (
    <ToastViewport className={className} {...props}>
      <OneToast.List
        renderItem={({ toast, index }) => (
          <Toast key={toast.id} toast={toast} data-toast-index={String(Math.min(index, 3))}>
            <ToastContent>
              {toast.title && <ToastTitle>{toast.title}</ToastTitle>}
              {toast.description && <ToastDescription>{toast.description}</ToastDescription>}
            </ToastContent>
            {toast.actionProps && <ToastAction />}
            <ToastClose />
          </Toast>
        )}
      />
    </ToastViewport>
  )
}
