import { ChatScreen } from '../../components/chat/ChatScreen'
import { useWorkspaceActions } from '../../components/shell/WorkspaceContext'
import { TabPage, useDuoState } from '../../components/shell/WorkspaceShell'

export default function IndexTab() {
  const duo = useDuoState()
  const { setPreviewSheetOpen } = useWorkspaceActions()
  return (
    <TabPage tab="chat">
      <ChatScreen
        compact={duo.isSplit}
        onOpenSplit={
          duo.isSplit
            ? undefined
            : duo.canToggleSplit
              ? duo.openSplit
              : () => setPreviewSheetOpen(true)
        }
      />
    </TabPage>
  )
}
