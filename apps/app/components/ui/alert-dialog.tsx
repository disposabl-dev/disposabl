import { AlertDialog as OneAlertDialog } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName, type HostProps } from '../../lib/utils'
import { buttonVariants } from './button'

export const AlertDialog = OneAlertDialog.Root
export const AlertDialogTrigger = OneAlertDialog.Trigger

export function AlertDialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAlertDialog.Popup>) {
  return (
    <OneAlertDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <OneAlertDialog.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.4),rgba(1,7,22,0.68))] opacity-100 transition-opacity duration-150 ease-out starting:opacity-0 data-[closed]:opacity-0 motion-reduce:transition-none" />
      <OneAlertDialog.Popup
        className={partClassName(
          'relative z-10 flex w-[min(420px,100%)] flex-col gap-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.97] starting:opacity-0 data-[closed]:scale-[0.97] data-[closed]:opacity-0 motion-reduce:transition-none',
          className,
        )}
        {...props}
      >
        {children}
      </OneAlertDialog.Popup>
    </OneAlertDialog.Viewport>
  )
}

export function AlertDialogHeader({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 text-left', className)} {...props} />
}

export function AlertDialogFooter({ className, ...props }: HostProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  )
}

export function AlertDialogTitle({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Title>) {
  return (
    <OneAlertDialog.Title
      className={partClassName(
        'm-0 text-lg leading-tight font-semibold tracking-tight text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function AlertDialogDescription({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Description>) {
  return (
    <OneAlertDialog.Description
      className={partClassName('m-0 text-sm leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export function AlertDialogAction({
  className,
  destructive,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) {
  return (
    <OneAlertDialog.Close
      destructive={destructive}
      className={partClassName(
        buttonVariants({ variant: destructive ? 'destructive' : 'default' }),
        className,
      )}
      {...props}
    />
  )
}

export function AlertDialogCancel({
  className,
  ...props
}: ComponentProps<typeof OneAlertDialog.Close>) {
  return (
    <OneAlertDialog.Close
      cancel
      className={partClassName(buttonVariants({ variant: 'outline' }), className)}
      {...props}
    />
  )
}
