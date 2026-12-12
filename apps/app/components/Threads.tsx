import { Link, usePathname } from 'one'
import { usePaginatedQuery } from 'convex/react'
import { useState, useEffect } from 'react'
import { listThreadsRef } from '../lib/chat'
import { Icon } from './Icon'

export function Threads({ compact = false }: { compact?: boolean }) {
  const path = usePathname()
  const [search, setSearch] = useState('')
  const { results, status, loadMore } = usePaginatedQuery(
    listThreadsRef,
    {},
    { initialNumItems: 50 },
  )
  useEffect(() => {
    if (results.length === 0 && status === 'CanLoadMore') loadMore(50)
  }, [status, results.length, loadMore])
  const rows = results.filter((t) =>
    (t.title || 'New chat').toLowerCase().includes(search.trim().toLowerCase()),
  )
  return (
    <div className={compact ? 'history' : 'scroll'}>
      <section className={compact ? 'stack' : 'page stack'}>
        <div className="between">
          {compact ? <h2>Recent chats</h2> : <h1>Chats</h1>}
          {!compact && (
            <Link href="/chats/new" className="primary">
              <Icon name="plus" />
              New chat
            </Link>
          )}
        </div>
        {!compact && (
          <p className="muted">
            These chats stay separate from your apps. Open an app to see its conversation.
          </p>
        )}
        {results.length > 0 && (
          <input
            className="field"
            aria-label="Search chats"
            placeholder="Search chats"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        )}
        {results.length > 0 || status === 'Exhausted' ? (
          rows.length === 0 ? (
            <p className="muted">
              {search ? 'No matching chats.' : 'Your conversations will appear here.'}
            </p>
          ) : (
            <nav className="stack tight" aria-label="Conversations">
              {rows.map((item) => (
                <Link
                  key={item._id}
                  href={`/threads/${item._id}`}
                  className={path === '/threads/' + item._id ? 'item selected' : 'item'}
                >
                  <span className="grow">{item.title || 'New chat'}</span>
                  {!compact && (
                    <span className="caption">
                      {new Date(item._creationTime).toLocaleDateString()}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
          )
        ) : (
          <p role="status">Loading chats…</p>
        )}
        {(status === 'CanLoadMore' || status === 'LoadingMore') && (
          <button
            className="secondary"
            disabled={status === 'LoadingMore'}
            onClick={() => loadMore(50)}
          >
            Load more
          </button>
        )}
      </section>
    </div>
  )
}
