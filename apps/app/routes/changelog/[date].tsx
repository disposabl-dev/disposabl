// Placeholder single-day changelog screen (S1 skeleton; S2 fills contents).

import { useParams } from 'one'
import { CONTENT_WIDTHS } from '../../lib/tokens'
import { PlaceholderScreen } from '../../components/PlaceholderScreen'

export default function ChangelogDay() {
  const { date } = useParams<{ date: string }>()
  return (
    <PlaceholderScreen
      title={date ?? 'Changelog'}
      body="Changes for this day will be available here."
      maxWidth={CONTENT_WIDTHS.changelog}
    />
  )
}
