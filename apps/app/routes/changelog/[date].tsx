import { useParams } from 'one'
import { ChangelogView } from '../../components/changelog/ChangelogView'

export default function ChangelogDay() {
  const { date } = useParams<{ date: string }>()
  return <ChangelogView date={date ?? undefined} />
}
