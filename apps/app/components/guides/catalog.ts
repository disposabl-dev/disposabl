import type { AppItem, ConnectionsState } from '../../lib/types'
import type { GlyphName } from '../design/Icons'

export type GuideArtKind = 'build' | 'split' | 'voice' | 'code' | 'stores' | 'credits'

export type GuideSlide = {
  id: string
  category: string
  headline: string
  caption: string
  art: GuideArtKind
  tryPrompt?: string
}

export type GuideStory = {
  id: string
  title: string
  summary: string
  icon: GlyphName
  art: GuideArtKind
  slides: GuideSlide[]
  isCompleted: (apps: AppItem[], connections: ConnectionsState) => boolean
}

export const GUIDE_STORIES: readonly GuideStory[] = [
  {
    id: 'first-app',
    title: 'First App',
    summary: 'Turn one plain sentence into live web and native apps.',
    icon: 'apps',
    art: 'build',
    isCompleted: (apps) => apps.length > 0,
    slides: [
      {
        id: 'first-app-1',
        category: 'Start building',
        headline: 'Describe it once',
        caption: 'Ask for a planner, tracker, or game in plain English — no setup required.',
        art: 'build',
      },
      {
        id: 'first-app-2',
        category: 'Share anywhere',
        headline: 'One link, every screen',
        caption: 'Open on the web right away, or install natively on iPhone, Android, and Mac.',
        art: 'build',
        tryPrompt:
          'Build a calm weekly dinner planner with a shared grocery checklist, cooking timers, and pure black dark mode',
      },
    ],
  },
  {
    id: 'duo',
    title: 'Side-by-Side',
    summary: 'Chat on the left while your live app updates on the right.',
    icon: 'split',
    art: 'split',
    isCompleted: () => false,
    slides: [
      {
        id: 'duo-1',
        category: 'Split workspace',
        headline: 'Chat left, preview right',
        caption: 'Open Split preview on desktop or unfold a dual-screen phone to steer live.',
        art: 'split',
      },
      {
        id: 'duo-2',
        category: 'Visual feedback',
        headline: 'Circle what to change',
        caption: 'Use Annotate in the preview menu to highlight any spot and send a quick note.',
        art: 'split',
      },
    ],
  },
  {
    id: 'voice',
    title: 'Voice Build',
    summary: 'Speak your next feature hands-free from any device.',
    icon: 'mic',
    art: 'voice',
    isCompleted: () => false,
    slides: [
      {
        id: 'voice-1',
        category: 'Dictation',
        headline: 'Speak your next idea',
        caption: 'Tap the microphone in Chat to dictate tweaks while walking or testing on phone.',
        art: 'voice',
        tryPrompt:
          'Build a daily habit tracker with gentle streak rings, quick check-ins, and calm haptics',
      },
    ],
  },
  {
    id: 'connect',
    title: 'Own Your Code',
    summary: 'Every commit, branch, and deployment stays in your account.',
    icon: 'github',
    art: 'code',
    isCompleted: (_apps, connections) => Boolean(connections.github && connections.convex),
    slides: [
      {
        id: 'connect-1',
        category: 'Full ownership',
        headline: 'Every line in your repo',
        caption: 'Your source code, branches, and history live directly in your GitHub account.',
        art: 'code',
      },
      {
        id: 'connect-2',
        category: 'Cloud ready',
        headline: 'Realtime data & sign-in',
        caption: 'Sync, file storage, and instant previews are wired up automatically.',
        art: 'code',
      },
    ],
  },
  {
    id: 'stores',
    title: 'App Stores',
    summary: 'Ship signed releases to TestFlight, App Store, and Google Play.',
    icon: 'shield',
    art: 'stores',
    isCompleted: (apps) =>
      apps.some((a) =>
        a.deployments.some(
          (d) => (d.platform === 'ios' || d.platform === 'android') && d.status === 'success',
        ),
      ),
    slides: [
      {
        id: 'stores-1',
        category: 'Store publishing',
        headline: 'TestFlight & Google Play',
        caption: 'Connect your store account once to track builds, reviews, and phased rollouts.',
        art: 'stores',
      },
      {
        id: 'stores-2',
        category: 'Fast updates',
        headline: 'Refresh apps in seconds',
        caption: 'Push UI improvements straight to installed builds without waiting on a rebuild.',
        art: 'stores',
      },
    ],
  },
  {
    id: 'credits',
    title: 'Simple Credits',
    summary: '$5 Starter or $49 Pro, plus $5 top-ups whenever you need more.',
    icon: 'credit',
    art: 'credits',
    isCompleted: () => false,
    slides: [
      {
        id: 'credits-1',
        category: 'Transparent pricing',
        headline: '$5 Starter · $49 Pro',
        caption: '750 or 10,000 monthly credits, plus $5 packs for 500 extra credits anytime.',
        art: 'credits',
      },
    ],
  },
]
