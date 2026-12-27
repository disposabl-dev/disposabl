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

const CHECKS: Record<string, GuideStory['isCompleted']> = {
  'first-app': (a) => a.length > 0,
  connect: (_a, c) => Boolean(c.github && c.convex),
  stores: (a) =>
    a.some((x) =>
      x.deployments.some(
        (d) => (d.platform === 'ios' || d.platform === 'android') && d.status === 'success',
      ),
    ),
}
const NEVER: GuideStory['isCompleted'] = () => false

const RAW = `
first-app|First App|Turn one plain sentence into live web and native apps.|apps|build
Start building|Describe it once|Ask for a planner, tracker, or game in plain English — no setup required.
Share anywhere|One link, every screen|Open on the web right away, or install natively on iPhone, Android, and Mac.|Build a calm weekly dinner planner with a shared grocery checklist, cooking timers, and pure black dark mode

duo|Side-by-Side|Chat on the left while your live app updates on the right.|split|split
Split workspace|Chat left, preview right|Open Split preview on desktop or unfold a dual-screen phone to steer live.
Visual feedback|Circle what to change|Use Annotate in the preview menu to highlight any spot and send a quick note.

voice|Voice Build|Speak your next feature hands-free from any device.|mic|voice
Dictation|Speak your next idea|Use the microphone in Chat to dictate tweaks hands-free from any device.|Build a daily habit tracker with gentle streak rings, quick check-ins, and calm haptics

connect|Own Your Code|Every commit, branch, and deployment stays in your account.|github|code
Full ownership|Every line in your repo|Your source code, branches, and history live directly in your GitHub account.
Cloud ready|Realtime data & sign-in|Sync, file storage, and instant previews are wired up automatically.

stores|App Stores|Ship signed releases to TestFlight, App Store, and Google Play.|shield|stores
Native releases|TestFlight & Google Play|Connect your developer accounts once for signed builds and fast updates.
Fast updates|Refresh apps in seconds|Push UI improvements straight to installed builds without waiting on a rebuild.

credits|Simple Credits|$5 Lite or $49 Factory, plus $5 top-ups whenever you need more.|credit|credits
Transparent pricing|$5 Lite · $49 Factory|750 or 10,000 monthly credits, plus $5 packs for 500 extra credits anytime.
`

export const GUIDE_STORIES: readonly GuideStory[] = RAW.trim()
  .split('\n\n')
  .map((block) => {
    const [head = '', ...lines] = block.split('\n')
    const [id = '', title = '', summary = '', icon, art] = head.split('|')
    const a = art as GuideArtKind
    return {
      id,
      title,
      summary,
      icon: icon as GlyphName,
      art: a,
      isCompleted: CHECKS[id] ?? NEVER,
      slides: lines.map((line, i) => {
        const [category = '', headline = '', caption = '', tryPrompt] = line.split('|')
        return {
          id: `${id}-${i + 1}`,
          category,
          headline,
          caption,
          art: a,
          ...(tryPrompt ? { tryPrompt } : null),
        }
      }),
    }
  })
