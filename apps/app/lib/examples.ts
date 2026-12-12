import chef from '../assets/pocket-chef.jpg'
import drift from '../assets/neon-drift.jpg'
import inbox from '../assets/inbox-zero.jpg'
import scout from '../assets/codebase-scout.jpg'
import pulse from '../assets/pulse-studio.jpg'
import type { Deployment, Preview, Releases } from './projects'
import type { Platform } from './projects'

const platforms: Platform[] = ['web', 'ios', 'android', 'macos']

export const examples = [
  {
    id: 'pocket-chef',
    headline: ['Make your own', 'software'],
    name: 'Pocket Chef',
    category: 'Meal planner',
    image: chef,
    prompt:
      'Make a weekly meal planner with recipe cards, cooking timers and a shopping list I can check off.',
    version: '1.2',
    change: 'Shopping list',
    releases: { ios: 'testing', android: 'setup' },
    builds: ['success', 'success', 'failed', 'building'],
  },
  {
    id: 'neon-drift',
    headline: ['Build games for', 'every screen'],
    name: 'Neon Drift',
    category: 'Racing game',
    image: drift,
    prompt:
      'Build a night racing game with glowing trails, drift combos and a leaderboard for my friends.',
    version: '1.0',
    change: 'Night circuit',
    releases: { ios: 'review', android: 'testing' },
    builds: ['success', 'building', 'success', 'success'],
  },
  {
    id: 'inbox-zero',
    headline: ['Run AI agents', 'on autopilot'],
    name: 'Inbox Zero',
    category: 'Email assistant',
    image: inbox,
    prompt:
      'Build an email assistant that highlights urgent messages, finds travel plans and suggests replies I can edit.',
    version: '1.0',
    change: 'Travel plans',
    releases: { ios: 'ready', android: 'processing' },
    builds: ['success', 'success', 'building', 'success'],
  },
  {
    id: 'pulse-studio',
    headline: ['Craft apps that', 'feel native'],
    name: 'Pulse Studio',
    category: 'Habit tracker',
    image: pulse,
    prompt:
      'Build a daily habit tracker with progress rings, reminders and a weekly summary of my streaks.',
    version: '2.1',
    change: 'Weekly streaks',
    releases: { ios: 'live', android: 'review' },
    builds: ['success', 'success', 'success', 'success'],
  },
  {
    id: 'codebase-scout',
    headline: ['Ship apps, games', '& AI agents'],
    name: 'Codebase Scout',
    category: 'Code review assistant',
    image: scout,
    prompt:
      'Make an assistant that reviews pull requests, summarizes what changed in plain language and checks the test results.',
    version: '1.1',
    change: 'Review summary',
    releases: { ios: 'changes', android: 'live' },
    builds: ['success', 'success', 'success', 'success'],
  },
] as const

export type Example = (typeof examples)[number]

export function exampleProject(item: Example) {
  const preview: Preview = {
    _id: 'sample',
    previewSlug: item.change,
    status: 'published',
    prNumber: 24,
  }
  const builds: Deployment[] = platforms.map((platform, index) => ({
    _id: platform,
    platform,
    environment: 'preview',
    previewId: preview._id,
    status: item.builds[index]!,
    commitSha: 'bed793e',
    updatedAt: 0,
    type: platform === 'web' ? undefined : 'native',
  }))
  const releases: Releases = { ...item.releases }
  return {
    app: { _id: item.id, name: item.name, slug: item.id, platforms },
    previews: [preview],
    builds,
    releases,
  }
}
