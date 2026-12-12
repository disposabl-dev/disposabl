import chef from '../assets/pocket-chef.jpg'
import drift from '../assets/neon-drift.jpg'
import pulse from '../assets/pulse-studio.jpg'
import type { Deployment, Preview, Releases } from './projects'
import { platforms } from './projects'

export const examples = [
  {
    id: 'pocket-chef',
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
    id: 'pulse-studio',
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
