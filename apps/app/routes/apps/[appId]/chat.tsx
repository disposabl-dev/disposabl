import { useParams } from 'one'
import { useQuery } from 'convex/react'
import { appRef } from '../../../hooks/useProjects'
import { appThreadRef } from '../../../lib/chat'
import { Chat } from '../../../components/Chat'

export default function AppChat() {
  const { appId } = useParams()
  const args = typeof appId === 'string' ? { appId } : 'skip'
  const app = useQuery(appRef, args)
  const threadId = useQuery(appThreadRef, args)
  if (args === 'skip' || app === null) return <p role="alert">App unavailable.</p>
  if (!app || threadId === undefined) return <p role="status">Opening chat…</p>
  return <Chat key={app._id} app={app} threadId={threadId ?? undefined} />
}
