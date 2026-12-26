import { useSystemScheme, useWindowSize } from 'one'
import { Button } from 'one/ui'
import { useEffect, useState } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { SHOWCASE_SLIDES, WelcomeShowcaseCard } from './WelcomeShowcase'

/**
 * macOS & desktop native splash welcome screen with primary "Continue" login action
 * and calm dual-polarity coded product previews.
 */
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
    const onKeyDown = (event: Event) => {
      const key = (event as { key?: string }).key
      if (key === 'ArrowRight') {
        setIndex((i) => (i + 1) % SHOWCASE_SLIDES.length)
      } else if (key === 'ArrowLeft') {
        setIndex((i) => (i - 1 + SHOWCASE_SLIDES.length) % SHOWCASE_SLIDES.length)
      } else if (key === 'Enter') {
        onContinue()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onContinue, paused])

  const slide = SHOWCASE_SLIDES[index]!
  const cardWidth = Math.round(Math.min(Math.max(width * 0.52, 420), 600))
  const cardHeight = Math.round(Math.min(Math.max(height * 0.42, 260), 340))

  return (
    <div
      className={`ds-desktop-surface mobile-${scheme} scheme-${scheme} box-border flex h-screen w-full flex-col items-center justify-between gap-4 overflow-hidden bg-background px-8 pt-6 pb-8 font-sans text-foreground`}
    >
      <header className="flex w-full max-w-[960px] flex-row items-center justify-between gap-3">
        <div className="inline-flex flex-row items-center gap-2 text-base font-semibold text-foreground">
          <DisposablMark size={24} />
          <strong>{project.name}</strong>
        </div>
      </header>

      <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-5">
        <h1 className="m-0 max-w-[520px] px-6 text-center text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-foreground">
          Build native apps from one prompt
        </h1>

        <div
          role="tablist"
          aria-label="Example apps"
          className="inline-flex flex-row gap-1 rounded-[10px] border border-border bg-muted p-1"
        >
          {SHOWCASE_SLIDES.map((item, i) => {
            const active = i === index
            return (
              <Button
                key={item.id}
                role="tab"
                aria-selected={active}
                onClick={() => setIndex(i)}
                className={`min-h-[30px] cursor-pointer rounded-md border-0 px-3 text-[13px] font-medium ${
                  active
                    ? 'bg-card text-foreground opacity-100'
                    : 'bg-transparent text-foreground opacity-65'
                }`}
              >
                {item.name}
              </Button>
            )
          })}
        </div>

        <div
          className="shrink-0 overflow-hidden rounded-2xl border border-input bg-card"
          style={{ width: cardWidth, height: cardHeight }}
        >
          <WelcomeShowcaseCard slide={slide} />
        </div>
      </div>

      <div className="flex w-full max-w-[320px] flex-col items-center gap-2 text-center">
        <Button
          className="inline-flex min-h-11 w-full cursor-pointer flex-row items-center justify-center gap-2 rounded-[10px] border-0 bg-brand text-base font-medium text-brand-foreground"
          onClick={onContinue}
        >
          <span>Continue</span>
          <svg
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </Button>
      </div>
    </div>
  )
}
