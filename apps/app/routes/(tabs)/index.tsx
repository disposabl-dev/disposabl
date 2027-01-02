import { platform } from 'one'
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
        reserveBottomTabBar={platform === 'ios' && duo.posture === 'duo-tabletop'}
        showMobileCanvasOverlay={!duo.isSplit && !duo.canToggleSplit}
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
