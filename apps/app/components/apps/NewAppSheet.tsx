import { useState } from 'react'
import { Switch } from '@disposabl/kit/client/ui'
import { uploadPendingAttachments } from '../../lib/attachments'
import { hapticSelection, revokePreviewUri } from '../../lib/native'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
import { PromptComposer } from '../shared/PromptComposer'
import { SettingGroup, SettingRow } from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'

export function NewAppSheet() {
  const ws = useWorkspace()
  const [sending, setSending] = useState(false)
  const [includeAnalytics, setIncludeAnalytics] = useState(false)
  if (!ws.newAppSheetOpen) return null

  return (
    <ModalShell
      open={ws.newAppSheetOpen}
      onOpenChange={(open) => {
        if (!open) setIncludeAnalytics(false)
        ws.setNewAppSheetOpen(open)
      }}
      ariaLabel="New app"
      title="New app"
      closeLabel="Close"
      size="lg"
      scrollable
    >
      <div className="flex flex-col gap-3">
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
              const finalText = includeAnalytics
                ? `${text}\n\nFeatures: include PostHog analytics ("analytics" feature).`
                : text
              const res = await ws.sendChatMessage(finalText, uploaded)
              if (!ws.isDemo) batch.forEach((a) => revokePreviewUri(a.uri))
              setIncludeAnalytics(false)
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
        <SettingGroup>
          <SettingRow
            icon={<Glyph name="analytics" size={16} color="var(--muted-foreground)" />}
            title="Include PostHog analytics"
            subtitle="Off by default — you can also enable analytics anytime after your app is live."
            trailing={
              <Switch
                aria-label="Include PostHog analytics"
                checked={includeAnalytics}
                onCheckedChange={(checked) => {
                  hapticSelection()
                  setIncludeAnalytics(checked)
                }}
              />
            }
          />
        </SettingGroup>
      </div>
    </ModalShell>
  )
}
