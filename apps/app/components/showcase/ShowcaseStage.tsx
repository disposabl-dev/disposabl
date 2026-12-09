// Showcase stage, ported from Exact's ShowcaseStage
// (apps/apps/showcase.contract): a typewriter headline that cycles the
// five showcase prompts (55ms tick, hold, erase, advance) above a
// horizontal reel of image cards. Card copy is hardcoded English from
// apps/apps/strings/en.json (landing.title + showcase.*); localization
// skipped per port plan. Images are Exact's assets/showcase/*.jpg copied
// to public/showcase/ and referenced by web path.
//
// TODO(S4 follow-up): public-string paths are not copied to dist on web
// and likely blank on native (native only bundles asset imports). Switch
// to `?imagedata` imports (guides-images.md: `import img from
// '/showcase/pocket-chef.jpg?imagedata'`, then <img src={img.src}>) once
// `sharp` is added — it is not installed today, so ?imagedata would
// resolve with zero dimensions and an empty blur placeholder.

import { useEffect, useState } from 'react'
import * as UI from 'one/ui'
import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'

const CARDS = [
  {
    title: 'Pocket Chef',
    headline: 'Make your own software',
    prompt:
      'Build Pocket Chef, a weekly meal planner with visual recipe cards, prep timers, macro counts, and a smart grocery list.',
    image: '/showcase/pocket-chef.jpg',
  },
  {
    title: 'Neon Drift',
    headline: 'Build games for every screen',
    prompt:
      'Build Neon Drift, a night-time arcade drift racer with glowing light trails, combo multipliers, and a global leaderboard.',
    image: '/showcase/neon-drift.jpg',
  },
  {
    title: 'Inbox Zero',
    headline: 'Run AI agents on autopilot',
    prompt:
      'Build Inbox Zero, an AI triage agent that prioritizes urgent emails, extracts flight itineraries, and drafts one-tap replies.',
    image: '/showcase/inbox-zero.jpg',
  },
  {
    title: 'Pulse Studio',
    headline: 'Craft apps that feel native',
    prompt:
      'Build Pulse Studio, a minimalist daily habit tracker with luminous progress rings, AM/PM blocks, and streak insights.',
    image: '/showcase/pulse-studio.jpg',
  },
  {
    title: 'Codebase Scout',
    headline: 'Ship apps, games & AI agents',
    prompt:
      'Build Codebase Scout, an AI PR review agent with an MCP server and CLI that summarizes diffs and verifies checks.',
    image: '/showcase/codebase-scout.jpg',
  },
] as const

type TypewriterPhase = 'type' | 'hold' | 'erase'

interface TypewriterState {
  index: number
  len: number
  phase: TypewriterPhase
  hold: number
}

// Exact tickShowcase: type one char per 55ms tick, hold 36 ticks with the
// full headline shown, erase two chars per tick, then advance (wrapping).
function nextTypewriter(prev: TypewriterState): TypewriterState {
  const headline = CARDS[prev.index].headline
  if (prev.phase === 'type') {
    const len = prev.len + 1
    if (len >= headline.length) {
      return { index: prev.index, len: headline.length, phase: 'hold', hold: 36 }
    }
    return { ...prev, len }
  }
  if (prev.phase === 'hold') {
    const hold = prev.hold - 1
    if (hold <= 0) {
      return { index: prev.index, len: headline.length, phase: 'erase', hold: 0 }
    }
    return { ...prev, hold }
  }
  // erase
  if (prev.len > 2) {
    return { ...prev, len: prev.len - 2 }
  }
  return { index: (prev.index + 1) % CARDS.length, len: 0, phase: 'type', hold: 0 }
}

export function ShowcaseStage({
  mobile = false,
  onSelect,
}: {
  mobile?: boolean
  onSelect?: (prompt: string) => void
}) {
  const [tw, setTw] = useState<TypewriterState>({ index: 0, len: 0, phase: 'type', hold: 0 })

  useEffect(() => {
    const id = setInterval(() => setTw(nextTypewriter), 55)
    return () => clearInterval(id)
  }, [])

  const card = CARDS[tw.index]
  const displayedHeadline = card.headline.slice(0, tw.len)

  const cardW = mobile ? 286 : 464
  const cardH = mobile ? 424 : 262
  const cardGap = mobile ? 14 : 18

  function tapCard(index: number) {
    const tapped = CARDS[index]
    setTw({ index, len: tapped.headline.length, phase: 'hold', hold: 36 })
    pulse('selection')
    onSelect?.(tapped.prompt)
  }

  return (
    <div
      data-testid={mobile ? 'mobile-showcase-stage' : 'desktop-showcase-stage'}
      style={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: mobile ? 24 : 28,
      }}
    >
      <div
        style={{
          width: '100%',
          boxSizing: 'border-box',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          paddingLeft: mobile ? 16 : 24,
          paddingRight: mobile ? 16 : 24,
          minHeight: mobile ? 38 : 48,
        }}
      >
        <h1
          data-testid="landing-title"
          aria-label={card.headline}
          style={{
            color: TOKENS.ink,
            textAlign: 'center',
            fontSize: mobile ? 24 : 36,
            fontWeight: 500,
            letterSpacing: mobile ? '-0.025em' : '-0.03em',
            lineHeight: mobile ? '32px' : '44px',
            margin: 0,
            maxWidth: '100%',
          } satisfies One.CSSProperties}
        >
          {displayedHeadline}
        </h1>
      </div>
      <UI.Scroll
        axis="x"
        showsHorizontalScrollIndicator={false}
        data-testid="welcome-carousel"
        style={{ width: '100%' }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: cardGap,
            paddingLeft: mobile ? 52 : 84,
            paddingRight: mobile ? 52 : 84,
          }}
        >
          {CARDS.map((c, i) => (
            <button
              key={c.title}
              type="button"
              aria-label={c.title}
              data-testid={`welcome-card-${i + 1}`}
              onClick={() => tapCard(i)}
              style={{
                position: 'relative',
                flexShrink: 0,
                width: cardW,
                maxWidth: '100%',
                height: cardH,
                padding: 0,
                border: 0,
                borderRadius: mobile ? 24 : 20,
                overflow: 'hidden',
                backgroundColor: '#050505',
                display: 'block',
              } satisfies One.CSSProperties}
            >
              <img
                src={c.image}
                alt=""
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                } satisfies One.CSSProperties}
              />
            </button>
          ))}
        </div>
      </UI.Scroll>
    </div>
  )
}
