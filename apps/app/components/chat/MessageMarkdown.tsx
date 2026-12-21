import { platform } from 'one'
import { Markdown } from 'one/markdown'
import { sanitizeMobileMarkdownLinks } from '../../lib/appDistribution'

const IS_STORE_MOBILE = platform === 'ios' || platform === 'android'

export function MessageMarkdown({ text, streaming }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  const source = IS_STORE_MOBILE ? sanitizeMobileMarkdownLinks(text) : text
  return (
    <div
      style={{
        fontSize: 15,
        lineHeight: 1.56,
        color: 'var(--ds-ink)',
        overflowWrap: 'anywhere',
      }}
    >
      <Markdown source={source} streaming={streaming} />
    </div>
  )
}
