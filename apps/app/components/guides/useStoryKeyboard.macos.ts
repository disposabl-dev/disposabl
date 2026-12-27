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
    if (!active || typeof document === 'undefined') return
    const onKey = (e: Event) => {
      const a = MAP[(e as KeyboardEvent).key]
      if (a) {
        e.preventDefault()
        ref.current(a)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [active])
}
