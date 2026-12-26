import { useAction, useMutation, useQuery } from 'convex/react'
import { useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { copyText, hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

type NotificationRequirementError = {
  code: 'google_cloud_not_connected' | 'apns_not_connected'
  platform: 'android' | 'ios'
  title: string
  message: string
  action: 'connect_google_cloud' | 'configure_apns'
  connectUrl?: string
  connectUrlError?: string
  cliCommand: string
  requiredFields?: string[]
}

type NotificationStatusPayload = {
  status: 'enabled' | 'disabled'
  enabled: boolean
  platforms: string[]
  checks: {
    web: { required: boolean; ready: boolean }
    android: { required: boolean; ready: boolean; email?: string }
    ios: { required: boolean; ready: boolean; teamId?: string }
  }
  errors: NotificationRequirementError[]
}

function demoNotificationStatus(app: AppItem): NotificationStatusPayload {
  const hasAndroid = app.platforms.includes('android')
  const hasIos = app.platforms.includes('ios')
  return {
    status: app.features?.includes('notifications') ? 'enabled' : 'disabled',
    enabled: Boolean(app.features?.includes('notifications')),
    platforms: app.platforms,
    checks: {
      web: { required: true, ready: true },
      android: { required: hasAndroid, ready: !hasAndroid },
      ios: { required: hasIos, ready: !hasIos },
    },
    errors: [],
  }
}

function NotificationsBody({
  status,
  liveMode,
  busy,
  actionErrors,
  requestError,
  onEnable,
  onDisable,
  onOpenConnections,
  onCopy,
}: {
  status: NotificationStatusPayload
  liveMode: boolean
  busy: boolean
  actionErrors: NotificationRequirementError[]
  requestError: string | null
  onEnable: () => void
  onDisable: () => void
  onOpenConnections: () => void
  onCopy: (value: string, label: string) => void
}) {
  const visibleErrors = status.enabled
    ? []
    : actionErrors.filter((err) =>
        err.platform === 'android' ? !status.checks.android.ready : !status.checks.ios.ready,
      )

  return (
    <div className="ds-col" style={{ gap: 14 }}>
      <div className="ds-settings-group">
        <div className="ds-settings-row">
          <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
            <Glyph name="bolt" size={18} color="var(--ds-ink)" />
            <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
              <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="ds-settings-row-title">Push Notifications</span>
                <span
                  className={`ds-status-pill ${status.enabled ? 'is-emerald' : 'is-neutral'}`}
                  data-testid="notifications-status"
                >
                  {status.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <span className="ds-settings-row-sub">
                {status.enabled
                  ? 'Notifications are enabled for this app.'
                  : 'Checks disposabl.json platforms and verifies required push connections.'}
              </span>
            </div>
          </div>
          {status.enabled ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              style={{ minHeight: 44 }}
              disabled={!liveMode || busy}
              onClick={onDisable}
            >
              {busy ? 'Updating…' : 'Disable'}
            </button>
          ) : (
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-sm"
              style={{ minHeight: 44 }}
              disabled={!liveMode || busy}
              onClick={onEnable}
            >
              {busy ? 'Checking…' : 'Enable Notifications'}
            </button>
          )}
        </div>

        <div className="ds-settings-editor" style={{ gap: 10 }}>
          <div className="ds-row-between" style={{ gap: 8 }}>
            <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
              <PlatformIcon platform="web" size={15} monochrome />
              <span style={{ fontSize: 13, color: 'var(--ds-ink)' }}>Web</span>
            </div>
            <span className="ds-status-pill is-emerald">Ready</span>
          </div>

          {status.checks.android.required ? (
            <div className="ds-row-between" style={{ gap: 8 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <PlatformIcon platform="android" size={15} monochrome />
                <span style={{ fontSize: 13, color: 'var(--ds-ink)' }}>
                  Android{' '}
                  {status.checks.android.email
                    ? `· ${status.checks.android.email}`
                    : '· Google Cloud OAuth'}
                </span>
              </div>
              <span
                className={`ds-status-pill ${status.checks.android.ready ? 'is-emerald' : 'is-neutral'}`}
              >
                {status.checks.android.ready ? 'Connected' : 'Not connected'}
              </span>
            </div>
          ) : null}

          {status.checks.ios.required ? (
            <div className="ds-row-between" style={{ gap: 8 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <PlatformIcon platform="ios" size={15} monochrome />
                <span style={{ fontSize: 13, color: 'var(--ds-ink)' }}>
                  iOS {status.checks.ios.teamId ? `· Team ${status.checks.ios.teamId}` : '· APNs'}
                </span>
              </div>
              <span
                className={`ds-status-pill ${status.checks.ios.ready ? 'is-emerald' : 'is-neutral'}`}
              >
                {status.checks.ios.ready ? 'Configured' : 'Not configured'}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {requestError ? (
        <div role="alert" className="ds-error-banner">
          <span style={{ fontSize: 12.5, color: 'var(--ds-error)' }}>{requestError}</span>
        </div>
      ) : null}

      {visibleErrors.map((err) => (
        <div key={err.code} role="alert" className="ds-error-banner">
          <div className="ds-col" style={{ gap: 8, flex: 1, minWidth: 0 }}>
            <div className="ds-row" style={{ gap: 6 }}>
              <PlatformIcon platform={err.platform} size={14} monochrome />
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-error)' }}>
                {err.title}
              </span>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)', lineHeight: 1.45 }}>
              {err.message}
            </span>
            {err.connectUrlError ? (
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {err.connectUrlError}
              </span>
            ) : null}
            <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {err.action === 'connect_google_cloud' && err.connectUrl ? (
                <>
                  <button
                    type="button"
                    className="ds-btn ds-primary-pill ds-pill-sm"
                    style={{ minHeight: 44 }}
                    onClick={() => {
                      hapticSelection()
                      void openExternalUrl(err.connectUrl!)
                    }}
                  >
                    <span>Connect Google Cloud</span>
                    <Glyph name="external" size={13} />
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill ds-pill-sm"
                    style={{ minHeight: 44 }}
                    onClick={() => onCopy(err.connectUrl!, 'Google Cloud link')}
                  >
                    <Glyph name="copy" size={13} />
                    <span>Copy link</span>
                  </button>
                </>
              ) : null}
              {err.action === 'configure_apns' ? (
                <button
                  type="button"
                  className="ds-btn ds-primary-pill ds-pill-sm"
                  style={{ minHeight: 44 }}
                  onClick={onOpenConnections}
                >
                  Configure APNs securely
                </button>
              ) : null}
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                style={{ minHeight: 44 }}
                onClick={() => onCopy(err.cliCommand, 'CLI command')}
              >
                <Glyph name="terminal" size={13} />
                <span>Copy CLI command</span>
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

function LiveAppNotificationsTab({ app, onClose }: { app: AppItem; onClose: () => void }) {
  const { openConnectionsModal, showToast } = useWorkspace()
  const appId = app._id as Id<'apps'>
  const status = useQuery(api.notifications.index.status, { appId })
  const enableAction = useAction(api.notifications.index.enable)
  const disableMutation = useMutation(api.notifications.index.disable)

  const [busy, setBusy] = useState(false)
  const [actionErrors, setActionErrors] = useState<NotificationRequirementError[]>([])
  const [requestError, setRequestError] = useState<string | null>(null)

  if (status === undefined) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        Loading notifications…
      </span>
    )
  }
  if (!status) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        Notification settings are unavailable.
      </span>
    )
  }

  const handleEnable = async () => {
    if (busy) return
    setBusy(true)
    setRequestError(null)
    try {
      const res = await enableAction({ appId })
      if (res.enabled) {
        setActionErrors([])
        hapticNotification('success')
        showToast('Notifications enabled', 'success')
      } else {
        setActionErrors(res.errors)
        hapticNotification('error')
      }
    } catch (err) {
      hapticNotification('error')
      setRequestError(settingsErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDisable = async () => {
    if (busy) return
    setBusy(true)
    setRequestError(null)
    try {
      await disableMutation({ appId })
      setActionErrors([])
      hapticSelection()
      showToast('Notifications disabled', 'neutral')
    } catch (err) {
      hapticNotification('error')
      setRequestError(settingsErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <NotificationsBody
      status={status}
      liveMode
      busy={busy}
      actionErrors={actionErrors}
      requestError={requestError}
      onEnable={() => void handleEnable()}
      onDisable={() => void handleDisable()}
      onOpenConnections={() => {
        onClose()
        openConnectionsModal('overview')
      }}
      onCopy={(value, label) => {
        void copyText(value)
        hapticSelection()
        showToast(`${label} copied`, 'success')
      }}
    />
  )
}

export function AppNotificationsTab({
  app,
  liveMode,
  onClose,
}: {
  app: AppItem
  liveMode: boolean
  onClose: () => void
}) {
  const { openConnectionsModal, showToast } = useWorkspace()
  if (liveMode) return <LiveAppNotificationsTab app={app} onClose={onClose} />
  return (
    <NotificationsBody
      status={demoNotificationStatus(app)}
      liveMode={false}
      busy={false}
      actionErrors={[]}
      requestError={null}
      onEnable={() => {}}
      onDisable={() => {}}
      onOpenConnections={() => {
        onClose()
        openConnectionsModal('overview')
      }}
      onCopy={(value, label) => {
        void copyText(value)
        showToast(`${label} copied`, 'success')
      }}
    />
  )
}
