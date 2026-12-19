import { One, useReducedMotion } from 'one'
import * as UI from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'
import { useStoryKeyboard } from './useStoryKeyboard'

const SLIDE_MS = 5000

export function StoryPlayer() {
  const { activeStoryId, openStory, markGuideWatched, launchPromptInChat } = useWorkspace()
  const reducedMotion = useReducedMotion()

  const storyIndex = GUIDE_STORIES.findIndex((s) => s.id === activeStoryId)
  const story = storyIndex >= 0 ? GUIDE_STORIES[storyIndex] : null

  const [slideIndex, setSlideIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(SLIDE_MS)
  const startedAtRef = useRef(0)

  useEffect(() => {
    setSlideIndex(0)
    setPaused(false)
    remainingRef.current = SLIDE_MS
    if (story) markGuideWatched(story.id)
  }, [markGuideWatched, story])

  const handleClose = useCallback(() => {
    openStory(null)
  }, [openStory])

  const handleNext = useCallback(() => {
    if (!story) return
    One.Haptics.selection()
    remainingRef.current = SLIDE_MS
    if (slideIndex + 1 < story.slides.length) {
      setSlideIndex((i) => i + 1)
    } else if (storyIndex + 1 < GUIDE_STORIES.length) {
      openStory(GUIDE_STORIES[storyIndex + 1]!.id)
    } else {
      openStory(null)
    }
  }, [openStory, slideIndex, story, storyIndex])

  const handlePrev = useCallback(() => {
    if (!story) return
    One.Haptics.selection()
    remainingRef.current = SLIDE_MS
    if (slideIndex > 0) {
      setSlideIndex((i) => i - 1)
    } else if (storyIndex > 0) {
      openStory(GUIDE_STORIES[storyIndex - 1]!.id)
    }
  }, [openStory, slideIndex, story, storyIndex])

  const handleTogglePause = useCallback(() => {
    One.Haptics.selection()
    setPaused((p) => !p)
  }, [])

  useStoryKeyboard({
    active: Boolean(story),
    onPrev: handlePrev,
    onNext: handleNext,
    onTogglePause: handleTogglePause,
    onClose: handleClose,
  })

  useEffect(() => {
    remainingRef.current = SLIDE_MS
  }, [slideIndex, story?.id])

  // Single timer for auto-advance + GPU-composited CSS progress bar (0 React re-renders per slide)
  useEffect(() => {
    if (!story || reducedMotion) return
    if (paused) {
      if (startedAtRef.current) {
        remainingRef.current = Math.max(
          80,
          remainingRef.current - (Date.now() - startedAtRef.current),
        )
        startedAtRef.current = 0
      }
      return
    }
    const ms = Math.max(80, remainingRef.current)
    startedAtRef.current = Date.now()
    const timer = setTimeout(handleNext, ms)
    return () => {
      clearTimeout(timer)
      if (startedAtRef.current) {
        remainingRef.current = Math.max(
          80,
          remainingRef.current - (Date.now() - startedAtRef.current),
        )
        startedAtRef.current = 0
      }
    }
  }, [handleNext, paused, reducedMotion, slideIndex, story])

  const slide = story ? story.slides[Math.min(slideIndex, story.slides.length - 1)] : null

  if (!story || !slide) return null

  return (
    <UI.Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) handleClose()
      }}
    >
      <UI.Dialog.Backdrop
        style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.92)',
          zIndex: 80,
        }}
      />
      <UI.Dialog.Viewport
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 12,
          zIndex: 81,
        }}
      >
        {story && slide ? (
          <UI.Dialog.Popup
            aria-label={`${story.title} guide`}
            style={{
              position: 'relative',
              width: 'min(430px, 100%)',
              height: 'min(740px, 90vh)',
              borderRadius: 28,
              overflow: 'hidden',
              backgroundImage: slide.gradient,
              border: '1px solid rgba(255,255,255,0.14)',
              boxShadow: '0 24px 70px rgba(0,0,0,0.85)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                color: slide.accent,
              }}
            >
              <span style={{ position: 'absolute', opacity: 0.06 }}>
                <Glyph name={story.icon} size={220} />
              </span>
              <span
                style={{
                  width: 108,
                  height: 108,
                  borderRadius: 32,
                  backgroundColor: 'rgba(255,255,255,0.08)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  boxShadow: `0 18px 48px ${slide.accent}2e`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 44,
                }}
              >
                <Glyph name={story.icon} size={50} />
              </span>
            </div>

            {/* Top Segmented Progress Bars + Header Controls */}
            <div
              style={{
                position: 'relative',
                zIndex: 4,
                padding: '14px 16px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', gap: 5 }}>
                {story.slides.map((s, i) => {
                  const isActive = i === slideIndex && !reducedMotion
                  return (
                    <div
                      key={s.id}
                      style={{
                        flex: 1,
                        height: 3,
                        borderRadius: 999,
                        backgroundColor: 'rgba(255,255,255,0.28)',
                        overflow: 'hidden',
                      }}
                    >
                      {isActive ? (
                        <div
                          key={`${story.id}-${s.id}`}
                          style={{
                            width: '100%',
                            height: '100%',
                            backgroundColor: '#ffffff',
                            transformOrigin: 'left center',
                            animationName: 'ds-story-progress',
                            animationDuration: `${SLIDE_MS}ms`,
                            animationTimingFunction: 'linear',
                            animationFillMode: 'forwards',
                            animationPlayState: paused ? 'paused' : 'running',
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width:
                              i < slideIndex || (i === slideIndex && reducedMotion) ? '100%' : '0%',
                            height: '100%',
                            backgroundColor: '#ffffff',
                          }}
                        />
                      )}
                    </div>
                  )
                })}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 999,
                      backgroundColor: 'rgba(255,255,255,0.18)',
                      color: '#ffffff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Glyph name={story.icon} size={16} />
                  </span>
                  <UI.Dialog.Title
                    style={{
                      margin: 0,
                      fontSize: 15,
                      fontWeight: 700,
                      color: '#ffffff',
                      lineHeight: 1.2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {story.title}
                  </UI.Dialog.Title>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="ds-btn"
                    aria-label={paused ? 'Resume story' : 'Pause story'}
                    onClick={handleTogglePause}
                    style={{
                      minWidth: 44,
                      minHeight: 44,
                      borderRadius: 999,
                      backgroundColor: 'rgba(0,0,0,0.4)',
                      color: '#ffffff',
                    }}
                  >
                    <Glyph name={paused ? 'play' : 'pause'} size={16} />
                  </button>
                  <UI.Dialog.Close
                    className="ds-btn"
                    aria-label="Close guide"
                    style={{
                      minWidth: 44,
                      minHeight: 44,
                      borderRadius: 999,
                      backgroundColor: 'rgba(0,0,0,0.4)',
                      color: '#ffffff',
                    }}
                  >
                    <Glyph name="close" size={18} />
                  </UI.Dialog.Close>
                </div>
              </div>
            </div>

            {/* Tap Navigation Zones (Left 30% Prev / Right 70% Next) */}
            <div
              style={{
                position: 'relative',
                zIndex: 2,
                flex: 1,
                minHeight: 160,
                display: 'flex',
                flexDirection: 'row',
              }}
            >
              <button
                type="button"
                aria-label="Previous slide"
                onClick={handlePrev}
                style={{
                  flex: 3,
                  alignSelf: 'stretch',
                  border: 0,
                  backgroundColor: 'transparent',
                  padding: 0,
                }}
              />
              <button
                type="button"
                aria-label="Next slide"
                onClick={handleNext}
                style={{
                  flex: 7,
                  alignSelf: 'stretch',
                  border: 0,
                  backgroundColor: 'transparent',
                  padding: 0,
                }}
              />
            </div>

            {/* Bottom Minimal Copy + Action CTA */}
            <div
              style={{
                position: 'relative',
                zIndex: 4,
                padding: '16px 20px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: slide.accent,
                }}
              >
                {slide.eyebrow}
              </span>
              <h3
                style={{
                  margin: 0,
                  fontSize: 24,
                  fontWeight: 750,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.15,
                  color: '#ffffff',
                }}
              >
                {slide.headline}
              </h3>
              <p
                style={{
                  margin: 0,
                  fontSize: 14.5,
                  lineHeight: 1.4,
                  color: 'rgba(255,255,255,0.82)',
                }}
              >
                {slide.caption}
              </p>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 6 }}>
                {slide.tryPrompt ? (
                  <button
                    type="button"
                    className="ds-btn"
                    onClick={() => {
                      const prompt = slide.tryPrompt!
                      handleClose()
                      launchPromptInChat(prompt, { autoSend: false })
                    }}
                    style={{
                      flex: 1,
                      minHeight: 46,
                      borderRadius: 999,
                      backgroundColor: '#ffffff',
                      color: '#101a32',
                      fontSize: 14,
                      fontWeight: 700,
                      gap: 8,
                    }}
                  >
                    <Glyph name="chat" size={16} />
                    <span>Try in Chat</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ds-btn"
                    onClick={handleNext}
                    style={{
                      flex: 1,
                      minHeight: 46,
                      borderRadius: 999,
                      backgroundColor: 'rgba(255,255,255,0.18)',
                      border: '1px solid rgba(255,255,255,0.26)',
                      color: '#ffffff',
                      fontSize: 14,
                      fontWeight: 650,
                      gap: 6,
                    }}
                  >
                    <span>{slideIndex + 1 < story.slides.length ? 'Next' : 'Done'}</span>
                    <Glyph name="chevron-right" size={16} />
                  </button>
                )}
              </div>
            </div>
          </UI.Dialog.Popup>
        ) : null}
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
