// New-chat screen (S6): ChatView in "new" mode — its empty state renders
// the "What do you want to build?" heading.

import { ChatView } from '../../components/chat/ChatView'

export default function NewChat() {
  return <ChatView mode="new" />
}
