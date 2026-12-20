import { useEffect } from 'react'

export function useStoryKeyboard({
  active,
  onPrev,
  onNext,
  onTogglePause,
  onClose,
}: {
  active: boolean
  onPrev: () => void
  onNext: () => void
  onTogglePause: () => void
  onClose: () => void
}) {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return
    const onKeyDown = (event: Event) => {
      const key = (event as KeyboardEvent).key
      if (key === 'ArrowRight') {
        event.preventDefault()
        onNext()
      } else if (key === 'ArrowLeft') {
        event.preventDefault()
        onPrev()
      } else if (key === ' ' || key === 'Spacebar') {
        event.preventDefault()
        onTogglePause()
      } else if (key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [active, onClose, onNext, onPrev, onTogglePause])
}
