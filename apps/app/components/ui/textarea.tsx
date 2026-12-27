import { TextArea as OneTextArea } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type TextareaProps = ComponentProps<typeof OneTextArea>

export function Textarea({ className, ...props }: TextareaProps) {
  return (
    <OneTextArea
      className={partClassName(
        'flex min-h-24 w-full resize-none rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-[invalid=true]:border-destructive',
        className,
      )}
      {...props}
    />
  )
}
