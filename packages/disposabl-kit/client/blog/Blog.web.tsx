import '../docs/Docs.web.css'
import './Blog.web.css'
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react'
import { project } from '../../features'
import { ContentTopbar, SearchIcon } from '../content/Topbar.web'
import type { BlogIndexDocument, BlogPostData } from './types'

export function BlogIndexPage({ document: doc }: { document: BlogIndexDocument }) {
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState('')
  const deferredQuery = useDeferredValue(query)

  const filteredPosts = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return doc.posts.filter((post) => {
      if (selectedTag && !post.tags.includes(selectedTag)) return false
      if (!q) return true
      return (
        post.title.toLowerCase().includes(q) ||
        post.description.toLowerCase().includes(q) ||
        (post.author ?? '').toLowerCase().includes(q) ||
        post.tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [doc.posts, deferredQuery, selectedTag])

  const featured =
    !query && !selectedTag ? filteredPosts.find((p) => p.featured) ?? filteredPosts[0] ?? null : null
  const remaining = featured ? filteredPosts.filter((p) => p.slug !== featured.slug) : filteredPosts
  const appName = doc.appName || project.name

  return (
    <div className="kit-content-page" data-testid="blog-index-view">
      <ContentTopbar
        appName={appName}
        badge="Blog"
        narrow
        actions={
          <>
            {doc.hasDocs ? (
              <a href="/docs" className="kc-nav-link kc-hide-mobile">
                Docs
              </a>
            ) : null}
            {doc.hasOpenApi ? (
              <a href="/openapi" className="kc-nav-link kc-hide-mobile">
                API
              </a>
            ) : null}
            <a href="/blog/rss.xml" className="kc-btn">
              RSS
            </a>
            <a href="/blog.md" className="kc-btn kc-hide-mobile">
              Markdown
            </a>
          </>
        }
      />

      <main className="blog-shell">
        <section className="blog-hero">
          <h1 data-testid="blog-heading">Blog</h1>
          <p className="blog-hero-sub">Stories, releases, and engineering notes from {appName}.</p>
        </section>

        <section className="blog-controls" aria-label="Filter articles">
          <div className="blog-tags" role="group" aria-label="Filter by tag">
            <button
              type="button"
              className={`blog-tag-pill${selectedTag === '' ? ' blog-tag-pill-active' : ''}`}
              onClick={() => setSelectedTag('')}
            >
              All ({doc.posts.length})
            </button>
            {doc.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`blog-tag-pill${selectedTag === tag ? ' blog-tag-pill-active' : ''}`}
                onClick={() => setSelectedTag(selectedTag === tag ? '' : tag)}
              >
                {tag}
              </button>
            ))}
          </div>

          <div className="blog-search-box">
            <SearchIcon />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search articles…"
              aria-label="Search blog articles"
              className="blog-search-input"
            />
          </div>
        </section>

        {featured ? (
          <a href={featured.href} className={`blog-featured${featured.cover ? ' blog-featured-with-cover' : ''}`}>
            <div>
              <div className="blog-meta-row">
                <time dateTime={featured.date}>{featured.dateLabel}</time>
                <span aria-hidden="true">·</span>
                <span>{featured.readingTime}</span>
                {featured.author ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{featured.author}</span>
                  </>
                ) : null}
              </div>
              <h2 className="blog-featured-title">{featured.title}</h2>
              <p className="blog-card-desc">{featured.description}</p>
              {featured.tags.length > 0 ? (
                <div className="blog-card-tags">
                  {featured.tags.map((tag) => (
                    <span key={tag} className="blog-chip">
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            {featured.cover ? <img src={featured.cover} alt="" className="blog-featured-cover" /> : null}
          </a>
        ) : null}

        {remaining.length > 0 ? (
          <div className="blog-grid">
            {remaining.map((post) => (
              <a key={post.slug} href={post.href} className="blog-card">
                {post.cover ? <img src={post.cover} alt="" className="blog-card-cover" /> : null}
                <div className="blog-meta-row">
                  <time dateTime={post.date}>{post.dateLabel}</time>
                  <span aria-hidden="true">·</span>
                  <span>{post.readingTime}</span>
                </div>
                <h2 className="blog-card-title">{post.title}</h2>
                <p className="blog-card-desc">{post.description}</p>
                {post.tags.length > 0 ? (
                  <div className="blog-card-tags">
                    {post.tags.map((tag) => (
                      <span key={tag} className="blog-chip">
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}
              </a>
            ))}
          </div>
        ) : !featured ? (
          <div className="blog-empty">
            <p>No matching articles found.</p>
          </div>
        ) : null}
      </main>
    </div>
  )
}

export function BlogPostPage({
  appName,
  post,
  hasDocs = false,
  hasOpenApi = false,
}: {
  appName: string
  post: BlogPostData<ReactNode>
  hasDocs?: boolean
  hasOpenApi?: boolean
}) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1700)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(post.markdown)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable.
    }
  }

  return (
    <div className="kit-content-page" data-testid="blog-post-view">
      <ContentTopbar
        appName={appName || project.name}
        badge="Blog"
        narrow
        actions={
          <>
            {hasDocs ? (
              <a href="/docs" className="kc-nav-link kc-hide-mobile">
                Docs
              </a>
            ) : null}
            {hasOpenApi ? (
              <a href="/openapi" className="kc-nav-link kc-hide-mobile">
                API
              </a>
            ) : null}
            <a href={post.mdHref} className="kc-btn kc-hide-mobile">
              View .md
            </a>
            <button type="button" className="kc-btn" onClick={() => void copyMarkdown()}>
              {copied ? 'Copied' : 'Copy for LLM'}
            </button>
          </>
        }
      />

      <main className="blog-article-shell">
        <a href="/blog" className="blog-back">
          ← All articles
        </a>

        <header className="blog-article-header">
          <div className="blog-meta-row">
            <time dateTime={post.date}>{post.dateLabel}</time>
            <span aria-hidden="true">·</span>
            <span>{post.readingTime}</span>
            {post.tags.map((tag) => (
              <span key={tag} className="blog-chip">
                {tag}
              </span>
            ))}
          </div>
          <h1 className="blog-article-title" data-testid="blog-post-heading">
            {post.title}
          </h1>
          {post.description ? <p className="blog-article-desc">{post.description}</p> : null}
          <div className="blog-article-byline">
            {post.author ? (
              <div className="blog-author">
                {post.author}
                {post.authorRole ? <span className="blog-author-role"> · {post.authorRole}</span> : null}
              </div>
            ) : (
              <span />
            )}
            <a href="/llms.txt" className="kc-btn">
              llms.txt
            </a>
          </div>
        </header>

        {post.cover ? <img src={post.cover} alt="" className="blog-article-cover" /> : null}

        <article className="docs-prose">{post.content}</article>

        {post.prev || post.next ? (
          <nav className="docs-pager" aria-label="More articles">
            {post.prev ? (
              <a href={post.prev.href} className="docs-pager-card">
                <span className="docs-pager-label">Older</span>
                <span className="docs-pager-title">← {post.prev.title}</span>
              </a>
            ) : null}
            {post.next ? (
              <a href={post.next.href} className="docs-pager-card docs-pager-next">
                <span className="docs-pager-label">Newer</span>
                <span className="docs-pager-title">{post.next.title} →</span>
              </a>
            ) : null}
          </nav>
        ) : null}
      </main>
    </div>
  )
}
