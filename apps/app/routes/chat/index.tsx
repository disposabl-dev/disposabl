// Placeholder new-chat screen (S1 skeleton; S6 fills contents).

import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../../components/PlaceholderScreen'

export default function NewChat() {
  return (
    <PlaceholderScreen
      title="New chat"
      body="Start a new chat here."
      maxWidth={CONTENT_WIDTHS.chat}
    />
  )
}
