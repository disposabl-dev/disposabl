import { useCallback, useEffect, useRef, useState } from 'react'
import { useDictationEscape } from './useDictationEscape'

export type DictationPhase = 'idle' | 'requesting' | 'listening' | 'finishing'
type DraftUpdater = (next: string | ((prev: string) => string)) => void

type WebSpeechEvent = { results: ArrayLike<{ 0?: { transcript?: string } }> }
type WebSpeechRecognition = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onstart: (() => void) | null
  onresult: ((event: WebSpeechEvent) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type WebSpeechCtor = new () => WebSpeechRecognition

const FINISHING_TIMEOUT_MS = 2500

export function joinSpeech(draft: string, text: string): string {
  const clean = text.trim()
  if (!clean) return draft
  return draft + (draft && !/\s$/.test(draft) ? ' ' : '') + clean
}

function getRecognitionCtor(): WebSpeechCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: WebSpeechCtor
    webkitSpeechRecognition?: WebSpeechCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function mapError(code?: string): string {
  if (code === 'not-allowed' || code === 'service-not-allowed')
    return 'Allow microphone access in your browser settings to dictate.'
  if (code === 'network') return 'Check your connection and try dictating again.'
  if (code === 'audio-capture' || code === 'busy')
    return 'Microphone unavailable. Close other recording apps and try again.'
  if (code === 'language-not-supported')
    return 'Voice dictation isn’t supported for this browser language.'
  if (code === 'interrupted') return 'Dictation was interrupted. Try again.'
  return 'Dictation stopped. Try again or type your message.'
}

export function useDictation(setDraft: DraftUpdater, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true
  const [phase, setPhaseState] = useState<DictationPhase>('idle')
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const phaseRef = useRef<DictationPhase>('idle')
  const recRef = useRef<WebSpeechRecognition | null>(null)
  const genRef = useRef(0)
  const latestRef = useRef('')
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setPhase = useCallback((next: DictationPhase) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])

  const clearTimer = useCallback(() => {
    if (finishTimerRef.current !== null) {
      clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
    }
  }, [])

  const cancel = useCallback(() => {
    clearTimer()
    genRef.current += 1
    try {
      recRef.current?.abort()
    } catch {
      // ignore
    }
    recRef.current = null
    latestRef.current = ''
    setTranscript('')
    setPhase('idle')
  }, [clearTimer, setPhase])

  const flush = useCallback((): string => {
    const captured = latestRef.current.trim()
    if (recRef.current || phaseRef.current !== 'idle') cancel()
    return captured
  }, [cancel])

  useDictationEscape(phase !== 'idle', cancel)

  useEffect(() => {
    if (!enabled) {
      cancel()
      return
    }
    const onVisibility = () => {
      if (document.hidden && recRef.current) cancel()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      clearTimer()
      genRef.current += 1
      try {
        recRef.current?.abort()
      } catch {
        // ignore
      }
      recRef.current = null
      latestRef.current = ''
      phaseRef.current = 'idle'
    }
  }, [enabled, cancel, clearTimer])

  const finalize = useCallback(
    (finalTranscript: string, errCode?: string) => {
      clearTimer()
      genRef.current += 1
      recRef.current = null
      const text = (finalTranscript || latestRef.current).trim()
      latestRef.current = ''
      setTranscript('')
      setPhase('idle')
      if (text) setDraft((draft) => joinSpeech(draft, text))
      if (errCode && errCode !== 'no-speech' && errCode !== 'aborted') setError(mapError(errCode))
      else if (!text && errCode !== 'aborted') setError('No speech detected. Try again.')
    },
    [clearTimer, setDraft, setPhase],
  )

  const toggle = useCallback(async () => {
    if (recRef.current) {
      if (phaseRef.current === 'finishing') return
      setPhase('finishing')
      const stopId = genRef.current
      clearTimer()
      finishTimerRef.current = setTimeout(() => {
        if (genRef.current !== stopId || phaseRef.current !== 'finishing') return
        try {
          recRef.current?.abort()
        } catch {
          // ignore
        }
        finalize(latestRef.current)
      }, FINISHING_TIMEOUT_MS)
      try {
        recRef.current.stop()
      } catch {
        finalize(latestRef.current)
      }
      return
    }
    if (phaseRef.current !== 'idle') return

    const Ctor = getRecognitionCtor()
    if (!Ctor) {
      setError(
        'Voice dictation isn’t supported in this browser. Try Chrome, Edge, or Safari, or type your message.',
      )
      return
    }

    const id = ++genRef.current
    setError('')
    latestRef.current = ''
    setTranscript('')
    setPhase('requesting')

    try {
      const rec = new Ctor()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = navigator.language || 'en-US'
      rec.onstart = () => {
        if (genRef.current === id && phaseRef.current !== 'finishing') setPhase('listening')
      }
      rec.onresult = (event) => {
        if (genRef.current !== id) return
        let combined = ''
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i]?.[0]?.transcript ?? ''
          if (piece) combined += piece
        }
        latestRef.current = combined
        setTranscript(combined)
        if (phaseRef.current !== 'finishing' && phaseRef.current !== 'listening')
          setPhase('listening')
      }
      rec.onerror = (event) => {
        if (genRef.current !== id) return
        finalize(latestRef.current, event.error || 'unknown')
      }
      rec.onend = () => {
        if (genRef.current !== id) return
        finalize(latestRef.current)
      }
      recRef.current = rec
      rec.start()
    } catch {
      if (genRef.current === id) {
        cancel()
        setError('Couldn’t start voice dictation. Try again or type your message.')
      }
    }
  }, [cancel, clearTimer, finalize, setPhase])

  const dismiss = useCallback(() => setError(''), [])
  return { phase, transcript, error, active: phase !== 'idle', toggle, cancel, flush, dismiss }
}
