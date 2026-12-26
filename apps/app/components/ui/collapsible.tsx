import { Collapsible as OneCollapsible } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export function Collapsible({ className, ...props }: ComponentProps<typeof OneCollapsible.Root>) {
  return <OneCollapsible.Root className={partClassName('flex flex-col', className)} {...props} />
}

export function CollapsibleTrigger({
  className,
  ...props
}: ComponentProps<typeof OneCollapsible.Trigger>) {
  return (
    <OneCollapsible.Trigger
      className={partClassName(
        'inline-flex cursor-pointer items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function CollapsibleContent({
  className,
  ...props
}: ComponentProps<typeof OneCollapsible.Panel>) {
  return <OneCollapsible.Panel className={partClassName('overflow-hidden', className)} {...props} />
}
