import {
  One,
  useReducedMotion,
  useSafeAreaInsets,
  useUserScheme,
  useWindowSize,
  type ScrollHandle,
} from 'one'
import { Button, SafeArea, Scroll } from 'one/ui'
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { SHOWCASE_SLIDES, WelcomeShowcaseCard } from './WelcomeShowcase'

export function Welcome({
  onContinue,
  paused,
  haptics,
}: {
  onContinue: () => void
  paused?: boolean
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
      className={`mobile-${scheme} scheme-${scheme} flex flex-1 flex-col items-center justify-between gap-4 overflow-hidden bg-background font-sans text-foreground`}
    >
      <header className="box-border flex w-full flex-row items-center justify-between gap-3 px-5">
        <div className="inline-flex flex-row items-center gap-2 text-base font-semibold text-foreground">
          <DisposablMark size={24} />
          <strong>{project.name}</strong>
        </div>
      </header>

      <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-5">
        <h1 className="m-0 max-w-[18ch] px-6 text-center text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-foreground">
          Build native apps from one prompt
        </h1>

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
              className="flex flex-row items-center"
              style={{ gap, padding: `0 ${(width - cardWidth) / 2}px` }}
            >
              {SHOWCASE_SLIDES.map((slide, i) => (
                <Button
                  key={slide.id}
                  className="shrink-0 overflow-hidden rounded-2xl border border-border bg-card p-0"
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

        <div className="flex flex-row items-center gap-2" aria-hidden="true">
          {SHOWCASE_SLIDES.map((slide, i) => (
            <span
              key={slide.id}
              className={
                i === index
                  ? 'h-1.5 w-5 rounded-full bg-brand'
                  : 'h-1.5 w-1.5 rounded-full bg-foreground opacity-20'
              }
            />
          ))}
        </div>
      </div>

      <div className="box-border flex w-full max-w-[400px] flex-col items-center gap-2 px-5 text-center">
        <Button
          className="inline-flex min-h-12 w-full flex-row items-center justify-center gap-2 rounded-xl border-0 bg-brand text-base font-medium text-brand-foreground"
          onClick={proceed}
        >
          Continue
        </Button>
      </div>
    </SafeArea.View>
  )
}
