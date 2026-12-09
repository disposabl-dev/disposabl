// Shared placeholder for the four legal routes (S1 skeleton; S2 ports the
// real legal content from Exact's legal-content.ts).

import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../PlaceholderScreen'

export function LegalPlaceholder({ heading }: { heading: string }) {
  return (
    <PlaceholderScreen
      title={heading}
      body={`${heading} — legal document content will appear here.`}
      testId="public-legal"
      maxWidth={CONTENT_WIDTHS.legal}
    />
  )
}
