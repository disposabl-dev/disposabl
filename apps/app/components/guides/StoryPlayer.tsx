import { platform, useReducedMotion, useWindowSize } from 'one'
import { Dialog, SafeArea, Sheet } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { GUIDE_STORIES } from './catalog'
import { useStoryKeyboard } from './useStoryKeyboard'

const SLIDE_MS = 5000

export function StoryPlayer() {
  const { activeStoryId, openStory, markGuideWatched, launchPromptInChat } = useWorkspace()
  const reducedMotion = useReducedMotion()
  const { height: winHeight } = useWindowSize()
  const isMobileNative = platform === 'ios' || platform === 'android'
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

  const handleClose = useCallback(() => openStory(null), [openStory])
  const handleNext = useCallback(() => {
    if (!story) return
    hapticSelection()
    remainingRef.current = SLIDE_MS
    if (slideIndex + 1 < story.slides.length) setSlideIndex((i) => i + 1)
    else if (storyIndex + 1 < GUIDE_STORIES.length) openStory(GUIDE_STORIES[storyIndex + 1]!.id)
    else openStory(null)
  }, [openStory, slideIndex, story, storyIndex])

  const handlePrev = useCallback(() => {
    if (!story) return
    hapticSelection()
    remainingRef.current = SLIDE_MS
    if (slideIndex > 0) setSlideIndex((i) => i - 1)
    else if (storyIndex > 0) openStory(GUIDE_STORIES[storyIndex - 1]!.id)
  }, [openStory, slideIndex, story, storyIndex])

  const handleTogglePause = useCallback(() => {
    hapticSelection()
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
    startedAtRef.current = Date.now()
    const timer = setTimeout(handleNext, Math.max(80, remainingRef.current))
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

  const storyContent = (
    <>
      <div aria-hidden="true" className="ds-story-art" style={{ color: slide.accent, zIndex: 0 }}>
        <span style={{ position: 'absolute', opacity: 0.06 }}>
          <Glyph name={story.icon} size={220} />
        </span>
        <span className="ds-story-badge" style={{ boxShadow: `0 18px 48px ${slide.accent}2e` }}>
          <Glyph name={story.icon} size={50} />
        </span>
      </div>

      <div className="ds-story-top" style={{ zIndex: 4 }}>
        <div style={{ display: 'flex', gap: 5 }}>
          {story.slides.map((s, i) => (
            <div key={s.id} className="ds-story-bar">
              {i === slideIndex && !reducedMotion ? (
                <div
                  key={`${story.id}-${s.id}`}
                  className="ds-story-bar-fill"
                  style={{
                    animationName: 'ds-story-progress',
                    animationDuration: `${SLIDE_MS}ms`,
                    animationTimingFunction: 'linear',
                    animationFillMode: 'forwards',
                    animationPlayState: paused ? 'paused' : 'running',
                  }}
                />
              ) : (
                <div
                  className="ds-story-bar-fill"
                  style={{
                    width: i < slideIndex || (i === slideIndex && reducedMotion) ? '100%' : '0%',
                  }}
                />
              )}
            </div>
          ))}
        </div>

        <div className="ds-row-between">
          <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
            <span className="ds-story-avatar">
              <Glyph name={story.icon} size={16} />
            </span>
            {isMobileNative ? (
              <Sheet.Title className="ds-story-title ds-truncate">{story.title}</Sheet.Title>
            ) : (
              <Dialog.Title className="ds-story-title ds-truncate">{story.title}</Dialog.Title>
            )}
          </div>
          <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="ds-btn ds-story-ctrl"
              aria-label={paused ? 'Resume story' : 'Pause story'}
              onClick={() => handleTogglePause()}
            >
              <Glyph name={paused ? 'play' : 'pause'} size={16} />
            </button>
            {isMobileNative ? (
              <Sheet.Close className="ds-btn ds-story-ctrl" aria-label="Close guide">
                <Glyph name="close" size={18} />
              </Sheet.Close>
            ) : (
              <button
                type="button"
                className="ds-btn ds-story-ctrl"
                aria-label="Close guide"
                onClick={() => handleClose()}
              >
                <Glyph name="close" size={18} />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="ds-story-tap" style={{ zIndex: 2 }}>
        <button
          type="button"
          aria-label="Previous slide"
          onClick={handlePrev}
          style={{ flex: 3 }}
        />
        <button type="button" aria-label="Next slide" onClick={handleNext} style={{ flex: 7 }} />
      </div>

      <div className="ds-story-foot" style={{ zIndex: 4, paddingBottom: 24 }}>
        <span className="ds-story-eyebrow" style={{ color: slide.accent }}>
          {slide.eyebrow}
        </span>
        <h3 className="ds-story-h3">{slide.headline}</h3>
        <p className="ds-story-cap">{slide.caption}</p>
        <div className="ds-row" style={{ gap: 10, paddingTop: 6 }}>
          {slide.tryPrompt ? (
            <button
              type="button"
              className="ds-btn ds-story-cta"
              onClick={() => {
                const p = slide.tryPrompt!
                handleClose()
                launchPromptInChat(p, { autoSend: false })
              }}
            >
              <Glyph name="chat" size={16} />
              <span>Try in Chat</span>
            </button>
          ) : (
            <button type="button" className="ds-btn ds-story-next" onClick={handleNext}>
              <span>{slideIndex + 1 < story.slides.length ? 'Next' : 'Done'}</span>
              <Glyph name="chevron-right" size={16} />
            </button>
          )}
        </div>
      </div>
    </>
  )

  if (isMobileNative) {
    return (
      <Sheet.Root
        open
        onOpenChange={(open) => {
          if (!open) handleClose()
        }}
        snapPoints={[0.92]}
      >
        <Sheet.Viewport>
          <Sheet.Backdrop className="ds-sheet-backdrop" />
          <Sheet.Popup
            aria-label={`${story.title} guide`}
            className="ds-sheet-popup"
            style={{
              backgroundImage: slide.gradient,
              minHeight: winHeight > 0 ? Math.round(winHeight * 0.92) : undefined,
            }}
          >
            <SafeArea.View
              edges={['left', 'right', 'bottom']}
              style={{
                position: 'relative',
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {storyContent}
            </SafeArea.View>
          </Sheet.Popup>
        </Sheet.Viewport>
      </Sheet.Root>
    )
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) handleClose()
      }}
    >
      <Dialog.Viewport className="ds-story-viewport">
        <Dialog.Backdrop className="ds-story-backdrop" />
        <Dialog.Popup
          aria-label={`${story.title} guide`}
          className="ds-story-popup"
          style={{ backgroundImage: slide.gradient }}
        >
          {storyContent}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
