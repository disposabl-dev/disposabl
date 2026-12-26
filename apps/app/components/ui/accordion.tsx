import { Accordion as OneAccordion } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn, partClassName } from '../../lib/utils'

const PANEL_CLASS =
  'grid grid-rows-[1fr] opacity-100 transition-[grid-template-rows,opacity,visibility,display] duration-200 ease-out transition-discrete starting:grid-rows-[0fr] starting:opacity-0 data-[closed]:invisible data-[closed]:grid-rows-[0fr] data-[closed]:opacity-0 motion-reduce:transition-none'

export function Accordion({ className, ...props }: ComponentProps<typeof OneAccordion.Root>) {
  return (
    <OneAccordion.Root className={partClassName('flex w-full flex-col', className)} {...props} />
  )
}

export function AccordionItem({ className, ...props }: ComponentProps<typeof OneAccordion.Item>) {
  return (
    <OneAccordion.Item
      className={partClassName('border-b border-border last:border-b-0', className)}
      {...props}
    />
  )
}

export function AccordionTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAccordion.Trigger>) {
  return (
    <OneAccordion.Header className="m-0 flex">
      <OneAccordion.Trigger
        className={partClassName(
          'group flex min-h-11 flex-1 cursor-pointer items-center justify-between gap-4 border-0 bg-transparent py-3 text-left text-sm font-medium text-foreground transition-colors outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
        {...props}
      >
        <span>{children}</span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className="shrink-0 text-muted-foreground transition-transform duration-200 group-data-[open]:rotate-180 motion-reduce:transition-none"
        >
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </OneAccordion.Trigger>
    </OneAccordion.Header>
  )
}

export function AccordionContent({
  className,
  children,
  ...props
}: ComponentProps<typeof OneAccordion.Panel>) {
  const panelClassName =
    typeof className === 'function' ? partClassName(PANEL_CLASS, className) : PANEL_CLASS
  const innerClassName = cn(
    'pb-4 text-sm leading-relaxed text-muted-foreground',
    typeof className === 'string' ? className : undefined,
  )
  return (
    <OneAccordion.Panel className={panelClassName} {...props}>
      <div className="min-h-0 overflow-hidden">
        <div className={innerClassName}>{children}</div>
      </div>
    </OneAccordion.Panel>
  )
}
