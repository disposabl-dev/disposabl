import './Changelog.web.css'
import { useEffect, useMemo, useState } from 'react'
import generatedChangelog from '../../changelog.generated'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import {
  DEFAULT_DAY_PREVIEW_LIMIT,
  buildFilteredMarkdown,
  filterChangelogDays,
  parseInlineMarkdown,
  sliceDayPreview,
  type FilteredChangelogDay,
} from './helpers'
import { PlatformIcon } from './PlatformIcon.web'
import type { ChangelogDocument, ChangelogPlatformGroup } from './types'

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

function ChevronIcon({ up }: { up: boolean }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {up ? <path d="m18 15-6-6-6 6" /> : <path d="m6 9 6 6 6-6" />}
    </svg>
  )
}

function InlineBullet({ text }: { text: string }) {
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

function PlatformSection({
  date,
  group,
  singleDay,
}: {
  date: string
  group: ChangelogPlatformGroup
  singleDay: boolean
}) {
  const anchorId = singleDay ? group.platform : `${date}-${group.platform}`
  return (
    <section
      id={anchorId}
      className="changelog-platform-section"
      data-testid={`changelog-section-${date}-${group.platform}`}
    >
      <header className="changelog-platform-header">
        <span className="changelog-platform-badge">
          <PlatformIcon platform={group.platform} size={14} />
          <span>{group.label}</span>
        </span>
        <a
          className="changelog-anchor"
          href={`/changelog/${date}#${group.platform}`}
          aria-label={`${group.label} updates on ${date}`}
        >
          #{group.platform}
        </a>
      </header>
      <div className="changelog-items">
        {group.items.map((item, index) => (
          <div key={`${item.title}-${index}`} className="changelog-item">
            {item.title ? <h3 className="changelog-item-title">{item.title}</h3> : null}
            <ul className="changelog-bullets">
              {item.bullets.map((bullet, bulletIndex) => (
                <li key={`${bulletIndex}-${bullet.slice(0, 24)}`}>
                  <InlineBullet text={bullet} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

function DayEntry({
  entry,
  singleDay,
  forceExpanded,
  previewLimit,
  expanded,
  onToggleExpand,
}: {
  entry: FilteredChangelogDay
  singleDay: boolean
  forceExpanded: boolean
  previewLimit: number
  expanded: boolean
  onToggleExpand: (date: string) => void
}) {
  const { day, groups, changeCount } = entry
  const isExpanded = singleDay || forceExpanded || expanded
  const preview = useMemo(
    () => sliceDayPreview(groups, previewLimit, isExpanded),
    [groups, previewLimit, isExpanded],
  )
  const canCollapse = !singleDay && !forceExpanded && preview.totalBullets > previewLimit

  return (
    <article
      className={singleDay ? 'changelog-day changelog-day-single' : 'changelog-day'}
      data-testid={`changelog-day-${day.date}`}
    >
      {!singleDay ? (
        <aside className="changelog-day-rail">
          <div className="changelog-day-sticky">
            <a className="changelog-day-date" href={`/changelog/${day.date}`}>
              <span className="changelog-day-dot" aria-hidden="true" />
              <time dateTime={day.date}>{day.label}</time>
            </a>
            <div className="changelog-day-meta">
              <span className="changelog-day-count">
                {changeCount} {changeCount === 1 ? 'update' : 'updates'}
              </span>
              <span className="changelog-day-icons" aria-hidden="true">
                {groups.map((group) => (
                  <span
                    key={group.platform}
                    className="changelog-mini-icon"
                    title={group.label}
                  >
                    <PlatformIcon platform={group.platform} size={12} />
                  </span>
                ))}
              </span>
            </div>
          </div>
        </aside>
      ) : null}

      <div className="changelog-day-body">
        {preview.visibleGroups.map((group) => (
          <PlatformSection
            key={group.platform}
            date={day.date}
            group={group}
            singleDay={singleDay}
          />
        ))}

        {canCollapse ? (
          <div className="changelog-day-more">
            <button
              type="button"
              className="changelog-more-btn"
              aria-expanded={isExpanded}
              onClick={() => onToggleExpand(day.date)}
              data-testid={`changelog-toggle-${day.date}`}
            >
              {isExpanded ? (
                <>
                  <span>Show fewer</span>
                  <ChevronIcon up />
                </>
              ) : (
                <>
                  <span>
                    Show {preview.hiddenBullets} more{' '}
                    {preview.hiddenBullets === 1 ? 'update' : 'updates'}
                  </span>
                  {preview.hiddenPlatforms.length > 0 ? (
                    <span className="changelog-more-icons" aria-hidden="true">
                      {preview.hiddenPlatforms.slice(0, 4).map((p) => (
                        <PlatformIcon key={p.platform} platform={p.platform} size={12} />
                      ))}
                    </span>
                  ) : null}
                  <ChevronIcon up={false} />
                </>
              )}
            </button>
            <a className="changelog-day-permalink" href={`/changelog/${day.date}`}>
              Full day →
            </a>
          </div>
        ) : null}
      </div>
    </article>
  )
}

export function ChangelogPage({
  date,
  document = generatedChangelog,
  previewLimit = DEFAULT_DAY_PREVIEW_LIMIT,
}: {
  date?: string
  document?: ChangelogDocument
  previewLimit?: number
}) {
  const [query, setQuery] = useState('')
  const [selectedPlatform, setSelectedPlatform] = useState('')
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({})
  const [copied, setCopied] = useState(false)

  const filterDate = date?.trim() ?? ''
  const activeDay = useMemo(
    () => (filterDate ? document.days.find((day) => day.date === filterDate) : undefined),
    [document.days, filterDate],
  )
  const trimmedQuery = query.trim()
  const filteredDays = useMemo(
    () => filterChangelogDays(document.days, selectedPlatform, trimmedQuery, filterDate),
    [document.days, selectedPlatform, trimmedQuery, filterDate],
  )
  const visibleChangeCount = useMemo(
    () => filteredDays.reduce((sum, entry) => sum + entry.changeCount, 0),
    [filteredDays],
  )

  const platformOptions = useMemo(() => {
    if (activeDay) {
      return activeDay.platforms.map((group) => ({
        platform: group.platform,
        label: group.label,
        count: group.changeCount,
      }))
    }
    return document.platforms
  }, [activeDay, document.platforms])

  const filterTotal = activeDay ? activeDay.changeCount : document.totalChanges
  const activeMarkdown = useMemo(() => {
    if (!trimmedQuery && !selectedPlatform) {
      return activeDay ? activeDay.markdown : document.markdown
    }
    return buildFilteredMarkdown(document.appName || project.name, filteredDays, activeDay)
  }, [activeDay, document.appName, document.markdown, filteredDays, selectedPlatform, trimmedQuery])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  function togglePlatform(platform: string) {
    setSelectedPlatform((prev) => (prev === platform ? '' : platform))
  }

  function toggleDay(dayDate: string) {
    setExpandedDays((prev) => ({ ...prev, [dayDate]: !prev[dayDate] }))
  }

  function clearFilters() {
    setQuery('')
    setSelectedPlatform('')
  }

  async function copyMarkdown() {
    if (!activeMarkdown) return
    try {
      await navigator.clipboard.writeText(activeMarkdown)
      setCopied(true)
    } catch {
      // Clipboard API may be blocked in non-secure contexts.
    }
  }

  const appName = document.appName || project.name
  const hasFilters = Boolean(trimmedQuery || selectedPlatform)
  const isMissingDay = Boolean(filterDate && !activeDay)

  return (
    <main className="changelog-page" data-testid="changelog-view">
      <div className="changelog-shell">
        <header className="changelog-topbar">
          <a href="/" className="changelog-home">
            <AppLogo size={26} />
            <span>{appName}</span>
          </a>
          {document.days.length > 0 && !isMissingDay ? (
            <button
              type="button"
              className="changelog-copy-btn"
              onClick={() => void copyMarkdown()}
              disabled={!activeMarkdown}
              data-testid="changelog-copy-markdown"
            >
              <CopyIcon copied={copied} />
              <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
            </button>
          ) : null}
        </header>

        <section className="changelog-hero">
          {filterDate ? (
            <a href="/changelog" className="changelog-back" data-testid="changelog-back">
              ← All updates
            </a>
          ) : null}
          <h1 data-testid="changelog-heading">
            {activeDay ? activeDay.label : isMissingDay ? 'Update not found' : 'Changelog'}
          </h1>
          {!isMissingDay ? (
            <p className="changelog-subtitle">
              {activeDay
                ? `${activeDay.changeCount} ${activeDay.changeCount === 1 ? 'update' : 'updates'} across ${activeDay.platforms.length} ${activeDay.platforms.length === 1 ? 'platform' : 'platforms'}.`
                : document.totalChanges > 0
                  ? `${document.totalChanges} ${document.totalChanges === 1 ? 'update' : 'updates'} across ${document.platforms.length} ${document.platforms.length === 1 ? 'platform' : 'platforms'}.`
                  : `Product updates and release notes for ${appName}.`}
            </p>
          ) : (
            <p className="changelog-subtitle">
              No changelog updates were published on {filterDate}.
            </p>
          )}
        </section>

        {document.days.length > 0 && !isMissingDay ? (
          <section
            className="changelog-controls"
            aria-label="Filter changelog"
            data-testid="changelog-controls"
          >
            <div className="changelog-search-wrap">
              <SearchIcon />
              <input
                type="search"
                className="changelog-search"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="Search updates across platforms…"
                aria-label="Search changelog"
                data-testid="changelog-search"
              />
              {trimmedQuery ? (
                <span className="changelog-search-meta">
                  {visibleChangeCount} {visibleChangeCount === 1 ? 'match' : 'matches'}
                </span>
              ) : null}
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

            {platformOptions.length > 0 ? (
              <div
                className="changelog-filters"
                role="group"
                aria-label="Filter by platform"
                data-testid="changelog-filters"
              >
                <button
                  type="button"
                  className={
                    selectedPlatform === '' ? 'changelog-pill changelog-pill-active' : 'changelog-pill'
                  }
                  aria-pressed={selectedPlatform === ''}
                  onClick={() => setSelectedPlatform('')}
                  data-testid="changelog-filter-all"
                >
                  <span>All</span>
                  <span className="changelog-pill-count">{filterTotal}</span>
                </button>
                {platformOptions.map((option) => {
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
                      <span className="changelog-pill-count">{option.count}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </section>
        ) : null}

        {isMissingDay ? (
          <section className="changelog-state" data-testid="changelog-not-found">
            <a href="/changelog" className="changelog-pill changelog-pill-active">
              View all updates
            </a>
          </section>
        ) : document.days.length === 0 ? (
          <section className="changelog-state" data-testid="changelog-empty">
            <h2>No updates published yet</h2>
            <p>Updates will appear here automatically as new changes ship.</p>
          </section>
        ) : filteredDays.length === 0 ? (
          <section className="changelog-state" data-testid="changelog-no-results">
            <h2>No matching updates</h2>
            <p>Try a different search term or clear your platform filter.</p>
            {hasFilters ? (
              <button
                type="button"
                className="changelog-pill changelog-pill-active"
                onClick={clearFilters}
              >
                Clear filters
              </button>
            ) : null}
          </section>
        ) : (
          <section className="changelog-timeline" data-testid="changelog-timeline">
            {filteredDays.map((entry) => (
              <DayEntry
                key={entry.day.date}
                entry={entry}
                singleDay={Boolean(activeDay)}
                forceExpanded={Boolean(trimmedQuery)}
                previewLimit={previewLimit}
                expanded={Boolean(expandedDays[entry.day.date])}
                onToggleExpand={toggleDay}
              />
            ))}
          </section>
        )}

        <footer className="changelog-footer">
          <nav aria-label="Changelog links">
            <a href="/">Home</a>
            <a href="/changelog">Changelog</a>
            <a href="/changelog.md">Markdown</a>
            <a href="/changelog.json">JSON</a>
            <a href="/legal/privacy">Privacy Policy</a>
            <a href="/legal/terms-of-use">Terms of Use</a>
          </nav>
        </footer>
      </div>
    </main>
  )
}
