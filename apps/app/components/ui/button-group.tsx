import { Group as OneGroup } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export function ButtonGroup({ className, ...props }: ComponentProps<typeof OneGroup.Root>) {
  return (
    <OneGroup.Root
      className={partClassName(
        'inline-flex items-stretch data-[orientation=vertical]:flex-col',
        className,
      )}
      {...props}
    />
  )
}

export function ButtonGroupItem({ className, ...props }: ComponentProps<typeof OneGroup.Item>) {
  return (
    <OneGroup.Item
      className={partClassName(
        'rounded-none first:rounded-l-lg last:rounded-r-lg not-first:-ml-px data-[orientation=vertical]:first:rounded-t-lg data-[orientation=vertical]:first:rounded-bl-none data-[orientation=vertical]:last:rounded-tr-none data-[orientation=vertical]:last:rounded-b-lg data-[orientation=vertical]:not-first:ml-0 data-[orientation=vertical]:not-first:-mt-px',
        className,
      )}
      {...props}
    />
  )
}
