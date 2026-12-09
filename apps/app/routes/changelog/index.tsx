// Placeholder changelog timeline (S1 skeleton; S2 fills contents).

import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../../components/PlaceholderScreen'

export default function ChangelogIndex() {
  return (
    <PlaceholderScreen
      title="Changelog"
      body="Release history will be available here."
      testId="public-changelog"
      maxWidth={CONTENT_WIDTHS.changelog}
    />
  )
}
