// Changelog timeline, ported from Exact's kit ChangelogView
// (packages/disposabl-kit/client/changelog.contract:75-200): day rows,
// platform sections, search + platform filter pills, copy-markdown, and the
// empty / no-results states. Data is EMPTY_CHANGELOG until a loader lands.

import { useEffect, useState } from 'react'
import { Link } from 'one'
import { One } from 'one'
import {
  EMPTY_CHANGELOG,
  type ChangelogDay,
  type PlatformSection,
} from '../../lib/changelogData'
import { CONTENT_WIDTHS, RADII, TOKENS } from '../../lib/tokens'

function itemMatches(section: PlatformSection, q: string): boolean {
  return (
    q === '' ||
    section.label.toLowerCase().includes(q) ||
    section.items.some(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.bullets.some((b) => b.toLowerCase().includes(q)),
    )
  )
}

function shownSections(day: ChangelogDay, selected: string, q: string): PlatformSection[] {
  return day.platforms.filter(
    (g) => (selected === '' || g.platform === selected) && itemMatches(g, q),
  )
}

function buildMarkdown(days: ChangelogDay[], sectionsByDay: PlatformSection[][]): string {
  const lines: string[] = []
  days.forEach((day, di) => {
    lines.push(`# ${day.label}`, '')
    for (const section of sectionsByDay[di]) {
      lines.push(`## ${section.label}`, '')
      for (const item of section.items) {
        if (item.title) lines.push(`- **${item.title}**`)
        for (const bullet of item.bullets) lines.push(`- ${bullet}`)
      }
      lines.push('')
    }
  })
  return lines.join('\n')
}

const rootStyle = {
  width: '100%',
  maxWidth: CONTENT_WIDTHS.changelog,
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 36,
  paddingBottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const headingStyle = {
  fontSize: 32,
  fontWeight: 700,
  lineHeight: '38px',
  letterSpacing: '-0.03em',
  marginTop: 8,
  marginBottom: 0,
} satisfies One.CSSProperties

const controlsStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 10,
  paddingBottom: 14,
  marginTop: 20,
  borderBottom: `1px solid ${TOKENS.line}`,
} satisfies One.CSSProperties

const searchStyle = {
  flexGrow: 1,
  flexBasis: '180px',
  minWidth: 0,
  height: 36,
  boxSizing: 'border-box',
  paddingLeft: 12,
  paddingRight: 12,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: 'transparent',
  color: TOKENS.ink,
  fontSize: 16,
} satisfies One.CSSProperties

const pillStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  height: 32,
  paddingLeft: 11,
  paddingRight: 11,
  borderRadius: RADII.pill,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: 'transparent',
  color: TOKENS.muted,
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
  flexShrink: 0,
  whiteSpace: 'nowrap',
} satisfies One.CSSProperties

const activePillStyle = {
  ...pillStyle,
  backgroundColor: TOKENS.surfaceSubtle,
  color: TOKENS.ink,
  border: `1px solid ${TOKENS.ink}`,
  fontWeight: 600,
} satisfies One.CSSProperties

const dayStyle = {
  paddingTop: 22,
  paddingBottom: 22,
  borderBottom: `1px solid ${TOKENS.lineSubtle}`,
} satisfies One.CSSProperties

const emptyTitleStyle = {
  fontSize: 16,
  fontWeight: 600,
  margin: 0,
} satisfies One.CSSProperties

const mutedTextStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '21px',
  marginTop: 4,
  marginBottom: 0,
} satisfies One.CSSProperties

