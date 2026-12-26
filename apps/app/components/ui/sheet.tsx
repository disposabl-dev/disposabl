import { Sheet as OneSheet } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName, type HostProps } from '../../lib/utils'

export const Sheet = OneSheet.Root
export const SheetTrigger = OneSheet.Trigger
export const SheetClose = OneSheet.Close

export type SheetContentProps = ComponentProps<typeof OneSheet.Popup> & {
  showCloseButton?: boolean
  showHandle?: boolean
  keepMounted?: boolean
}

export function SheetContent({
  className,
  children,
  showCloseButton = true,
  showHandle = true,
  keepMounted,
  ...props
}: SheetContentProps) {
  return (
    <OneSheet.Viewport
      keepMounted={keepMounted}
      className="fixed inset-0 z-50 flex items-end justify-center"
    >
      <OneSheet.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.4),rgba(1,7,22,0.68))] opacity-100 transition-opacity duration-150 ease-out starting:opacity-0 data-[closed]:opacity-0 motion-reduce:transition-none" />
      <OneSheet.Popup
        className={partClassName(
          'relative z-10 flex max-h-[92dvh] w-full max-w-2xl flex-col gap-4 overflow-auto overscroll-contain rounded-t-xl border-t border-x border-border bg-card px-6 pt-3 pb-[calc(24px+env(safe-area-inset-bottom,0px))] text-card-foreground shadow-2xl outline-none transition-[opacity,translate,transform] duration-200 ease-out starting:translate-y-6 starting:opacity-0 data-[closed]:translate-y-6 data-[closed]:opacity-0 motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        {showHandle && (
          <div
            className="mx-auto mb-1 h-1.5 w-10 shrink-0 rounded-full bg-border"
            aria-hidden="true"
          />
        )}
        {showCloseButton && (
          <OneSheet.Close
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
          </OneSheet.Close>
        )}
        {children}
      </OneSheet.Popup>
    </OneSheet.Viewport>
  )
}

export function SheetHeader({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />
}

export function SheetFooter({ className, ...props }: HostProps<'div'>) {
  return (
    <div
      className={cn('mt-auto flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof OneSheet.Title>) {
  return (
    <OneSheet.Title
      className={partClassName(
        'm-0 text-lg leading-tight font-semibold tracking-tight text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function SheetDescription({
  className,
  ...props
}: ComponentProps<typeof OneSheet.Description>) {
  return (
    <OneSheet.Description
      className={partClassName('m-0 text-sm leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}
