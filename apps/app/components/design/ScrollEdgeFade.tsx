import { EdgeFade } from 'one/ui'
import type { ReactNode } from 'react'

export const ScrollEdgeFade = ({
  children,
  top = 16,
  bottom,
  style,
}: {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}) => (
  <EdgeFade top={top} bottom={bottom} style={style}>
    {children}
  </EdgeFade>
)
