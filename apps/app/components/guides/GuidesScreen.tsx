import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'
import { GuideArtwork } from './GuideArtwork'

export function GuidesScreen() {
  const { activeTab, apps, connections, watchedGuides, openStory } = useWorkspace()

  const handleOpenStory = (id: string) => {
    if (activeTab !== 'guides') return
    hapticSelection()
    openStory(id)
  }

  return (
    <main
      className="ds-scroll-pad"
      style={{
        width: '100%',
        maxWidth: 960,
        marginInline: 'auto',
        padding: '14px 18px 28px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      <p
        style={{
          margin: 0,
          fontSize: 14,
          lineHeight: 1.45,
          color: 'var(--ds-ink-muted)',
        }}
      >
        Short visual walkthroughs for building, testing, and publishing.
      </p>

      <section aria-label="Visual guides" className="ds-guides-grid">
        {GUIDE_STORIES.map((story) => {
          const completed = story.isCompleted(apps, connections)
          const watched = watchedGuides.includes(story.id)
          const stepsCount = story.slides.length
          return (
            <button
              key={story.id}
              type="button"
              className="ds-btn ds-guide-card"
              aria-label={`Open ${story.title} guide`}
              onClick={() => handleOpenStory(story.id)}
            >
              <div className="ds-guide-art-stage">
                <GuideArtwork kind={story.art} size="card" />
              </div>
              <div className="ds-guide-card-body">
                <div className="ds-row-between" style={{ gap: 8 }}>
                  <span className="ds-guide-card-title">{story.title}</span>
                  {completed ? (
                    <span
                      aria-label="Completed"
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        backgroundColor: 'var(--ds-emerald-soft)',
                        color: 'var(--ds-emerald)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Glyph name="check" size={11} />
                    </span>
                  ) : !watched ? (
                    <span
                      aria-hidden="true"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 999,
                        backgroundColor: 'var(--ds-coral)',
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <Glyph name="chevron-right" size={14} color="var(--ds-ink-muted)" />
                  )}
                </div>
                <p className="ds-guide-card-summary">{story.summary}</p>
                <div className="ds-row" style={{ gap: 6, marginTop: 2 }}>
                  <span className="ds-guide-card-meta">
                    {stepsCount === 1 ? '1 step' : `${stepsCount} steps`}
                  </span>
                </div>
              </div>
            </button>
          )
        })}
      </section>
    </main>
  )
}