export function ChangelogView({ date }: { date?: string }) {
  const document = EMPTY_CHANGELOG
  const [query, setQuery] = useState('')
  const [selectedPlatform, setSelectedPlatform] = useState('')
  const [copied, setCopied] = useState(false)

  const q = query.trim().toLowerCase()
  const filterDate = date ?? ''
  const activeDay = filterDate ? document.days.find((d) => d.date === filterDate) : undefined
  const visibleDays = document.days.filter(
    (day) =>
      (filterDate === '' || day.date === filterDate) &&
      shownSections(day, selectedPlatform, q).length > 0,
  )
  const visibleSections = visibleDays.map((day) => shownSections(day, selectedPlatform, q))

  // Platform summaries derived from the document (counts per platform).
  const platformCounts = new Map<string, { label: string; count: number }>()
  for (const day of document.days) {
    if (filterDate && day.date !== filterDate) continue
    for (const section of day.platforms) {
      const prev = platformCounts.get(section.platform)
      platformCounts.set(section.platform, {
        label: section.label,
        count: (prev?.count ?? 0) + section.changeCount,
      })
    }
  }
  const filterTotal = activeDay ? activeDay.changeCount : document.totalChanges

  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(id)
  }, [copied])

  const copyMarkdown = async () => {
    const markdown = buildMarkdown(visibleDays, visibleSections)
    if (!markdown) return
    try {
      await One.Clipboard.setString(markdown)
    } catch {
      // Clipboard unavailable — leave the button state unchanged.
      return
    }
    setCopied(true)
  }

  return (
    <section data-testid="public-changelog" style={rootStyle}>
      <div>
        {filterDate ? (
          <Link
            href="/changelog"
            style={{ color: TOKENS.muted, fontSize: 13, textDecoration: 'none' }}
          >
            ← All updates
          </Link>
        ) : null}
        <h1 style={headingStyle}>{activeDay ? activeDay.label : "What's new"}</h1>
      </div>

      {document.days.length > 0 ? (
        <div>
          <div style={controlsStyle}>
            <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1, minWidth: 0 }}>
              <button
                type="button"
                aria-pressed={selectedPlatform === ''}
                onClick={() => setSelectedPlatform('')}
                style={selectedPlatform === '' ? activePillStyle : pillStyle}
              >
                {`All ${filterTotal}`}
              </button>
              {[...platformCounts.entries()].map(([platform, info]) => (
                <button
                  key={platform}
                  type="button"
                  aria-pressed={selectedPlatform === platform}
                  onClick={() => setSelectedPlatform(selectedPlatform === platform ? '' : platform)}
                  style={selectedPlatform === platform ? activePillStyle : pillStyle}
                >
                  {`${info.label} ${info.count}`}
                </button>
              ))}
            </div>
            <input
              type="search"
              aria-label="Search changelog"
              placeholder="Search updates…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              style={searchStyle}
            />
            <button
              type="button"
              onClick={copyMarkdown}
              disabled={visibleDays.length === 0}
              style={selectedPlatform === '' && !copied ? activePillStyle : pillStyle}
            >
              {copied ? 'Copied' : 'Copy Markdown'}
            </button>
          </div>
        </div>
      ) : null}

      {document.days.length === 0 ? (
        <div style={{ paddingTop: 28 }}>
          <p style={emptyTitleStyle}>No updates published yet</p>
          <p style={mutedTextStyle}>Updates will appear here as new changes ship.</p>
        </div>
      ) : visibleDays.length === 0 ? (
        <div style={{ paddingTop: 24, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
          <p style={emptyTitleStyle}>No matching updates</p>
          <button
            type="button"
            onClick={() => {
              setSelectedPlatform('')
              setQuery('')
            }}
            style={activePillStyle}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div>
          {visibleDays.map((day, di) => (
            <div key={day.date} style={dayStyle}>
              {!filterDate ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 14,
                  }}
                >
                  <Link
                    href={`/changelog/${day.date}`}
                    style={{ color: TOKENS.ink, fontSize: 15, fontWeight: 650, textDecoration: 'none' }}
                  >
                    {day.label}
                  </Link>
                  <span style={{ color: TOKENS.muted, fontSize: 12 }}>
                    {`${day.changeCount} ${day.changeCount === 1 ? 'update' : 'updates'}`}
                  </span>
                </div>
              ) : null}
              {visibleSections[di].map((section) => (
                <div key={section.platform} style={{ marginBottom: 18 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 650, marginTop: 0, marginBottom: 8 }}>
                    {section.label}
                  </h3>
                  {section.items.map((item, ii) => (
                    <div key={`${item.title}-${ii}`} style={{ marginBottom: 8 }}>
                      {item.title ? (
                        <p style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>{item.title}</p>
                      ) : null}
                      {item.bullets.map((bullet) => (
                        <div
                          key={bullet}
                          style={{ display: 'flex', flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}
                        >
                          <span style={{ color: TOKENS.muted, flexShrink: 0 }}>•</span>
                          <span style={{ color: TOKENS.muted, fontSize: 14, lineHeight: '22px', flex: 1, minWidth: 0 }}>
                            {bullet}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
