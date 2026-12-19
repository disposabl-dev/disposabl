import { Scroll } from 'one/ui'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'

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
        padding: '16px 18px 28px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 20,
      }}
    >
      {/* Minimal Header */}
      <header>
        <h1
          style={{
            margin: 0,
            fontSize: 26,
            fontWeight: 750,
            letterSpacing: '-0.03em',
            lineHeight: 1.15,
            color: 'var(--ds-ink)',
          }}
        >
          Playbook
        </h1>
      </header>

      {/* Compact Story Tray */}
      <section aria-label="Quick guide stories">
        <Scroll
          axis="x"
          showsHorizontalScrollIndicator={false}
          style={{ width: '100%' }}
          contentStyle={{ display: 'flex', flexDirection: 'row', gap: 14, paddingBlock: 4 }}
        >
          {GUIDE_STORIES.map((story) => {
            const completed = story.isCompleted(apps, connections)
            const watched = watchedGuides.includes(story.id)
            return (
              <button
                key={story.id}
                type="button"
                className="ds-btn"
                aria-label={`Open ${story.title} story`}
                onClick={() => handleOpenStory(story.id)}
                style={{
                  flexDirection: 'column',
                  gap: 7,
                  minWidth: 68,
                }}
              >
                <span
                  className="ds-badge-host"
                  style={{
                    width: 62,
                    height: 62,
                    borderRadius: 22,
                    padding: 2.5,
                    backgroundImage: completed
                      ? 'linear-gradient(135deg, #16a34a, #34d399)'
                      : watched
                        ? 'none'
                        : 'var(--ds-story-ring)',
                    backgroundColor: watched && !completed ? 'var(--ds-border-strong)' : undefined,
                    boxSizing: 'border-box',
                  }}
                >
                  <span
                    style={{
                      width: '100%',
                      height: '100%',
                      borderRadius: 19,
                      border: '2.5px solid var(--ds-bg)',
                      backgroundImage: story.gradient,
                      color: story.accent,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxSizing: 'border-box',
                    }}
                  >
                    <Glyph name={story.icon} size={22} />
                  </span>
                  {completed ? (
                    <span
                      style={{
                        position: 'absolute',
                        right: -2,
                        bottom: -2,
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        backgroundColor: 'var(--ds-emerald)',
                        color: '#ffffff',
                        border: '2px solid var(--ds-bg)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Glyph name="check" size={10} />
                    </span>
                  ) : null}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--ds-ink-secondary)',
                    lineHeight: 1.2,
                  }}
                >
                  {story.shortLabel}
                </span>
              </button>
            )
          })}
        </Scroll>
      </section>

      {/* Visual Icon-and-Title Tiles */}
      <section aria-label="Visual guides feed" className="ds-guides-grid">
        {GUIDE_STORIES.map((story) => {
          return (
            <button
              key={story.id}
              type="button"
              className="ds-btn"
              aria-label={`Play ${story.title} guide`}
              onClick={() => {
                hapticSelection()
                openStory(story.id)
              }}
              style={{
                position: 'relative',
                width: '100%',
                minHeight: 138,
                borderRadius: 24,
                overflow: 'hidden',
                border: '1px solid rgba(255,255,255,0.10)',
                backgroundImage: story.gradient,
                textAlign: 'left',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                alignItems: 'stretch',
                gap: 16,
              }}
            >
              {/* Ambient Watermark Glyph (strictly clear of edge and trailing chevron) */}
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  right: 36,
                  bottom: 12,
                  opacity: 0.06,
                  color: story.accent,
                  pointerEvents: 'none',
                }}
              >
                <Glyph name={story.icon} size={58} />
              </span>

              {/* Top Progress Dashes + Glowing Icon Badge */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', gap: 4 }}>
                  {story.slides.map((s) => (
                    <span
                      key={s.id}
                      style={{
                        flex: 1,
                        height: 2,
                        borderRadius: 999,
                        backgroundColor: 'rgba(255,255,255,0.24)',
                      }}
                    />
                  ))}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 15,
                      backgroundColor: 'rgba(255,255,255,0.10)',
                      border: '1px solid rgba(255,255,255,0.16)',
                      boxShadow: `0 6px 20px ${story.accent}2b`,
                      color: story.accent,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Glyph name={story.icon} size={21} />
                  </span>
                </div>
              </div>

              {/* Crisp 2-3 Word Title + Chevron */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <span
                  style={{
                    fontSize: 18,
                    fontWeight: 700,
                    letterSpacing: '-0.025em',
                    lineHeight: 1.2,
                    color: '#ffffff',
                  }}
                >
                  {story.title}
                </span>
                <Glyph name="chevron-right" size={16} color="rgba(255,255,255,0.52)" />
              </div>
            </button>
          )
        })}
      </section>
    </main>
  )
}
