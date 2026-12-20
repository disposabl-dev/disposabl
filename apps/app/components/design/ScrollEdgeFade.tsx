import { EdgeFade } from 'one/ui'
import type { ReactNode } from 'react'

export function ScrollEdgeFade({
  children,
  top = 16,
  bottom,
  style,
}: {
  children: ReactNode
  top?: number
  bottom?: number
  style?: { flex?: number; minHeight?: number; width?: string | number }
}) {
  return (
    <EdgeFade top={top} bottom={bottom} style={style}>
      {children}
    </EdgeFade>
  )
}
