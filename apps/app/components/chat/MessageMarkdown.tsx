import { Markdown } from 'one/markdown'

export function MessageMarkdown({ text, streaming }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  return (
    <div
      style={{
        fontSize: 15,
        lineHeight: 1.56,
        color: 'var(--ds-ink)',
        overflowWrap: 'anywhere',
      }}
    >
      <Markdown source={text} streaming={streaming} />
    </div>
  )
}
