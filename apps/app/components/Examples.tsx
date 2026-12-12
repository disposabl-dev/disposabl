import { useEffect, useRef, useState } from 'react'
import { Link, One, useIsFocused, useReducedMotion, useWindowSize, type PagerRef } from 'one'
import { Pager } from 'one/ui'
import { examples } from '../lib/examples'
import { feedback } from '../lib/feedback'
import { Icon } from './Icon'
import { Gallery, type Stage } from './TemplateGallery'
export { Headline } from './TemplateGallery'

function Carousel({ index, stopped, setIndex }: Stage) {
  const { width, height } = useWindowSize()
  const pager = useRef<PagerRef>(null)
  const reduced = useReducedMotion()
  const focused = useIsFocused()
  const [active, setActive] = useState(One.AppState.current() !== 'background')
  const [paused, setPaused] = useState(false)
  const manual = useRef(false)
  const playing = !reduced && !paused && !stopped && focused && active
  useEffect(() => One.AppState.subscribe((state) => setActive(state === 'active')), [])
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => {
      manual.current = false
      const next = (index + 1) % examples.length
      pager.current?.setPage(next)
      setIndex(next)
    }, 4800)
    return () => clearTimeout(timer)
  }, [index, playing, setIndex])
  const imageHeight = Math.round(
    Math.min(width * 0.54, height * (height <= 720 ? 0.27 : 0.32), 285),
  )
  function go(next: number) {
    setPaused(true)
    manual.current = true
    const page = (next + examples.length) % examples.length
    if (reduced) pager.current?.setPageWithoutAnimation(page)
    else pager.current?.setPage(page)
  }
  return (
    <section className="reel" aria-label="Templates">
      <div className="between">
        <h2>Explore templates</h2>
        <div className="cluster reel-actions">
          {!reduced && (
            <button
              aria-label={paused || stopped ? 'Play templates' : 'Pause templates'}
              disabled={stopped}
              className="quiet icon"
              onClick={() => {
                feedback('selection')
                setPaused(!paused)
              }}
            >
              <Icon name={paused || stopped ? 'play' : 'pause'} size={16} />
            </button>
          )}
          <button
            className="quiet icon"
            aria-label="Previous template"
            onClick={() => go(index - 1)}
          >
            <Icon name="left" />
          </button>
          <button className="quiet icon" aria-label="Next template" onClick={() => go(index + 1)}>
            <Icon name="right" />
          </button>
        </div>
      </div>
      <Pager
        ref={pager}
        initialPage={index}
        pageMargin={14}
        style={{ width: '100%', height: imageHeight }}
        onPageScrollStateChanged={({ nativeEvent }) => {
          if (nativeEvent.pageScrollState === 'dragging') {
            manual.current = true
            setPaused(true)
          }
        }}
        onPageSelected={({ nativeEvent }) => {
          if (manual.current && nativeEvent.position !== index) feedback('selection')
          setIndex(nativeEvent.position)
        }}
      >
        {examples.map((item) => (
          <div className="slide" key={item.id} aria-hidden={item.id !== examples[index]?.id}>
            <Link
              href={`/apps/${item.id}`}
              tabIndex={item.id === examples[index]?.id ? 0 : -1}
              className="slide-link"
              aria-label={item.name}
              onClick={() => feedback('impact')}
            >
              <img src={item.image} className="art" alt="" />
            </Link>
          </div>
        ))}
      </Pager>
      <div className="between slide-label">
        <Link
          href={`/apps/${examples[index]!.id}`}
          className="cluster"
          onClick={() => feedback('impact')}
        >
          <span className="emphasis">{examples[index]!.name}</span>
          <span className="caption">{examples[index]!.category}</span>
        </Link>
        <div className="cluster indicators" aria-hidden="true">
          {examples.map((item, i) => (
            <span key={item.id} className={i === index ? 'current' : ''} />
          ))}
        </div>
      </div>
    </section>
  )
}

export function Examples({ stage }: { stage?: Stage }) {
  const { width } = useWindowSize()
  const phone =
    width <= 600 && (One.platform === 'web' || One.platform === 'ios' || One.platform === 'android')
  if (stage && phone) return <Carousel {...stage} />
  return <Gallery stage={stage} />
}
