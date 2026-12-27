import { useState } from 'react'
import { uploadPendingAttachments } from '../../lib/attachments'
import { revokePreviewUri } from '../../lib/native'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import { ModalShell } from '../shared/ModalShell'
import { PromptComposer } from '../shared/PromptComposer'
import { useWorkspace } from '../shell/WorkspaceContext'

export function NewAppSheet() {
  const ws = useWorkspace()
  const [sending, setSending] = useState(false)
  if (!ws.newAppSheetOpen) return null

  return (
    <ModalShell
      open={ws.newAppSheetOpen}
      onOpenChange={ws.setNewAppSheetOpen}
      ariaLabel="New app"
      title="New app"
      closeLabel="Close"
      size="lg"
      scrollable
    >
      <PromptComposer
        variant="sheet"
        ariaLabel="Describe your app"
        sendLabel="Start building"
        sending={sending}
        onError={(m) => ws.showToast(m, 'error')}
        onSubmit={async (text, batch) => {
          setSending(true)
          try {
            const uploaded = batch.length
              ? await uploadPendingAttachments(batch, ws.generateUploadUrl)
              : []
            const res = await ws.sendChatMessage(text, uploaded)
            if (!ws.isDemo) batch.forEach((a) => revokePreviewUri(a.uri))
            ws.setNewAppSheetOpen(false)
            ws.setActiveTab('chat')
            if (res?.steered) ws.showToast('Queued — steering active build')
            return true
          } catch (err) {
            ws.showToast(
              err instanceof WorkspaceOfflineError ? err.message : 'Could not start build',
              'error',
            )
            return false
          } finally {
            setSending(false)
          }
        }}
      />
    </ModalShell>
  )
}
