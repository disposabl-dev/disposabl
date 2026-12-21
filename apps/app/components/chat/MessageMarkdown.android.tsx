import type { ReactNode } from 'react'
import { isDirectMobileDownloadUrl, sanitizeMobileMarkdownLinks } from '../../lib/appDistribution'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { MaterialSurface } from '../design/MaterialSurface'

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const regex = /(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index))
    }
    const token = match[0]
    if (token.startsWith('[')) {
      const parsed = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token)
      if (parsed && isHttpUrl(parsed[2]!)) {
        const label = parsed[1]!
        const href = parsed[2]!
        if (isDirectMobileDownloadUrl(href)) {
          parts.push(label)
        } else {
          parts.push(
            <a
              key={key++}
              href={href}
              onClick={(e) => {
                e.preventDefault()
                hapticSelection()
                void openExternalUrl(href)
              }}
              style={{
                color: 'var(--ds-blue)',
                textDecorationLine: 'underline',
                textUnderlineOffset: 2,
                fontWeight: 560,
              }}
            >
              {label}
            </a>,
          )
        }
      } else {
        parts.push(token)
      }
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} style={{ fontWeight: 680 }}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} style={{ fontStyle: 'italic' }}>
          {token.slice(1, -1)}
        </em>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          style={{
            fontFamily: 'var(--app-font-mono)',
            fontSize: 13,
            padding: '1px 6px',
            borderRadius: 6,
            backgroundColor: 'var(--ds-surface-2)',
            border: '1px solid var(--ds-border)',
          }}
        >
          {token.slice(1, -1)}
        </code>,
      )
    }
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

type Block =
  | { kind: 'code'; lang?: string; body: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'rule' }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'paragraph'; text: string }

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const RULE_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/
const QUOTE_RE = /^\s*>\s?/
const BULLET_RE = /^\s*[-*•]\s+/
const ORDERED_RE = /^\s*\d+\.\s+/

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) {
      i++
      continue
    }

    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim() || undefined
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) {
        codeLines.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      blocks.push({ kind: 'code', lang, body: codeLines.join('\n') })
      continue
    }

    if (RULE_RE.test(line)) {
      blocks.push({ kind: 'rule' })
      i++
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const title = heading[2]!.trim()
      if (title) {
        blocks.push({ kind: 'heading', level: Math.min(3, heading[1]!.length), text: title })
      }
      i++
      continue
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(QUOTE_RE, ''))
        i++
      }
      blocks.push({ kind: 'quote', lines: quoteLines })
      continue
    }

    if (BULLET_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && BULLET_RE.test(lines[i]!)) {
        items.push(lines[i]!.replace(BULLET_RE, '').trim())
        i++
      }
      blocks.push({ kind: 'list', ordered: false, items })
      continue
    }

    if (ORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && ORDERED_RE.test(lines[i]!)) {
        items.push(lines[i]!.replace(ORDERED_RE, '').trim())
        i++
      }
      blocks.push({ kind: 'list', ordered: true, items })
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !lines[i]!.trimStart().startsWith('```') &&
      !RULE_RE.test(lines[i]!) &&
      !HEADING_RE.test(lines[i]!) &&
      !QUOTE_RE.test(lines[i]!) &&
      !BULLET_RE.test(lines[i]!) &&
      !ORDERED_RE.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!)
      i++
    }
    if (paraLines.length === 0) {
      paraLines.push(lines[i]!)
      i++
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

/**
 * Rich native Android Markdown renderer (One 3.14.0 omits `one/markdown` on Android).
 * Uses Material 3 Expressive tonal code surfaces, guaranteed-progress streaming block parsing,
 * and semantic links.
 */
export function MessageMarkdown({ text }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  const blocks = parseBlocks(sanitizeMobileMarkdownLinks(text))

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
        fontSize: 15,
        lineHeight: 1.56,
        color: 'var(--ds-ink)',
        overflowWrap: 'anywhere',
      }}
    >
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return (
            <MaterialSurface
              key={index}
              level="low"
              style={{
                borderRadius: 20,
                overflow: 'hidden',
              }}
            >
              {block.lang ? (
                <div
                  style={{
                    padding: '6px 14px',
                    borderBottom: '1px solid var(--ds-border)',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ds-ink-muted)',
                  }}
                >
                  {block.lang}
                </div>
              ) : null}
              <pre
                style={{
                  margin: 0,
                  padding: '12px 14px',
                  fontFamily: 'var(--app-font-mono)',
                  fontSize: 13,
                  lineHeight: 1.48,
                  overflowX: 'auto',
                }}
              >
                <code>{block.body}</code>
              </pre>
            </MaterialSurface>
          )
        }

        if (block.kind === 'rule') {
          return (
            <div
              key={index}
              style={{
                height: 1,
                backgroundColor: 'var(--ds-border)',
                marginBlock: 4,
              }}
            />
          )
        }

        if (block.kind === 'heading') {
          const size = block.level === 1 ? 20 : block.level === 2 ? 17.5 : 15.5
          const weight = block.level === 1 ? 700 : block.level === 2 ? 680 : 640
          return (
            <div
              key={index}
              style={{
                fontSize: size,
                fontWeight: weight,
                letterSpacing: '-0.02em',
                lineHeight: 1.3,
                color: 'var(--ds-ink)',
                marginTop: index > 0 ? 6 : 0,
              }}
            >
              {renderInline(block.text)}
            </div>
          )
        }

        if (block.kind === 'quote') {
          return (
            <div
              key={index}
              style={{
                borderLeft: '3px solid var(--ds-control-border)',
                paddingLeft: 12,
                color: 'var(--ds-ink-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              {block.lines.map((line, li) => (
                <p key={li} style={{ margin: 0 }}>
                  {renderInline(line)}
                </p>
              ))}
            </div>
          )
        }

        if (block.kind === 'list') {
          return (
            <div key={index} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {block.items.map((item, li) => (
                <div
                  key={li}
                  style={{
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      color: 'var(--ds-ink-muted)',
                      fontWeight: 620,
                      minWidth: block.ordered ? 24 : 10,
                      textAlign: block.ordered ? 'right' : 'left',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {block.ordered ? `${li + 1}.` : '•'}
                  </span>
                  <span style={{ flex: 1 }}>{renderInline(item)}</span>
                </div>
              ))}
            </div>
          )
        }

        return (
          <p key={index} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {renderInline(block.text)}
          </p>
        )
      })}
    </div>
  )
}
