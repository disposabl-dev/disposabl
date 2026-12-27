import { platform } from 'one'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'
import { GuideArtwork } from './GuideArtwork'

const CARD =
  'flex w-full cursor-pointer flex-col items-stretch overflow-hidden rounded-2xl border border-border bg-card p-0 text-start shadow-xs select-none transition-colors duration-150 ease-out hover:border-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none'
const DONE =
  'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-success/15 text-success'
const MAIN = `mx-auto box-border flex w-full max-w-[960px] flex-col gap-4 px-4 pt-4 md:pb-10 ${platform === 'android' ? 'pb-[calc(24px+env(safe-area-inset-bottom,0px))]' : 'pb-[calc(96px+env(safe-area-inset-bottom,0px))]'}`
const GRID = 'grid grid-cols-1 gap-4 min-[680px]:grid-cols-2 min-[1080px]:grid-cols-3'
const STAGE = 'box-border w-full border-b border-border bg-secondary px-3 py-2'

const statusMark = (done: boolean, watched: boolean) =>
  done ? (
    <span aria-label="Completed" className={DONE}>
      <Glyph name="check" size={11} />
    </span>
  ) : !watched ? (
    <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-brand" />
  ) : (
    <Glyph name="chevron-right" size={14} color="var(--muted-foreground)" />
  )

export function GuidesScreen() {
  const { activeTab, apps, connections, watchedGuides, openStory } = useWorkspace()
  const pick = (id: string) => () => {
    if (activeTab === 'guides') {
      hapticSelection()
      openStory(id)
    }
  }
  return (
    <main className={MAIN}>
      <section aria-label="Visual guides" className={GRID}>
        {GUIDE_STORIES.map((s) => (
          <button
            key={s.id}
            type="button"
            className={CARD}
            aria-label={`Open ${s.title} guide`}
            onClick={pick(s.id)}
          >
            <div className={STAGE}>
              <GuideArtwork kind={s.art} size="card" />
            </div>
            <div className="flex flex-col gap-1 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-base leading-[1.3] font-medium text-foreground">
                  {s.title}
                </span>
                {statusMark(s.isCompleted(apps, connections), watchedGuides.includes(s.id))}
              </div>
              <p className="m-0 text-[13px] leading-normal text-muted-foreground">{s.summary}</p>
              <span className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                {s.slides.length === 1 ? '1 step' : `${s.slides.length} steps`}
              </span>
            </div>
          </button>
        ))}
      </section>
    </main>
  )
}
