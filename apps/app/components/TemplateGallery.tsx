import { useEffect, useRef, useState } from 'react'
import { Link, useReducedMotion, useWindowSize } from 'one'
import { examples, type Example } from '../lib/examples'
import { feedback } from '../lib/feedback'
import { Icon } from './Icon'

export type Stage = { index: number; stopped: boolean; setIndex: (index: number) => void }

export function Headline({ index, stopped }: Pick<Stage, 'index' | 'stopped'>) {
  const reduced = useReducedMotion()
  const { width } = useWindowSize()
  const narrow = width <= 600
  const heading = examples[index]!.headline
  const label = heading.join(' ')
  const text = heading.join(narrow ? '\n' : ' ')
  const animate = !stopped && !reduced
  const [length, setLength] = useState(1)
  const finished = useRef(false)
  useEffect(() => {
    if (!animate || finished.current) {
      finished.current = true
      setLength(text.length)
      return
    }
    let count = 1
    const tick = setInterval(() => {
      setLength(++count)
      if (count >= text.length) {
        finished.current = true
        clearInterval(tick)
      }
    }, 48)
    return () => clearInterval(tick)
  }, [animate, text])
  const typing = animate && length < text.length
  return (
    <div className="intro">
      <h1 aria-label={label}>
        <span aria-hidden="true">
          {typing ? text.slice(0, length) : text}
          {typing && <span className="cursor">▏</span>}
        </span>
      </h1>
      <p>Describe an app, a game or an AI agent.</p>
    </div>
  )
}

function Template({ item }: { item: Example }) {
  return (
    <Link
      href={`/apps/${item.id}`}
      className="example"
      aria-label={item.name}
      onClick={() => feedback('impact')}
    >
      <img src={item.image} className="art" alt="" />
      <div className="example-label">
        <div className="grow">
          <span className="emphasis">{item.name}</span>
          <span className="caption">{item.category}</span>
        </div>
        <Icon name="right" size={16} />
      </div>
    </Link>
  )
}

export function Gallery({ stage }: { stage?: Stage }) {
  const [first, setFirst] = useState(stage?.index ?? 0)
  function move(step: number) {
    feedback('selection')
    setFirst((first + step + examples.length) % examples.length)
  }
  return (
    <section className="examples" aria-label="Example projects">
      {stage ? (
        <div className="between">
          <h2>Explore templates</h2>
          <div className="cluster">
            <button className="quiet icon" aria-label="Previous template" onClick={() => move(-1)}>
              <Icon name="left" />
            </button>
            <button className="quiet icon" aria-label="Next template" onClick={() => move(1)}>
              <Icon name="right" />
            </button>
          </div>
        </div>
      ) : (
        <h2>Explore examples</h2>
      )}
      <div className="gallery">
        {[0, 1, 2].map((i) => {
          const item = examples[(i + first) % examples.length]!
          return <Template item={item} key={item.id} />
        })}
      </div>
    </section>
  )
}
