import { useEffect, useState } from 'react'
import { Switch } from '@disposabl/kit/client/ui'
import { uploadPendingAttachments } from '../../lib/attachments'
import {
  hapticNotification,
  hapticSelection,
  openExternalUrl,
  revokePreviewUri,
} from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import { WorkspaceOfflineError } from '../../lib/workspaceData'
import { Glyph } from '../design/Icons'
import { ModalShell } from '../shared/ModalShell'
import { PromptComposer } from '../shared/PromptComposer'
import { ActionBtn, SettingGroup, SettingRow, useCopyToast } from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'

export function NewAppSheet() {
  const ws = useWorkspace()
  const copy = useCopyToast()
  const [sending, setSending] = useState(false)
  const [includeAnalytics, setIncludeAnalytics] = useState(false)
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthUrl, setOauthUrl] = useState<string | null>(null)
  const [oauthError, setOauthError] = useState<string | null>(null)
  const posthogConn = ws.connections.posthog ?? null

  useEffect(() => {
    if (posthogConn) {
      setOauthUrl(null)
      setOauthError(null)
      setOauthBusy(false)
    }
  }, [posthogConn])

  if (!ws.newAppSheetOpen) return null

  const openPostHogConnect = async () => {
    if (oauthBusy) return
    hapticSelection()
    setOauthBusy(true)
    setOauthError(null)
    let url: string | null = null
    try {
      const flow = await ws.connectProvider('posthog')
      url = flow?.url ?? null
      setOauthUrl(url)
      if (!url) {
        setOauthError('Could not start PostHog OAuth flow.')
        hapticNotification('error')
        return
      }
      await openExternalUrl(url)
    } catch (err) {
      setOauthUrl(url)
      setOauthError(settingsErrorMessage(err))
      hapticNotification('error')
    } finally {
      setOauthBusy(false)
    }
  }

  return (
    <ModalShell
      open={ws.newAppSheetOpen}
      onOpenChange={(open) => {
        if (!open) {
          setIncludeAnalytics(false)
          setOauthUrl(null)
          setOauthError(null)
          setOauthBusy(false)
        }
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
              setOauthUrl(null)
              setOauthError(null)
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
            subtitle="Off by default — automatically provisions during app creation when PostHog is connected."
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
          >
            {includeAnalytics ? (
              posthogConn ? (
                <div className="flex items-center gap-2 rounded-xl border border-ds-border bg-ds-surface-2 px-3 py-2 text-xs text-ds-ink">
                  <span
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ds-emerald-soft text-ds-emerald"
                    aria-hidden="true"
                  >
                    <Glyph name="check" size={10} />
                  </span>
                  <span className="min-w-0 truncate">
                    PostHog connected ({posthogConn.organizationName} ·{' '}
                    {posthogConn.region.toUpperCase()}) — will auto-provision during app creation.
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2 rounded-xl border border-ds-border bg-ds-surface-2 px-3 py-2.5">
                  <span className="text-xs leading-snug text-muted-foreground">
                    Connect PostHog now so your project, keys, and Convex streams provision
                    automatically during app creation.
                  </span>
                  {oauthError ? (
                    <span className="text-xs text-destructive">{oauthError}</span>
                  ) : null}
                  {oauthUrl && !oauthError ? (
                    <span className="text-xs text-muted-foreground" role="status">
                      Waiting for PostHog authorization — updates automatically once finished.
                    </span>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionBtn
                      variant="default"
                      endIcon="external"
                      disabled={oauthBusy}
                      onClick={() => void openPostHogConnect()}
                    >
                      {oauthBusy ? 'Opening…' : 'Connect PostHog'}
                    </ActionBtn>
                    {oauthUrl ? (
                      <ActionBtn
                        icon="copy"
                        disabled={oauthBusy}
                        onClick={() => copy(oauthUrl, 'PostHog OAuth link copied')}
                      >
                        Copy link
                      </ActionBtn>
                    ) : null}
                  </div>
                </div>
              )
            ) : null}
          </SettingRow>
        </SettingGroup>
      </div>
    </ModalShell>
  )
}
