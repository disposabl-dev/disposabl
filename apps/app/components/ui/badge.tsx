import { cn, type HostProps } from '../../lib/utils'

const VARIANT_CLASSES = {
  default: 'border-transparent bg-primary text-primary-foreground',
  secondary: 'border-transparent bg-secondary text-secondary-foreground',
  outline: 'border-border bg-transparent text-foreground',
  destructive: 'border-destructive/30 bg-destructive/12 text-destructive',
  success: 'border-success/30 bg-success/12 text-success',
  warning: 'border-warning/30 bg-warning/12 text-warning',
  info: 'border-info/30 bg-info/12 text-info',
} as const

export type BadgeVariant = keyof typeof VARIANT_CLASSES

export function badgeVariants({
  variant = 'default',
  className,
}: {
  variant?: BadgeVariant
  className?: string
} = {}) {
  return cn(
    'inline-flex w-fit shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums transition-colors',
    VARIANT_CLASSES[variant],
    className,
  )
}

export type BadgeProps = HostProps<'span'> & {
  variant?: BadgeVariant
}

export function Badge({ variant = 'default', className, ...props }: BadgeProps) {
  return <span className={badgeVariants({ variant, className })} {...props} />
}
