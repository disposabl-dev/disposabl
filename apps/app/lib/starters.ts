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
      'Build a dinner timer and grocery checklist app with step timings, calm light and pure black dark mode, and one-tap checkoffs.',
  },
  {
    id: 'habit-pulse',
    label: 'Daily habit tracker',
    summary: 'Gentle streaks, daily rings, and instant offline check-ins',
    icon: 'flame',
    prompt:
      'Build a daily habit tracker with streaks, a calm progress ring, gentle reminders, and pure black dark mode.',
  },
  {
    id: 'trip-split',
    label: 'Shared trip expense splitter',
    summary: 'Log shared receipts and settle balances in one tap',
    icon: 'receipt',
    prompt:
      'Build a shared trip expense splitter with instant receipt totals, per-person balances, and a clean shareable summary.',
  },
]
