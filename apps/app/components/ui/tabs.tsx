import { Tabs as OneTabs } from 'one/ui'
import { Children, Fragment, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { partClassName } from '../../lib/utils'

const IS_NATIVE_TABS = process.env.ONE_PLATFORM === 'ios' || process.env.ONE_PLATFORM === 'android'

function hasTabsIndicator(children: ReactNode): boolean {
  return Children.toArray(children).some((child) => {
    if (!isValidElement(child)) return false
    if (child.type === TabsIndicator || child.type === OneTabs.Indicator) return true
    if (child.type === Fragment) {
      return hasTabsIndicator((child.props as { children?: ReactNode }).children)
    }
    return false
  })
}

export function Tabs({ className, ...props }: ComponentProps<typeof OneTabs.Root>) {
  return (
    <OneTabs.Root
      className={partClassName(
        'flex flex-col gap-3 data-[orientation=vertical]:flex-row',
        className,
      )}
      {...props}
    />
  )
}

export type TabsListProps = ComponentProps<typeof OneTabs.List> & {
  /** Render the gliding active-tab indicator automatically on web/desktop (defaults to true). */
  indicator?: boolean
}

export function TabsList({ className, children, indicator = true, ...props }: TabsListProps) {
  if (IS_NATIVE_TABS) {
    return (
      <OneTabs.List className={partClassName('w-full', className)} {...props}>
        {children}
      </OneTabs.List>
    )
  }

  const hasExplicitIndicator = hasTabsIndicator(children)

  return (
    <OneTabs.List
      className={partClassName(
        'relative inline-flex max-w-full w-fit items-center gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    >
      {children}
      {indicator && !hasExplicitIndicator ? <TabsIndicator /> : null}
    </OneTabs.List>
  )
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof OneTabs.Tab>) {
  if (IS_NATIVE_TABS) {
    return <OneTabs.Tab className={className} {...props} />
  }

  return (
    <OneTabs.Tab
      className={partClassName(
        'relative z-10 inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-sm border-0 bg-transparent px-3 py-1.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 outline-none select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[active]:text-foreground sm:min-h-9 motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function TabsIndicator({ className, ...props }: ComponentProps<typeof OneTabs.Indicator>) {
  if (IS_NATIVE_TABS) {
    return null
  }

  return (
    <OneTabs.Indicator
      className={partClassName(
        'pointer-events-none rounded-sm bg-card shadow-xs transition-all duration-200 ease-out motion-reduce:transition-none',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: ComponentProps<typeof OneTabs.Panel>) {
  return (
    <OneTabs.Panel
      className={partClassName(
        'outline-none focus-visible:outline-2 focus-visible:outline-ring',
        className,
      )}
      {...props}
    />
  )
}
