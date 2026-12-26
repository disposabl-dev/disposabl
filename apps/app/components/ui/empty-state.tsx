import type { ReactNode } from 'react'
import { cn, type HostProps } from '../../lib/utils'

export interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  className?: string
  style?: HostProps<'div'>['style']
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  style,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card px-5 py-8 text-center text-muted-foreground',
        className,
      )}
      style={style}
    >
      {icon}
      <h3 className="m-0 text-sm font-semibold text-foreground">{title}</h3>
      {description ? (
        <p className="m-0 max-w-80 text-sm leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
      {action}
    </div>
  )
}
