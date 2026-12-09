import { useParams } from 'one'
import { Chat } from '../../components/Chat'

export default function ThreadPage() {
  const { threadId } = useParams()
  if (typeof threadId !== 'string' || !threadId) return null
  return <Chat key={threadId} threadId={threadId} />
}
