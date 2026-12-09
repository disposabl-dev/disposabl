// Placeholder app chat screen (S1 skeleton; S6 fills contents).

import { useParams } from 'one'
import { CONTENT_WIDTHS } from '../../../lib/tokens'
import { PlaceholderScreen } from '../../../components/PlaceholderScreen'

export default function AppChat() {
  const { slug } = useParams<{ slug: string }>()
  return (
    <PlaceholderScreen
      title="App chat"
      body={`Chat with ${slug} will be available here.`}
      maxWidth={CONTENT_WIDTHS.chat}
    />
  )
}
