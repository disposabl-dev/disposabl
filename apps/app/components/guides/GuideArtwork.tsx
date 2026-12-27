import { createElement } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import type { GuideArtKind } from './catalog'

const T: Record<string, string> = Object.fromEntries(
  's=var(--card);m=var(--secondary);b=var(--input);i=var(--foreground);u=var(--muted-foreground);c=var(--brand);cs=light-dark(#ffede9,#2e1411);e=var(--success);es=light-dark(#e3f1e8,#12261c)'
    .split(';')
    .map((e) => e.split('=')),
)
const SCENES: Record<GuideArtKind, string> = {
  build:
    'r 22 18 126 78 12 s b 1.2|c 34 29 2.5 b|c 43 29 2.5 b|r 34 42 58 7 3.5 i @.85|r 34 55 84 5 2.5 u @.38|r 34 68 44 16 8 c|r 132 14 58 86 14 s b 1.3|r 151 21 20 3 1.5 b|r 142 34 38 22 7 m|c 152 45 4.5 c|r 142 63 38 5 2.5 i @.6|r 142 73 26 5 2.5 u @.35',
  split:
    'r 24 16 172 80 14 s b 1.3|l 110 16 110 96 b 1.2|r 36 30 52 14 7 m|r 48 51 48 14 7 cs|r 36 73 60 11 5.5 m|r 122 28 62 36 9 m|c 136 46 6 c|r 148 40 26 4.5 2.2 i @.7|r 148 48 18 4 2 u @.4|r 122 72 36 10 5 i @.8',
  voice:
    'r 34 30 152 52 26 s b 1.3|r 64 50 4.5 12 2.25 u @.5|r 76 42 4.5 28 2.25 i @.75|r 88 37 4.5 38 2.25 c|r 100 45 4.5 22 2.25 c @.85|r 112 39 4.5 34 2.25 c|r 124 46 4.5 20 2.25 i @.75|r 136 42 4.5 28 2.25 i @.6|r 148 50 4.5 12 2.25 u @.5',
  code: 'p c 2.2:M46 78 C72 78, 74 36, 110 36 L172 36|l 46 78 172 78 b 2|c 46 78 7 s i 2|c 110 36 7 s c 2.2|c 110 78 6 s b 2|c 172 36 7 c|c 172 78 6 s i 2',
  stores:
    'r 44 18 60 76 15 s b 1.3|r 116 18 60 76 15 s b 1.3|c 74 48 14 cs|p c 2.2:M68 48 L72.5 52.5 L80.5 43.5|r 57 72 34 5 2.5 i @.65|c 146 48 14 es|p e 2.2:M140 48 L144.5 52.5 L152.5 43.5|r 129 72 34 5 2.5 i @.65',
  credits:
    'r 30 22 74 68 14 s b 1.2|r 42 35 26 5 2.5 u @.45|r 42 48 34 10 5 i @.85|r 42 67 44 5 2.5 u @.35|r 114 18 76 76 14 s c 1.6|r 126 31 26 5 2.5 c|r 126 45 42 11 5.5 i @.9|r 126 66 52 12 6 c',
}

function renderEl(tok: string, key: number) {
  if (tok[0] === 'p') {
    const [head, d] = tok.slice(2).split(':')
    const [st, sw] = head!.split(' ')
    return createElement('path', {
      key,
      d,
      stroke: T[st!],
      strokeWidth: +sw!,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    })
  }
  const [kind, ...a] = tok.split(' ')
  if (kind === 'l')
    return createElement('line', {
      key,
      x1: +a[0]!,
      y1: +a[1]!,
      x2: +a[2]!,
      y2: +a[3]!,
      stroke: T[a[4]!],
      strokeWidth: +a[5]!,
      strokeLinecap: 'round',
    })
  const st = (k?: string, w?: string) =>
    k ? { stroke: T[k], strokeWidth: w ? +w : undefined } : null
  if (kind === 'c')
    return createElement('circle', {
      key,
      cx: +a[0]!,
      cy: +a[1]!,
      r: +a[2]!,
      fill: T[a[3]!],
      ...st(a[4], a[5]),
    })
  const op = a[6]?.startsWith('@') ? +a[6].slice(1) : undefined
  return createElement('rect', {
    key,
    x: +a[0]!,
    y: +a[1]!,
    width: +a[2]!,
    height: +a[3]!,
    rx: +a[4]!,
    fill: T[a[5]!],
    opacity: op,
    ...(op ? null : st(a[6], a[7])),
  })
}

export function GuideArtwork({
  kind,
  size = 'card',
}: {
  kind: GuideArtKind
  size?: 'card' | 'hero'
}) {
  const hero = size === 'hero'
  const svg = {
    width: hero ? 280 : 220,
    height: hero ? 168 : 112,
    viewBox: '0 0 220 112',
    fill: 'none',
    className: 'block max-w-full',
  }
  return (
    <div
      aria-hidden="true"
      className={cn(
        'relative flex w-full items-center justify-center overflow-hidden',
        hero ? 'h-[168px]' : 'h-[112px]',
      )}
    >
      <svg {...svg}>{SCENES[kind].split('|').map(renderEl)}</svg>
    </div>
  )
}
