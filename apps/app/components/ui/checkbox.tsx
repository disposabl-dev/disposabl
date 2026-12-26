import { Checkbox as OneCheckbox } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type CheckboxProps = ComponentProps<typeof OneCheckbox.Root>

export function Checkbox({ className, children, ...props }: CheckboxProps) {
  return (
    <OneCheckbox.Root
      className={partClassName(
        'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-input bg-card text-primary-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[checked]:border-primary data-[checked]:bg-primary data-[indeterminate]:border-primary data-[indeterminate]:bg-primary',
        className,
      )}
      {...props}
    >
      {children ?? (
        <OneCheckbox.Indicator className="flex items-center justify-center text-current">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M2.5 6.2 4.8 8.5 9.5 3.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </OneCheckbox.Indicator>
      )}
    </OneCheckbox.Root>
  )
}

export const CheckboxRoot = OneCheckbox.Root
export const CheckboxIndicator = OneCheckbox.Indicator
