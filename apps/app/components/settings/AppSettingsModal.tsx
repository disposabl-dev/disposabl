import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { ModalClose } from '../ui/modal-close'
import { Segmented } from '../ui/segmented'
import { useAction, useQuery } from 'convex/react'
import { platform } from 'one'
import { Dialog, SafeArea, Scroll, Switch } from 'one/ui'
import { useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { copyText, hapticNotification, hapticSelection } from '../../lib/native'
import {
  extractGoogleFromJson,
  getDemoAppSettingsPayload,
  maskClientId,
  settingsErrorMessage,
  type AppSettingsPayload,
  type LiveAuthCheckResult,
  type SecretTarget,
} from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

type SettingsTab = 'secrets' | 'auth' | 'general'

function CopyRow({
  label,
  value,
  onCopy,
}: {
  label: string
  value: string
  onCopy: (val: string, label: string) => void
}) {
  return (
    <div className="ds-settings-copy-row">
      <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ds-ink-muted)' }}>
          {label}
        </span>
        <span className="ds-mono ds-truncate" style={{ fontSize: 12.5, color: 'var(--ds-ink)' }}>
          {value}
        </span>
      </div>
      <button
        type="button"
        className="ds-btn ds-ghost-icon"
        aria-label={`Copy ${label}`}
        onClick={() => onCopy(value, label)}
        style={{ width: 32, height: 32, minWidth: 32, minHeight: 32 }}
      >
        <Glyph name="copy" size={14} color="var(--ds-ink-secondary)" />
      </button>
    </div>
  )
}

type AppSettingsActions = {
  configureAuth: (args: {
    appId: Id<'apps'> | Id<'v2Apps'>
    provider: 'apple' | 'google'
    enabled: boolean
    servicesId?: string
    googleMode?: 'account' | 'custom'
    clientId?: string
    clientSecret?: string
    clientSecretJson?: string
  }) => Promise<{ syncedVars: string[] }>
  checkLiveAuth: (args: { appId: Id<'apps'> | Id<'v2Apps'> }) => Promise<LiveAuthCheckResult>
  setSecret: (args: {
    appId: Id<'apps'> | Id<'v2Apps'>
    name: string
    value: string
    target: SecretTarget
    sync: boolean
  }) => Promise<unknown>
  removeSecret: (args: {
    appId: Id<'apps'> | Id<'v2Apps'>
    name: string
    syncRemote: boolean
  }) => Promise<unknown>
  syncApp: (args: { appId: Id<'apps'> | Id<'v2Apps'> }) => Promise<{
    githubSynced: string[]
    convexSynced: string[]
    derivedSynced: string[]
    customSynced: string[]
  }>
}

