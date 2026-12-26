import { Toolbar as OneToolbar } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export function Toolbar({ className, ...props }: ComponentProps<typeof OneToolbar.Root>) {
  return (
    <OneToolbar.Root
      className={partClassName(
        'inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-xs data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    />
  )
}

export function ToolbarGroup({ className, ...props }: ComponentProps<typeof OneToolbar.Group>) {
  return (
    <OneToolbar.Group
      className={partClassName(
        'inline-flex items-center gap-1 data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    />
  )
}

export function ToolbarButton({ className, ...props }: ComponentProps<typeof OneToolbar.Button>) {
  return (
    <OneToolbar.Button
      className={partClassName(
        'inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-sm border-0 bg-transparent px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors outline-none select-none hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function ToolbarLink({ className, ...props }: ComponentProps<typeof OneToolbar.Link>) {
  return (
    <OneToolbar.Link
      className={partClassName(
        'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-sm px-2.5 py-1.5 text-sm font-medium text-muted-foreground no-underline transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className,
      )}
      {...props}
    />
  )
}

export function ToolbarInput({ className, ...props }: ComponentProps<typeof OneToolbar.Input>) {
  return (
    <OneToolbar.Input
      className={partClassName(
        'min-h-9 rounded-sm border border-input bg-background px-2.5 py-1 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export function ToolbarSeparator({
  className,
  ...props
}: ComponentProps<typeof OneToolbar.Separator>) {
  return (
    <OneToolbar.Separator
      className={partClassName(
        'mx-1 h-5 w-px shrink-0 bg-border data-[orientation=vertical]:mx-0 data-[orientation=vertical]:my-1 data-[orientation=vertical]:h-px data-[orientation=vertical]:w-5',
        className,
      )}
      {...props}
    />
  )
}
