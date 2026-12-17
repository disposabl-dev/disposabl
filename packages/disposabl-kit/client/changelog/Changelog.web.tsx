import './Changelog.web.css'
import { useEffect, useMemo, useState } from 'react'
import generatedChangelog, { fullChangelog as generatedFullChangelog } from '../../changelog.generated'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import {
  filterChangelogDays,
  filterFullChangelogDays,
  parseInlineMarkdown,
  platformLabel,
} from './helpers'
import { PlatformIcon } from './PlatformIcon.web'
import type { ChangelogDocument, ChangelogEntry, FullChangelogDocument } from './types'

function SearchIcon() {
  return (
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
  )
}

function CopyIcon({ copied }: { copied: boolean }) {
  return copied ? (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ) : (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x={9} y={9} width={11} height={11} rx={2} />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

function InlineText({ text }: { text: string }) {
  const tokens = useMemo(() => parseInlineMarkdown(text), [text])
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === 'code') return <code key={index}>{token.value}</code>
        if (token.kind === 'strong') return <strong key={index}>{token.value}</strong>
        if (token.kind === 'link') {
          const external = token.href.startsWith('http://') || token.href.startsWith('https://')
          return (
            <a
              key={index}
              href={token.href}
              {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
            >
              {token.label}
            </a>
          )
        }
        return <span key={index}>{token.value}</span>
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
    () => document.platforms.filter((option) => !option.technical),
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
    () => document.days.some((day) => day.entries.some((entry) => !entry.technical)),
    [document.days],
  )
  const hasTechnicalData =
    fullDocument.totalCommits > 0 || document.platforms.some((option) => option.technical)

  function handleToggleTechnical() {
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

  function togglePlatform(platform: string) {
    setSelectedPlatform((prev) => (prev === platform ? '' : platform))
    setSelectedType('')
  }

  function toggleCommitType(type: string) {
    setSelectedType((prev) => (prev === type ? '' : type))
    setSelectedPlatform('')
  }

  function clearFilters() {
    setQuery('')
    setSelectedPlatform('')
    setSelectedType('')
  }

  async function copyMarkdown() {
    const text = showTechnical ? fullDocument.markdown : document.markdown
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  }

  const appName = document.appName || fullDocument.appName || project.name
  const hasAnyContent = hasCleanUpdates || hasTechnicalData
  const showControls = hasAnyContent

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
              <CopyIcon copied={copied} />
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
          ) : null}
        </header>

        <section className="changelog-hero">
          <h1 data-testid="changelog-heading">
            {showTechnical ? 'Full changelog' : 'What’s new'}
          </h1>
          <p className="changelog-subtitle">
            {showTechnical
              ? fullDocument.totalCommits > 0
                ? `${fullDocument.totalCommits} repository ${fullDocument.totalCommits === 1 ? 'change' : 'changes'}${fullDocument.latestHash ? ` · latest ${fullDocument.latestHash}` : ''}.`
                : `Developer updates and repository changes for ${appName}.`
              : `Latest updates and improvements to ${appName}.`}
          </p>
        </section>

        {showControls ? (
          <section
            className="changelog-controls"
            aria-label="Filter updates"
            data-testid="changelog-controls"
          >
            <div className="changelog-search-row">
              <div className="changelog-search-wrap">
                <SearchIcon />
                <input
                  type="search"
                  className="changelog-search"
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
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
                  className={
                    showTechnical ? 'changelog-switch changelog-switch-on' : 'changelog-switch'
                  }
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
              <div
                className="changelog-filters"
                role="group"
                aria-label="Filter updates"
                data-testid="changelog-filters"
              >
                <button
                  type="button"
                  className={
                    selectedPlatform === '' && selectedType === ''
                      ? 'changelog-pill changelog-pill-active'
                      : 'changelog-pill'
                  }
                  aria-pressed={selectedPlatform === '' && selectedType === ''}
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
                      onClick={() => togglePlatform(option.platform)}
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
                          className={
                            active ? 'changelog-pill changelog-pill-active' : 'changelog-pill'
                          }
                          aria-pressed={active}
                          onClick={() => toggleCommitType(type)}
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
              <button
                type="button"
                className="changelog-pill changelog-pill-active"
                onClick={clearFilters}
              >
                Clear filters
              </button>
            </section>
          ) : (
            <section className="changelog-timeline" data-testid="changelog-timeline">
              {filteredCleanDays.map(({ day, entries }) => (
                <article
                  key={day.date}
                  id={day.date}
                  className="changelog-day"
                  data-testid={`changelog-day-${day.date}`}
                >
                  <aside className="changelog-day-rail">
                    <div className="changelog-day-sticky">
                      <a className="changelog-day-date" href={`#${day.date}`}>
                        <span className="changelog-day-dot" aria-hidden="true" />
                        <time dateTime={day.date}>{day.label}</time>
                      </a>
                    </div>
                  </aside>

                  <div className="changelog-day-body">
                    {entries.map((entry, index) => (
                      <EntryCard key={`${day.date}-${entry.title}-${index}`} entry={entry} />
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
            <button
              type="button"
              className="changelog-pill changelog-pill-active"
              onClick={clearFilters}
            >
              Clear filters
            </button>
          </section>
        ) : (
          <section className="changelog-timeline" data-testid="changelog-full-timeline">
            {filteredFullDays.map(({ day, commits, entries }) => (
              <article key={day.date} id={day.date} className="changelog-day">
                <aside className="changelog-day-rail">
                  <div className="changelog-day-sticky">
                    <a className="changelog-day-date" href={`#${day.date}`}>
                      <span className="changelog-day-dot" aria-hidden="true" />
                      <time dateTime={day.date}>{day.label}</time>
                    </a>
                  </div>
                </aside>

                <div className="changelog-day-body">
                  {entries.length > 0 ? (
                    <div className="changelog-full-highlights">
                      {entries.map((entry, index) => (
                        <EntryCard key={`${day.date}-entry-${index}`} entry={entry} />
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
                            {commit.scope ? (
                              <span className="changelog-commit-scope">{commit.scope}</span>
                            ) : null}
                            <span className="changelog-commit-subject">{commit.subject}</span>
                          </div>
                          {commit.body && commit.body.length > 0 ? (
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
