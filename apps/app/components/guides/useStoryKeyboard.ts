import { platform } from 'one'
import { useEffect, useRef } from 'react'

export type StoryKeyAction = 'prev' | 'next' | 'pause' | 'close'
const MAP: Record<string, StoryKeyAction> = {
  ArrowRight: 'next',
  ArrowLeft: 'prev',
  ' ': 'pause',
  Spacebar: 'pause',
  Escape: 'close',
}

export function useStoryKeyboard(active: boolean, onAction: (a: StoryKeyAction) => void) {
  const ref = useRef(onAction)
  ref.current = onAction
  useEffect(() => {
    if (!active || (platform !== 'web' && platform !== 'macos')) return
    const target =
      platform === 'macos'
        ? typeof document !== 'undefined'
          ? document
          : null
        : typeof window !== 'undefined'
          ? window
          : null
    if (!target) return
    const onKey = (e: Event) => {
      const a = MAP[(e as KeyboardEvent).key]
      if (!a) return
      e.preventDefault()
      ref.current(a)
    }
    target.addEventListener('keydown', onKey)
    return () => target.removeEventListener('keydown', onKey)
  }, [active])
}
