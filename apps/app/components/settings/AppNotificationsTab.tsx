import { useAction, useMutation, useQuery } from 'convex/react'
import { useState } from 'react'
import { Badge } from '@disposabl/kit/client/ui'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import {
  ActionBtn,
  AlertBox,
  SettingGroup,
  SettingRow,
  useBusyTask,
  useCopyToast,
} from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { ApnsCredentialsForm } from './ApnsCredentialsForm'

const BADGE = {
  ready: ['Ready', 'success'],
  provisioning: ['Provisioning…', 'warning'],
  retry_wait: ['Retrying…', 'warning'],
  awaiting_connection: ['Not connected', 'secondary'],
  needs_attention: ['Needs attention', 'destructive'],
  disabled: ['Disabled', 'secondary'],
} as const

function LiveAppNotificationsTab({ app }: { app: AppItem }) {
  const { connectProvider, showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const { isBusy, errs, run } = useBusyTask<'req'>()
  const appId = app._id as Id<'apps'>
  const status = useQuery(api.notifications.index.status, { appId })
  const account = useQuery(api.connections.index.get, {})
  const enable = useAction(api.notifications.index.enable)
  const disable = useMutation(api.notifications.index.disable)
  const [oauth, setOauth] = useState<{ connectUrl?: string; connectUrlError?: string } | null>(null)

  if (!status)
    return (
      <span className="py-3 text-xs text-muted-foreground">
        {status === undefined ? 'Loading notifications…' : 'Notification settings unavailable.'}
      </span>
    )

  const openGc = (existingUrl?: string) => {
    hapticSelection()
    if (existingUrl) return void openExternalUrl(existingUrl)
    void run('gc', async () => {
      try {
        const flow = await connectProvider('googleCloud')
        if (flow?.url) {
          setOauth({ connectUrl: flow.url })
          await openExternalUrl(flow.url)
        }
      } catch (err) {
        setOauth({ connectUrlError: settingsErrorMessage(err) })
      }
    })
  }

  const toggle = (mode: 'enable' | 'disable') =>
    void run(
      'toggle',
      async () => {
        if (mode === 'enable') {
          const res = await enable({ appId })
          const gc = res.errors.find((e) => e.code === 'google_cloud_not_connected')
          setOauth(gc ? { connectUrl: gc.connectUrl, connectUrlError: gc.connectUrlError } : null)
          hapticNotification(res.enabled ? 'success' : 'error')
          if (res.enabled) showToast('Notifications enabled', 'success')
        } else {
          await disable({ appId })
          setOauth(null)
          hapticSelection()
          showToast('Notifications disabled', 'neutral')
        }
      },
      { slot: 'req' },
    )

  const busy = isBusy('toggle')
  const gcBusy = isBusy('gc')
  const rows = [
    [
      'web',
      'Web',
      status.providers.web.state === 'ready' ? BADGE.ready : (['Available', 'secondary'] as const),
    ] as const,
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

  return (
    <div className="flex flex-col gap-3.5">
      <SettingGroup>
        <SettingRow
          icon={<Glyph name="bolt" size={18} color="var(--ds-ink)" />}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>Push Notifications</span>
              <Badge variant={status.enabled ? 'success' : 'secondary'}>
                {status.enabled ? 'Enabled' : 'Disabled'}
              </Badge>
            </span>
          }
          subtitle={
            status.enabled
              ? 'Push notifications are enabled and provisioned.'
              : 'Checks disposabl.json platforms, verifies credentials, and provisions push automatically.'
          }
          trailing={
            <ActionBtn
              variant={status.enabled ? 'outline' : 'default'}
              disabled={busy}
              onClick={() => toggle(status.enabled ? 'disable' : 'enable')}
            >
              {busy
                ? status.enabled
                  ? 'Updating…'
                  : 'Enabling…'
                : status.enabled
                  ? 'Disable'
                  : 'Enable Notifications'}
            </ActionBtn>
          }
        >
          <div className="flex flex-col gap-2.5">
            {rows.map(([key, label, [text, variant]]) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <PlatformIcon platform={key} size={15} />
                  <span className="truncate text-sm text-foreground">{label}</span>
                </div>
                <Badge variant={variant}>{text}</Badge>
              </div>
            ))}
          </div>
        </SettingRow>
      </SettingGroup>

      {errs.req ? <AlertBox>{errs.req}</AlertBox> : null}

      {errors.map((err) => (
        <AlertBox
          key={`${err.platform}-${err.code}`}
          className="border-transparent bg-ds-error-soft p-3 text-foreground"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <div className="flex items-center gap-1.5">
              <PlatformIcon platform={err.platform} size={14} />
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
                onSaved={() => toggle('enable')}
              />
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {err.action === 'connect_google_cloud' ? (
                <>
                  <ActionBtn
                    variant="default"
                    endIcon="external"
                    disabled={gcBusy}
                    onClick={() => openGc(err.connectUrl)}
                  >
                    {gcBusy ? 'Opening…' : 'Connect Google Cloud'}
                  </ActionBtn>
                  {err.connectUrl ? (
                    <ActionBtn
                      icon="copy"
                      onClick={() => copy(err.connectUrl!, 'OAuth link copied')}
                    >
                      Copy link
                    </ActionBtn>
                  ) : null}
                </>
              ) : null}
              {err.action === 'retry' ? (
                <ActionBtn variant="default" disabled={busy} onClick={() => toggle('enable')}>
                  Retry
                </ActionBtn>
              ) : null}
              {err.cliCommand ? (
                <ActionBtn
                  icon="terminal"
                  onClick={() => copy(err.cliCommand!, 'CLI command copied')}
                >
                  Copy CLI
                </ActionBtn>
              ) : null}
            </div>
          </div>
        </AlertBox>
      ))}
    </div>
  )
}

export const AppNotificationsTab = ({ app, liveMode }: { app: AppItem; liveMode: boolean }) =>
  liveMode ? (
    <LiveAppNotificationsTab app={app} />
  ) : (
    <SettingGroup>
      <SettingRow
        title="Push Notifications"
        subtitle="Sign in to configure and provision push notifications."
        trailing={<Badge variant="secondary">Disabled</Badge>}
      />
    </SettingGroup>
  )
