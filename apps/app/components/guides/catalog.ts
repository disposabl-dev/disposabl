import type { AppItem, ConnectionsState } from '../../lib/types'
import type { GlyphName } from '../design/Icons'

export type GuideSlide = {
  id: string
  eyebrow: string
  headline: string
  caption: string
  gradient: string
  accent: string
  tryPrompt?: string
}

export type GuideStory = {
  id: string
  shortLabel: string
  title: string
  icon: GlyphName
  gradient: string
  accent: string
  slides: GuideSlide[]
  isCompleted: (apps: AppItem[], connections: ConnectionsState) => boolean
}

// 100% App Store & Google Play compliant editorial guides — bespoke tactile surfaces,
// zero stock AI imagery, highlighting holiday craft, iPhone Duo, voice, code ownership,
// official TestFlight & Google Play testing, and simple transparent credits.
export const GUIDE_STORIES: readonly GuideStory[] = [
  {
    id: 'holidays',
    shortLabel: 'Holidays',
    title: 'Holiday Apps',
    icon: 'gift',
    gradient: 'linear-gradient(155deg, #2b1210 0%, #5e1d19 52%, #181312 100%)',
    accent: '#ff6b57',
    isCompleted: (apps) => apps.length > 0,
    slides: [
      {
        id: 'holidays-1',
        eyebrow: 'Holiday Craft',
        headline: 'Apps for family & friends',
        caption: 'Secret Santa, dinner planners, or trivia—built in minutes.',
        gradient: 'linear-gradient(155deg, #2b1210 0%, #5e1d19 52%, #181312 100%)',
        accent: '#ff6b57',
      },
      {
        id: 'holidays-2',
        eyebrow: 'Share',
        headline: 'One link, every phone',
        caption: 'Live web app, QR share, and native builds ready.',
        gradient: 'linear-gradient(155deg, #0d241b 0%, #144d38 52%, #0e1412 100%)',
        accent: '#34d399',
        tryPrompt:
          'Build a Secret Santa holiday gift exchange app with private match reveals, wishlists, and a $30 budget tracker',
      },
    ],
  },
  {
    id: 'duo',
    shortLabel: 'Duo',
    title: 'iPhone Duo',
    icon: 'split',
    gradient: 'linear-gradient(155deg, #161822 0%, #2a243d 52%, #111116 100%)',
    accent: '#a78bfa',
    isCompleted: () => false,
    slides: [
      {
        id: 'duo-1',
        eyebrow: 'Book Mode',
        headline: 'Chat left, preview right',
        caption: 'Unfold iPhone Duo to build and preview side by side.',
        gradient: 'linear-gradient(155deg, #161822 0%, #2a243d 52%, #111116 100%)',
        accent: '#a78bfa',
      },
      {
        id: 'duo-2',
        eyebrow: 'Tabletop',
        headline: 'Preview above, speak below',
        caption: 'Half-fold to watch live builds while steering changes below.',
        gradient: 'linear-gradient(155deg, #101d2e 0%, #1d3a5c 52%, #0e131b 100%)',
        accent: '#60a5fa',
      },
    ],
  },
  {
    id: 'voice',
    shortLabel: 'Voice',
    title: 'Voice Build',
    icon: 'mic',
    gradient: 'linear-gradient(155deg, #0e241f 0%, #174b3e 52%, #0d1413 100%)',
    accent: '#34d399',
    isCompleted: () => false,
    slides: [
      {
        id: 'voice-1',
        eyebrow: 'Voice',
        headline: 'Speak your next idea',
        caption: 'Tap the mic to dictate features on any device.',
        gradient: 'linear-gradient(155deg, #0e241f 0%, #174b3e 52%, #0d1413 100%)',
        accent: '#34d399',
        tryPrompt:
          'Build a cozy holiday trivia game for family night with team scores and sound effects',
      },
    ],
  },
  {
    id: 'connect',
    shortLabel: 'Own Code',
    title: 'Own Code',
    icon: 'github',
    gradient: 'linear-gradient(155deg, #18181b 0%, #2b2c34 52%, #0f1013 100%)',
    accent: '#e4e4e7',
    isCompleted: (_apps, connections) => Boolean(connections.github && connections.convex),
    slides: [
      {
        id: 'connect-1',
        eyebrow: 'GitHub',
        headline: 'Every line in your repo',
        caption: 'All commits, branches, and builds belong to your account.',
        gradient: 'linear-gradient(155deg, #18181b 0%, #2b2c34 52%, #0f1013 100%)',
        accent: '#e4e4e7',
      },
      {
        id: 'connect-2',
        eyebrow: 'Convex',
        headline: 'Realtime data & auth',
        caption: 'Sync, storage, and instant cloud previews—zero server setup.',
        gradient: 'linear-gradient(155deg, #2b1d0f 0%, #5c3a18 52%, #17120d 100%)',
        accent: '#f59e0b',
      },
    ],
  },
  {
    id: 'stores',
    shortLabel: 'Ship',
    title: 'TestFlight & Play',
    icon: 'shield',
    gradient: 'linear-gradient(155deg, #0f1d33 0%, #1b3a66 52%, #0d121c 100%)',
    accent: '#60a5fa',
    isCompleted: (apps) =>
      apps.some((a) =>
        a.deployments.some(
          (d) => (d.platform === 'ios' || d.platform === 'android') && d.status === 'success',
        ),
      ),
    slides: [
      {
        id: 'stores-1',
        eyebrow: 'Stores',
        headline: 'Auto TestFlight & Play',
        caption: 'Merge to main to ship signed builds to stores.',
        gradient: 'linear-gradient(155deg, #0f1d33 0%, #1b3a66 52%, #0d121c 100%)',
        accent: '#60a5fa',
      },
      {
        id: 'stores-2',
        eyebrow: 'OTA',
        headline: 'Instant UI updates',
        caption: 'Refresh layout and flows on installed builds in seconds.',
        gradient: 'linear-gradient(155deg, #10241b 0%, #1b4d37 52%, #0e1411 100%)',
        accent: '#34d399',
      },
    ],
  },
  {
    id: 'credits',
    shortLabel: 'Credits',
    title: 'Simple Credits',
    icon: 'credit',
    gradient: 'linear-gradient(155deg, #271710 0%, #4f2a19 52%, #15110f 100%)',
    accent: '#fb923c',
    isCompleted: () => false,
    slides: [
      {
        id: 'credits-1',
        eyebrow: 'Credits',
        headline: '$5 Starter · $49 Pro',
        caption: '750 or 10,000 monthly credits, plus $5 top-ups anytime.',
        gradient: 'linear-gradient(155deg, #271710 0%, #4f2a19 52%, #15110f 100%)',
        accent: '#fb923c',
      },
    ],
  },
]
