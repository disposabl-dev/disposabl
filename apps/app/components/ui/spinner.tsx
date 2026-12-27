import { Spinner as OneSpinner } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

const IS_ANDROID = process.env.ONE_PLATFORM === 'android'

export type SpinnerProps = ComponentProps<typeof OneSpinner> & {
  className?: string
}

export function Spinner({
  className,
  size = 'regular',
  color,
  'aria-label': ariaLabel = 'Loading',
  'data-testid': testId,
  ...props
}: SpinnerProps) {
  if (IS_ANDROID) {
    const px = size === 'large' ? 32 : 18
    return (
      <span
        role="progressbar"
        aria-label={ariaLabel}
        data-testid={testId}
        className={cn(
          'inline-flex shrink-0 items-center justify-center text-muted-foreground',
          className,
        )}
      >
        <svg
          width={px}
          height={px}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="animate-spin motion-reduce:animate-none"
        >
          <circle
            cx="12"
            cy="12"
            r="9"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="2.5"
          />
          <path
            d="M12 3a9 9 0 0 1 9 9"
            stroke={color ?? 'currentColor'}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </svg>
      </span>
    )
  }

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center text-muted-foreground',
        className,
      )}
    >
      <OneSpinner
        size={size}
        color={color ?? 'currentColor'}
        aria-label={ariaLabel}
        data-testid={testId}
        {...props}
      />
    </span>
  )
}
