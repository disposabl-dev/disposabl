import './welcome.css'
import {
  One,
  useUserScheme,
  useReducedMotion,
  useWindowSize,
  useSafeAreaInsets,
  type ScrollHandle,
} from 'one'
import { Button, SafeArea, Scroll } from 'one/ui'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppLogo } from '../AppLogo'
import { project } from '../../features'
import { SHOWCASE_SLIDES, WelcomeShowcaseCard } from './WelcomeShowcase'

export function Welcome({
  onContinue,
  paused,
  haptics,
}: {
  onContinue: () => void
  paused?: boolean
  spanish?: boolean
  language?: (value: string) => void
  haptics: boolean
}) {
  const { width: screenWidth, height } = useWindowSize()
  const { left, right } = useSafeAreaInsets()
  const width = screenWidth - left - right
  const reduced = useReducedMotion()
  const { value: scheme } = useUserScheme()
  const appState = useSyncExternalStore(One.AppState.subscribe, One.AppState.current)
  const suspended = paused || appState !== 'active'
  const [index, setIndex] = useState(0)
  const scroll = useRef<ScrollHandle>(null)
  const selected = useRef(0)
  const swiping = useRef(false)
  const phone = width < 600
  const cardWidth = Math.round(Math.min(width * 0.82, phone ? 344 : 560))
  const cardHeight = Math.max(
    220,
    Math.round(Math.min(height * 0.44, height - 280, phone ? 320 : 340)),
  )
  const gap = phone ? 16 : 24
  const stride = cardWidth + gap

  useLayoutEffect(() => {
    swiping.current = false
    scroll.current?.scrollTo({ x: selected.current * stride, y: 0, animated: false })
  }, [stride, suspended, reduced])

  function selectCard(next: number) {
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
      style={{ paddingTop: 12, paddingBottom: 16 }}
      aria-hidden={paused}
      className={'welcome mobile-' + scheme}
    >
      <header className="welcome-header">
        <div className="welcome-brand">
          <AppLogo size={24} />
          <strong>{project.name}</strong>
        </div>
      </header>
      <div className="welcome-stage">
        <h1>Build native apps from one prompt</h1>
        <div style={{ height: cardHeight, width: '100%' }}>
          <Scroll
            ref={scroll}
            axis="x"
            showsHorizontalScrollIndicator={false}
            style={{ width: '100%', height: cardHeight }}
            snapOffsets={SHOWCASE_SLIDES.map((_, i) => i * stride)}
            deceleration="fast"
            onScroll={({ offset, userInitiated, phase }) => {
              if (suspended) return
              if (userInitiated || phase === 'drag-start') {
                swiping.current = true
              }
              if (!swiping.current) return
              selectCard(
                Math.max(0, Math.min(SHOWCASE_SLIDES.length - 1, Math.round(offset.x / stride))),
              )
              if (phase === 'momentum-end') swiping.current = false
            }}
          >
            <div
              className="welcome-cards"
              style={{ gap, padding: '0 ' + (width - cardWidth) / 2 + 'px' }}
            >
              {SHOWCASE_SLIDES.map((slide, i) => (
                <Button
                  key={slide.id}
                  className="welcome-card"
                  style={{ width: cardWidth, height: cardHeight }}
                  aria-label={`${slide.name}: ${slide.prompt}`}
                  onClick={() => {
                    swiping.current = false
                    selectCard(i)
                    scroll.current?.scrollTo({ x: i * stride, y: 0, animated: !reduced })
                  }}
                >
                  <WelcomeShowcaseCard slide={slide} compact={phone} />
                </Button>
              ))}
            </div>
          </Scroll>
        </div>
        <div
          style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}
          aria-hidden="true"
        >
          {SHOWCASE_SLIDES.map((slide, i) => (
            <span
              key={slide.id}
              style={{
                width: i === index ? 20 : 6,
                height: 6,
                borderRadius: 999,
                backgroundColor: i === index ? 'var(--accent-cta)' : 'var(--app-foreground)',
                opacity: i === index ? 1 : 0.22,
              }}
            />
          ))}
        </div>
      </div>
      <div className="welcome-footer">
        <Button className="welcome-continue" onClick={proceed}>
          Continue
        </Button>
      </div>
    </SafeArea.View>
  )
}
