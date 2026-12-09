// App chat screen (S6): ChatView in "app" mode for the slug's app.

import { useParams } from 'one'
import { ChatView } from '../../../components/chat/ChatView'

export default function AppChat() {
  const { slug } = useParams<{ slug: string }>()
  return <ChatView mode="app" {...(slug ? { slug } : {})} />
}
