import type { GlyphName } from '../components/design/Icons'

export interface StarterIdea {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly icon: GlyphName
  readonly prompt: string
}

/** Single canonical list of evergreen starter prompts shared across Landing, Chat, and Quick Create. */
export const STARTER_IDEAS: readonly StarterIdea[] = [
  {
    id: 'pocket-chef',
    label: 'Dinner timer & grocery list',
    summary: 'Sync oven timers and check off ingredients together',
    icon: 'meal',
    prompt:
      'Build a dinner timer and shared grocery checklist with step timers, one-tap checkoffs, and light and dark themes.',
  },
  {
    id: 'habit-pulse',
    label: 'Daily habit tracker',
    summary: 'Streaks, daily progress rings, and offline check-ins',
    icon: 'flame',
    prompt:
      'Build a daily habit tracker with streaks, a daily progress ring, reminders, and offline check-ins.',
  },
  {
    id: 'trip-split',
    label: 'Shared trip expense splitter',
    summary: 'Log shared receipts and settle balances in one tap',
    icon: 'receipt',
    prompt:
      'Build a shared trip expense splitter with receipt totals, per-person balances, and a shareable settlement summary.',
  },
]
