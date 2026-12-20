import type { ReactNode } from 'react'

export function ScrollEdgeFade({
  children,
  style,
}: {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, ...style }}>
      {children}
    </div>
  )
}
