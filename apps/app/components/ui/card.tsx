import { cn, type HostProps } from '../../lib/utils'

export function Card({ className, ...props }: HostProps<'div'>) {
  return (
    <div
      className={cn(
        'flex flex-col gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs',
        className,
      )}
      {...props}
    />
  )
}

export function CardHeader({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex items-start justify-between gap-3', className)} {...props} />
}

export function CardTitle({ className, ...props }: HostProps<'h3'>) {
  return (
    <h3
      className={cn(
        'm-0 text-base leading-snug font-semibold tracking-tight text-card-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function CardDescription({ className, ...props }: HostProps<'p'>) {
  return (
    <p className={cn('m-0 text-sm leading-relaxed text-muted-foreground', className)} {...props} />
  )
}

export function CardAction({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('shrink-0', className)} {...props} />
}

export function CardContent({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex flex-col gap-3', className)} {...props} />
}

export function CardFooter({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('flex items-center gap-2 pt-1', className)} {...props} />
}
