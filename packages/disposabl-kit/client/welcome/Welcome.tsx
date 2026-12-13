import './welcome.css'
import {
  One,
  useUserScheme,
  useReducedMotion,
  useWindowSize,
  useSafeAreaInsets,
  type ScrollHandle,
} from 'one'
import { Button, Menu, SafeArea, Scroll } from 'one/ui'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppLogo } from '../AppLogo'
import { project } from '../../features'
import chef from './pocket-chef.jpg'
import drift from './neon-drift.jpg'
import inbox from './inbox-zero.jpg'
import studio from './pulse-studio.jpg'
import scout from './codebase-scout.jpg'

const examples = [
  [chef, 'Pocket Chef', 'Make your own software', 'Crea tu propio software'],
  [drift, 'Neon Drift', 'Build games for every screen', 'Crea juegos para todos'],
  [inbox, 'Inbox Zero', 'Run AI agents on autopilot', 'Automatiza tareas con IA'],
  [studio, 'Pulse Studio', 'Craft apps that feel native', 'Diseña apps nativas'],
  [scout, 'Codebase Scout', 'Ship apps, games & AI agents', 'Lanza apps, juegos y agentes'],
] as const

function Headline({ text, paused, reduced }: { text: string; paused: boolean; reduced: boolean }) {
  const [length, setLength] = useState(reduced ? text.length : 1)

  useEffect(() => {
    if (length >= text.length) return
    if (reduced) {
      setLength(text.length)
      return
    }
    if (paused) return
    const tick = setTimeout(() => setLength(length + 1), 55)
    return () => clearTimeout(tick)
  }, [length, text, paused, reduced])

  return (
    <h1 aria-label={text}>
      <span aria-hidden="true">{reduced ? text : text.slice(0, length)}</span>
    </h1>
  )
}

export function Welcome({
  onContinue,
  onExplore,
  paused,
  spanish,
  language,
  haptics,
}: {
  onContinue: () => void
  onExplore: () => void
  paused?: boolean
  spanish: boolean
  language: (value: string) => void
  haptics: boolean
}) {
  const { width: screenWidth, height } = useWindowSize()
  const { left, right } = useSafeAreaInsets()
  const width = screenWidth - left - right
  const reduced = useReducedMotion()
  const { value: scheme } = useUserScheme()
  const appState = useSyncExternalStore(One.AppState.subscribe, One.AppState.current)
  const suspended = paused || appState !== 'active'
  const [manual, setManual] = useState(false)
  const [index, setIndex] = useState(0)
  const scroll = useRef<ScrollHandle>(null)
  const selected = useRef(0)
  const direction = useRef(1)
  const swiping = useRef(false)
  const phone = width < 600
  const cardWidth = Math.round(Math.min(width * 0.765, phone ? 360 : 680))
  const cardHeight = Math.max(
    100,
    Math.round(Math.min(height * 0.52, height - 248, cardWidth * (phone ? 1.48 : 0.57))),
  )
  const gap = phone ? 15 : 22
  const stride = cardWidth + gap
  const headline = examples[index]![spanish ? 3 : 2]

  // Keep the selected card centered when the screen rotates or motion is interrupted.
  useLayoutEffect(() => {
    swiping.current = false
    scroll.current?.scrollTo({ x: selected.current * stride, y: 0, animated: false })
  }, [stride, suspended, reduced])

  useEffect(() => {
    if (suspended || reduced || manual) return
    const timer = setTimeout(() => {
      // Reverse at either edge instead of racing past every intervening card.
      if (index === examples.length - 1) direction.current = -1
      if (index === 0) direction.current = 1
      const next = index + direction.current
      scroll.current?.scrollTo({ x: next * stride, y: 0, animated: true })
      selected.current = next
      setIndex(next)
    }, 4400)
    return () => clearTimeout(timer)
  }, [suspended, reduced, manual, index, stride])

  function selectCard(next: number) {
    // Multiple scroll events can arrive before React commits the next headline.
    if (next === selected.current) return
    selected.current = next
    setIndex(next)
    if (haptics) One.Haptics.selection()
  }

  function proceed() {
    if (haptics) One.Haptics.impact('light')
    onContinue()
  }

  return (
    <SafeArea.View
      style={{ paddingTop: 12, paddingBottom: 14 }}
      aria-hidden={paused}
      className={'welcome mobile-' + scheme}
    >
      <header className="welcome-header">
        <Button
          className="welcome-brand"
          aria-label={spanish ? 'Inicio' : 'Home'}
          onClick={onExplore}
        >
          <AppLogo size={28} />
          <strong>{project.name}</strong>
        </Button>
        <Menu.Root>
          <Menu.Trigger className="welcome-language">
            <svg
              width={15}
              height={15}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              aria-hidden="true"
            >
              <circle cx={12} cy={12} r={10} />
              <ellipse cx={12} cy={12} rx={4.5} ry={10} />
              <path d="M2 12h20M4 6h16M4 18h16" />
            </svg>
            <span>{spanish ? 'Español' : 'English'}</span>
            <svg
              width={10}
              height={14}
              viewBox="0 0 10 14"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              aria-hidden="true"
            >
              <path d="m1.5 5 3.5-3.5L8.5 5m-7 4 3.5 3.5L8.5 9" />
            </svg>
          </Menu.Trigger>
          <Menu.Popup align="end">
            <Menu.Item onClick={() => language('English')}>English</Menu.Item>
            <Menu.Item onClick={() => language('Español')}>Español</Menu.Item>
          </Menu.Popup>
        </Menu.Root>
      </header>
      <div className="welcome-stage">
        <Headline key={headline} text={headline} paused={suspended} reduced={reduced} />
        <div style={{ height: cardHeight, width: '100%' }}>
          <Scroll
            ref={scroll}
            axis="x"
            showsHorizontalScrollIndicator={false}
            style={{ width: '100%', height: cardHeight }}
            snapOffsets={examples.map((_, i) => i * stride)}
            deceleration="fast"
            onScroll={({ offset, userInitiated, phase }) => {
              if (suspended) return
              if (userInitiated || phase === 'drag-start') {
                swiping.current = true
                if (!manual) setManual(true)
              }
              // The final snap can be reported as momentum after the finger lifts.
              if (!swiping.current) return
              selectCard(Math.max(0, Math.min(examples.length - 1, Math.round(offset.x / stride))))
              if (phase === 'momentum-end') swiping.current = false
            }}
          >
            <div
              className="welcome-cards"
              style={{ gap, padding: '0 ' + (width - cardWidth) / 2 + 'px' }}
            >
              {examples.map(([image, name], i) => (
                <Button
                  key={name}
                  className="welcome-card"
                  style={{ width: cardWidth, height: cardHeight }}
                  aria-label={name}
                  onClick={() => {
                    swiping.current = false
                    setManual(true)
                    selectCard(i)
                    scroll.current?.scrollTo({ x: i * stride, y: 0, animated: !reduced })
                  }}
                >
                  <img src={image} alt="" />
                </Button>
              ))}
            </div>
          </Scroll>
        </div>
      </div>
      <div className="welcome-footer">
        <Button className="welcome-continue" onClick={proceed}>
          {spanish ? 'Continuar' : 'Continue'}
        </Button>
      </div>
    </SafeArea.View>
  )
}
