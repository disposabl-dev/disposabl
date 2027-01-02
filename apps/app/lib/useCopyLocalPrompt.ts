import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText, hapticSelection } from './native'

export const LOCAL_DEV_PROMPT = 'Follow https://disposabl.dev/start'
export const LOCAL_DEV_GUIDE_PATH = '/start'
export const LOCAL_DEV_GUIDE_URL = 'https://disposabl.dev/start'

export type CopyPromptState = 'idle' | 'copied' | 'failed'

export function useCopyLocalPrompt(prompt = LOCAL_DEV_PROMPT) {
  const [copyState, setCopyState] = useState<CopyPromptState>('idle')
  const attemptRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setCopyState('idle')
    return () => {
      attemptRef.current++
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    }
  }, [prompt])

  const copyPrompt = useCallback(() => {
    const attempt = ++attemptRef.current
    void copyText(prompt)
      .catch(() => false)
      .then((ok) => {
        if (attemptRef.current !== attempt) return
        if (ok) hapticSelection()
        setCopyState(ok ? 'copied' : 'failed')
        if (timerRef.current !== undefined) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(
          () => {
            if (attemptRef.current === attempt) setCopyState('idle')
          },
          ok ? 1800 : 2800,
        )
      })
  }, [prompt])

  return { copyState, copyPrompt }
}
