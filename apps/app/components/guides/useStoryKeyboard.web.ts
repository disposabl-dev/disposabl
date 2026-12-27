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
    if (!active || typeof window === 'undefined') return
    const onKey = (e: KeyboardEvent) => {
      const a = MAP[e.key]
      if (a) {
        e.preventDefault()
        ref.current(a)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])
}
