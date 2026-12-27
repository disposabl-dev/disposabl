import { platform, useReducedMotion } from 'one'
import { Dialog as D, SafeArea } from 'one/ui'
import { Values, useValue } from 'one/values'
import { useEffect, useRef, useState } from 'react'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { ModalClose } from '../ui/modal-close'
import { GUIDE_STORIES } from './catalog'
import { GuideArtwork } from './GuideArtwork'
import { useStoryKeyboard, type StoryKeyAction } from './useStoryKeyboard'

const SLIDE_MS = 5200
const EDGES = ['top', 'left', 'right', 'bottom'] as const
const ACT =
  'inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-[10px] text-sm font-medium select-none active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none'
const S = {
  ctrl: 'inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-secondary text-foreground select-none active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
  cta: `${ACT} border-0 bg-brand text-brand-foreground transition-opacity duration-150 hover:opacity-90`,
  next: `${ACT} border border-input bg-secondary text-foreground transition-colors duration-150 hover:bg-accent`,
  popup:
    'relative z-[2] flex h-[min(640px,84dvh)] w-[min(440px,100%)] flex-col overflow-hidden rounded-[28px] border border-input bg-background text-foreground shadow-xl',
  cover: 'flex h-full w-full flex-1 flex-col overflow-hidden bg-background text-foreground',
  vp: 'fixed inset-0 z-[81] flex items-center justify-center p-4',
  bg: 'fixed inset-0 z-0 bg-[light-dark(rgba(16,26,50,0.42),rgba(0,0,0,0.84))]',
  stage:
    'relative z-[1] mx-5 my-2 flex flex-1 items-center justify-center overflow-hidden rounded-[22px] border border-border bg-secondary',
  title: 'm-0 min-w-0 truncate text-[15px] leading-[1.2] font-bold text-foreground',
  h3: 'm-0 text-2xl leading-[1.15] font-semibold tracking-[-0.02em] text-foreground',
  bar: 'h-[3px] flex-1 overflow-hidden rounded-full bg-input',
  tap: 'cursor-pointer self-stretch border-0 bg-transparent p-0',
}

