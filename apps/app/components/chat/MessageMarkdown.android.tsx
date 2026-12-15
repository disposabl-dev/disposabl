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
            {block}
          </p>
        )
      })}
    </div>
  )
}
