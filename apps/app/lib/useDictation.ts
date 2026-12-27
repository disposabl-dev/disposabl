import { One } from 'one'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hapticImpact, hapticNotification, hapticSelection } from './native'
import { useDictationEscape } from './useDictationEscape'

export type DictationPhase = 'idle' | 'requesting' | 'listening' | 'finishing'

type SpeechSessionHandle = ReturnType<typeof One.Speech.start>
type DraftUpdater = (next: string | ((prev: string) => string)) => void

const FINISHING_TIMEOUT_MS = 2500

function isSpeechAvailable(): boolean {
  try {
    return typeof One.Speech?.isAvailable === 'function' && Boolean(One.Speech.isAvailable())
  } catch {
    return false
  }
}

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

function startFailureMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : ''
  const msg = err instanceof Error ? err.message : ''
  if (/NotAllowedError|PermissionDenied/i.test(name) || /not-allowed|permission/i.test(msg)) {
    return deniedMessage()
  }
  if (/NotFoundError|DevicesNotFound|NotReadableError|TrackStartError/i.test(name)) {
    return 'Microphone unavailable. Check your microphone and try again.'
  }
  return 'Couldn’t start voice dictation. Try again or type your message.'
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
  const [phase, setPhaseState] = useState<DictationPhase>('idle')
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const phaseRef = useRef<DictationPhase>('idle')
  const sessionRef = useRef<SpeechSessionHandle | null>(null)
  const generationRef = useRef(0)
  const latestRef = useRef('')
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setPhase = useCallback((next: DictationPhase) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  const clearFinishTimer = useCallback(() => {
    if (finishTimerRef.current !== null) {
      clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
    }
  }, [])

  const cancel = useCallback(() => {
    const wasActive =
      sessionRef.current !== null || latestRef.current !== '' || phaseRef.current !== 'idle'
    clearFinishTimer()
    generationRef.current += 1
    sessionRef.current?.abort()
    sessionRef.current = null
    latestRef.current = ''
    setTranscript('')
    setPhase('idle')
    if (wasActive) hapticSelection()
  }, [clearFinishTimer, setPhase])

  // Synchronously abort an active session and return any captured speech so
  // tapping Send while dictating submits the spoken text in one tap.
  const flush = useCallback((): string => {
    const captured = latestRef.current.trim()
    if (sessionRef.current || phaseRef.current !== 'idle') {
      clearFinishTimer()
      generationRef.current += 1
      sessionRef.current?.abort()
      sessionRef.current = null
      latestRef.current = ''
      setTranscript('')
      setPhase('idle')
    }
    return captured
  }, [clearFinishTimer, setPhase])

  useDictationEscape(phase !== 'idle', cancel)

  useEffect(() => {
    if (!enabled) {
      cancel()
      return
    }
    const unsubscribe =
      typeof One.AppState?.subscribe === 'function'
        ? One.AppState.subscribe((state) => {
            // Only cancel an active recording session on backgrounding — never cancel
            // while awaiting the OS permission prompt (Android's permission dialog
            // briefly backgrounds the host activity before resolving).
            if (state === 'background' && sessionRef.current) cancel()
          })
        : () => {}
    return () => {
      unsubscribe()
      clearFinishTimer()
      generationRef.current += 1
      sessionRef.current?.abort()
      sessionRef.current = null
      latestRef.current = ''
      phaseRef.current = 'idle'
    }
  }, [enabled, cancel, clearFinishTimer])

  const finalizeSession = useCallback(
    (finalTranscript: string, errCode?: string) => {
      clearFinishTimer()
      generationRef.current += 1
      sessionRef.current = null
      const text = (finalTranscript || latestRef.current).trim()
      latestRef.current = ''
      setTranscript('')
      setPhase('idle')

      if (text) {
        setDraft((draft) => joinSpeech(draft, text))
        hapticNotification('success')
      }

      if (errCode && errCode !== 'aborted') {
        if (errCode === 'no-speech') {
          if (!text) setError('No speech detected. Try again.')
          return
        }
        hapticNotification('warning')
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          setError(deniedMessage())
        } else if (errCode === 'network') {
          setError('Check your connection and try dictating again.')
        } else if (errCode === 'audio-capture' || errCode === 'busy') {
          setError('Microphone unavailable. Close other recording apps and try again.')
        } else if (errCode === 'language-not-supported') {
          setError('Voice dictation isn’t supported for this device language.')
        } else if (errCode === 'interrupted') {
          setError('Dictation was interrupted. Try again.')
        } else {
          setError('Dictation stopped. Try again or type your message.')
        }
      } else if (!text && errCode !== 'aborted') {
        setError('No speech detected. Try again.')
      }
    },
    [clearFinishTimer, setDraft, setPhase],
  )

  const toggle = useCallback(async () => {
    if (sessionRef.current) {
      if (phaseRef.current === 'finishing') return
      hapticSelection()
      setPhase('finishing')
      const stopId = generationRef.current
      clearFinishTimer()
      finishTimerRef.current = setTimeout(() => {
        if (generationRef.current !== stopId || phaseRef.current !== 'finishing') return
        sessionRef.current?.abort()
        finalizeSession(latestRef.current)
      }, FINISHING_TIMEOUT_MS)
      sessionRef.current.stop()
      return
    }
    if (phaseRef.current !== 'idle') return

    const id = ++generationRef.current
    setError('')
    latestRef.current = ''
    setTranscript('')

    try {
      if (!isSpeechAvailable()) {
        hapticNotification('warning')
        setError(unavailableMessage())
        return
      }

      setPhase('requesting')
      // Check existing permissions first so already-granted sessions skip
      // redundant prompts and avoid Web getUserMedia open/close contention.
      let permissions =
        typeof One.Speech.getPermissions === 'function'
          ? await One.Speech.getPermissions().catch(() => null)
          : null
      if (generationRef.current !== id) return
      if (!permissions?.granted) {
        permissions = await One.Speech.requestPermissions()
        if (generationRef.current !== id) return
      }

      if (!permissions.granted) {
        hapticNotification('warning')
        setError(
          permissions.restricted
            ? 'Voice dictation is restricted on this device.'
            : deniedMessage(),
        )
        setPhase('idle')
        return
      }

      let startedHapticFired = false
      const markListening = () => {
        if (phaseRef.current === 'finishing') return
        if (!startedHapticFired) {
          startedHapticFired = true
          hapticImpact('light')
        }
        if (phaseRef.current !== 'listening') setPhase('listening')
      }

      const handle = One.Speech.start({}, (event) => {
        if (generationRef.current !== id) return

        if (event.type === 'start' || event.type === 'transcript') {
          latestRef.current = event.transcript
          setTranscript(event.transcript)
          markListening()
          return
        }

        finalizeSession(
          event.transcript,
          event.type === 'error' ? (event.error ?? 'unknown') : undefined,
        )
      })

      if (generationRef.current === id) {
        sessionRef.current = handle
        markListening()
      } else {
        handle.abort()
      }
    } catch (err) {
      if (generationRef.current === id) {
        cancel()
        hapticNotification('warning')
        setError(startFailureMessage(err))
      }
    }
  }, [cancel, clearFinishTimer, finalizeSession, setPhase])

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