export function StoryPlayer() {
  const { activeStoryId, openStory, markGuideWatched, launchPromptInChat } = useWorkspace()
  const mobile = platform === 'ios' || platform === 'android'
  const reducedMotion = useReducedMotion()
  const auto = mobile && !reducedMotion
  const storyIdx = GUIDE_STORIES.findIndex((s) => s.id === activeStoryId)
  const story = storyIdx >= 0 ? GUIDE_STORIES[storyIdx] : null

  const [slideIdx, setSlideIdx] = useState(0)
  const [paused, setPaused] = useState(false)
  const remRef = useRef(SLIDE_MS)
  const startRef = useRef(0)
  const progress = useValue(0)

  const close = () => openStory(null)
  const step = (d: 1 | -1) => {
    if (!story) return
    hapticSelection()
    const next = slideIdx + d
    if (next >= 0 && next < story.slides.length) {
      startRef.current = 0
      remRef.current = SLIDE_MS
      progress.set(0)
      setSlideIdx(next)
    } else if (GUIDE_STORIES[storyIdx + d]) {
      startRef.current = 0
      remRef.current = SLIDE_MS
      progress.set(0)
      openStory(GUIDE_STORIES[storyIdx + d]!.id)
    } else if (d > 0) {
      openStory(null)
    }
  }
  const onAction = (a: StoryKeyAction) => {
    if (a === 'close') close()
    else if (a === 'pause') {
      hapticSelection()
      setPaused((p) => !p)
    } else step(a === 'next' ? 1 : -1)
  }
  const stepRef = useRef(step)
  stepRef.current = step

  useStoryKeyboard(Boolean(story), onAction)
  useEffect(() => {
    startRef.current = 0
    remRef.current = SLIDE_MS
    progress.set(0)
    setSlideIdx(0)
    setPaused(false)
    if (story) markGuideWatched(story.id)
  }, [markGuideWatched, progress, story])
  useEffect(() => {
    if (!story || !auto) return
    const stop = () => {
      progress.stopAnimation()
      if (startRef.current) {
        remRef.current = Math.max(80, remRef.current - (Date.now() - startRef.current))
        startRef.current = 0
      }
    }
    if (paused) return stop()
    const ms = Math.max(80, remRef.current)
    startRef.current = Date.now()
    void progress.setSource(Values.timing(1, { duration: ms, easing: [0, 0, 1, 1] }))
    const t = setTimeout(() => stepRef.current(1), ms)
    return () => {
      clearTimeout(t)
      stop()
    }
  }, [auto, paused, progress, slideIdx, story])

  const slide = story?.slides[Math.min(slideIdx, story.slides.length - 1)]
  if (!story || !slide) return null
  const hasMore = slideIdx + 1 < story.slides.length || storyIdx + 1 < GUIDE_STORIES.length
  const nextLabel = slideIdx + 1 < story.slides.length ? 'Next' : hasMore ? 'Next guide' : 'Done'
  const tryChat = () => {
    close()
    launchPromptInChat(slide.tryPrompt!, { autoSend: false })
  }
  const bar = (id: string, i: number) =>
    i === slideIdx && auto ? (
      <div
        key={`${story.id}-${id}`}
        className="h-full w-full origin-left bg-brand"
        motion={{ scaleX: progress }}
      />
    ) : (
      <div
        className={`h-full bg-brand ${i < slideIdx || (i === slideIdx && !auto) ? 'w-full' : 'w-0'}`}
      />
    )

  const body = (
    <div className="relative flex min-h-0 flex-1 flex-col justify-between">
      <div className="relative z-[4] flex flex-col gap-3 px-[18px] pt-3.5 pb-2.5">
        <div className="flex gap-[5px]">
          {story.slides.map((s, i) => (
            <div key={s.id} className={S.bar}>
              {bar(s.id, i)}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Glyph name={story.icon} size={18} color="var(--muted-foreground)" />
            <D.Title className={S.title}>{story.title}</D.Title>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {auto ? (
              <button
                type="button"
                className={S.ctrl}
                aria-label={paused ? 'Resume guide' : 'Pause guide'}
                onClick={() => onAction('pause')}
              >
                <Glyph name={paused ? 'play' : 'pause'} size={16} />
              </button>
            ) : null}
            <ModalClose onClose={close} label="Close guide" />
          </div>
        </div>
      </div>
      <div className={S.stage}>
        <div className="pointer-events-none w-full">
          <GuideArtwork kind={slide.art} size="hero" />
        </div>
        <div className="absolute inset-0 z-[2] flex flex-row">
          <button
            type="button"
            aria-label="Previous slide"
            onClick={() => step(-1)}
            className={`${S.tap} flex-[3]`}
          />
          <button
            type="button"
            aria-label="Next slide"
            onClick={() => step(1)}
            className={`${S.tap} flex-[7]`}
          />
        </div>
      </div>
      <div className="relative z-[4] flex flex-col gap-2 px-5 pt-3.5 pb-[22px]">
        <span className="text-xs font-medium text-brand">{slide.category}</span>
        <h3 className={S.h3}>{slide.headline}</h3>
        <p className="m-0 text-sm leading-normal text-muted-foreground">{slide.caption}</p>
        <div className="flex items-center gap-2.5 pt-1.5">
          {slide.tryPrompt ? (
            <button type="button" className={S.cta} onClick={tryChat}>
              <Glyph name="chat" size={16} />
              <span>Try in Chat</span>
            </button>
          ) : (
            <button type="button" className={S.next} onClick={() => step(1)}>
              <span>{nextLabel}</span>
              {hasMore ? <Glyph name="chevron-right" size={16} /> : null}
            </button>
          )}
        </div>
      </div>
    </div>
  )

  return (
    <D.Root open presentation={mobile ? 'cover' : 'card'} onOpenChange={(o) => !o && close()}>
      <D.Viewport className={mobile ? undefined : S.vp}>
        <D.Backdrop className={S.bg} />
        <D.Popup aria-label={`${story.title} guide`} className={mobile ? S.cover : S.popup}>
          {mobile ? (
            <SafeArea.View edges={EDGES} className="flex flex-1 flex-col">
              {body}
            </SafeArea.View>
          ) : (
            body
          )}
        </D.Popup>
      </D.Viewport>
    </D.Root>
  )
}
