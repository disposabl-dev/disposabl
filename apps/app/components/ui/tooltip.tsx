import { Tooltip as OneTooltip } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type TooltipProviderProps = ComponentProps<typeof OneTooltip.Provider>

export function TooltipProvider({
  delay = 350,
  closeDelay = 0,
  timeout = 400,
  ...props
}: TooltipProviderProps) {
  return <OneTooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout} {...props} />
}

export const Tooltip = OneTooltip.Root
export const TooltipTrigger = OneTooltip.Trigger
export const TooltipViewport = OneTooltip.Viewport
export const createTooltipHandle = OneTooltip.createHandle

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OneTooltip.Popup>) {
  return (
    <OneTooltip.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 max-w-xs origin-bottom rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground shadow-md outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.96] starting:opacity-0 data-[closed]:scale-[0.96] data-[closed]:opacity-0 data-[closed]:duration-[100ms] data-[instant]:duration-0 data-[side=bottom]:origin-top data-[side=inline-end]:origin-left data-[side=inline-start]:origin-right data-[side=top]:origin-bottom motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function TooltipArrow({ className, ...props }: ComponentProps<typeof OneTooltip.Arrow>) {
  return <OneTooltip.Arrow className={partClassName('text-primary', className)} {...props} />
}
