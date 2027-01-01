import { useSystemScheme, useWindowSize } from 'one'
import { Button } from 'one/ui'
import { useEffect, useState } from 'react'
import { Glyph } from '../design/Icons'
import {
  SHOWCASE_SLIDES,
  WelcomeBrandHeader,
  WelcomeHeading,
  WelcomeShowcaseCard,
} from './WelcomeShowcase'

export function DesktopWelcome({
  onContinue,
  paused,
}: {
  onContinue: () => void
  paused?: boolean
}) {
  const scheme = useSystemScheme()
  const { width, height } = useWindowSize()
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (paused || typeof window === 'undefined') return
    const onKey = (e: Event) => {
      const k = (e as { key?: string }).key
      if (k === 'ArrowRight') setIndex((i) => (i + 1) % SHOWCASE_SLIDES.length)
      else if (k === 'ArrowLeft')
        setIndex((i) => (i - 1 + SHOWCASE_SLIDES.length) % SHOWCASE_SLIDES.length)
      else if (k === 'Enter') onContinue()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onContinue, paused])

  return (
    <div
      className={`ds-desktop-surface mobile-${scheme} scheme-${scheme} box-border flex h-dvh w-full flex-col items-center justify-between gap-4 overflow-hidden bg-background px-8 pt-[calc(24px+env(safe-area-inset-top,0px))] pb-8 font-sans text-foreground`}
    >
      <WelcomeBrandHeader className="flex w-full max-w-[960px] flex-row items-center justify-between gap-3" />
      <WelcomeHeading maxW="max-w-[520px]">
        <div
          role="tablist"
          aria-label="Example apps"
          className="inline-flex flex-row gap-1 rounded-[10px] border border-border bg-muted p-1"
        >
          {SHOWCASE_SLIDES.map((item, i) => (
            <Button
              key={item.id}
              role="tab"
              aria-selected={i === index}
              onClick={() => setIndex(i)}
              className={`min-h-[30px] cursor-pointer rounded-md border-0 px-3 text-[13px] font-medium ${i === index ? 'bg-card text-foreground opacity-100' : 'bg-transparent text-foreground opacity-65'}`}
            >
              {item.name}
            </Button>
          ))}
        </div>
        <div
          className="shrink-0 overflow-hidden rounded-2xl border border-input bg-card"
          style={{
            width: Math.round(Math.min(Math.max(width * 0.52, 420), 600)),
            height: Math.round(Math.min(Math.max(height * 0.42, 260), 340)),
          }}
        >
          <WelcomeShowcaseCard slide={SHOWCASE_SLIDES[index]!} />
        </div>
      </WelcomeHeading>
      <div className="flex w-full max-w-[320px] flex-col items-center gap-2 text-center">
        <Button
          className="inline-flex min-h-11 w-full cursor-pointer flex-row items-center justify-center gap-2 rounded-[10px] border-0 bg-brand text-base font-medium text-brand-foreground"
          onClick={onContinue}
        >
          <span>Continue</span>
          <Glyph name="arrow-right" size={15} />
        </Button>
      </div>
    </div>
  )
}
