import { Link, useParams } from 'one'
import { useQuery } from 'convex/react'
import { threadAppRef } from '../../lib/chat'
import { Chat } from '../../components/Chat'

export default function ThreadPage() {
  const { threadId } = useParams()
  const appId = useQuery(threadAppRef, typeof threadId === 'string' ? { threadId } : 'skip')
  if (typeof threadId !== 'string') return <p role="alert">Conversation unavailable.</p>
  if (appId === undefined) return <p role="status">Opening chat…</p>
  if (appId)
    return (
      <div className="page">
        <Link className="primary" href={`/apps/${appId}/chat`}>
          Open app chat
        </Link>
      </div>
    )
  return <Chat key={threadId} threadId={threadId} direct />
}
