import './Docs.web.css'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import type { DocPageData, DocSearchEntry, DocsSiteMetadata } from './types'

export interface DocsPageProps {
  site: DocsSiteMetadata
  page: DocPageData<ReactNode>
  initialSearchIndex?: DocSearchEntry[]
}

export function DocsPage({ site, page, initialSearchIndex = [] }: DocsPageProps) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [llmMenuOpen, setLlmMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchIndex, setSearchIndex] = useState<DocSearchEntry[]>(initialSearchIndex)
  const [activeHit, setActiveHit] = useState(0)
  const [copied, setCopied] = useState(false)
  const [origin, setOrigin] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const llmMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
      setOrigin(window.location.origin)
    }
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1700)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      } else if (event.key === 'Escape') {
        setSearchOpen(false)
        setLlmMenuOpen(false)
        setDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!llmMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (llmMenuRef.current && !llmMenuRef.current.contains(event.target as Node)) {
        setLlmMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [llmMenuOpen])

  useEffect(() => {
    if (!searchOpen) return
    searchInputRef.current?.focus()
    if (searchIndex.length > 0) return
    fetch('/docs/search-index.json')
      .then((res) => (res.ok ? res.json() : []))
      .then((entries) => {
        if (Array.isArray(entries)) setSearchIndex(entries as DocSearchEntry[])
      })
      .catch(() => {
        // Ignore offline/unavailable search index.
      })
  }, [searchOpen, searchIndex.length])

  const hits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return searchIndex.slice(0, 8)
    return searchIndex
      .filter((entry) => {
        return (
          entry.title.toLowerCase().includes(q) ||
          entry.section.toLowerCase().includes(q) ||
          entry.description.toLowerCase().includes(q) ||
          entry.excerpt.toLowerCase().includes(q) ||
          entry.headings.some((h) => h.toLowerCase().includes(q))
        )
      })
      .slice(0, 12)
  }, [searchIndex, searchQuery])

  useEffect(() => {
    setActiveHit(0)
  }, [searchQuery])

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(page.markdown)
      setCopied(true)
      setLlmMenuOpen(false)
    } catch {
      // Clipboard may be blocked.
    }
  }

  const appName = site.appName || project.name
  const absoluteMdUrl = origin ? `${origin}${page.mdHref}` : page.mdHref
  const aiPrompt = encodeURIComponent(
    `Read ${absoluteMdUrl} and help me answer questions about ${page.title} in ${appName}.`,
  )

  return (
    <div className="docs-page" data-testid="docs-view">
      <header className="docs-topbar">
        <div className="docs-topbar-inner">
          <div className="docs-topbar-left">
            <button
              type="button"
              className="docs-menu-btn"
              aria-label="Toggle documentation navigation"
              onClick={() => setDrawerOpen((v) => !v)}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <a href="/" className="docs-brand">
              <AppLogo size={24} />
              <span>{appName}</span>
            </a>
            <span className="docs-pill-badge docs-hide-mobile">Docs</span>
          </div>

          <button
            type="button"
            className="docs-search-trigger"
            onClick={() => setSearchOpen(true)}
            aria-label="Search documentation"
            data-testid="docs-search-trigger"
          >
            <span className="docs-search-trigger-left">
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx={11} cy={11} r={7} />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <span className="docs-hide-mobile">Search docs…</span>
            </span>
            <span className="docs-kbd docs-hide-mobile">⌘K</span>
          </button>

          <div className="docs-topbar-right">
            {site.hasOpenApi ? (
              <a href="/openapi" className="docs-top-link oa-hide-mobile docs-hide-mobile">
                API Reference
              </a>
            ) : null}

            <div className="docs-llm-wrap" ref={llmMenuRef}>
              <button
                type="button"
                className="docs-btn"
                aria-expanded={llmMenuOpen}
                aria-haspopup="menu"
                onClick={() => setLlmMenuOpen((v) => !v)}
                data-testid="docs-llm-menu-btn"
              >
                <span>{copied ? 'Copied' : 'Copy for LLM'}</span>
                <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>

              {llmMenuOpen ? (
                <div className="docs-llm-menu" role="menu">
                  <button type="button" className="docs-llm-item" role="menuitem" onClick={() => void copyMarkdown()}>
                    <span className="docs-llm-item-title">Copy page as Markdown</span>
                    <span className="docs-llm-item-sub">Clean Markdown ready for any LLM</span>
                  </button>
                  <a href={page.mdHref} className="docs-llm-item" role="menuitem">
                    <span className="docs-llm-item-title">View as Markdown</span>
                    <span className="docs-llm-item-sub">{page.mdHref}</span>
                  </a>
                  <a href="/llms.txt" className="docs-llm-item" role="menuitem">
                    <span className="docs-llm-item-title">Open llms.txt</span>
                    <span className="docs-llm-item-sub">Structured index for AI agents</span>
                  </a>
                  <a href="/llms-full.txt" className="docs-llm-item" role="menuitem">
                    <span className="docs-llm-item-title">Open llms-full.txt</span>
                    <span className="docs-llm-item-sub">Full docs in one Markdown file</span>
                  </a>
                  <div className="docs-llm-sep" />
                  <a
                    href={`https://chatgpt.com/?q=${aiPrompt}`}
                    target="_blank"
                    rel="noreferrer"
                    className="docs-llm-item"
                    role="menuitem"
                  >
                    <span className="docs-llm-item-title">Open in ChatGPT</span>
                    <span className="docs-llm-item-sub">Ask questions about this page</span>
                  </a>
                  <a
                    href={`https://claude.ai/new?q=${aiPrompt}`}
                    target="_blank"
                    rel="noreferrer"
                    className="docs-llm-item"
                    role="menuitem"
                  >
                    <span className="docs-llm-item-title">Open in Claude</span>
                    <span className="docs-llm-item-sub">Ask questions about this page</span>
                  </a>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      <div className="docs-layout">
        {drawerOpen ? (
          <div className="docs-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
        ) : null}

        <aside
          className={`docs-sidebar${drawerOpen ? ' docs-sidebar-open' : ''}`}
          aria-label="Documentation sidebar"
        >
          <nav aria-label="Documentation sections">
            {site.sections.map((section) => (
              <div key={section.id} className="docs-nav-section">
                <h2 className="docs-nav-section-title">{section.title}</h2>
                <ul className="docs-nav-list">
                  {section.items.map((item) => {
                    const active = item.href === page.href
                    return (
                      <li key={item.href}>
                        <a
                          href={item.href}
                          className={`docs-nav-link${active ? ' docs-nav-link-active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          onClick={() => setDrawerOpen(false)}
                        >
                          <span>{item.title}</span>
                          {item.badge ? <span className="docs-inline-badge">{item.badge}</span> : null}
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </nav>

          <div className="docs-sidebar-footer">
            {site.hasOpenApi ? (
              <a href="/openapi" className="docs-nav-link">
                <span>API Reference</span>
                <span className="docs-inline-badge">OAS</span>
              </a>
            ) : null}
            <a href="/changelog" className="docs-nav-link">
              <span>Changelog</span>
            </a>
            <a href="/llms.txt" className="docs-nav-link">
              <span>llms.txt</span>
            </a>
          </div>
        </aside>

        <main className="docs-main">
          <header className="docs-header">
            <div className="docs-breadcrumb">
              <span>Docs</span>
              <span aria-hidden="true">/</span>
              <span>{page.section}</span>
            </div>
            <div className="docs-title-row">
              <h1 className="docs-title" data-testid="docs-heading">
                {page.title}
              </h1>
              <button
                type="button"
                className="docs-btn"
                onClick={() => void copyMarkdown()}
                data-testid="docs-copy-markdown"
              >
                {copied ? 'Copied' : 'Copy Markdown'}
              </button>
            </div>
            {page.description ? <p className="docs-description">{page.description}</p> : null}
          </header>

          <article className="docs-prose">{page.content}</article>

          {page.prev || page.next ? (
            <nav className="docs-pager" aria-label="Pagination">
              {page.prev ? (
                <a href={page.prev.href} className="docs-pager-card">
                  <span className="docs-pager-label">Previous</span>
                  <span className="docs-pager-title">← {page.prev.title}</span>
                </a>
              ) : null}
              {page.next ? (
                <a href={page.next.href} className="docs-pager-card docs-pager-next">
                  <span className="docs-pager-label">Next</span>
                  <span className="docs-pager-title">{page.next.title} →</span>
                </a>
              ) : null}
            </nav>
          ) : null}
        </main>

        <aside className="docs-toc" aria-label="On this page">
          {page.headings.length > 0 ? (
            <>
              <h2 className="docs-toc-title">On this page</h2>
              <ul className="docs-toc-list">
                {page.headings.map((heading) => (
                  <li key={heading.id}>
                    <a
                      href={`#${heading.id}`}
                      className={`docs-toc-link docs-toc-depth-${Math.min(4, Math.max(2, heading.depth))}`}
                    >
                      {heading.title}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <div className="docs-toc-meta">
            <a href={page.mdHref} className="docs-toc-meta-link">
              View Markdown ({page.mdHref})
            </a>
            <a href="/llms.txt" className="docs-toc-meta-link">
              llms.txt
            </a>
            <a href="/llms-full.txt" className="docs-toc-meta-link">
              llms-full.txt
            </a>
          </div>
        </aside>
      </div>

      {searchOpen ? (
        <div
          className="docs-modal-backdrop"
          onClick={() => setSearchOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Search documentation"
        >
          <div className="docs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="docs-modal-input-row">
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx={11} cy={11} r={7} />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setActiveHit((i) => Math.min(Math.max(0, hits.length - 1), i + 1))
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setActiveHit((i) => Math.max(0, i - 1))
                  } else if (e.key === 'Enter' && hits[activeHit]) {
                    window.location.href = hits[activeHit]!.href
                  }
                }}
                placeholder="Search documentation…"
                aria-label="Search documentation"
                className="docs-modal-input"
              />
              <span className="docs-kbd">Esc</span>
            </div>

            <div className="docs-modal-results">
              {hits.length > 0 ? (
                hits.map((hit, idx) => (
                  <a
                    key={hit.href}
                    href={hit.href}
                    className={`docs-search-hit${idx === activeHit ? ' docs-search-hit-active' : ''}`}
                    onMouseEnter={() => setActiveHit(idx)}
                    onClick={() => setSearchOpen(false)}
                  >
                    <div className="docs-search-hit-top">
                      <span className="docs-search-hit-title">{hit.title}</span>
                      <span className="docs-search-hit-section">{hit.section}</span>
                    </div>
                    {hit.excerpt ? <span className="docs-search-hit-excerpt">{hit.excerpt}</span> : null}
                  </a>
                ))
              ) : (
                <div className="docs-modal-empty">No matching documentation pages.</div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
