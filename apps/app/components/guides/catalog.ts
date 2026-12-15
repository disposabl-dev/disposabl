import type { AppItem, ConnectionsState } from '../../lib/types'
import type { GlyphName } from '../design/Icons'
import { SHOWCASE_IMAGES } from '../design/showcaseAssets'

export type GuideSlide = {
  id: string
  eyebrow: string
  headline: string
  caption: string
  image: string
  accent: string
  tryPrompt?: string
}

export type GuideStory = {
  id: string
  shortLabel: string
  title: string
  icon: GlyphName
  image: string
  slides: GuideSlide[]
  isCompleted: (apps: AppItem[], connections: ConnectionsState) => boolean
}

export const GUIDE_STORIES: readonly GuideStory[] = [
  {
    id: 'start',
    shortLabel: 'Start',
    title: 'Your First App',
    icon: 'sparkle',
    image: SHOWCASE_IMAGES.pocketChef,
    isCompleted: (apps) => apps.length > 0,
    slides: [
      {
        id: 'start-1',
        eyebrow: '1 · Describe',
        headline: 'One sentence creates a real app',
        caption:
          'Type what you need in plain English on Home or Chat. Disposabl builds Web, iPhone, Android, and Mac from one workspace.',
        image: SHOWCASE_IMAGES.pocketChef,
        accent: '#ff6b57',
      },
      {
        id: 'start-2',
        eyebrow: '2 · Iterate',
        headline: 'Steer changes live in Chat',
        caption:
          'Keep refining while watching live previews update. Load earlier messages 5 at a time whenever you need history.',
        image: SHOWCASE_IMAGES.pulseStudio,
        accent: '#34d399',
      },
      {
        id: 'start-3',
        eyebrow: '3 · Ship',
        headline: 'Live URLs & native installs',
        caption:
          'Every build ships with a shareable link, QR code, and instant over-the-air updates.',
        image: SHOWCASE_IMAGES.neonDrift,
        accent: '#60a5fa',
        tryPrompt: 'Build a clean weekly habit tracker with pure black dark mode',
      },
    ],
  },
  {
    id: 'connect',
    shortLabel: 'Connect',
    title: 'Own Your Code',
    icon: 'github',
    image: SHOWCASE_IMAGES.codebaseScout,
    isCompleted: (_apps, connections) => Boolean(connections.github && connections.convex),
    slides: [
      {
        id: 'connect-1',
        eyebrow: 'GitHub',
        headline: 'Every app lives in your repo',
        caption: 'Connect GitHub once so every commit, branch, and preview stays 100% yours.',
        image: SHOWCASE_IMAGES.codebaseScout,
        accent: '#34d399',
      },
      {
        id: 'connect-2',
        eyebrow: 'Convex',
        headline: 'Realtime database & cloud auth',
        caption:
          'Link your Convex team for instant realtime sync, file uploads, and built-in sign-in.',
        image: SHOWCASE_IMAGES.inboxZero,
        accent: '#ff9248',
      },
    ],
  },
  {
    id: 'iphone',
    shortLabel: 'iPhone',
    title: '3 Ways to iPhone',
    icon: 'phone',
    image: SHOWCASE_IMAGES.neonDrift,
    isCompleted: (apps) =>
      apps.some((a) => a.deployments.some((d) => d.platform === 'ios' && d.status === 'success')),
    slides: [
      {
        id: 'iphone-1',
        eyebrow: 'Instant · Free',
        headline: 'Scan QR via AppDrop',
        caption:
          'Open any app detail, tap the Apple logo, and scan the QR code to install wirelessly.',
        image: SHOWCASE_IMAGES.neonDrift,
        accent: '#34d399',
      },
      {
        id: 'iphone-2',
        eyebrow: 'Via Mac · Free',
        headline: 'USB personal signing',
        caption:
          'Download the signed IPA onto your Mac for 7-day personal device testing with zero fees.',
        image: SHOWCASE_IMAGES.pulseStudio,
        accent: '#60a5fa',
      },
      {
        id: 'iphone-3',
        eyebrow: 'TestFlight & Store',
        headline: 'Permanent native releases',
        caption:
          'Connect an Apple Developer account to ship directly to TestFlight and receive instant OTA updates.',
        image: SHOWCASE_IMAGES.pocketChef,
        accent: '#ff6b57',
      },
    ],
  },
  {
    id: 'android',
    shortLabel: 'Android',
    title: 'Direct APK & Play',
    icon: 'download',
    image: SHOWCASE_IMAGES.pulseStudio,
    isCompleted: (apps) =>
      apps.some((a) =>
        a.deployments.some((d) => d.platform === 'android' && d.status === 'success'),
      ),
    slides: [
      {
        id: 'android-1',
        eyebrow: 'Direct Install',
        headline: 'One QR scan installs the APK',
        caption:
          'Tap the Android logo on App Detail, scan with your phone, and launch your native app in seconds.',
        image: SHOWCASE_IMAGES.pulseStudio,
        accent: '#3ddc84',
      },
      {
        id: 'android-2',
        eyebrow: 'Google Play',
        headline: 'Ship signed AAB tracks',
        caption:
          'Connect Google Play Console once to publish internal and production releases directly.',
        image: SHOWCASE_IMAGES.neonDrift,
        accent: '#34d399',
      },
    ],
  },
  {
    id: 'updates',
    shortLabel: 'Updates',
    title: 'Instant OTA',
    icon: 'bolt',
    image: SHOWCASE_IMAGES.pocketChef,
    isCompleted: (apps) =>
      apps.some((a) => a.deployments.some((d) => d.type === 'ota' && d.status === 'success')),
    slides: [
      {
        id: 'updates-1',
        eyebrow: 'Over-the-Air',
        headline: 'Skip store review queues',
        caption:
          'UI tweaks, new screens, and bug fixes push straight to installed phones in seconds.',
        image: SHOWCASE_IMAGES.pocketChef,
        accent: '#34d399',
      },
      {
        id: 'updates-2',
        eyebrow: 'Live Ring',
        headline: 'Watch the Disposabl ring orbit',
        caption:
          'While an update builds, the Disposabl ring orbits each platform logo until the green bolt lights up.',
        image: SHOWCASE_IMAGES.inboxZero,
        accent: '#ff6b57',
      },
    ],
  },
  {
    id: 'mac',
    shortLabel: 'Mac',
    title: 'Native macOS',
    icon: 'laptop',
    image: SHOWCASE_IMAGES.inboxZero,
    isCompleted: (apps) =>
      apps.some((a) => a.deployments.some((d) => d.platform === 'macos' && d.status === 'success')),
    slides: [
      {
        id: 'mac-1',
        eyebrow: 'Desktop App',
        headline: 'Real native Mac windows',
        caption:
          'Enable macOS when creating an app to ship a crisp desktop build alongside Web and mobile.',
        image: SHOWCASE_IMAGES.inboxZero,
        accent: '#60a5fa',
      },
    ],
  },
  {
    id: 'ai-tools',
    shortLabel: 'AI Tools',
    title: 'MCP, CLI & SDK',
    icon: 'code',
    image: SHOWCASE_IMAGES.codebaseScout,
    isCompleted: (apps) => apps.some((a) => a.platforms.includes('mcp')),
    slides: [
      {
        id: 'ai-1',
        eyebrow: 'Every App is an MCP',
        headline: 'Plug your app into Claude or Codex',
        caption:
          'Toggle AI & Dev tools on App Detail to copy your live MCP URL, REST API, or CLI command in one tap.',
        image: SHOWCASE_IMAGES.codebaseScout,
        accent: '#ff9248',
        tryPrompt: 'Add an MCP server and CLI surface to my latest app',
      },
    ],
  },
  {
    id: 'split',
    shortLabel: 'Split',
    title: 'Duo Split View',
    icon: 'split',
    image: SHOWCASE_IMAGES.pulseStudio,
    isCompleted: () => false,
    slides: [
      {
        id: 'split-1',
        eyebrow: 'Side by Side',
        headline: 'Chat left, live app right',
        caption:
          'On desktop and iPhone Duo, open Split View to chat on the left while inspecting live previews and platform statuses on the right.',
        image: SHOWCASE_IMAGES.pulseStudio,
        accent: '#ff6b57',
      },
    ],
  },
]
