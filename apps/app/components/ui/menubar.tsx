import { Menubar as OneMenubar, type MenubarProps as OneMenubarProps } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './dropdown-menu'

export type MenubarProps = OneMenubarProps

export function Menubar({ className, ...props }: MenubarProps) {
  return (
    <OneMenubar
      className={partClassName(
        'inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-xs',
        className,
      )}
      {...props}
    />
  )
}

export const MenubarMenu = DropdownMenu

export function MenubarTrigger({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuTrigger>) {
  return (
    <DropdownMenuTrigger
      className={partClassName(
        'inline-flex min-h-8 cursor-pointer items-center rounded-sm border-0 bg-transparent px-3 py-1 text-sm font-medium text-foreground outline-none select-none hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[open]:bg-accent data-[open]:text-accent-foreground',
        className,
      )}
      {...props}
    />
  )
}

export const MenubarContent = DropdownMenuContent
export const MenubarGroup = DropdownMenuGroup
export const MenubarLabel = DropdownMenuLabel
export const MenubarItem = DropdownMenuItem
export const MenubarCheckboxItem = DropdownMenuCheckboxItem
export const MenubarRadioGroup = DropdownMenuRadioGroup
export const MenubarRadioItem = DropdownMenuRadioItem
export const MenubarSeparator = DropdownMenuSeparator
export const MenubarSub = DropdownMenuSub
export const MenubarSubTrigger = DropdownMenuSubTrigger
