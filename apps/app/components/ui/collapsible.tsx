import { Collapsible as OneCollapsible } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

const PANEL_CLASS =
  'grid grid-rows-[1fr] opacity-100 transition-[grid-template-rows,opacity,visibility,display] duration-200 ease-out transition-discrete starting:grid-rows-[0fr] starting:opacity-0 data-[closed]:invisible data-[closed]:grid-rows-[0fr] data-[closed]:opacity-0 motion-reduce:transition-none'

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
  children,
  ...props
}: ComponentProps<typeof OneCollapsible.Panel>) {
  const panelClassName =
    typeof className === 'function' ? partClassName(PANEL_CLASS, className) : PANEL_CLASS
  return (
    <OneCollapsible.Panel className={panelClassName} {...props}>
      <div className="min-h-0 overflow-hidden">
        {typeof className === 'string' ? <div className={className}>{children}</div> : children}
      </div>
    </OneCollapsible.Panel>
  )
}
