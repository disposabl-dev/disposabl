import type { ReactNode } from 'react'
import { isDirectMobileDownloadUrl, sanitizeMobileMarkdownLinks } from '../../lib/appDistribution'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { cn } from '@disposabl/kit/client/ui/utils'
import { MaterialSurface } from '../design/MaterialSurface'

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const regex =
    /(\[[^\]]+\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\)|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index))
    }
    const token = match[0]
    if (token.startsWith('[')) {
      const parsed = /^\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)$/.exec(token)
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
              className="font-medium text-ds-blue underline underline-offset-2"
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
        <strong key={key++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded-md border border-ds-border bg-ds-surface-2 px-1.5 py-[1px] font-mono text-[13px]"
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
    <div className="flex flex-col gap-[9px] wrap-anywhere text-[15px] leading-[1.56] text-ds-ink">
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return (
            <MaterialSurface key={index} level="low" className="overflow-hidden rounded-[20px]">
              {block.lang ? (
                <div className="border-b border-ds-border px-3.5 py-1.5 text-[11.5px] font-semibold text-ds-ink-muted">
                  {block.lang}
                </div>
              ) : null}
              <pre className="m-0 overflow-x-auto px-3.5 py-3 font-mono text-[13px] leading-[1.48]">
                <code>{block.body}</code>
              </pre>
            </MaterialSurface>
          )
        }

        if (block.kind === 'rule') {
          return <div key={index} className="my-1 h-px bg-ds-border" />
        }

        if (block.kind === 'heading') {
          return (
            <div
              key={index}
              className={cn(
                'leading-[1.3] tracking-[-0.02em] text-ds-ink',
                block.level === 1
                  ? 'text-xl font-bold'
                  : block.level === 2
                    ? 'text-[17.5px] font-semibold'
                    : 'text-[15.5px] font-semibold',
                index > 0 && 'mt-1.5',
              )}
            >
              {renderInline(block.text)}
            </div>
          )
        }

        if (block.kind === 'quote') {
          return (
            <div
              key={index}
              className="flex flex-col gap-1 border-s-[3px] border-ds-control-border ps-3 text-ds-ink-secondary"
            >
              {block.lines.map((line, li) => (
                <p key={li} className="m-0">
                  {renderInline(line)}
                </p>
              ))}
            </div>
          )
        }

        if (block.kind === 'list') {
          return (
            <div key={index} className="flex flex-col gap-[5px]">
              {block.items.map((item, li) => (
                <div key={li} className="flex flex-row items-start gap-2">
                  <span
                    className={cn(
                      'font-semibold tabular-nums text-ds-ink-muted',
                      block.ordered ? 'min-w-6 text-end' : 'min-w-2.5 text-start',
                    )}
                  >
                    {block.ordered ? `${li + 1}.` : '•'}
                  </span>
                  <span className="flex-1">{renderInline(item)}</span>
                </div>
              ))}
            </div>
          )
        }

        return (
          <p key={index} className="m-0 whitespace-pre-wrap">
            {renderInline(block.text)}
          </p>
        )
      })}
    </div>
  )
}
