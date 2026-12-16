import { One } from 'one'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDictationEscape } from './useDictationEscape'

export type DictationPhase = 'idle' | 'requesting' | 'listening' | 'finishing'

type SpeechSessionHandle = ReturnType<typeof One.Speech.start>
type DraftUpdater = (next: string | ((prev: string) => string)) => void

function deniedMessage(): string {
  switch (One.platform) {
    case 'web':
      return 'Allow microphone access in your browser settings to dictate.'
    case 'android':
      return 'Allow microphone access in Android settings to dictate.'
    case 'macos':
      return 'Allow microphone and speech recognition in System Settings to dictate.'
    default:
      return 'Allow microphone and speech recognition access in Settings to dictate.'
  }
}

function unavailableMessage(): string {
  if (One.platform === 'web') {
    return 'Voice dictation isn’t supported in this browser. Try Chrome, Edge, or Safari, or type your message.'
  }
  return 'Voice dictation is unavailable on this device. You can still type your message.'
}

export function joinSpeech(draft: string, text: string): string {
  const clean = text.trim()
  if (!clean) return draft
  return draft + (draft && !/\s$/.test(draft) ? ' ' : '') + clean
}

// One.Speech sends the full transcript on every event. Keep it separate from the
// draft until dictation finishes so Cancel never overwrites existing text.
export function useDictation(setDraft: DraftUpdater, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true
  const [phase, setPhase] = useState<DictationPhase>('idle')
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const sessionRef = useRef<SpeechSessionHandle | null>(null)
  const generationRef = useRef(0)
  const latestRef = useRef('')

  const cancel = useCallback(() => {
    const wasActive = sessionRef.current !== null || latestRef.current !== ''
    generationRef.current += 1
    sessionRef.current?.abort()
    sessionRef.current = null
    latestRef.current = ''
    setTranscript('')
    setPhase('idle')
    if (wasActive) One.Haptics.selection()
  }, [])

  // Synchronously abort an active session and return any captured speech so
  // tapping Send while dictating submits the spoken text in one tap.
  const flush = useCallback((): string => {
    const captured = latestRef.current.trim()
    if (sessionRef.current || phase !== 'idle') {
      generationRef.current += 1
      sessionRef.current?.abort()
      sessionRef.current = null
      latestRef.current = ''
      setTranscript('')
      setPhase('idle')
    }
    return captured
  }, [phase])

  useDictationEscape(phase !== 'idle', cancel)

  useEffect(() => {
    if (!enabled) {
      cancel()
      return
    }
    const unsubscribe = One.AppState.subscribe((state) => {
      if (state === 'background') cancel()
    })
    return () => {
      unsubscribe()
      generationRef.current += 1
      sessionRef.current?.abort()
      sessionRef.current = null
      latestRef.current = ''
    }
  }, [enabled, cancel])

  const toggle = useCallback(async () => {
    if (sessionRef.current) {
      One.Haptics.selection()
      setPhase('finishing')
      sessionRef.current.stop()
      return
    }
    if (phase !== 'idle') return

    const id = ++generationRef.current
    setError('')
    latestRef.current = ''
    setTranscript('')

    try {
      if (!One.Speech?.isAvailable()) {
        One.Haptics.notification('warning')
        setError(unavailableMessage())
        return
      }

      setPhase('requesting')
      const permissions = await One.Speech.requestPermissions()
      if (generationRef.current !== id) return

      if (!permissions.granted) {
        One.Haptics.notification('warning')
        setError(
          permissions.restricted
            ? 'Voice dictation is restricted on this device.'
            : deniedMessage(),
        )
        setPhase('idle')
        return
      }

      const handle = One.Speech.start({}, (event) => {
        if (generationRef.current !== id) return

        if (event.type === 'start' || event.type === 'transcript') {
          latestRef.current = event.transcript
          setTranscript(event.transcript)
          setPhase((current) => {
            if (current === 'requesting') One.Haptics.impact('light')
            return current === 'finishing' ? current : 'listening'
          })
          return
        }

        generationRef.current += 1
        sessionRef.current = null
        const text = (event.transcript || latestRef.current).trim()
        latestRef.current = ''
        setTranscript('')
        setPhase('idle')

        if (text) {
          setDraft((draft) => joinSpeech(draft, text))
          One.Haptics.notification('success')
        }

        if (event.type === 'error') {
          One.Haptics.notification('warning')
          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            setError(deniedMessage())
          } else if (event.error === 'network') {
            setError('Check your connection and try dictating again.')
          } else if (event.error === 'audio-capture' || event.error === 'busy') {
            setError('Microphone unavailable. Close other recording apps and try again.')
          } else if (event.error === 'language-not-supported') {
            setError('Voice dictation isn’t supported for this device language.')
          } else if (event.error === 'interrupted') {
            setError('Dictation was interrupted. Try again.')
          } else {
            setError('Dictation stopped. Try again or type your message.')
          }
        } else if (!text) {
          setError('No speech detected. Try again.')
        }
      })

      if (generationRef.current === id) {
        sessionRef.current = handle
      } else {
        handle.abort()
      }
    } catch {
      if (generationRef.current === id) {
        cancel()
        One.Haptics.notification('warning')
        setError(unavailableMessage())
      }
    }
  }, [phase, setDraft, cancel])

  const dismiss = useCallback(() => setError(''), [])

  return {
    phase,
    transcript,
    error,
    active: phase !== 'idle',
    toggle,
    cancel,
    flush,
    dismiss,
  }
}
