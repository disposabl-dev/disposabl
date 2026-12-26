import { Button as OneButton } from 'one/ui'
import { Children, createContext, Fragment, useContext, type ReactNode } from 'react'
import { hapticSelection } from '../../lib/native'
import { cn, type HostProps } from '../../lib/utils'
import { Separator } from './separator'

const GroupedListContext = createContext(false)

export interface GroupedListProps {
  children: ReactNode
  insetDividers?: boolean
  className?: string
  style?: HostProps<'div'>['style']
}

export function GroupedList({
  children,
  insetDividers = true,
  className,
  style,
}: GroupedListProps) {
  const items = Children.toArray(children).filter(Boolean)
  return (
    <GroupedListContext.Provider value={true}>
      <div
        className={cn(
          'flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card',
          className,
        )}
        style={style}
      >
        {items.map((child, idx) => (
          <Fragment key={idx}>
            {idx > 0 ? <Separator className={insetDividers ? 'ml-4 w-auto' : undefined} /> : null}
            {child}
          </Fragment>
        ))}
      </div>
    </GroupedListContext.Provider>
  )
}

export interface ListRowProps {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  chevron?: boolean
  onClick?: () => void
  className?: string
  style?: HostProps<'div'>['style']
}

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  chevron = false,
  onClick,
  className,
  style,
}: ListRowProps) {
  const insideGroup = useContext(GroupedListContext)
  const inner = (
    <>
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="break-words text-sm font-medium leading-snug text-foreground">
          {title}
        </span>
        {subtitle ? (
          <span className="break-words text-xs leading-snug text-muted-foreground">{subtitle}</span>
        ) : null}
      </div>
      {trailing || chevron ? (
        <span className="inline-flex shrink-0 items-center gap-2 text-muted-foreground">
          {trailing}
          {chevron ? (
            <span className="text-base leading-none text-muted-foreground" aria-hidden="true">
              ›
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )

  const rowClass = cn(
    'flex min-h-12 w-full min-w-0 items-center justify-between gap-3 px-4 py-3 text-left text-foreground',
    insideGroup
      ? 'rounded-none border-0 bg-transparent'
      : 'rounded-lg border border-border bg-card',
    className,
  )

  return onClick ? (
    <OneButton
      className={cn(rowClass, 'cursor-pointer transition-colors hover:bg-accent/50')}
      style={style}
      onClick={() => {
        hapticSelection()
        onClick()
      }}
    >
      {inner}
    </OneButton>
  ) : (
    <div className={rowClass} style={style}>
      {inner}
    </div>
  )
}
