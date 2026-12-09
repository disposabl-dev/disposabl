import './Chat.css'
import { Markdown } from 'one/markdown'

/**
 * Assistant reply rendering via one/markdown (web, iOS, macOS, Linux).
 * The Android variant lives in MessageMarkdown.android.tsx — see the
 * comment there.
 */
export function MessageMarkdown({
  source,
  streaming,
}: {
  source: string
  streaming?: boolean
}) {
  return <Markdown source={source} streaming={streaming} className="chat-markdown" />
}
