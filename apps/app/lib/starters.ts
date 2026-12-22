import type { GlyphName } from '../components/design/Icons'

export interface StarterIdea {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly icon: GlyphName
  readonly prompt: string
}

/** Trending 2027 & Christmas 3D starter prompts shared across Landing, Chat, and Quick Create. */
export const STARTER_IDEAS: readonly StarterIdea[] = [
  {
    id: 'snowglobe-3d',
    label: '3D Christmas snow globe',
    summary: 'Glass refraction, falling snow & gift reveal cards (Astra 6.3)',
    icon: 'sparkle',
    prompt:
      'Build SnowGlobe 3D using Astra 6.3: an interactive Christmas glass snow globe with WebGPU refraction, swirling snow physics, warm cabin lighting, and shareable gift reveal cards.',
  },
  {
    id: 'neon-drift',
    label: '3D Tokyo drift racer',
    summary: 'Night circuit physics, neon rain & ghost laps (Opus 5.6)',
    icon: 'flame',
    prompt:
      'Build Neon Drift using Opus 5.6: a 3D arcade drift racer on a rainy Tokyo night circuit with sculpted cars, drift physics, ghost laps, and haptic steering.',
  },
  {
    id: 'secret-santa',
    label: 'Secret Santa & wishlists',
    summary: 'Draw names, set budgets & share holiday wishlists',
    icon: 'gift',
    prompt:
      'Build a Secret Santa holiday gift exchange app with one-tap name draws, budget rules, anonymous wishlists, and live group RSVP status.',
  },
  {
    id: 'runclub-3d',
    label: 'RunClub 3D terrain',
    summary: '3D route elevation previews, pace coaching & run clubs',
    icon: 'bolt',
    prompt:
      'Build RunClub 3D: a running club tracker with interactive 3D terrain route previews, live pace splits, weekly challenges, and social kudos.',
  },
  {
    id: 'pulse-2027',
    label: '2027 longevity & sleep',
    summary: 'Zone-2 readiness, streaks & adaptive morning plans',
    icon: 'sun',
    prompt:
      'Build Pulse 2027: a longevity, sleep, and habit coach with zone-2 readiness metrics, daily streak timelines, and calm adaptive reminders.',
  },
  {
    id: 'scout-agent',
    label: 'Scout voice AI agent',
    summary: 'Autonomous voice & research agent that plans and books',
    icon: 'mic',
    prompt:
      'Build Scout: a voice-first AI agent that researches ideas, organizes holiday travel itineraries, compares gifts, and keeps a live action timeline.',
  },
]
