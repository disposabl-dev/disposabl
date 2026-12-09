// Placeholder app library (S1 skeleton; S5 fills contents).

import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../../components/PlaceholderScreen'

export default function AppsIndex() {
  return (
    <PlaceholderScreen
      title="Apps"
      body="Your apps will be available here."
      maxWidth={CONTENT_WIDTHS.library}
    />
  )
}
