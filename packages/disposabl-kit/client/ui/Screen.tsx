import './ui.css'
import * as UI from 'one/ui'
import type { CSSProperties, ReactNode } from 'react'

export interface ScreenProps {
  children: ReactNode
  /** Enable native-safe scrolling via `UI.Scroll` (defaults to true). Set false for full-bleed canvases/games. */
  scroll?: boolean
  /** Optional max width for centered content on larger screens (e.g. 680). */
  maxWidth?: number
  /** Horizontal & vertical padding in px (defaults to 16). */
  padding?: number
  style?: CSSProperties
  contentStyle?: CSSProperties
}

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

  if (!scroll) {
    return (
      <div className="dsui-screen" style={{ minHeight: '100dvh', ...style }}>
        <div
          className="dsui-screen-inner"
          style={{ flex: 1, minHeight: 0, maxWidth, ...safeContentStyle }}
        >
          {children}
        </div>
      </div>
    )
  }

  return (
    <div className="dsui-screen" style={style}>
      <UI.Scroll style={{ flex: 1 }} contentStyle={safeContentStyle}>
        <div className="dsui-screen-inner" style={{ maxWidth }}>
          {children}
        </div>
      </UI.Scroll>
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
    <UI.Scroll
      axis="x"
      showsHorizontalScrollIndicator={false}
      style={style}
      contentStyle={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap }}
    >
      {children}
    </UI.Scroll>
  )
}
