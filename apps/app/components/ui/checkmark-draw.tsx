import { cn, type HostProps } from '../../lib/utils'

const SIZE_CLASSES = {
  sm: 'h-4 w-4',
  md: 'h-5 w-5',
  lg: 'h-6 w-6',
} as const

export type CheckmarkDrawProps = Omit<HostProps<'span'>, 'children'> & {
  size?: keyof typeof SIZE_CLASSES
}

/**
 * Reduced-motion-safe stroke-drawn confirmation checkmark for payments,
 * completed tasks, and instant optimistic actions.
 */
export function CheckmarkDraw({
  size = 'md',
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  ...props
}: CheckmarkDrawProps) {
  const isLabeled = Boolean(ariaLabel || ariaLabelledBy)

  return (
    <span
      role={isLabeled ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-hidden={isLabeled ? undefined : true}
      className={cn(
        'inline-flex shrink-0 items-center justify-center text-success',
        SIZE_CLASSES[size],
        className,
      )}
      {...props}
    >
      <svg className="h-full w-full" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path
          d="M3.5 9.5 7.25 13.25 14.5 5.25"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="animate-checkmark-draw"
        />
      </svg>
    </span>
  )
}
