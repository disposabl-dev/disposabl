import { Toggle as OneToggle } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName } from '../../lib/utils'

const IS_IOS = process.env.ONE_PLATFORM === 'ios'

const VARIANT_CLASSES = {
  default:
    'border-transparent bg-transparent text-foreground hover:bg-muted data-[pressed]:bg-accent data-[pressed]:text-accent-foreground',
  outline:
    'border-border bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground data-[pressed]:border-primary data-[pressed]:bg-accent data-[pressed]:text-accent-foreground',
} as const

const SIZE_CLASSES = {
  default: 'min-h-11 px-3 text-sm sm:min-h-10',
  sm: 'min-h-11 px-2.5 text-xs sm:min-h-9',
  lg: 'min-h-12 px-4 text-base sm:min-h-11',
} as const

export type ToggleVariant = keyof typeof VARIANT_CLASSES
export type ToggleSize = keyof typeof SIZE_CLASSES

export function toggleVariants({
  variant = 'default',
  size = 'default',
  className,
}: {
  variant?: ToggleVariant
  size?: ToggleSize
  className?: string
} = {}) {
  return cn(
    'inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border font-medium transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  )
}

export type ToggleProps = Omit<ComponentProps<typeof OneToggle>, 'size'> & {
  variant?: ToggleVariant
  size?: ToggleSize
}

export function Toggle({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: ToggleProps) {
  if (IS_IOS) {
    return <OneToggle className={className} {...props} />
  }

  return (
    <OneToggle className={partClassName(toggleVariants({ variant, size }), className)} {...props} />
  )
}
