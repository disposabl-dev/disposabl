import { plans } from '@disposabl/kit/payments'
import { useAction, useQuery } from 'convex/react'
import { platform } from 'one'
import { useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import {
  extractAppleKeyIdFromFilename,
  extractGoogleFromJson,
  maskClientId,
  settingsErrorMessage,
  type AccountAuthDetails,
  type AccountStoreDetails,
} from '../../lib/settingsData'
import { useAppScheme } from '../../lib/useScheme'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

export type SettingsFocusSection = 'overview' | 'apple' | 'google'

function LiveSettingsBody({
  initialSection = 'overview',
  embeddedPage = false,
}: {
  initialSection?: SettingsFocusSection
  embeddedPage?: boolean
}) {
  const {
    connections,
    connectProvider,
    isAuthenticated,
    userLabel,
    credits,
    activePlan,
    openPlans,
    onOpenSettings,
    showToast,
  } = useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const authDetails = useQuery(api.connections.auth.details, isAuthenticated ? {} : 'skip') as
    AccountAuthDetails | undefined
  const storeDetails = useQuery(
    api.connections.index.storeDetails,
    isAuthenticated ? {} : 'skip',
  ) as AccountStoreDetails | undefined
  const saveAppleAuth = useAction(api.connections.auth.saveAppleAuth)
  const saveGoogleAuth = useAction(api.connections.auth.saveGoogleAuth)
  const disconnectAuth = useAction(api.connections.auth.disconnect)

  const activePlanName = activePlan
    ? (plans.find((p) => p.id === activePlan)?.name ?? activePlan)
    : null
  const [appleOpen, setAppleOpen] = useState(initialSection === 'apple')
  const [googleOpen, setGoogleOpen] = useState(initialSection === 'google')
  const [connectingProvider, setConnectingProvider] = useState<'github' | 'convex' | null>(null)

  const [appleTeamId, setAppleTeamId] = useState('')
  const [appleKeyId, setAppleKeyId] = useState('')
  const [appleDefaultServicesId, setAppleDefaultServicesId] = useState('')
  const [applePrivateKey, setApplePrivateKey] = useState('')
  const [appleFileName, setAppleFileName] = useState('')
  const [savingApple, setSavingApple] = useState(false)
  const [appleError, setAppleError] = useState<string | null>(null)

  const [googleJson, setGoogleJson] = useState('')
  const [googleClientId, setGoogleClientId] = useState('')
  const [googleClientSecret, setGoogleClientSecret] = useState('')
  const [savingGoogle, setSavingGoogle] = useState(false)
  const [googleError, setGoogleError] = useState<string | null>(null)

  const savedApple = authDetails?.appleAuth ?? null
  const savedGoogle = authDetails?.googleAuth ?? null

  const openAppleEditor = () => {
    hapticSelection()
    if (!appleOpen && savedApple) {
      setAppleTeamId((v) => v || savedApple.teamId)
      setAppleKeyId((v) => v || savedApple.keyId)
      setAppleDefaultServicesId((v) => v || (savedApple.defaultServicesId ?? ''))
    }
    setAppleError(null)
    setAppleOpen((v) => !v)
  }

  const openGoogleEditor = () => {
    hapticSelection()
    if (!googleOpen && savedGoogle) {
      setGoogleClientId((v) => v || savedGoogle.clientId)
    }
    setGoogleError(null)
    setGoogleOpen((v) => !v)
  }

  const handleConnectOauth = async (provider: 'github' | 'convex') => {
    if (connectingProvider) return
    setConnectingProvider(provider)
    hapticSelection()
    try {
      const flow = await connectProvider(provider)
      if (flow?.url) {
        await openExternalUrl(flow.url)
      } else {
        showToast(
          `Sign in first to connect ${provider === 'github' ? 'GitHub' : 'Convex'}`,
          'neutral',
        )
      }
    } catch (err) {
      showToast(settingsErrorMessage(err), 'error')
    } finally {
      setConnectingProvider(null)
    }
  }

  const handleAppleFileChange = async (e: { target: unknown }) => {
    const input = e.target as { files?: ArrayLike<File>; value?: string } | null
    const file = input?.files?.[0]
    if (!file) return
    const text = await file.text()
    setAppleFileName(file.name)
    setApplePrivateKey(text.trim())
    const parsedKeyId = extractAppleKeyIdFromFilename(file.name)
    if (parsedKeyId) setAppleKeyId(parsedKeyId)
    setAppleError(null)
    if (input) input.value = ''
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
      setGoogleError(null)
    } else {
      setGoogleError('Could not find web.client_id and web.client_secret in this JSON file.')
    }
    if (input) input.value = ''
  }

  const handleSaveApple = async () => {
    if (savingApple) return
    setSavingApple(true)
    setAppleError(null)
    try {
      const res = await saveAppleAuth({
        teamId: (appleTeamId || savedApple?.teamId || '').trim(),
        keyId: (appleKeyId || savedApple?.keyId || '').trim() || undefined,
        privateKey: applePrivateKey.trim() || undefined,
        fileName: appleFileName || undefined,
        defaultServicesId: appleDefaultServicesId.trim(),
      })
      hapticNotification('success')
      setAppleTeamId(res.teamId)
      setAppleKeyId(res.keyId)
      setAppleDefaultServicesId(res.defaultServicesId ?? '')
      setApplePrivateKey('')
      setAppleFileName('')
      setAppleOpen(false)
      showToast('Apple Sign-In connection saved', 'success')
    } catch (err) {
      hapticNotification('error')
      setAppleError(settingsErrorMessage(err))
    } finally {
      setSavingApple(false)
    }
  }

  const handleDisconnectApple = async () => {
    setSavingApple(true)
    setAppleError(null)
    try {
      await disconnectAuth({ provider: 'apple' })
      setAppleTeamId('')
      setAppleKeyId('')
      setAppleDefaultServicesId('')
      setApplePrivateKey('')
      setAppleOpen(false)
      showToast('Apple Sign-In disconnected', 'neutral')
    } catch (err) {
      setAppleError(settingsErrorMessage(err))
    } finally {
      setSavingApple(false)
    }
  }

  const handleSaveGoogle = async () => {
    if (savingGoogle) return
    setSavingGoogle(true)
    setGoogleError(null)
    try {
      const res = await saveGoogleAuth({
        clientId: googleClientId.trim() || undefined,
        clientSecret: googleClientSecret.trim() || undefined,
        clientSecretJson: googleJson.trim() || undefined,
      })
      hapticNotification('success')
      setGoogleClientId(res.clientId)
      setGoogleClientSecret('')
      setGoogleJson('')
      setGoogleOpen(false)
      showToast('Google OAuth connection saved', 'success')
    } catch (err) {
      hapticNotification('error')
      setGoogleError(settingsErrorMessage(err))
    } finally {
      setSavingGoogle(false)
    }
  }

  const handleDisconnectGoogle = async () => {
    setSavingGoogle(true)
    setGoogleError(null)
    try {
      await disconnectAuth({ provider: 'google' })
      setGoogleClientId('')
      setGoogleClientSecret('')
      setGoogleJson('')
      setGoogleOpen(false)
      showToast('Google OAuth disconnected', 'neutral')
    } catch (err) {
      setGoogleError(settingsErrorMessage(err))
    } finally {
      setSavingGoogle(false)
    }
  }

  return (
    <div className={embeddedPage ? 'ds-settings-page' : 'ds-col'} style={{ gap: 20 }}>
      {embeddedPage ? (
        <div className="ds-row-between" style={{ gap: 12 }}>
          <div className="ds-col" style={{ gap: 4 }}>
            <h2 className="ds-page-title" style={{ margin: 0 }}>
              Settings
            </h2>
            <span style={{ fontSize: 13.5, color: 'var(--ds-ink-secondary)' }}>
              Account-level connections shared automatically across your apps.
            </span>
          </div>
          {onOpenSettings ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              onClick={onOpenSettings}
              style={{ minHeight: 36, padding: '0 12px', fontSize: 13 }}
            >
              <Glyph name="user" size={14} />
              <span>{userLabel ? 'Account' : 'Sign in'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="ds-col" style={{ gap: 8 }}>
        <span className="ds-eyebrow">Build & Deploy</span>
        <div className="ds-settings-group">
          <div className="ds-settings-row">
            <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
              <Glyph name="github" size={18} color="var(--ds-ink)" />
              <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ds-settings-row-title">GitHub</span>
                <span className="ds-settings-row-sub ds-truncate">
                  {connections.github
                    ? `Connected as ${connections.github.owner}`
                    : 'Repos and automated CI builds'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className={`ds-btn ${connections.github ? 'ds-secondary-pill' : 'ds-primary-pill'} ds-pill-sm`}
              disabled={connectingProvider === 'github'}
              onClick={() => void handleConnectOauth('github')}
            >
              {connectingProvider === 'github'
                ? 'Opening…'
                : connections.github
                  ? 'Reconnect'
                  : 'Connect'}
            </button>
          </div>

          <div className="ds-settings-row">
            <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
              <Glyph name="convex" size={18} color="var(--ds-ink)" />
              <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ds-settings-row-title">Convex</span>
                <span className="ds-settings-row-sub ds-truncate">
                  {connections.convex
                    ? `Team ${connections.convex.teamSlug}`
                    : 'Realtime backend and environment sync'}
                </span>
              </div>
            </div>
            <button
              type="button"
              className={`ds-btn ${connections.convex ? 'ds-secondary-pill' : 'ds-primary-pill'} ds-pill-sm`}
              disabled={connectingProvider === 'convex'}
              onClick={() => void handleConnectOauth('convex')}
            >
              {connectingProvider === 'convex'
                ? 'Opening…'
                : connections.convex
                  ? 'Reconnect'
                  : 'Connect'}
            </button>
          </div>
        </div>
      </section>

      <section className="ds-col" style={{ gap: 8 }}>
        <span className="ds-eyebrow">Sign-In Defaults</span>
        <div className="ds-settings-group">
          <div className="ds-col" style={{ gap: 0 }}>
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <PlatformIcon platform="ios" size={18} monochrome />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Sign in with Apple</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    {savedApple
                      ? `Team ${savedApple.teamId} · Key ${savedApple.keyId}${savedApple.defaultServicesId ? ` · ${savedApple.defaultServicesId}` : ''}`
                      : 'Save Team ID & .p8 key once, reuse on every app'}
                  </span>
                </div>
              </div>
              <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
                {savedApple ? <span className="ds-publish-pill is-live">Saved</span> : null}
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  aria-expanded={appleOpen}
                  onClick={openAppleEditor}
                >
                  {appleOpen ? 'Hide' : savedApple ? 'Edit' : 'Configure'}
                </button>
              </div>
            </div>

            {appleOpen ? (
              <div className="ds-settings-editor">
                <div className="ds-settings-grid-2">
                  <label className="ds-settings-field">
                    <span>Team ID</span>
                    <input
                      type="text"
                      className="ds-settings-input ds-mono"
                      placeholder="XP9JVYA69J"
                      autoCapitalize="characters"
                      value={appleTeamId}
                      onChange={(e) => setAppleTeamId(e.target.value.toUpperCase())}
                    />
                  </label>
                  <label className="ds-settings-field">
                    <span>Key ID</span>
                    <input
                      type="text"
                      className="ds-settings-input ds-mono"
                      placeholder="Auto from .p8 file"
                      autoCapitalize="characters"
                      value={appleKeyId}
                      onChange={(e) => setAppleKeyId(e.target.value.toUpperCase())}
                    />
                  </label>
                </div>

                <label className="ds-settings-field">
                  <span>Default Services ID (optional)</span>
                  <input
                    type="text"
                    className="ds-settings-input ds-mono"
                    placeholder="dev.myapp.auth"
                    autoCapitalize="none"
                    value={appleDefaultServicesId}
                    onChange={(e) => setAppleDefaultServicesId(e.target.value)}
                  />
                </label>

                <div className="ds-settings-field">
                  <div className="ds-row-between">
                    <span>
                      {savedApple ? 'Replace .p8 private key (optional)' : '.p8 Private key'}
                    </span>
                    {platform === 'web' ? (
                      <label className="ds-settings-file-btn">
                        <span>{appleFileName || 'Upload .p8'}</span>
                        <input
                          type="file"
                          accept=".p8,.pem,.txt"
                          style={{ display: 'none' }}
                          onChange={(e) => void handleAppleFileChange(e)}
                        />
                      </label>
                    ) : null}
                  </div>
                  <textarea
                    className="ds-settings-textarea ds-mono"
                    rows={3}
                    placeholder="-----BEGIN PRIVATE KEY-----"
                    value={applePrivateKey}
                    onChange={(e) => setApplePrivateKey(e.target.value)}
                  />
                </div>

                {appleError ? (
                  <span role="alert" className="ds-settings-error">
                    {appleError}
                  </span>
                ) : null}

                <div className="ds-row-between" style={{ gap: 8 }}>
                  {savedApple ? (
                    <button
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      disabled={savingApple}
                      style={{ color: 'var(--ds-error)' }}
                      onClick={() => void handleDisconnectApple()}
                    >
                      Remove
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="ds-btn ds-primary-pill ds-pill-sm"
                    disabled={savingApple}
                    onClick={() => void handleSaveApple()}
                  >
                    {savingApple ? 'Saving…' : 'Save Apple connection'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="ds-col" style={{ gap: 0 }}>
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <Glyph name="globe" size={18} color="var(--ds-ink)" />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Sign in with Google</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    {savedGoogle
                      ? maskClientId(savedGoogle.clientId)
                      : 'Optional default OAuth client shared across apps'}
                  </span>
                </div>
              </div>
              <div className="ds-row" style={{ gap: 6, flexShrink: 0 }}>
                {savedGoogle ? <span className="ds-publish-pill is-live">Saved</span> : null}
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  aria-expanded={googleOpen}
                  onClick={openGoogleEditor}
                >
                  {googleOpen ? 'Hide' : savedGoogle ? 'Edit' : 'Configure'}
                </button>
              </div>
            </div>

            {googleOpen ? (
              <div className="ds-settings-editor">
                <div className="ds-settings-field">
                  <div className="ds-row-between">
                    <span>Google Cloud OAuth JSON (optional)</span>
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
                    placeholder="Paste client_secret_*.json to auto-fill Client ID & Secret"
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
                    placeholder="GOCSPX-…"
                    autoCapitalize="none"
                    value={googleClientSecret}
                    onChange={(e) => setGoogleClientSecret(e.target.value)}
                  />
                </label>

                {googleError ? (
                  <span role="alert" className="ds-settings-error">
                    {googleError}
                  </span>
                ) : null}

                <div className="ds-row-between" style={{ gap: 8 }}>
                  {savedGoogle ? (
                    <button
                      type="button"
                      className="ds-btn ds-secondary-pill ds-pill-sm"
                      disabled={savingGoogle}
                      style={{ color: 'var(--ds-error)' }}
                      onClick={() => void handleDisconnectGoogle()}
                    >
                      Remove
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="ds-btn ds-primary-pill ds-pill-sm"
                    disabled={savingGoogle}
                    onClick={() => void handleSaveGoogle()}
                  >
                    {savingGoogle ? 'Saving…' : 'Save Google connection'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      <section className="ds-col" style={{ gap: 8 }}>
        <span className="ds-eyebrow">Store Publishing</span>
        <div className="ds-settings-group">
          <div className="ds-settings-row">
            <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
              <PlatformIcon platform="testflight" size={18} />
              <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ds-settings-row-title">App Store Connect</span>
                <span className="ds-settings-row-sub ds-truncate">
                  {storeDetails?.apple
                    ? `Issuer ${storeDetails.apple.issuerId.slice(0, 8)}…${storeDetails.apple.hasMacos ? ' · macOS signing ready' : ''}`
                    : 'Configure inside any app’s Publish to Stores flow'}
                </span>
              </div>
            </div>
            <span className={`ds-publish-pill ${storeDetails?.apple ? 'is-live' : 'is-neutral'}`}>
              {storeDetails?.apple ? 'Connected' : 'Not set'}
            </span>
          </div>

          <div className="ds-settings-row">
            <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
              <PlatformIcon platform="google-play" size={18} />
              <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ds-settings-row-title">Google Play Console</span>
                <span className="ds-settings-row-sub ds-truncate">
                  {storeDetails?.play
                    ? storeDetails.play.clientEmail
                    : 'Configure inside any app’s Publish to Stores flow'}
                </span>
              </div>
            </div>
            <span className={`ds-publish-pill ${storeDetails?.play ? 'is-live' : 'is-neutral'}`}>
              {storeDetails?.play ? 'Connected' : 'Not set'}
            </span>
          </div>
        </div>
      </section>

      {embeddedPage ? (
        <section className="ds-col" style={{ gap: 8 }}>
          <span className="ds-eyebrow">Workspace</span>
          <div className="ds-settings-group">
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Plans & credits</span>
                  <span className="ds-settings-row-sub ds-tabular">
                    {credits !== null
                      ? `${activePlanName ? `${activePlanName} · ` : ''}${credits.toLocaleString()} credits`
                      : 'Manage subscription and top-ups'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={openPlans}
              >
                Manage
              </button>
            </div>

            {canToggleScheme ? (
              <div className="ds-settings-row">
                <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <Glyph
                    name={scheme === 'dark' ? 'moon' : 'sun'}
                    size={18}
                    color="var(--ds-ink-secondary)"
                  />
                  <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ds-settings-row-title">Appearance</span>
                    <span className="ds-settings-row-sub">
                      {scheme === 'dark' ? 'Dark' : 'Light'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={() => {
                    hapticSelection()
                    setScheme(scheme === 'dark' ? 'light' : 'dark')
                  }}
                >
                  {scheme === 'dark' ? 'Switch to light' : 'Switch to dark'}
                </button>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  )
}

export function SettingsView({
  initialSection = 'overview',
  embeddedPage = false,
}: {
  initialSection?: SettingsFocusSection
  embeddedPage?: boolean
}) {
  const {
    connections,
    credits,
    activePlan,
    openPlans,
    isDemo,
    isAuthenticated,
    onOpenLogin,
    onOpenSettings,
    userLabel,
  } = useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const activePlanName = activePlan
    ? (plans.find((p) => p.id === activePlan)?.name ?? activePlan)
    : null
  const [demoAppleOpen, setDemoAppleOpen] = useState(initialSection === 'apple')
  const [demoGoogleOpen, setDemoGoogleOpen] = useState(initialSection === 'google')

  if (!canUseLiveConvex() || isDemo) {
    return (
      <div className={embeddedPage ? 'ds-settings-page' : 'ds-col'} style={{ gap: 20 }}>
        {embeddedPage ? (
          <div className="ds-row-between" style={{ gap: 12 }}>
            <div className="ds-col" style={{ gap: 4 }}>
              <h2 className="ds-page-title" style={{ margin: 0 }}>
                Settings
              </h2>
              <span style={{ fontSize: 13.5, color: 'var(--ds-ink-secondary)' }}>
                Account-level connections shared automatically across your apps.
              </span>
            </div>
            {!isAuthenticated && onOpenLogin ? (
              <button
                type="button"
                className="ds-btn ds-primary-pill"
                onClick={onOpenLogin}
                style={{ minHeight: 36, padding: '0 14px', fontSize: 13 }}
              >
                Sign in
              </button>
            ) : onOpenSettings ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill"
                onClick={onOpenSettings}
                style={{ minHeight: 36, padding: '0 12px', fontSize: 13 }}
              >
                <Glyph name="user" size={14} />
                <span>{userLabel ? 'Account' : 'Sign in'}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        <section className="ds-col" style={{ gap: 8 }}>
          <span className="ds-eyebrow">Build & Deploy</span>
          <div className="ds-settings-group">
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <Glyph name="github" size={18} color="var(--ds-ink)" />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">GitHub</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    {connections.github
                      ? `Connected as ${connections.github.owner}`
                      : 'Repos and automated CI builds'}
                  </span>
                </div>
              </div>
              <span className={`ds-publish-pill ${connections.github ? 'is-live' : 'is-neutral'}`}>
                {connections.github ? 'Connected' : 'Connect'}
              </span>
            </div>
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <Glyph name="convex" size={18} color="var(--ds-ink)" />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Convex</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    {connections.convex
                      ? `Team ${connections.convex.teamSlug}`
                      : 'Realtime backend and environment sync'}
                  </span>
                </div>
              </div>
              <span className={`ds-publish-pill ${connections.convex ? 'is-live' : 'is-neutral'}`}>
                {connections.convex ? 'Connected' : 'Connect'}
              </span>
            </div>
          </div>
        </section>

        <section className="ds-col" style={{ gap: 8 }}>
          <span className="ds-eyebrow">Sign-In Defaults</span>
          <div className="ds-settings-group">
            <div className="ds-col" style={{ gap: 0 }}>
              <div className="ds-settings-row">
                <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <PlatformIcon platform="ios" size={18} monochrome />
                  <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ds-settings-row-title">Sign in with Apple</span>
                    <span className="ds-settings-row-sub ds-truncate">
                      Save Team ID & .p8 key once, reuse on every app
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  aria-expanded={demoAppleOpen}
                  onClick={() => setDemoAppleOpen((v) => !v)}
                >
                  {demoAppleOpen ? 'Hide' : 'Configure'}
                </button>
              </div>
              {demoAppleOpen ? (
                <div className="ds-settings-editor">
                  <div className="ds-settings-grid-2">
                    <label className="ds-settings-field">
                      <span>Team ID</span>
                      <input
                        type="text"
                        className="ds-settings-input ds-mono"
                        placeholder="XP9JVYA69J"
                        disabled
                      />
                    </label>
                    <label className="ds-settings-field">
                      <span>Key ID</span>
                      <input
                        type="text"
                        className="ds-settings-input ds-mono"
                        placeholder="Auto from .p8 file"
                        disabled
                      />
                    </label>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                    Sign in to save encrypted Apple Sign-In defaults across your apps.
                  </span>
                </div>
              ) : null}
            </div>

            <div className="ds-col" style={{ gap: 0 }}>
              <div className="ds-settings-row">
                <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <Glyph name="globe" size={18} color="var(--ds-ink)" />
                  <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ds-settings-row-title">Sign in with Google</span>
                    <span className="ds-settings-row-sub ds-truncate">
                      Optional default OAuth client shared across apps
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  aria-expanded={demoGoogleOpen}
                  onClick={() => setDemoGoogleOpen((v) => !v)}
                >
                  {demoGoogleOpen ? 'Hide' : 'Configure'}
                </button>
              </div>
              {demoGoogleOpen ? (
                <div className="ds-settings-editor">
                  <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                    Sign in to upload Google Cloud client_secret.json or enter Client ID & Secret.
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        <section className="ds-col" style={{ gap: 8 }}>
          <span className="ds-eyebrow">Store Publishing</span>
          <div className="ds-settings-group">
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <PlatformIcon platform="testflight" size={18} />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">App Store Connect</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    Configure inside any app’s Publish to Stores flow
                  </span>
                </div>
              </div>
              <span className="ds-publish-pill is-neutral">Not set</span>
            </div>
            <div className="ds-settings-row">
              <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                <PlatformIcon platform="google-play" size={18} />
                <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ds-settings-row-title">Google Play Console</span>
                  <span className="ds-settings-row-sub ds-truncate">
                    Configure inside any app’s Publish to Stores flow
                  </span>
                </div>
              </div>
              <span className="ds-publish-pill is-neutral">Not set</span>
            </div>
          </div>
        </section>

        {embeddedPage ? (
          <section className="ds-col" style={{ gap: 8 }}>
            <span className="ds-eyebrow">Workspace</span>
            <div className="ds-settings-group">
              <div className="ds-settings-row">
                <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                  <Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />
                  <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ds-settings-row-title">Plans & credits</span>
                    <span className="ds-settings-row-sub ds-tabular">
                      {credits !== null
                        ? `${activePlanName ? `${activePlanName} · ` : ''}${credits.toLocaleString()} credits`
                        : 'Manage subscription and top-ups'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="ds-btn ds-secondary-pill ds-pill-sm"
                  onClick={openPlans}
                >
                  Manage
                </button>
              </div>
              {canToggleScheme ? (
                <div className="ds-settings-row">
                  <div className="ds-row" style={{ gap: 10, minWidth: 0, flex: 1 }}>
                    <Glyph
                      name={scheme === 'dark' ? 'moon' : 'sun'}
                      size={18}
                      color="var(--ds-ink-secondary)"
                    />
                    <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                      <span className="ds-settings-row-title">Appearance</span>
                      <span className="ds-settings-row-sub">
                        {scheme === 'dark' ? 'Dark' : 'Light'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ds-btn ds-secondary-pill ds-pill-sm"
                    onClick={() => {
                      hapticSelection()
                      setScheme(scheme === 'dark' ? 'light' : 'dark')
                    }}
                  >
                    {scheme === 'dark' ? 'Switch to light' : 'Switch to dark'}
                  </button>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    )
  }
  return <LiveSettingsBody initialSection={initialSection} embeddedPage={embeddedPage} />
}
