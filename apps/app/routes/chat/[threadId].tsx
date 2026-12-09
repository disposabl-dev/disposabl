// Placeholder thread chat screen (S1 skeleton; S6 fills contents).

import { useParams } from 'one'
import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../../components/PlaceholderScreen'

export default function ThreadChat() {
  const { threadId } = useParams<{ threadId: string }>()
  return (
    <PlaceholderScreen
      title={`Thread ${threadId}`}
      body="This chat will be available here."
      maxWidth={CONTENT_WIDTHS.chat}
    />
  )
}
