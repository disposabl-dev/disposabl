import { useAction, useMutation, useQuery } from 'convex/react'
import { useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { copyText, hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { ApnsCredentialsForm } from './ApnsCredentialsForm'

const BADGE = {
  ready: ['Ready', 'success'],
  provisioning: ['Provisioning…', 'warning'],
  retry_wait: ['Retrying…', 'warning'],
  awaiting_connection: ['Not connected', 'secondary'],
  needs_attention: ['Needs attention', 'destructive'],
  disabled: ['Disabled', 'secondary'],
} as const
const BTN = 'min-h-11 sm:min-h-9'

function LiveAppNotificationsTab({ app }: { app: AppItem }) {
  const { connectProvider, showToast } = useWorkspaceActions()
  const appId = app._id as Id<'apps'>
  const status = useQuery(api.notifications.index.status, { appId })
  const account = useQuery(api.connections.index.get, {})
  const enableAction = useAction(api.notifications.index.enable)
  const disableMutation = useMutation(api.notifications.index.disable)
  const [busy, setBusy] = useState(false)
  const [connectingGc, setConnectingGc] = useState(false)
  const [oauth, setOauth] = useState<{ connectUrl?: string; connectUrlError?: string } | null>(null)
  const [reqErr, setReqErr] = useState<string | null>(null)

  if (!status) {
    return (
      <span className="py-3 text-xs text-muted-foreground">
        {status === undefined ? 'Loading notifications…' : 'Notification settings unavailable.'}
      </span>
    )
  }

  const copy = (value: string, label: string) => {
    void copyText(value)
    hapticSelection()
    showToast(`${label} copied`, 'success')
  }

  const openGoogleCloud = async (existingUrl?: string) => {
    hapticSelection()
    if (existingUrl) return void openExternalUrl(existingUrl)
    if (connectingGc) return
    setConnectingGc(true)
    try {
      const flow = await connectProvider('googleCloud')
      if (flow?.url) {
        setOauth({ connectUrl: flow.url })
        await openExternalUrl(flow.url)
      }
    } catch (err) {
      setOauth({ connectUrlError: settingsErrorMessage(err) })
    } finally {
      setConnectingGc(false)
    }
  }

  const run = async (mode: 'enable' | 'disable') => {
    if (busy) return
    setBusy(true)
    setReqErr(null)
    try {
      if (mode === 'enable') {
        const res = await enableAction({ appId })
        const gc = res.errors.find((e) => e.code === 'google_cloud_not_connected')
        setOauth(gc ? { connectUrl: gc.connectUrl, connectUrlError: gc.connectUrlError } : null)
        hapticNotification(res.enabled ? 'success' : 'error')
        if (res.enabled) showToast('Notifications enabled', 'success')
      } else {
        await disableMutation({ appId })
        setOauth(null)
        hapticSelection()
        showToast('Notifications disabled', 'neutral')
      }
    } catch (err) {
      hapticNotification('error')
      setReqErr(settingsErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const rows: Array<
    readonly [
      'web' | 'android' | 'ios',
      string,
      readonly [string, 'success' | 'warning' | 'destructive' | 'secondary'],
    ]
  > = [
    [
      'web',
      'Web',
      status.providers.web.state === 'ready' ? BADGE.ready : (['Available', 'secondary'] as const),
    ],
    ...(status.platforms.includes('android')
      ? [
          [
            'android',
            `Android · ${status.androidPush?.projectId ?? status.account.googleCloudEmail ?? 'Google Cloud OAuth'}`,
            BADGE[status.providers.androidPush.state],
          ] as const,
        ]
      : []),
    ...(status.platforms.includes('ios')
      ? [
          [
            'ios',
            `iOS · ${status.applePush?.bundleId ?? (status.account.apnsTeamId ? `Team ${status.account.apnsTeamId}` : 'APNs')}`,
            BADGE[status.providers.applePush.state],
          ] as const,
        ]
      : []),
  ]
  const errors = status.enabled
    ? []
    : status.errors.map((e) =>
        e.code === 'google_cloud_not_connected' && !e.connectUrl && oauth ? { ...e, ...oauth } : e,
      )
  const actionLabel = busy
    ? status.enabled
      ? 'Updating…'
      : 'Enabling…'
    : status.enabled
      ? 'Disable'
      : 'Enable Notifications'

  return (
    <div className="ds-col" style={{ gap: 14 }}>
      <div className="ds-settings-group">
        <div className="ds-settings-row">
          <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
            <Glyph name="bolt" size={18} color="var(--ds-ink)" />
            <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
              <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="ds-settings-row-title">Push Notifications</span>
                <Badge variant={status.enabled ? 'success' : 'secondary'}>
                  {status.enabled ? 'Enabled' : 'Disabled'}
                </Badge>
              </div>
              <span className="ds-settings-row-sub">
                {status.enabled
                  ? 'Push notifications are enabled and provisioned.'
                  : 'Checks disposabl.json platforms, verifies credentials, and provisions push automatically.'}
              </span>
            </div>
          </div>
          <Button
            type="button"
            variant={status.enabled ? 'outline' : 'default'}
            size="sm"
            className={BTN}
            disabled={busy}
            onClick={() => void run(status.enabled ? 'disable' : 'enable')}
          >
            {actionLabel}
          </Button>
        </div>
        <div className="ds-settings-editor" style={{ gap: 10 }}>
          {rows.map(([key, label, [text, variant]]) => (
            <div key={key} className="ds-row-between" style={{ gap: 8 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <PlatformIcon platform={key} size={15} monochrome />
                <span className="truncate text-sm text-foreground">{label}</span>
              </div>
              <Badge variant={variant}>{text}</Badge>
            </div>
          ))}
        </div>
      </div>

      {reqErr ? (
        <div role="alert" className="ds-error-banner">
          <span className="text-xs text-destructive">{reqErr}</span>
        </div>
      ) : null}

      {errors.map((err) => (
        <div key={`${err.platform}-${err.code}`} role="alert" className="ds-error-banner">
          <div className="ds-col" style={{ gap: 10, flex: 1, minWidth: 0 }}>
            <div className="ds-row" style={{ gap: 6 }}>
              <PlatformIcon platform={err.platform} size={14} monochrome />
              <span className="text-sm font-medium text-destructive">{err.title}</span>
            </div>
            <span className="text-xs text-muted-foreground">{err.message}</span>
            {err.connectUrlError ? (
              <span className="text-xs text-muted-foreground">{err.connectUrlError}</span>
            ) : null}
            {err.action === 'configure_apns' && account !== undefined ? (
              <ApnsCredentialsForm
                saved={account.apns ?? null}
                compact
                onSaved={() => void run('enable')}
              />
            ) : null}
            <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {err.action === 'connect_google_cloud' ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    className={BTN}
                    disabled={connectingGc}
                    onClick={() => void openGoogleCloud(err.connectUrl)}
                  >
                    {connectingGc ? 'Opening…' : 'Connect Google Cloud'}{' '}
                    <Glyph name="external" size={13} />
                  </Button>
                  {err.connectUrl ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={BTN}
                      onClick={() => copy(err.connectUrl!, 'OAuth link')}
                    >
                      <Glyph name="copy" size={13} /> Copy link
                    </Button>
                  ) : null}
                </>
              ) : null}
              {err.action === 'retry' ? (
                <Button
                  type="button"
                  size="sm"
                  className={BTN}
                  disabled={busy}
                  onClick={() => void run('enable')}
                >
                  Retry
                </Button>
              ) : null}
              {err.cliCommand ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={BTN}
                  onClick={() => copy(err.cliCommand!, 'CLI command')}
                >
                  <Glyph name="terminal" size={13} /> Copy CLI
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

export function AppNotificationsTab({ app, liveMode }: { app: AppItem; liveMode: boolean }) {
  return liveMode ? (
    <LiveAppNotificationsTab app={app} />
  ) : (
    <div className="ds-settings-group">
      <div className="ds-settings-row">
        <div className="ds-col" style={{ gap: 2 }}>
          <span className="ds-settings-row-title">Push Notifications</span>
          <span className="ds-settings-row-sub">
            Sign in to configure and provision push notifications.
          </span>
        </div>
        <Badge variant="secondary">Disabled</Badge>
      </div>
    </div>
  )
}