function AppSettingsContent({
  app,
  payload,
  liveMode,
  actions,
  onClose,
  showDangerZone = false,
}: {
  app: AppItem
  payload: AppSettingsPayload
  liveMode: boolean
  actions?: AppSettingsActions
  onClose: () => void
  showDangerZone?: boolean
}) {
  const {
    openConnectionsModal,
    openDomainsSheet,
    openPublishSheet,
    deleteApp,
    selectApp,
    showToast,
  } = useWorkspace()

  const [tab, setTab] = useState<SettingsTab>('secrets')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // Apple auth state
  const [appleServicesId, setAppleServicesId] = useState(
    payload.auth.apple.usesAccountDefault ? '' : (payload.auth.apple.servicesId ?? ''),
  )
  const [appleBusy, setAppleBusy] = useState(false)
  const [appleError, setAppleError] = useState<string | null>(null)

  // Google auth state
  const [googleMode, setGoogleMode] = useState<'account' | 'custom'>(payload.auth.google.mode)
  const [googleJson, setGoogleJson] = useState('')
  const [googleClientId, setGoogleClientId] = useState('')
  const [googleClientSecret, setGoogleClientSecret] = useState('')
  const [googleBusy, setGoogleBusy] = useState(false)
  const [googleError, setGoogleError] = useState<string | null>(null)

  // Live verify state
  const [checkingLive, setCheckingLive] = useState(false)
  const [liveResult, setLiveResult] = useState<LiveAuthCheckResult | null>(null)

  // Secrets state
  const [secretName, setSecretName] = useState('')
  const [secretValue, setSecretValue] = useState('')
  const [secretTarget, setSecretTarget] = useState<SecretTarget>('convex')
  const [secretBusy, setSecretBusy] = useState(false)
  const [secretError, setSecretError] = useState<string | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [showSystemSecrets, setShowSystemSecrets] = useState(false)

  const appId = app._id as Id<'apps'>
  const customSecrets = payload.secrets.filter((s) => s.category === 'custom')
  const managedSecrets = payload.secrets.filter((s) => s.category !== 'custom')

  const handleCopy = (value: string, label: string) => {
    void copyText(value)
    hapticSelection()
    showToast(`${label} copied`, 'success')
  }

  const handleToggleApple = async (nextEnabled: boolean) => {
    if (!liveMode || !actions || appleBusy) return
    setAppleBusy(true)
    setAppleError(null)
    try {
      const res = await actions.configureAuth({
        appId,
        provider: 'apple',
        enabled: nextEnabled,
        servicesId: appleServicesId.trim() || undefined,
      })
      hapticNotification('success')
      showToast(
        nextEnabled
          ? `Apple Sign-In synced (${res.syncedVars.length} vars)`
          : 'Apple Sign-In disabled on Convex',
        'success',
      )
    } catch (err) {
      hapticNotification('error')
      setAppleError(settingsErrorMessage(err))
    } finally {
      setAppleBusy(false)
    }
  }

  const handleSaveApple = async () => {
    await handleToggleApple(true)
  }

  const handleToggleGoogle = async (nextEnabled: boolean) => {
    if (!liveMode || !actions || googleBusy) return
    setGoogleBusy(true)
    setGoogleError(null)
    try {
      const res = await actions.configureAuth({
        appId,
        provider: 'google',
        enabled: nextEnabled,
        googleMode,
        ...(googleMode === 'custom'
          ? {
              clientId: googleClientId.trim() || undefined,
              clientSecret: googleClientSecret.trim() || undefined,
              clientSecretJson: googleJson.trim() || undefined,
            }
          : {}),
      })
      hapticNotification('success')
      setGoogleClientSecret('')
      setGoogleJson('')
      showToast(
        nextEnabled
          ? `Google Sign-In synced (${res.syncedVars.length} vars)`
          : 'Google Sign-In disabled on Convex',
        'success',
      )
    } catch (err) {
      hapticNotification('error')
      setGoogleError(settingsErrorMessage(err))
    } finally {
      setGoogleBusy(false)
    }
  }

  const handleGoogleFileChange = async (e: { target: unknown }) => {
    const input = e.target as { files?: ArrayLike<File>; value?: string } | null
    const file = input?.files?.[0]
    if (!file) return
    const text = await file.text()
    setGoogleJson(text.trim())
    const parsed = extractGoogleFromJson(text)
    if (parsed) {
      setGoogleClientId(parsed.clientId)
      setGoogleClientSecret(parsed.clientSecret)
      setGoogleMode('custom')
      setGoogleError(null)
    } else {
      setGoogleError('Could not find web.client_id and web.client_secret in this JSON file.')
    }
    if (input) input.value = ''
  }

  const handleCheckLive = async () => {
    if (!liveMode || !actions || checkingLive) return
    setCheckingLive(true)
    hapticSelection()
    try {
      const res = await actions.checkLiveAuth({ appId })
      setLiveResult(res)
      if (!res.ok) showToast(res.error || 'Could not reach live app auth', 'error')
    } catch (err) {
      showToast(settingsErrorMessage(err), 'error')
    } finally {
      setCheckingLive(false)
    }
  }

  const handleAddSecret = async () => {
    if (!liveMode || !actions || secretBusy) return
    const name = secretName.trim().toUpperCase()
    const value = secretValue
    if (!name || !value) {
      setSecretError('Enter both a secret name and value.')
      return
    }
    setSecretBusy(true)
    setSecretError(null)
    try {
      await actions.setSecret({ appId, name, value, target: secretTarget, sync: true })
      hapticNotification('success')
      setSecretName('')
      setSecretValue('')
      showToast(`${name} saved and synced`, 'success')
    } catch (err) {
      hapticNotification('error')
      setSecretError(settingsErrorMessage(err))
    } finally {
      setSecretBusy(false)
    }
  }

  const handleRemoveSecret = async (name: string) => {
    if (!liveMode || !actions || secretBusy) return
    setSecretBusy(true)
    setSecretError(null)
    try {
      await actions.removeSecret({ appId, name, syncRemote: true })
      hapticSelection()
      showToast(`${name} removed`, 'neutral')
    } catch (err) {
      setSecretError(settingsErrorMessage(err))
    } finally {
      setSecretBusy(false)
    }
  }

  const handleSyncAll = async () => {
    if (!liveMode || !actions || syncingAll) return
    setSyncingAll(true)
    hapticSelection()
    try {
      const res = await actions.syncApp({ appId })
      const total = new Set([...res.githubSynced, ...res.convexSynced]).size
      hapticNotification('success')
      showToast(
        total > 0 ? `Synced ${total} secrets & connections` : 'Already up to date',
        'success',
      )
    } catch (err) {
      hapticNotification('error')
      showToast(settingsErrorMessage(err), 'error')
    } finally {
      setSyncingAll(false)
    }
  }

  const handleDeleteApp = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await deleteApp(app._id)
      setDeleteOpen(false)
      selectApp(null, true)
      showToast(`Deleted ${app.name}`, 'neutral')
    } catch {
      showToast('Could not delete app', 'error')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="ds-col" style={{ gap: 16 }}>
      <Segmented
        aria-label="App settings sections"
        value={tab}
        options={[
          {
            value: 'secrets',
            label: customSecrets.length ? `Secrets (${customSecrets.length})` : 'Secrets',
          },
          { value: 'auth', label: 'Sign-In' },
          { value: 'general', label: 'General' },
        ]}
        onChange={setTab}
      />

      {tab === 'auth' ? (
        <div className="ds-col" style={{ gap: 16 }}>
          <div className="ds-row-between" style={{ gap: 8 }}>
            <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {liveResult?.ok ? (
                <>
                  <span
                    className={`ds-publish-pill ${liveResult.apple ? 'is-live' : 'is-neutral'}`}
                  >
                    Apple: {liveResult.apple ? 'Live' : 'Off'}
                  </span>
                  <span
                    className={`ds-publish-pill ${liveResult.google ? 'is-live' : 'is-neutral'}`}
                  >
                    Google: {liveResult.google ? 'Live' : 'Off'}
                  </span>
                </>
              ) : (
                <span style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}>
                  Changes sync straight to this app’s Convex deployment.
                </span>
              )}
            </div>
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              disabled={!liveMode || checkingLive}
              onClick={() => void handleCheckLive()}
            >
              <Glyph name="refresh" size={13} />
              <span>{checkingLive ? 'Checking…' : 'Verify live'}</span>
            </button>
          </div>

          <div className="ds-settings-group">
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <PlatformIcon platform="ios" size={18} monochrome />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Sign in with Apple</span>
                  <span className="ds-settings-row-sub">
                    {payload.accountConnections.apple
                      ? `Account Team ${payload.accountConnections.apple.teamId} · Key ${payload.accountConnections.apple.keyId}`
                      : 'Needs Apple Sign-In key in Connections'}
                  </span>
                </div>
              </div>
              <Switch.Root
                aria-label="Enable Sign in with Apple"
                disabled={!liveMode || appleBusy || !payload.accountConnections.apple}
                checked={payload.auth.apple.enabled}
                onCheckedChange={(next) => void handleToggleApple(next)}
              >
                <Switch.Thumb />
              </Switch.Root>
            </div>

            <div className="ds-settings-editor">
              {!payload.accountConnections.apple ? (
                <div className="ds-row-between" style={{ gap: 10 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                    Save your Team ID and .p8 key once in Account Connections to reuse across every
                    app.
                  </span>
                  <button
                    type="button"
                    className="ds-btn ds-primary-pill ds-pill-sm"
                    onClick={() => {
                      onClose()
                      openConnectionsModal('apple')
                    }}
                  >
                    Connect Apple
                  </button>
                </div>
              ) : (
                <>
                  <div className="ds-settings-field">
                    <span>
                      Services ID{' '}
                      {payload.accountConnections.apple.defaultServicesId
                        ? `(optional — defaults to ${payload.accountConnections.apple.defaultServicesId})`
                        : '(required)'}
                    </span>
                    <div className="ds-row" style={{ gap: 8 }}>
                      <input
                        type="text"
                        className="ds-settings-input ds-mono"
                        style={{ flex: 1 }}
                        placeholder={
                          payload.accountConnections.apple.defaultServicesId ||
                          `dev.${app.slug.replace(/[^a-z0-9]/gi, '')}.auth`
                        }
                        autoCapitalize="none"
                        value={appleServicesId}
                        onChange={(e) => setAppleServicesId(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ds-btn ds-primary-pill ds-pill-sm"
                        disabled={!liveMode || appleBusy}
                        onClick={() => void handleSaveApple()}
                      >
                        {appleBusy ? 'Syncing…' : 'Sync'}
                      </button>
                    </div>
                  </div>
                  <CopyRow
                    label="Apple Domain"
                    value={payload.callbacks.appleDomain}
                    onCopy={handleCopy}
                  />
                  <CopyRow
                    label="Apple Return URL"
                    value={payload.callbacks.appleReturnUrl}
                    onCopy={handleCopy}
                  />
                </>
              )}
              {appleError ? (
                <span role="alert" className="ds-settings-error">
                  {appleError}
                </span>
              ) : null}
            </div>
          </div>

          <div className="ds-settings-group">
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <Glyph name="globe" size={18} color="var(--ds-ink)" />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Sign in with Google</span>
                  <span className="ds-settings-row-sub">
                    {googleMode === 'account'
                      ? payload.accountConnections.google
                        ? `Account default · ${maskClientId(payload.accountConnections.google.clientId)}`
                        : 'Set account default or use app-specific credentials'
                      : payload.auth.google.hasSecret
                        ? 'Using app-specific Google OAuth client'
                        : 'Enter app-specific Client ID & Secret'}
                  </span>
                </div>
              </div>
              <Switch.Root
                aria-label="Enable Sign in with Google"
                disabled={!liveMode || googleBusy}
                checked={payload.auth.google.enabled}
                onCheckedChange={(next) => void handleToggleGoogle(next)}
              >
                <Switch.Thumb />
              </Switch.Root>
            </div>

            <div className="ds-settings-editor">
              <div className="ds-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="ds-btn ds-filter-chip is-xs"
                  aria-pressed={googleMode === 'account'}
                  onClick={() => {
                    hapticSelection()
                    setGoogleMode('account')
                    setGoogleError(null)
                  }}
                >
                  Account default
                </button>
                <button
                  type="button"
                  className="ds-btn ds-filter-chip is-xs"
                  aria-pressed={googleMode === 'custom'}
                  onClick={() => {
                    hapticSelection()
                    setGoogleMode('custom')
                    setGoogleError(null)
                  }}
                >
                  App-specific
                </button>
              </div>

              {googleMode === 'account' ? (
                payload.accountConnections.google ? (
                  <div className="ds-row-between" style={{ gap: 8 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                      Reuses your saved account Google OAuth client.
                    </span>
                    <button
                      type="button"
                      className="ds-btn ds-primary-pill ds-pill-sm"
                      disabled={!liveMode || googleBusy}
                      onClick={() => void handleToggleGoogle(true)}
                    >
                      {googleBusy ? 'Syncing…' : 'Sync'}
                    </button>
                  </div>
                ) : (
                  <div className="ds-row-between" style={{ gap: 8 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                      No account Google OAuth saved yet.
                    </span>
                    <button
                      type="button"
                      className="ds-btn ds-primary-pill ds-pill-sm"
                      onClick={() => {
                        onClose()
                        openConnectionsModal('google')
                      }}
                    >
                      Connect Google
                    </button>
                  </div>
                )
              ) : (
                <>
                  <div className="ds-settings-field">
                    <div className="ds-row-between">
                      <span>Google Cloud JSON (optional)</span>
                      {platform === 'web' ? (
                        <label className="ds-settings-file-btn">
                          <span>Upload JSON</span>
                          <input
                            type="file"
                            accept=".json,application/json"
                            style={{ display: 'none' }}
                            onChange={(e) => void handleGoogleFileChange(e)}
                          />
                        </label>
                      ) : null}
                    </div>
                    <textarea
                      className="ds-settings-textarea ds-mono"
                      rows={2}
                      placeholder="Paste client_secret_*.json to auto-fill"
                      value={googleJson}
                      onChange={(e) => {
                        const val = e.target.value
                        setGoogleJson(val)
                        const parsed = extractGoogleFromJson(val)
                        if (parsed) {
                          setGoogleClientId(parsed.clientId)
                          setGoogleClientSecret(parsed.clientSecret)
                          setGoogleError(null)
                        }
                      }}
                    />
                  </div>
                  <label className="ds-settings-field">
                    <span>Client ID</span>
                    <input
                      type="text"
                      className="ds-settings-input ds-mono"
                      placeholder="1234567890-xxx.apps.googleusercontent.com"
                      autoCapitalize="none"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                    />
                  </label>
                  <label className="ds-settings-field">
                    <span>Client Secret</span>
                    <input
                      type="password"
                      className="ds-settings-input ds-mono"
                      placeholder={
                        payload.auth.google.hasSecret ? 'Saved — enter to replace' : 'GOCSPX-…'
                      }
                      autoCapitalize="none"
                      value={googleClientSecret}
                      onChange={(e) => setGoogleClientSecret(e.target.value)}
                    />
                  </label>
                  <div className="ds-row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="ds-btn ds-primary-pill ds-pill-sm"
                      disabled={!liveMode || googleBusy}
                      onClick={() => void handleToggleGoogle(true)}
                    >
                      {googleBusy ? 'Syncing…' : 'Save & Sync Google'}
                    </button>
                  </div>
                </>
              )}

              <CopyRow
                label="Google Redirect URI"
                value={payload.callbacks.googleRedirectUri}
                onCopy={handleCopy}
              />

              {googleError ? (
                <span role="alert" className="ds-settings-error">
                  {googleError}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'secrets' ? (
        <div className="ds-col" style={{ gap: 14 }}>
          <div className="ds-row-between" style={{ gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}>
              Encrypted at rest with per-app keys and synced automatically.
            </span>
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              disabled={!liveMode || syncingAll}
              onClick={() => void handleSyncAll()}
            >
              <Glyph name="refresh" size={13} />
              <span>{syncingAll ? 'Syncing…' : 'Sync all'}</span>
            </button>
          </div>

          <div className="ds-settings-group">
            <div className="ds-settings-editor" style={{ borderTopWidth: 0 }}>
              <label className="ds-settings-field">
                <span>Variable name</span>
                <input
                  type="text"
                  className="ds-settings-input ds-mono"
                  placeholder="OPENAI_API_KEY"
                  autoCapitalize="characters"
                  value={secretName}
                  onChange={(e) => setSecretName(e.target.value.toUpperCase())}
                />
              </label>
              <label className="ds-settings-field">
                <span>Value</span>
                <input
                  type="password"
                  className="ds-settings-input ds-mono"
                  placeholder="Secret value"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                />
              </label>
              <div className="ds-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                <div className="ds-row" style={{ gap: 4 }}>
                  {(['convex', 'github', 'both'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      className="ds-btn ds-filter-chip is-xs"
                      aria-pressed={secretTarget === t}
                      onClick={() => setSecretTarget(t)}
                    >
                      {t === 'convex' ? 'Convex' : t === 'github' ? 'GitHub' : 'Both'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="ds-btn ds-primary-pill ds-pill-sm"
                  disabled={!liveMode || secretBusy || !secretName.trim() || !secretValue}
                  onClick={() => void handleAddSecret()}
                >
                  {secretBusy ? 'Saving…' : 'Save & Sync'}
                </button>
              </div>
              {secretError ? (
                <span role="alert" className="ds-settings-error">
                  {secretError}
                </span>
              ) : null}
            </div>
          </div>

          {customSecrets.length > 0 ? (
            <div className="ds-settings-group">
              {customSecrets.map((item) => (
                <div key={item._id} className="ds-settings-row">
                  <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                    <span className="ds-settings-row-title ds-mono ds-truncate">{item.name}</span>
                    <span className="ds-settings-row-sub ds-mono ds-tabular">{item.target}</span>
                  </div>
                  <button
                    type="button"
                    className="ds-btn ds-ghost-icon"
                    aria-label={`Remove ${item.name}`}
                    disabled={!liveMode || secretBusy}
                    onClick={() => void handleRemoveSecret(item.name)}
                    style={{ width: 32, height: 32, minWidth: 32, minHeight: 32 }}
                  >
                    <Glyph name="trash" size={14} color="var(--ds-error)" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', paddingInline: 4 }}>
              No custom secrets added yet.
            </span>
          )}

          {managedSecrets.length > 0 ? (
            <div className="ds-col" style={{ gap: 6 }}>
              <button
                type="button"
                className="ds-btn"
                aria-expanded={showSystemSecrets}
                onClick={() => setShowSystemSecrets((v) => !v)}
                style={{
                  alignSelf: 'flex-start',
                  gap: 6,
                  padding: '4px 6px',
                  fontSize: 12.5,
                  color: 'var(--ds-ink-muted)',
                }}
              >
                <Glyph
                  name={showSystemSecrets ? 'chevron-down' : 'chevron-right'}
                  size={13}
                  color="var(--ds-ink-muted)"
                />
                <span>Managed deploy & auth secrets ({managedSecrets.length})</span>
              </button>
              {showSystemSecrets ? (
                <div className="ds-settings-group">
                  {managedSecrets.map((item) => (
                    <div key={item._id} className="ds-settings-row">
                      <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                        <span className="ds-settings-row-title ds-mono ds-truncate">
                          {item.name}
                        </span>
                        <span className="ds-settings-row-sub ds-mono ds-tabular">
                          {item.target}
                        </span>
                      </div>
                      <span className="ds-publish-pill is-neutral">{item.category}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'general' ? (
        <div className="ds-col" style={{ gap: 14 }}>
          <div className="ds-settings-group">
            <div className="ds-settings-editor" style={{ borderTopWidth: 0, gap: 10 }}>
              <CopyRow label="Package name" value={payload.app.packageName} onCopy={handleCopy} />
              <CopyRow
                label="GitHub repository"
                value={`${payload.app.githubOwner}/${payload.app.githubRepoName}`}
                onCopy={handleCopy}
              />
              <CopyRow label="OAuth origin" value={payload.app.oauthOrigin} onCopy={handleCopy} />
            </div>
          </div>

          <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {!app.isV2 ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() => {
                  onClose()
                  openDomainsSheet({ app })
                }}
              >
                <Glyph name="globe" size={14} />
                <span>Custom domains</span>
              </button>
            ) : null}
            {!app.isV2 && (app.platforms.includes('ios') || app.platforms.includes('android')) ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={() => {
                  onClose()
                  openPublishSheet({
                    app,
                    store: app.platforms.includes('ios') ? 'apple' : 'play',
                  })
                }}
              >
                <Glyph name="share" size={14} />
                <span>Store publishing</span>
              </button>
            ) : null}
            <button
              type="button"
              className="ds-btn ds-secondary-pill ds-pill-sm"
              onClick={() => {
                onClose()
                openConnectionsModal('overview')
              }}
            >
              <Glyph name="plug" size={14} />
              <span>Account connections</span>
            </button>
          </div>

          {showDangerZone ? (
            <div className="ds-settings-group" style={{ marginTop: 8 }}>
              <div className="ds-settings-row">
                <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                  <span className="ds-settings-row-title">Delete {app.name}</span>
                  <span className="ds-settings-row-sub">
                    Permanently remove this app and its deployments.
                  </span>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    hapticNotification('warning')
                    setDeleteOpen(true)
                  }}
                >
                  Delete app
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(next) => {
          if (!deleting) setDeleteOpen(next)
        }}
        presentation="adaptive"
      >
        <AlertDialogContent aria-label={`Delete ${app.name}?`}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {app.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes {app.name} and its deployments.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => void handleDeleteApp()}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function LiveV2AppSettingsModalBody({
  app,
  onClose,
  showDangerZone = false,
}: {
  app: AppItem
  onClose: () => void
  showDangerZone?: boolean
}) {
  const appId = app._id as Id<'v2Apps'>
  const v2Conn = useQuery(api.v2.connections.index.getApp, { appId })
  const account = useQuery(api.v2.connections.index.get, {})
  const setAppConn = useAction(api.v2.connections.index.setApp)
  const checkLiveAuth = useAction(api.apps.settings.checkLiveAuth)
  const setSecret = useAction(api.v2.connections.index.setSecret)
  const removeSecret = useAction(api.v2.connections.index.removeSecret)
  const syncApp = useAction(api.v2.connections.index.syncApp)

  if (v2Conn === undefined || account === undefined) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        Loading settings…
      </span>
    )
  }
  if (!v2Conn) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        App settings are unavailable.
      </span>
    )
  }

  const origin = app.url ?? `https://${app.slug}.disposabl.xyz`
  const payload: AppSettingsPayload = {
    app: {
      _id: app._id,
      name: app.name,
      slug: app.slug,
      packageName: app.packageName ?? `com.app.${app.slug.replace(/[^a-z0-9]/gi, '')}`,
      githubOwner: app.githubOwner ?? '',
      githubRepoName: app.githubRepoName ?? app.slug,
      platforms: app.platforms,
      hasAuthentication: Boolean(app.features?.includes('authentication')),
      oauthOrigin: origin,
      usesConvexSiteCallback: v2Conn.callbacks.appleDomain.endsWith('.convex.site'),
    },
    callbacks: v2Conn.callbacks,
    accountConnections: {
      apple: account.appleAuth
        ? { teamId: account.appleAuth.teamId, keyId: account.appleAuth.keyId }
        : null,
      google: account.googleAuth ? { clientId: account.googleAuth.clientId } : null,
      appleStore: Boolean(account.apple),
      playStore: Boolean(account.play),
    },
    auth: {
      apple: {
        enabled: v2Conn.appleAuth.ready,
        ...(v2Conn.appleAuth.servicesId ? { servicesId: v2Conn.appleAuth.servicesId } : {}),
        usesAccountDefault: false,
        ready: v2Conn.appleAuth.ready,
        ...(!v2Conn.appleAuth.ready
          ? { missingReason: 'Configure Apple sign-in credentials to enable.' }
          : {}),
      },
      google: {
        enabled: v2Conn.googleAuth.ready,
        mode: v2Conn.googleAuth.source === 'app' ? 'custom' : 'account',
        ...(v2Conn.googleAuth.clientId ? { clientId: v2Conn.googleAuth.clientId } : {}),
        hasSecret: v2Conn.googleAuth.ready,
        ready: v2Conn.googleAuth.ready,
        ...(!v2Conn.googleAuth.ready
          ? { missingReason: 'Configure Google OAuth credentials to enable.' }
          : {}),
      },
    },
    secrets: v2Conn.secrets.map((s) => ({
      _id: String(s._id),
      name: s.name,
      target: s.target,
      category: 'custom' as const,
    })),
  }

  return (
    <AppSettingsContent
      app={app}
      payload={payload}
      liveMode
      actions={{
        configureAuth: async (args) => {
          if (args.provider === 'apple') {
            const res = await setAppConn({
              appId,
              appleAuth: args.enabled
                ? { ...(args.servicesId ? { servicesId: args.servicesId } : {}) }
                : null,
              sync: true,
            })
            return { syncedVars: res.synced?.convexSynced ?? [] }
          }

          if (!args.enabled) {
            const res = await setAppConn({
              appId,
              googleAuthDisabled: true,
              googleAuth: null,
              sync: true,
            })
            return { syncedVars: res.synced?.convexSynced ?? [] }
          }

          if (args.googleMode === 'custom') {
            const clientId = args.clientId?.trim() || undefined
            const clientSecret = args.clientSecret?.trim() || undefined
            const clientSecretJson = args.clientSecretJson?.trim() || undefined
            const hasSavedCustom = v2Conn.googleAuth.source === 'app'
            const unchangedSavedCustom =
              hasSavedCustom &&
              !clientSecret &&
              !clientSecretJson &&
              (!clientId || clientId === v2Conn.googleAuth.clientId)

            if (unchangedSavedCustom) {
              const res = await setAppConn({ appId, googleAuthDisabled: false, sync: true })
              return { syncedVars: res.synced?.convexSynced ?? [] }
            }
            if (!clientSecretJson && (!clientId || !clientSecret)) {
              throw new Error(
                'Enter both a Google OAuth Client ID and Client Secret (or upload client_secret.json).',
              )
            }
            const res = await setAppConn({
              appId,
              googleAuthDisabled: false,
              googleAuth: {
                ...(clientId ? { clientId } : {}),
                ...(clientSecret ? { clientSecret } : {}),
                ...(clientSecretJson ? { clientSecretJson } : {}),
              },
              sync: true,
            })
            return { syncedVars: res.synced?.convexSynced ?? [] }
          }

          if (!account.googleAuth) {
            throw new Error(
              'Save Google OAuth defaults in Account Connections or switch to app-specific credentials.',
            )
          }
          const res = await setAppConn({
            appId,
            googleAuthDisabled: false,
            googleAuth: null,
            sync: true,
          })
          return { syncedVars: res.synced?.convexSynced ?? [] }
        },
        checkLiveAuth: async () => (await checkLiveAuth({ appId })) as LiveAuthCheckResult,
        setSecret: (args) => setSecret({ ...args, appId }),
        removeSecret: (args) => removeSecret({ ...args, appId }),
        syncApp: () => syncApp({ appId }),
      }}
      onClose={onClose}
      showDangerZone={showDangerZone}
    />
  )
}

function LiveAppSettingsModalBody({
  app,
  onClose,
  showDangerZone = false,
}: {
  app: AppItem
  onClose: () => void
  showDangerZone?: boolean
}) {
  if (app.isV2) {
    return (
      <LiveV2AppSettingsModalBody app={app} onClose={onClose} showDangerZone={showDangerZone} />
    )
  }
  return (
    <LiveLegacyAppSettingsModalBody app={app} onClose={onClose} showDangerZone={showDangerZone} />
  )
}

function LiveLegacyAppSettingsModalBody({
  app,
  onClose,
  showDangerZone = false,
}: {
  app: AppItem
  onClose: () => void
  showDangerZone?: boolean
}) {
  const payload = useQuery(api.apps.settings.get, { appId: app._id as Id<'apps'> }) as
    AppSettingsPayload | null | undefined
  const configureAuth = useAction(api.apps.settings.configureAuth)
  const checkLiveAuth = useAction(api.apps.settings.checkLiveAuth)
  const setSecret = useAction(api.v2.connections.index.setSecret)
  const removeSecret = useAction(api.v2.connections.index.removeSecret)
  const syncApp = useAction(api.v2.connections.index.syncApp)

  if (payload === undefined) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        Loading settings…
      </span>
    )
  }
  if (!payload) {
    return (
      <span style={{ fontSize: 13, color: 'var(--ds-ink-muted)', padding: '12px 0' }}>
        App settings are unavailable.
      </span>
    )
  }
  return (
    <AppSettingsContent
      app={app}
      payload={payload}
      liveMode
      actions={{
        configureAuth: (args) => configureAuth({ ...args, appId: app._id as Id<'apps'> }),
        checkLiveAuth: async () =>
          (await checkLiveAuth({ appId: app._id as Id<'apps'> })) as LiveAuthCheckResult,
        setSecret,
        removeSecret,
        syncApp,
      }}
      onClose={onClose}
      showDangerZone={showDangerZone}
    />
  )
}

/**
 * Dedicated full-pane Secrets & Settings workspace for an app (/apps/:slug/settings).
 */
export function AppSettingsWorkspace({
  app,
  hideHeader = false,
}: {
  app: AppItem
  hideHeader?: boolean
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
  const isLive =
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')

  return (
    <div className="ds-app-settings-shell">
      {!hideHeader ? (
        <header className="ds-pubpage-header">
          <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
            <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={32} />
            <div className="ds-col" style={{ gap: 1, minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-0.02em' }}>
                Secrets &amp; Settings
              </h1>
              <span className="ds-truncate" style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {app.name}
              </span>
            </div>
          </div>
        </header>
      ) : null}

      <div className="ds-settings-page">
        {isLive ? (
          <LiveAppSettingsModalBody app={app} onClose={() => {}} showDangerZone />
        ) : (
          <AppSettingsContent
            app={app}
            payload={getDemoAppSettingsPayload(app)}
            liveMode={false}
            onClose={() => {}}
            showDangerZone
          />
        )}
      </div>
    </div>
  )
}

export function AppSettingsModal({
  open,
  onOpenChange,
  app,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
  const isLive =
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')

  return (
    <Dialog.Root open={open} presentation="adaptive" onOpenChange={onOpenChange}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup"
          aria-label={`Settings for ${app.name}`}
          style={{
            maxWidth: 560,
            height: 'min(700px, 88vh)',
            maxHeight: '88vh',
            padding: 0,
            gap: 0,
            overflow: 'hidden',
          }}
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div className="ds-row-between" style={{ padding: '16px 20px 12px', flexShrink: 0 }}>
              <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                <Glyph name="settings" size={16} color="var(--ds-ink-secondary)" />
                <div className="ds-col" style={{ minWidth: 0, gap: 2 }}>
                  <Dialog.Title className="ds-modal-title">App Settings</Dialog.Title>
                  <span
                    className="ds-truncate"
                    style={{ fontSize: 12, color: 'var(--ds-ink-muted)', maxWidth: 240 }}
                  >
                    {app.name}
                  </span>
                </div>
              </div>
              <ModalClose onClose={() => onOpenChange(false)} label="Close app settings" />
            </div>

            <Scroll style={{ flex: 1, minHeight: 0 }} keyboardDismissMode="interactive">
              <div className="ds-col" style={{ padding: '0 20px 24px', gap: 16 }}>
                {isLive ? (
                  <LiveAppSettingsModalBody app={app} onClose={() => onOpenChange(false)} />
                ) : (
                  <AppSettingsContent
                    app={app}
                    payload={getDemoAppSettingsPayload(app)}
                    liveMode={false}
                    onClose={() => onOpenChange(false)}
                  />
                )}
              </div>
            </Scroll>
          </SafeArea.View>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
