import type { ReactNode } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'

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
        parts.push(
          <button
            key={key++}
            type="button"
            onClick={() => {
              hapticSelection()
              void openExternalUrl(href)
            }}
            style={{
              display: 'inline',
              padding: 0,
              border: 0,
              backgroundColor: 'transparent',
              color: 'var(--ds-blue)',
              textDecorationLine: 'underline',
              fontSize: 'inherit',
              fontWeight: 560,
            }}
          >
            {label}
          </button>,
        )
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
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'paragraph'; text: string }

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

    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.trim() })
      i++
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push({ kind: 'quote', lines: quoteLines })
      continue
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, '').trim())
        i++
      }
      blocks.push({ kind: 'list', ordered: false, items })
      continue
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, '').trim())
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
      !/^(#{1,3})\s+/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!) &&
      !/^\s*[-*•]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!)
      i++
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

/**
 * Rich native Android Markdown renderer (One 3.14.0 omits `one/markdown` on Android).
 * Supports headings, bullet/numbered lists, blockquotes, fenced code blocks, inline formatting, and links.
 */
export function MessageMarkdown({ text }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  const blocks = parseBlocks(text)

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
            <div
              key={index}
              style={{
                borderRadius: 14,
                backgroundColor: 'var(--ds-surface-2)',
                border: '1px solid var(--ds-border)',
                overflow: 'hidden',
              }}
            >
              {block.lang ? (
                <div
                  style={{
                    padding: '5px 12px',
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
                  padding: '10px 12px',
                  fontFamily: 'var(--app-font-mono)',
                  fontSize: 13,
                  lineHeight: 1.48,
                  overflowX: 'auto',
                }}
              >
                <code>{block.body}</code>
              </pre>
            </div>
          )
        }

        if (block.kind === 'heading') {
          const size = block.level === 1 ? 18 : block.level === 2 ? 16.5 : 15.5
          return (
            <div
              key={index}
              style={{
                fontSize: size,
                fontWeight: 700,
                letterSpacing: -0.02,
                lineHeight: 1.3,
                color: 'var(--ds-ink)',
                marginTop: index > 0 ? 4 : 0,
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
                borderLeft: '2.5px solid var(--ds-border-strong)',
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
                      minWidth: block.ordered ? 18 : 10,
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
