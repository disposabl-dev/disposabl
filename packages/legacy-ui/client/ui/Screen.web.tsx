import './ui.css'
import type { CSSProperties, ReactNode } from 'react'
import type { ScreenProps } from './Screen'

export type { ScreenProps } from './Screen'

export function Screen({
  children,
  scroll = true,
  maxWidth = 720,
  padding = 16,
  style,
  contentStyle,
}: ScreenProps) {
  const safeContentStyle: CSSProperties = {
    paddingTop: `calc(${padding}px + env(safe-area-inset-top, 0px))`,
    paddingRight: `calc(${padding}px + env(safe-area-inset-right, 0px))`,
    paddingBottom: `calc(${padding + 16}px + env(safe-area-inset-bottom, 0px))`,
    paddingLeft: `calc(${padding}px + env(safe-area-inset-left, 0px))`,
    boxSizing: 'border-box',
    ...contentStyle,
  }

  return (
    <div
      className="dsui-screen"
      style={{ ...(scroll ? { overflowY: 'auto' } : { minHeight: '100dvh' }), ...style }}
    >
      <div
        className="dsui-screen-inner"
        style={{ flex: 1, minHeight: 0, maxWidth, ...safeContentStyle }}
      >
        {children}
      </div>
    </div>
  )
}

export function HScroll({
  children,
  gap = 10,
  style,
}: {
  children: ReactNode
  gap?: number
  style?: CSSProperties
}) {
  return (
    <div style={{ overflowX: 'auto', ...style }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap }}>
        {children}
      </div>
    </div>
  )
}
