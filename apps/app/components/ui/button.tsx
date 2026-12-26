import { Button as OneButton } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName } from '../../lib/utils'

const VARIANT_CLASSES = {
  default: 'border-transparent bg-primary text-primary-foreground hover:opacity-90',
  secondary: 'border-transparent bg-secondary text-secondary-foreground hover:opacity-90',
  outline: 'border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground',
  ghost:
    'border-transparent bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground',
  destructive: 'border-transparent bg-destructive text-destructive-foreground hover:opacity-90',
  link: 'border-transparent bg-transparent text-foreground underline-offset-4 hover:underline',
} as const

const SIZE_CLASSES = {
  default: 'min-h-11 px-4 py-2 text-sm sm:min-h-10',
  sm: 'min-h-9 rounded-md px-3 text-xs',
  lg: 'min-h-12 rounded-lg px-6 text-base sm:min-h-11',
  icon: 'h-11 w-11 p-0 sm:h-10 sm:w-10',
} as const

export type ButtonVariant = keyof typeof VARIANT_CLASSES
export type ButtonSize = keyof typeof SIZE_CLASSES

export function buttonVariants({
  variant = 'default',
  size = 'default',
  className,
}: {
  variant?: ButtonVariant
  size?: ButtonSize
  className?: string
} = {}) {
  return cn(
    'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border font-medium whitespace-nowrap transition-opacity duration-150 ease-out motion-reduce:transition-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[disabled]:opacity-50',
    variant !== 'link' &&
      'active:opacity-80 disabled:active:opacity-50 data-[disabled]:active:opacity-50',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  )
}

export type ButtonProps = Omit<ComponentProps<typeof OneButton>, 'size'> & {
  variant?: ButtonVariant
  size?: ButtonSize
}

export function Button({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: ButtonProps) {
  return (
    <OneButton className={partClassName(buttonVariants({ variant, size }), className)} {...props} />
  )
}
