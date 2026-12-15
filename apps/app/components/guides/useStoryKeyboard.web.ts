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
    if (!active || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        onNext()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onPrev()
      } else if (event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault()
        onTogglePause()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, onClose, onNext, onPrev, onTogglePause])
}
