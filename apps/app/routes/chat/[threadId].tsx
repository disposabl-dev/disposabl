// Thread chat screen (S6): ChatView in "thread" mode.

import { useParams } from 'one'
import { ChatView } from '../../components/chat/ChatView'

export default function ThreadChat() {
  const { threadId } = useParams<{ threadId: string }>()
  return <ChatView mode="thread" {...(threadId ? { threadId } : {})} />
}
