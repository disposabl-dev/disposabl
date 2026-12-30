import { One } from 'one'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hapticImpact, hapticNotification, hapticSelection } from './native'
import { useDictationEscape } from './useDictationEscape'

export type DictationPhase = 'idle' | 'requesting' | 'listening' | 'finishing'

type SpeechHandle = ReturnType<typeof One.Speech.start>
type DraftUpdater = (next: string | ((prev: string) => string)) => void

const DENIED: Record<string, string> = {
  web: 'Allow microphone access in your browser settings to dictate.',
  android: 'Allow microphone access in Android settings to dictate.',
  macos: 'Allow microphone and speech recognition in System Settings to dictate.',
}
const deniedMsg = () =>
  DENIED[One.platform] ?? 'Allow microphone and speech recognition access in Settings to dictate.'

const SPEECH_ERRORS: Record<string, string> = {
  network: 'Check your connection and try dictating again.',
  'audio-capture': 'Microphone unavailable. Close other recording apps and try again.',
  busy: 'Microphone unavailable. Close other recording apps and try again.',
  'language-not-supported': 'Voice dictation isn’t supported for this device language.',
  interrupted: 'Dictation was interrupted. Try again.',
}

function startError(err: unknown): string {
  if (typeof One.Error === 'function' && err instanceof One.Error) {
    if (err.code === 'E_AUDIO_PERMISSION') return deniedMsg()
    if (err.code === 'E_AUDIO_BUSY') {
      return 'Microphone unavailable. Close other recording apps and try again.'
    }
  }
  const name = err instanceof Error ? err.name : ''
  const msg = err instanceof Error ? err.message : ''
  if (/NotAllowedError|PermissionDenied/i.test(name) || /not-allowed|permission/i.test(msg))
    return deniedMsg()
  if (/NotFoundError|DevicesNotFound|NotReadableError|TrackStartError/i.test(name)) {
    return 'Microphone unavailable. Check your microphone and try again.'
  }
  return 'Couldn’t start voice dictation. Try again or type your message.'
}

export function joinSpeech(draft: string, text: string): string {
  const clean = text.trim()
  return clean ? draft + (draft && !/\s$/.test(draft) ? ' ' : '') + clean : draft
}

export function useDictation(setDraft: DraftUpdater, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true
  const [phase, setPhaseState] = useState<DictationPhase>('idle')
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const phaseRef = useRef<DictationPhase>('idle')
  const sessionRef = useRef<SpeechHandle | null>(null)
  const genRef = useRef(0)
  const latestRef = useRef('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setPhase = useCallback((next: DictationPhase) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const reset = useCallback(
    (haptic: boolean) => {
      const captured = latestRef.current.trim()
      if (sessionRef.current || captured || phaseRef.current !== 'idle') {
        clearTimer()
        genRef.current += 1
        sessionRef.current?.abort()
        sessionRef.current = null
        latestRef.current = ''
        setTranscript('')
        setPhase('idle')
        if (haptic) hapticSelection()
      }
      return captured
    },
    [clearTimer, setPhase],
  )

  const cancel = useCallback(() => {
    reset(true)
  }, [reset])
  const flush = useCallback(() => reset(false), [reset])
  useDictationEscape(phase !== 'idle', cancel)

  useEffect(() => {
    if (!enabled) return cancel()
    const unsub =
      typeof One.AppState?.subscribe === 'function'
        ? One.AppState.subscribe((s) => s === 'background' && sessionRef.current && cancel())
        : () => {}
    return () => {
      unsub()
      clearTimer()
      genRef.current += 1
      sessionRef.current?.abort()
      sessionRef.current = null
      latestRef.current = ''
      phaseRef.current = 'idle'
    }
  }, [enabled, cancel, clearTimer])

  const finalize = useCallback(
    (finalText: string, errCode?: string) => {
      clearTimer()
      genRef.current += 1
      sessionRef.current = null
      const text = (finalText || latestRef.current).trim()
      latestRef.current = ''
      setTranscript('')
      setPhase('idle')
      if (text) {
        setDraft((d) => joinSpeech(d, text))
        hapticNotification('success')
      }
      if (errCode && errCode !== 'aborted') {
        if (errCode === 'no-speech') {
          if (!text) setError('No speech detected. Try again.')
          return
        }
        hapticNotification('warning')
        setError(
          errCode === 'not-allowed' || errCode === 'service-not-allowed'
            ? deniedMsg()
            : (SPEECH_ERRORS[errCode] ?? 'Dictation stopped. Try again or type your message.'),
        )
      } else if (!text && errCode !== 'aborted') {
        setError('No speech detected. Try again.')
      }
    },
    [clearTimer, setDraft, setPhase],
  )

  const toggle = useCallback(async () => {
    if (sessionRef.current) {
      if (phaseRef.current === 'finishing') return
      hapticSelection()
      setPhase('finishing')
      const stopId = genRef.current
      clearTimer()
      timerRef.current = setTimeout(() => {
        if (genRef.current !== stopId || phaseRef.current !== 'finishing') return
        sessionRef.current?.abort()
        finalize(latestRef.current)
      }, 2500)
      sessionRef.current.stop()
      return
    }
    if (phaseRef.current !== 'idle') return

    const id = ++genRef.current
    setError('')
    latestRef.current = ''
    setTranscript('')

    try {
      let available = false
      try {
        available =
          typeof One.Speech?.isAvailable === 'function' && Boolean(One.Speech.isAvailable())
      } catch {}
      if (!available) {
        hapticNotification('warning')
        setError(
          One.platform === 'web'
            ? 'Voice dictation isn’t supported in this browser. Try Chrome, Edge, or Safari, or type your message.'
            : 'Voice dictation is unavailable on this device. You can still type your message.',
        )
        return
      }
      setPhase('requesting')
      let perms =
        typeof One.Speech.getPermissions === 'function'
          ? await One.Speech.getPermissions().catch(() => null)
          : null
      if (genRef.current !== id) return
      if (!perms?.granted) {
        perms = await One.Speech.requestPermissions()
        if (genRef.current !== id) return
      }
      if (!perms.granted) {
        hapticNotification('warning')
        setError(perms.restricted ? 'Voice dictation is restricted on this device.' : deniedMsg())
        setPhase('idle')
        return
      }
      let hapticFired = false
      const markListening = () => {
        if (phaseRef.current === 'finishing') return
        if (!hapticFired) {
          hapticFired = true
          hapticImpact('light')
        }
        if (phaseRef.current !== 'listening') setPhase('listening')
      }
      const handle = One.Speech.start({}, (e) => {
        if (genRef.current !== id) return
        if (e.type === 'start' || e.type === 'transcript') {
          latestRef.current = e.transcript
          setTranscript(e.transcript)
          markListening()
        } else {
          finalize(e.transcript, e.type === 'error' ? (e.error ?? 'unknown') : undefined)
        }
      })
      if (genRef.current === id) {
        sessionRef.current = handle
        markListening()
      } else handle.abort()
    } catch (err) {
      if (genRef.current === id) {
        cancel()
        hapticNotification('warning')
        setError(startError(err))
      }
    }
  }, [cancel, clearTimer, finalize, setPhase])

  const dismiss = useCallback(() => setError(''), [])
  return { phase, transcript, error, active: phase !== 'idle', toggle, cancel, flush, dismiss }
}
