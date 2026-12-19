import './Changelog.web.css'
import { useEffect, useMemo, useState } from 'react'
import generatedChangelog, { fullChangelog as generatedFullChangelog } from '../../changelog.generated'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import {
  filterChangelogDays,
  filterFullChangelogDays,
  formatChangelogMd,
  formatFullChangelogMd,
  parseInlineMarkdown,
  platformLabel,
} from './helpers'
import { PlatformIcon } from './PlatformIcon.web'
import type { ChangelogDocument, ChangelogEntry, FullChangelogDocument } from './types'

function InlineText({ text }: { text: string }) {
  const tokens = useMemo(() => parseInlineMarkdown(text), [text])
  return (
    <>
      {tokens.map((t, i) => {
        if (t.kind === 'code') return <code key={i}>{t.value}</code>
        if (t.kind === 'strong') return <strong key={i}>{t.value}</strong>
        if (t.kind === 'link') {
          const ext = t.href.startsWith('http://') || t.href.startsWith('https://')
          return (
            <a key={i} href={t.href} {...(ext ? { target: '_blank', rel: 'noreferrer' } : {})}>
              {t.label}
            </a>
          )
        }
        return <span key={i}>{t.value}</span>
      })}
    </>
  )
}

function EntryCard({ entry }: { entry: ChangelogEntry }) {
  const badges = entry.platforms.filter((p) => p !== 'general')
  return (
    <div className="changelog-entry">
      {entry.title ? <h2 className="changelog-entry-title">{entry.title}</h2> : null}
      {badges.length > 0 ? (
        <div className="changelog-entry-platforms" aria-label="Platforms">
          {badges.map((platform) => (
            <span key={platform} className="changelog-chip">
              <PlatformIcon platform={platform} size={13} />
              <span>{platformLabel(platform)}</span>
            </span>
          ))}
        </div>
      ) : null}
      {entry.summary ? (
        <p className="changelog-entry-summary">
          <InlineText text={entry.summary} />
        </p>
      ) : null}
      {entry.bullets.length > 0 ? (
        <ul className="changelog-bullets">
          {entry.bullets.map((bullet, index) => (
            <li key={`${index}-${bullet.slice(0, 24)}`}>
              <InlineText text={bullet} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function DayRail({ date, label }: { date: string; label: string }) {
  return (
    <aside className="changelog-day-rail">
      <div className="changelog-day-sticky">
        <a className="changelog-day-date" href={`#${date}`}>
          <span className="changelog-day-dot" aria-hidden="true" />
          <time dateTime={date}>{label}</time>
        </a>
      </div>
    </aside>
  )
}

export function ChangelogPage({
  defaultTechnical = false,
  document = generatedChangelog,
  fullDocument = generatedFullChangelog,
}: {
  defaultTechnical?: boolean
  document?: ChangelogDocument
  fullDocument?: FullChangelogDocument
}) {
  const [showTechnical, setShowTechnical] = useState(defaultTechnical)
  const [query, setQuery] = useState('')
  const [selectedPlatform, setSelectedPlatform] = useState('')
  const [selectedType, setSelectedType] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setShowTechnical(defaultTechnical)
  }, [defaultTechnical])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  const consumerPlatforms = useMemo(
    () => document.platforms.filter((o) => !o.technical),
    [document.platforms],
  )
  const visiblePlatforms = showTechnical ? document.platforms : consumerPlatforms
  const filteredCleanDays = useMemo(
    () => filterChangelogDays(document.days, selectedPlatform, query, false),
    [document.days, selectedPlatform, query],
  )
  const filteredFullDays = useMemo(
    () => filterFullChangelogDays(fullDocument.days, selectedPlatform, selectedType, query),
    [fullDocument.days, selectedPlatform, selectedType, query],
  )
  const hasCleanUpdates = useMemo(
    () => document.days.some((d) => d.entries.some((e) => !e.technical)),
    [document.days],
  )
  const hasTechnicalData =
    fullDocument.totalCommits > 0 || document.platforms.some((o) => o.technical)

  const handleToggleTechnical = () => {
    setShowTechnical((prev) => {
      const next = !prev
      if (!next) {
        setSelectedType('')
        if (selectedPlatform && document.platforms.some((p) => p.platform === selectedPlatform && p.technical)) {
          setSelectedPlatform('')
        }
      }
      return next
    })
  }

  const clearFilters = () => {
    setQuery('')
    setSelectedPlatform('')
    setSelectedType('')
  }

  const copyMarkdown = async () => {
    const text = showTechnical ? formatFullChangelogMd(fullDocument) : formatChangelogMd(document)
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  }

  const appName = document.appName || fullDocument.appName || project.name

  return (
    <main
      className="changelog-page"
      data-testid={showTechnical ? 'changelog-full-view' : 'changelog-view'}
    >
      <div className="changelog-shell">
        <header className="changelog-topbar">
          <a href="/" className="changelog-home">
            <AppLogo size={26} />
            <span>{appName}</span>
          </a>
          {showTechnical && fullDocument.days.length > 0 ? (
            <button
              type="button"
              className="changelog-copy-btn"
              onClick={() => void copyMarkdown()}
              data-testid="changelog-full-copy-markdown"
            >
              <svg
                width={14}
                height={14}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={copied ? 2 : 1.85}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {copied ? (
                  <path d="M20 6 9 17l-5-5" />
                ) : (
                  <>
                    <rect x={9} y={9} width={11} height={11} rx={2} />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </>
                )}
              </svg>
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
          ) : null}
        </header>

        <section className="changelog-hero">
          <h1 data-testid="changelog-heading">{showTechnical ? 'Full changelog' : 'What’s new'}</h1>
          <p className="changelog-subtitle">
            {showTechnical
              ? fullDocument.totalCommits > 0
                ? `${fullDocument.totalCommits} repository ${fullDocument.totalCommits === 1 ? 'change' : 'changes'}${fullDocument.latestHash ? ` · latest ${fullDocument.latestHash}` : ''}.`
                : `Developer updates and repository changes for ${appName}.`
              : `Latest updates and improvements to ${appName}.`}
          </p>
        </section>

        {hasCleanUpdates || hasTechnicalData ? (
          <section className="changelog-controls" aria-label="Filter updates" data-testid="changelog-controls">
            <div className="changelog-search-row">
              <div className="changelog-search-wrap">
                <svg
                  className="changelog-search-icon"
                  width={15}
                  height={15}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.85}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx={11} cy={11} r={7.5} />
                  <path d="m20 20-3.8-3.8" />
                </svg>
                <input
                  type="search"
                  className="changelog-search"
                  value={query}
                  onChange={(e) => setQuery(e.currentTarget.value)}
                  placeholder={showTechnical ? 'Search commits, API, updates…' : 'Search updates…'}
                  aria-label="Search updates"
                  data-testid="changelog-search"
                />
                {query ? (
                  <button
                    type="button"
                    className="changelog-search-clear"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                  >
                    ×
                  </button>
                ) : null}
              </div>

              {hasTechnicalData ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={showTechnical}
                  className={showTechnical ? 'changelog-switch changelog-switch-on' : 'changelog-switch'}
                  onClick={handleToggleTechnical}
                  data-testid="changelog-developer-toggle"
                >
                  <span className="changelog-switch-label">Developer</span>
                  <span className="changelog-switch-track" aria-hidden="true">
                    <span className="changelog-switch-thumb" />
                  </span>
                </button>
              ) : null}
            </div>

            {visiblePlatforms.length >= 2 || (showTechnical && fullDocument.types.length > 1) ? (
              <div className="changelog-filters" role="group" aria-label="Filter updates" data-testid="changelog-filters">
                <button
                  type="button"
                  className={
                    !selectedPlatform && !selectedType ? 'changelog-pill changelog-pill-active' : 'changelog-pill'
                  }
                  aria-pressed={!selectedPlatform && !selectedType}
                  onClick={() => {
                    setSelectedPlatform('')
                    setSelectedType('')
                  }}
                  data-testid="changelog-filter-all"
                >
                  <span>All</span>
                </button>
                {visiblePlatforms.map((option) => {
                  const active = selectedPlatform === option.platform
                  return (
                    <button
                      key={option.platform}
                      type="button"
                      className={active ? 'changelog-pill changelog-pill-active' : 'changelog-pill'}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedPlatform((prev) => (prev === option.platform ? '' : option.platform))
                        setSelectedType('')
                      }}
                      data-testid={`changelog-filter-${option.platform}`}
                    >
                      <PlatformIcon platform={option.platform} size={14} />
                      <span>{option.label}</span>
                    </button>
                  )
                })}
                {showTechnical
                  ? fullDocument.types.map((type) => {
                      const active = selectedType === type
                      return (
                        <button
                          key={`type-${type}`}
                          type="button"
                          className={active ? 'changelog-pill changelog-pill-active' : 'changelog-pill'}
                          aria-pressed={active}
                          onClick={() => {
                            setSelectedType((prev) => (prev === type ? '' : type))
                            setSelectedPlatform('')
                          }}
                        >
                          <span>{type}</span>
                        </button>
                      )
                    })
                  : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {!showTechnical ? (
          !hasCleanUpdates ? (
            <section className="changelog-state" data-testid="changelog-empty">
              <h2>No updates yet</h2>
              <p>New improvements will show up here as they ship.</p>
            </section>
          ) : filteredCleanDays.length === 0 ? (
            <section className="changelog-state" data-testid="changelog-no-results">
              <h2>No matching updates</h2>
              <p>Try a different search term or clear your filter.</p>
              <button type="button" className="changelog-pill changelog-pill-active" onClick={clearFilters}>
                Clear filters
              </button>
            </section>
          ) : (
            <section className="changelog-timeline" data-testid="changelog-timeline">
              {filteredCleanDays.map(({ day, entries }) => (
                <article key={day.date} id={day.date} className="changelog-day" data-testid={`changelog-day-${day.date}`}>
                  <DayRail date={day.date} label={day.label} />
                  <div className="changelog-day-body">
                    {entries.map((entry, i) => (
                      <EntryCard key={`${day.date}-${entry.title}-${i}`} entry={entry} />
                    ))}
                  </div>
                </article>
              ))}
            </section>
          )
        ) : fullDocument.days.length === 0 ? (
          <section className="changelog-state" data-testid="changelog-full-empty">
            <h2>No changes recorded yet</h2>
            <p>Repository commits will appear here automatically.</p>
          </section>
        ) : filteredFullDays.length === 0 ? (
          <section className="changelog-state" data-testid="changelog-no-results">
            <h2>No matching changes</h2>
            <p>Try a different search term or clear your filter.</p>
            <button type="button" className="changelog-pill changelog-pill-active" onClick={clearFilters}>
              Clear filters
            </button>
          </section>
        ) : (
          <section className="changelog-timeline" data-testid="changelog-full-timeline">
            {filteredFullDays.map(({ day, commits, entries }) => (
              <article key={day.date} id={day.date} className="changelog-day">
                <DayRail date={day.date} label={day.label} />
                <div className="changelog-day-body">
                  {entries.length > 0 ? (
                    <div className="changelog-full-highlights">
                      {entries.map((entry, i) => (
                        <EntryCard key={`${day.date}-entry-${i}`} entry={entry} />
                      ))}
                    </div>
                  ) : null}
                  {commits.length > 0 ? (
                    <ul className="changelog-commit-list">
                      {commits.map((commit) => (
                        <li key={commit.hash} className="changelog-commit">
                          <div className="changelog-commit-row">
                            <code className="changelog-commit-hash">{commit.hash}</code>
                            <span className="changelog-commit-type">{commit.type}</span>
                            {commit.scope ? <span className="changelog-commit-scope">{commit.scope}</span> : null}
                            <span className="changelog-commit-subject">{commit.subject}</span>
                          </div>
                          {commit.body?.length ? (
                            <p className="changelog-commit-body">{commit.body.join(' ')}</p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </article>
            ))}
          </section>
        )}

        <footer className="changelog-footer">
          <nav aria-label="Footer links">
            <a href="/">Home</a>
            <a href="/legal/privacy">Privacy Policy</a>
            <a href="/legal/terms-of-use">Terms of Use</a>
            {showTechnical ? (
              <>
                <a href="/changelog.md">Markdown</a>
                <a href="/changelog-full.md">Full Markdown</a>
                <a href="/changelog-full.json">JSON</a>
              </>
            ) : null}
          </nav>
        </footer>
      </div>
    </main>
  )
}
