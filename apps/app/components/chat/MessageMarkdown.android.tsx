import type { ReactNode } from 'react'

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index))
    }
    const token = match[0]
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} style={{ fontWeight: 680 }}>
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          style={{
            fontFamily: 'var(--app-font-mono)',
            fontSize: 13,
            padding: '1px 5px',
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

export function MessageMarkdown({ text }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  const blocks = text.split(/\n{2,}/)
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        fontSize: 15,
        lineHeight: 1.56,
        color: 'var(--ds-ink)',
        overflowWrap: 'anywhere',
      }}
    >
      {blocks.map((block, index) => {
        if (block.startsWith('```')) {
          const code = block.replace(/^```[^\n]*\n?/, '').replace(/```$/, '')
          return (
            <pre
              key={index}
              style={{
                margin: 0,
                padding: '10px 12px',
                borderRadius: 12,
                backgroundColor: 'var(--ds-surface-2)',
                border: '1px solid var(--ds-border)',
                fontSize: 13,
                lineHeight: 1.45,
                overflowX: 'auto',
              }}
            >
              <code>{code}</code>
            </pre>
          )
        }
        return (
          <p key={index} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {renderInline(block)}
          </p>
        )
      })}
    </div>
  )
}
