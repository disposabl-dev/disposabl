import { Select as OneSelect } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

const IS_IOS = process.env.ONE_PLATFORM === 'ios'

export const Select = OneSelect.Root

export function SelectLabel({ className, ...props }: ComponentProps<typeof OneSelect.Label>) {
  return (
    <OneSelect.Label
      className={partClassName('text-sm font-medium text-foreground', className)}
      {...props}
    />
  )
}

export function SelectTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof OneSelect.Trigger>) {
  if (IS_IOS) {
    return (
      <OneSelect.Trigger
        className={partClassName(
          'inline-flex min-h-11 max-w-full cursor-pointer items-center gap-1.5 py-2 text-sm text-foreground select-none disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {children}
      </OneSelect.Trigger>
    )
  }

  return (
    <OneSelect.Trigger
      className={partClassName(
        'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[placeholder]:text-muted-foreground sm:min-h-10',
        className,
      )}
      {...props}
    >
      {children}
      <OneSelect.Icon className="flex shrink-0 items-center text-muted-foreground">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M3.5 5.25 7 8.75l3.5-3.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </OneSelect.Icon>
    </OneSelect.Trigger>
  )
}

export function SelectValue({ className, ...props }: ComponentProps<typeof OneSelect.Value>) {
  return (
    <OneSelect.Value
      className={partClassName(
        'wrap-anywhere text-left data-[placeholder]:text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function SelectContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: ComponentProps<typeof OneSelect.Popup>) {
  return (
    <OneSelect.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 max-h-72 min-w-44 origin-top overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.96] starting:opacity-0 data-[closed]:scale-[0.96] data-[closed]:opacity-0 data-[closed]:duration-[120ms] data-[side=bottom]:origin-top data-[side=bottom]:data-[align=end]:origin-top-right data-[side=bottom]:data-[align=start]:origin-top-left data-[side=inline-end]:origin-left data-[side=inline-start]:origin-right data-[side=top]:origin-bottom data-[side=top]:data-[align=end]:origin-bottom-right data-[side=top]:data-[align=start]:origin-bottom-left motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <OneSelect.List className="flex flex-col gap-0.5">{children}</OneSelect.List>
    </OneSelect.Popup>
  )
}

export function SelectGroup({ className, ...props }: ComponentProps<typeof OneSelect.Group>) {
  return (
    <OneSelect.Group className={partClassName('flex flex-col gap-0.5', className)} {...props} />
  )
}

export function SelectGroupLabel({
  className,
  ...props
}: ComponentProps<typeof OneSelect.GroupLabel>) {
  return (
    <OneSelect.GroupLabel
      className={partClassName(
        'px-2.5 py-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function SelectItem({
  className,
  children,
  ...props
}: ComponentProps<typeof OneSelect.Item>) {
  return (
    <OneSelect.Item
      className={partClassName(
        'flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[selected]:font-medium sm:min-h-9',
        className,
      )}
      {...props}
    >
      <OneSelect.ItemText className="truncate">{children}</OneSelect.ItemText>
      <OneSelect.ItemIndicator className="flex shrink-0 items-center text-foreground">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M3 7.2 5.7 9.9 11 4.2"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </OneSelect.ItemIndicator>
    </OneSelect.Item>
  )
}

export function SelectSeparator({
  className,
  ...props
}: ComponentProps<typeof OneSelect.Separator>) {
  return (
    <OneSelect.Separator className={partClassName('my-1 h-px bg-border', className)} {...props} />
  )
}
