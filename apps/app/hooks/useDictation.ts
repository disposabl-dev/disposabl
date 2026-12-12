import { useEffect, useRef, useState } from 'react'
import { One, useIsFocused } from 'one'

type Phase = 'idle' | 'requesting' | 'listening' | 'finishing'
const denied = 'Allow microphone and speech recognition access in settings to dictate.'
const unavailable = 'Dictation is unavailable here. You can still type your idea.'

// One sends the entire transcript on every update. Keep it separate until
// the recognizer finishes so Cancel never destroys the user's original text.
export function useDictation(setDraft: (update: (text: string) => string) => void) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const session = useRef<ReturnType<typeof One.Speech.start> | null>(null)
  const generation = useRef(0)
  const focused = useIsFocused()

  function cancel() {
    generation.current++
    session.current?.abort()
    session.current = null
    setTranscript('')
    setPhase('idle')
  }

  useEffect(() => {
    if (!focused) {
      cancel()
      return
    }
    const unsubscribe = One.AppState.subscribe((state) => {
      if (state === 'background') cancel()
    })
    return () => {
      unsubscribe()
      generation.current++
      session.current?.abort()
      session.current = null
    }
  }, [focused])

  async function toggle() {
    if (session.current) {
      setPhase('finishing')
      session.current.stop()
      return
    }
    if (phase !== 'idle') return
    const id = ++generation.current
    setError('')
    try {
      if (!One.Speech?.isAvailable()) {
        setError(unavailable)
        return
      }
      setPhase('requesting')
      const permissions = await One.Speech.requestPermissions()
      if (generation.current !== id) return
      if (!permissions.granted) {
        setError(permissions.restricted ? 'Dictation is restricted on this device.' : denied)
        setPhase('idle')
        return
      }
      let latest = ''
      const handle = One.Speech.start({}, (event) => {
        if (generation.current !== id) return
        if (event.type === 'start' || event.type === 'transcript') {
          latest = event.transcript
          setTranscript(latest)
          setPhase((current) => (current === 'finishing' ? current : 'listening'))
          return
        }
        generation.current++
        session.current = null
        const text = (event.transcript || latest).trim()
        if (text) setDraft((draft) => joinSpeech(draft, text))
        if (event.type === 'error') {
          setError(
            event.error === 'not-allowed' || event.error === 'service-not-allowed'
              ? denied
              : event.error === 'network'
                ? 'Check your connection and try dictating again.'
                : event.error === 'audio-capture' || event.error === 'busy'
                  ? 'Microphone unavailable. Close other recording apps and try again.'
                  : 'Dictation stopped. Try again or type your idea.',
          )
        } else if (!text) setError('No speech detected. Try again.')
        setTranscript('')
        setPhase('idle')
      })
      if (generation.current === id) session.current = handle
    } catch {
      if (generation.current === id) {
        cancel()
        setError(unavailable)
      }
    }
  }
  return {
    phase,
    transcript,
    error,
    active: phase !== 'idle',
    toggle,
    cancel,
    dismiss: () => setError(''),
  }
}

export function joinSpeech(draft: string, text: string) {
  return text ? draft + (draft && !/\s$/.test(draft) ? ' ' : '') + text : draft
}
