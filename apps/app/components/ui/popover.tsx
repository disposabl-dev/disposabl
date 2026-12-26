import { Popover as OnePopover } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export const Popover = OnePopover.Root
export const PopoverTrigger = OnePopover.Trigger
export const PopoverClose = OnePopover.Close
export const PopoverViewport = OnePopover.Viewport
export const createPopoverHandle = OnePopover.createHandle

export function PopoverContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OnePopover.Popup>) {
  return (
    <OnePopover.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 w-72 origin-top rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.96] starting:opacity-0 data-[closed]:scale-[0.96] data-[closed]:opacity-0 data-[closed]:duration-[120ms] data-[side=bottom]:origin-top data-[side=bottom]:data-[align=end]:origin-top-right data-[side=bottom]:data-[align=start]:origin-top-left data-[side=inline-end]:origin-left data-[side=inline-start]:origin-right data-[side=top]:origin-bottom data-[side=top]:data-[align=end]:origin-bottom-right data-[side=top]:data-[align=start]:origin-bottom-left motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function PopoverTitle({ className, ...props }: ComponentProps<typeof OnePopover.Title>) {
  return (
    <OnePopover.Title
      className={partClassName('m-0 text-sm font-semibold text-popover-foreground', className)}
      {...props}
    />
  )
}

export function PopoverDescription({
  className,
  ...props
}: ComponentProps<typeof OnePopover.Description>) {
  return (
    <OnePopover.Description
      className={partClassName('m-0 mt-1 text-xs leading-relaxed text-muted-foreground', className)}
      {...props}
    />
  )
}

export function PopoverArrow({ className, ...props }: ComponentProps<typeof OnePopover.Arrow>) {
  return <OnePopover.Arrow className={partClassName('text-popover', className)} {...props} />
}
