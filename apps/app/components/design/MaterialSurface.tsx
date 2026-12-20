import type { ComponentProps, ReactNode } from 'react'

export function MaterialSurface({
  children,
  className,
  style,
  level = 'container',
}: {
  children: ReactNode
  className?: string
  style?: ComponentProps<'div'>['style']
  level?: 'low' | 'container' | 'high'
}) {
  return (
    <div
      className={className}
      style={{
        backgroundColor:
          level === 'high'
            ? 'var(--ds-surface-m3-high)'
            : level === 'low'
              ? 'var(--ds-surface-2)'
              : 'var(--ds-surface-m3)',
        boxShadow: 'none',
        ...style,
      }}
    >
      {children}
    </div>
  )
}
