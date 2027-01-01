import { platform } from 'one'
import { Markdown } from 'one/markdown'
import { isDirectMobileDownloadUrl, sanitizeMobileMarkdownLinks } from '../../lib/appDistribution'
import { hapticSelection, openExternalUrl } from '../../lib/native'

const IS_STORE_MOBILE = platform === 'ios' || platform === 'android'

export function MessageMarkdown({ text, streaming }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  const source = IS_STORE_MOBILE ? sanitizeMobileMarkdownLinks(text) : text
  return (
    <div className="min-w-0 max-w-full wrap-anywhere text-[15px] leading-[1.56] text-ds-ink">
      <Markdown
        source={source}
        streaming={streaming}
        onLinkPress={
          IS_STORE_MOBILE
            ? (url) => {
                const trimmed = url.trim()
                if (!/^https?:\/\//i.test(trimmed) || isDirectMobileDownloadUrl(trimmed)) return
                hapticSelection()
                void openExternalUrl(trimmed)
              }
            : undefined
        }
      />
    </div>
  )
}
