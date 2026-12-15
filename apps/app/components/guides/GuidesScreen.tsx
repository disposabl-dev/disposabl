import { One } from 'one'
import * as UI from 'one/ui'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'

export function GuidesScreen() {
  const { apps, connections, watchedGuides, openStory } = useWorkspace()

  return (
    <main
      className="ds-scroll-pad"
      style={{
        width: '100%',
        maxWidth: 980,
        marginInline: 'auto',
        padding: '16px 18px 104px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 22,
      }}
    >
      {/* Instagram-Style Story Rings Tray */}
      <section aria-label="Quick guide stories">
        <UI.Scroll
          axis="x"
          showsHorizontalScrollIndicator={false}
          style={{ width: '100%' }}
          contentStyle={{ display: 'flex', flexDirection: 'row', gap: 16, paddingBlock: 4 }}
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
                onClick={() => {
                  One.Haptics.selection()
                  openStory(story.id)
                }}
                style={{
                  flexDirection: 'column',
                  gap: 7,
                  minWidth: 70,
                }}
              >
                <span
                  className="ds-badge-host"
                  style={{
                    width: 66,
                    height: 66,
                    borderRadius: 999,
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
                  <img
                    src={story.image}
                    alt=""
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      borderRadius: 999,
                      border: '2.5px solid var(--ds-bg)',
                      boxSizing: 'border-box',
                    }}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      right: -1,
                      bottom: -1,
                      width: 21,
                      height: 21,
                      borderRadius: 999,
                      backgroundColor: completed ? 'var(--ds-emerald)' : 'var(--ds-surface)',
                      color: completed ? '#ffffff' : 'var(--ds-ink)',
                      border: '2px solid var(--ds-bg)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Glyph name={completed ? 'check' : story.icon} size={10} />
                  </span>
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
        </UI.Scroll>
      </section>

      {/* Full-Bleed Visual Instagram Story Feed */}
      <section aria-label="Visual guides feed" className="ds-guides-grid">
        {GUIDE_STORIES.map((story) => {
          const completed = story.isCompleted(apps, connections)
          const firstSlide = story.slides[0]!
          return (
            <button
              key={story.id}
              type="button"
              className="ds-btn"
              aria-label={`Play ${story.title} guide`}
              onClick={() => {
                One.Haptics.selection()
                openStory(story.id)
              }}
              style={{
                position: 'relative',
                width: '100%',
                aspectRatio: '4 / 5',
                borderRadius: 24,
                overflow: 'hidden',
                border: '1px solid var(--ds-border)',
                backgroundColor: '#101114',
                textAlign: 'left',
                padding: 0,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <img
                src={story.image}
                alt=""
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.08) 42%, rgba(0,0,0,0.86) 100%)',
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                {/* Top Story Bars + Slide Count */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {story.slides.map((s) => (
                      <span
                        key={s.id}
                        style={{
                          flex: 1,
                          height: 2.5,
                          borderRadius: 999,
                          backgroundColor: 'rgba(255,255,255,0.45)',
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
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 10px',
                        borderRadius: 999,
                        backgroundColor: 'rgba(12, 14, 18, 0.65)',
                        color: '#ffffff',
                        fontSize: 11.5,
                        fontWeight: 650,
                      }}
                    >
                      <Glyph name={story.icon} size={12} />
                      <span>{story.slides.length} slides</span>
                    </span>
                    {completed ? (
                      <span
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 999,
                          backgroundColor: 'var(--ds-emerald)',
                          color: '#ffffff',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Glyph name="check" size={13} />
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Bottom Title & Headline */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 650,
                      color: 'rgba(255,255,255,0.74)',
                    }}
                  >
                    {story.shortLabel}
                  </span>
                  <span
                    style={{
                      fontSize: 20,
                      fontWeight: 750,
                      letterSpacing: '-0.025em',
                      lineHeight: 1.18,
                      color: '#ffffff',
                    }}
                  >
                    {firstSlide.headline}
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
