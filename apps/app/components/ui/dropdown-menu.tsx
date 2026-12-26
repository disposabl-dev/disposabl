import { Menu as OneMenu } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export const DropdownMenu = OneMenu.Root
export const DropdownMenuTrigger = OneMenu.Trigger
export const DropdownMenuGroup = OneMenu.Group
export const DropdownMenuRadioGroup = OneMenu.RadioGroup
export const DropdownMenuSub = OneMenu.SubmenuRoot

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof OneMenu.Popup>) {
  return (
    <OneMenu.Popup
      sideOffset={sideOffset}
      className={partClassName(
        'z-50 min-w-44 origin-top rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none transition-[opacity,scale,transform] duration-150 ease-out starting:scale-[0.96] starting:opacity-0 data-[closed]:scale-[0.96] data-[closed]:opacity-0 data-[closed]:duration-[120ms] data-[side=bottom]:origin-top data-[side=bottom]:data-[align=end]:origin-top-right data-[side=bottom]:data-[align=start]:origin-top-left data-[side=inline-end]:origin-left data-[side=inline-start]:origin-right data-[side=top]:origin-bottom data-[side=top]:data-[align=end]:origin-bottom-right data-[side=top]:data-[align=start]:origin-bottom-left motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof OneMenu.GroupLabel>) {
  return (
    <OneMenu.GroupLabel
      className={partClassName(
        'px-2.5 py-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof OneMenu.Item>) {
  return (
    <OneMenu.Item
      className={partClassName(
        'flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[destructive]:text-destructive data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[highlighted]:data-[destructive]:text-destructive sm:min-h-9',
        className,
      )}
      {...props}
    />
  )
}

export function DropdownMenuItemIcon({
  className,
  ...props
}: ComponentProps<typeof OneMenu.ItemIcon>) {
  return (
    <OneMenu.ItemIcon
      className={partClassName(
        'flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground',
        className,
      )}
      {...props}
    />
  )
}

export function DropdownMenuItemSubtitle({
  className,
  ...props
}: ComponentProps<typeof OneMenu.ItemSubtitle>) {
  return (
    <OneMenu.ItemSubtitle
      className={partClassName('block text-xs font-normal text-muted-foreground', className)}
      {...props}
    />
  )
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.CheckboxItem>) {
  return (
    <OneMenu.CheckboxItem
      className={partClassName(
        'flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground sm:min-h-9',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <OneMenu.CheckboxItemIndicator className="flex shrink-0 items-center text-foreground">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M3 7.2 5.7 9.9 11 4.2"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </OneMenu.CheckboxItemIndicator>
    </OneMenu.CheckboxItem>
  )
}

export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.RadioItem>) {
  return (
    <OneMenu.RadioItem
      className={partClassName(
        'flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground sm:min-h-9',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <OneMenu.RadioItemIndicator className="flex shrink-0 items-center">
        <span className="h-2 w-2 rounded-full bg-foreground" />
      </OneMenu.RadioItemIndicator>
    </OneMenu.RadioItem>
  )
}

export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof OneMenu.SubmenuTrigger>) {
  return (
    <OneMenu.SubmenuTrigger
      className={partClassName(
        'flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-sm text-popover-foreground outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground sm:min-h-9',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path
          d="M5.25 3.5 8.75 7l-3.5 3.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </OneMenu.SubmenuTrigger>
  )
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof OneMenu.Separator>) {
  return (
    <OneMenu.Separator className={partClassName('my-1 h-px bg-border', className)} {...props} />
  )
}

export function DropdownMenuArrow({ className, ...props }: ComponentProps<typeof OneMenu.Arrow>) {
  return <OneMenu.Arrow className={partClassName('text-popover', className)} {...props} />
}
