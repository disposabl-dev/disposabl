import { platform } from 'one'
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
}) =>
  platform === 'macos' ? (
    <div className="flex min-h-0 flex-col" style={style}>
      {children}
    </div>
  ) : (
    <EdgeFade top={top} bottom={bottom} style={style}>
      {children}
    </EdgeFade>
  )
