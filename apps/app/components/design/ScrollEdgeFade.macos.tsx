import type { ReactNode } from 'react'

export const ScrollEdgeFade = ({
  children,
  style,
}: {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}) => (
  <div className="flex min-h-0 flex-col" style={style}>
    {children}
  </div>
)
