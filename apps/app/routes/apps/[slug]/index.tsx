// Placeholder app detail screen (S1 skeleton; S7 fills contents).

import { useParams } from 'one'
import { CONTENT_WIDTHS } from '../../../lib/tokens'
import { PlaceholderScreen } from '../../../components/PlaceholderScreen'

export default function AppDetail() {
  const { slug } = useParams<{ slug: string }>()
  return (
    <PlaceholderScreen
      title={`${slug} App`}
      body="App details and previews will be available here."
      maxWidth={CONTENT_WIDTHS.detail}
    />
  )
}
