import { Link } from 'one'
import { examples } from '../lib/examples'
import { Icon } from './Icon'

export function Examples() {
  return (
    <section className="examples" aria-label="Example projects">
      <h2>Explore examples</h2>
      <div className="gallery">
        {examples.map((item) => (
          <Link key={item.id} href={`/apps/${item.id}`} className="example" aria-label={item.name}>
            <img src={item.image} className="art" alt="" />
            <div className="example-label">
              <div className="grow">
                <span className="emphasis">{item.name}</span>
                <span className="caption">{item.category}</span>
              </div>
              <Icon name="right" size={16} />
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}
