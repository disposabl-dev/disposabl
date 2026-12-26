import { Input as OneInput } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type InputProps = ComponentProps<typeof OneInput>

export function Input({ className, ...props }: InputProps) {
  return (
    <OneInput
      className={partClassName(
        'flex min-h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-[invalid=true]:border-destructive',
        className,
      )}
      {...props}
    />
  )
}
