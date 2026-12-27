import { useAction, useQuery } from 'convex/react'
import { useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { hapticNotification, hapticSelection } from '../../lib/native'
import { classifyAppSecret, maskClientId, type SecretTarget } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import {
  AuthProviderEditor,
  buildGooglePayload,
  clearGoogleSecret,
  emptyGoogleDraft,
  type GoogleAuthDraft,
} from '../shared/AuthProviderEditor'
import { ModalShell } from '../shared/ModalShell'
import {
  ActionBtn,
  ChipGroup,
  CopyRow,
  DeleteAppDialog,
  ErrorText,
  IconBtn,
  INPUT_CLS,
  SettingGroup,
  SettingRow,
  TextField,
  useBusyTask,
  useCopyToast,
  useIsLiveApp,
} from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'
import { Badge } from '../ui/badge'
import { Segmented } from '../ui/segmented'
import { Switch } from '../ui/switch'
import { AppNotificationsTab } from './AppNotificationsTab'

type Tab = 'secrets' | 'auth' | 'notifications' | 'general'
type Live = {
  appConn: NonNullable<ReturnType<typeof useQuery<typeof api.connections.index.getApp>>>
  account: NonNullable<ReturnType<typeof useQuery<typeof api.connections.index.get>>>
  setAppConn: ReturnType<typeof useAction<typeof api.connections.index.setApp>>
  setSecret: ReturnType<typeof useAction<typeof api.connections.index.setSecret>>
  removeSecret: ReturnType<typeof useAction<typeof api.connections.index.removeSecret>>
  syncApp: ReturnType<typeof useAction<typeof api.connections.index.syncApp>>
}

function buildGooglePatch(
  mode: 'account' | 'custom',
  hasAcct: boolean,
  cfg: { source?: string | null; clientId?: string } | undefined,
  draft?: Record<string, string | undefined>,
) {
  if (mode === 'account') {
    if (!hasAcct)
      throw new Error(
        'Save Google OAuth defaults in Account Connections or switch to app-specific credentials.',
      )
    return { googleAuth: null as null }
  }
  const cid = draft?.clientId?.trim() || undefined
  const sec = draft?.clientSecret?.trim() || undefined
  const js = draft?.clientSecretJson?.trim() || undefined
  if (cfg?.source === 'app' && !sec && !js && (!cid || cid === cfg.clientId)) return {}
  if (!js && (!cid || !sec))
    throw new Error(
      'Enter both a Google OAuth Client ID and Client Secret (or upload client_secret.json).',
    )
  return {
    googleAuth: {
      ...(cid ? { clientId: cid } : {}),
      ...(sec ? { clientSecret: sec } : {}),
      ...(js ? { clientSecretJson: js } : {}),
    },
  }
}

function AppSettingsContent(p: {
  app: AppItem
  live?: Live
  onClose: () => void
  showDangerZone?: boolean
}) {
  const { openConnectionsModal, openDomainsSheet, showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const { isBusy, errs, setErr, run } = useBusyTask<'apple' | 'google' | 'secret'>()
  const { app, live } = p
  const appId = app._id as Id<'apps'>
  const liveMode = Boolean(live)

  const origin0 = app.url ?? `https://${app.slug}.disposabl.xyz`
  const callbacks = live?.appConn.callbacks ?? {
    appleDomain: `${app.slug}.disposabl.xyz`,
    appleReturnUrl: `${origin0}/oauth/apple/callback`,
    googleRedirectUri: `${origin0}/oauth/google/callback`,
  }
  let oauthOrigin = origin0
  try {
    oauthOrigin = new URL(callbacks.appleReturnUrl).origin
  } catch {
    /* fallback */
  }

  const appleAcct = live?.account.appleAuth ?? null
  const googleAcct = live?.account.googleAuth ?? null
  const appleCfg = live?.appConn.appleAuth
  const googleCfg = live?.appConn.googleAuth
  const secrets = (live?.appConn.secrets ?? []).map((s) => ({
    _id: String(s._id),
    name: s.name,
    target: s.target,
    category: classifyAppSecret(s.name),
  }))
  const customSecrets = secrets.filter((s) => s.category === 'custom')
  const managedSecrets = secrets.filter((s) => s.category !== 'custom')

  const [tab, setTab] = useState<Tab>('secrets')
  const [delOpen, setDelOpen] = useState(false)
  const [appleSvcId, setAppleSvcId] = useState(appleCfg?.servicesId ?? '')
  const [gMode, setGMode] = useState<'account' | 'custom'>(
    googleCfg?.source === 'app' ? 'custom' : 'account',
  )
  const [googleDraft, setGoogleDraft] = useState<GoogleAuthDraft>(() =>
    emptyGoogleDraft(googleCfg?.source === 'app' ? (googleCfg.clientId ?? '') : ''),
  )
  const [sName, setSName] = useState('')
  const [sVal, setSVal] = useState('')
  const [sTarget, setSTarget] = useState<SecretTarget>('convex')
  const [showSys, setShowSys] = useState(false)
  const [activeOp, setActiveOp] = useState<'apple' | 'google' | 'secret' | 'sync' | null>(null)
  const appBusy = isBusy('app')

  const runLive = (
    op: 'apple' | 'google' | 'secret' | 'sync',
    fn: () => Promise<void>,
    slot?: 'apple' | 'google' | 'secret',
  ) =>
    live
      ? run(
          'app',
          async () => {
            setActiveOp(op)
            try {
              await fn()
            } finally {
              setActiveOp(null)
            }
          },
          { slot },
        )
      : Promise.resolve(false)

  const toggleApple = (enabled: boolean) =>
    void runLive(
      'apple',
      async () => {
        const sid = appleSvcId.trim() || undefined
        if (enabled && !sid && !appleCfg?.servicesId)
          throw new Error('Apple Services ID is required.')
        const res = await live!.setAppConn({
          appId,
          appleAuthDisabled: !enabled,
          ...(enabled && sid && sid !== appleCfg?.servicesId
            ? { appleAuth: { servicesId: sid } }
            : {}),
          sync: true,
        })
        hapticNotification('success')
        showToast(
          enabled
            ? `Apple Sign-In synced (${res.synced?.convexSynced.length ?? 0} vars)`
            : 'Apple Sign-In disabled on Convex',
          'success',
        )
      },
      'apple',
    )

  const toggleGoogle = (enabled: boolean) =>
    runLive(
      'google',
      async () => {
        setGoogleDraft((d) => (d.parseErr ? { ...d, parseErr: null } : d))
        const activeDraft = gMode === 'custom' ? buildGooglePayload(googleDraft) : undefined
        const patch = enabled
          ? buildGooglePatch(gMode, Boolean(googleAcct), googleCfg, activeDraft)
          : {}
        const res = await live!.setAppConn({
          appId,
          googleAuthDisabled: !enabled,
          ...patch,
          sync: true,
        })
        if (enabled) setGoogleDraft(clearGoogleSecret)
        hapticNotification('success')
        showToast(
          enabled
            ? `Google Sign-In synced (${res.synced?.convexSynced.length ?? 0} vars)`
            : 'Google Sign-In disabled on Convex',
          'success',
        )
      },
      'google',
    )

  const addSecret = () => {
    const name = sName.trim().toUpperCase()
    if (!name || !sVal) return setErr('secret', 'Enter both a secret name and value.')
    void runLive(
      'secret',
      async () => {
        await live!.setSecret({ appId, name, value: sVal, target: sTarget, sync: true })
        hapticNotification('success')
        setSName('')
        setSVal('')
        showToast(`${name} saved and synced`, 'success')
      },
      'secret',
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Segmented
        aria-label="App settings sections"
        value={tab}
        options={[
          {
            value: 'secrets',
            label: customSecrets.length ? `Secrets (${customSecrets.length})` : 'Secrets',
          },
          { value: 'auth', label: 'Sign-In' },
          { value: 'notifications', label: 'Notifications' },
          { value: 'general', label: 'General' },
        ]}
        onChange={setTab}
      />

      {tab === 'notifications' ? <AppNotificationsTab app={app} liveMode={liveMode} /> : null}

      {tab === 'auth' ? (
        <div className="flex flex-col gap-4">
          <span className="text-xs text-muted-foreground">
            Changes sync straight to this app’s Convex deployment.
          </span>
          <SettingGroup>
            <SettingRow
              icon={<PlatformIcon platform="ios" size={18} monochrome />}
              title="Sign in with Apple"
              subtitle={
                appleCfg?.source === 'app'
                  ? 'Using app-specific Apple Sign-In key'
                  : appleAcct
                    ? `Account Team ${appleAcct.teamId} · Key ${appleAcct.keyId}`
                    : 'Needs Apple Sign-In key in Connections'
              }
              trailing={
                <Switch
                  aria-label="Enable Sign in with Apple"
                  disabled={!liveMode || appBusy || (!appleAcct && appleCfg?.source !== 'app')}
                  checked={Boolean(appleCfg?.ready)}
                  onCheckedChange={toggleApple}
                />
              }
            >
              {!appleAcct && appleCfg?.source !== 'app' ? (
                <div className="flex items-center justify-between gap-2.5">
                  <span className="text-xs text-muted-foreground">
                    Save your Team ID and .p8 key once in Account Connections to reuse across every
                    app.
                  </span>
                  <ActionBtn
                    variant="default"
                    onClick={() => {
                      p.onClose()
                      openConnectionsModal('apple')
                    }}
                  >
                    Connect Apple
                  </ActionBtn>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                    <span>Services ID (required)</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        className={`${INPUT_CLS} flex-1`}
                        placeholder={`dev.${app.slug.replace(/[^a-z0-9]/gi, '')}.auth`}
                        autoCapitalize="none"
                        value={appleSvcId}
                        onChange={(e) => setAppleSvcId(e.target.value)}
                      />
                      <ActionBtn
                        variant="default"
                        disabled={!liveMode || appBusy}
                        onClick={() => toggleApple(true)}
                      >
                        {appBusy && activeOp === 'apple' ? 'Syncing…' : 'Sync'}
                      </ActionBtn>
                    </div>
                  </div>
                  <CopyRow label="Apple Domain" value={callbacks.appleDomain} onCopy={copy} />
                  <CopyRow
                    label="Apple Return URL"
                    value={callbacks.appleReturnUrl}
                    onCopy={copy}
                  />
                </>
              )}
              <ErrorText error={errs.apple} />
            </SettingRow>
          </SettingGroup>

          <SettingGroup>
            <SettingRow
              icon={<Glyph name="globe" size={18} />}
              title="Sign in with Google"
              subtitle={
                gMode === 'account'
                  ? googleAcct
                    ? `Account default · ${maskClientId(googleAcct.clientId)}`
                    : 'Set account default or use app-specific credentials'
                  : googleCfg?.source === 'app'
                    ? 'Using app-specific Google OAuth client'
                    : 'Enter app-specific Client ID & Secret'
              }
              trailing={
                <Switch
                  aria-label="Enable Sign in with Google"
                  disabled={!liveMode || appBusy}
                  checked={Boolean(googleCfg?.ready)}
                  onCheckedChange={(n) => void toggleGoogle(n)}
                />
              }
            >
              <ChipGroup
                value={gMode}
                options={[
                  ['account', 'Account default'],
                  ['custom', 'App-specific'],
                ]}
                onChange={(m) => {
                  hapticSelection()
                  setGMode(m)
                  setErr('google', null)
                }}
              />
              {gMode === 'account' ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {googleAcct
                      ? 'Reuses your saved account Google OAuth client.'
                      : 'No account Google OAuth saved yet.'}
                  </span>
                  <ActionBtn
                    variant="default"
                    disabled={Boolean(googleAcct) && (!liveMode || appBusy)}
                    onClick={() => {
                      if (googleAcct) void toggleGoogle(true)
                      else {
                        p.onClose()
                        openConnectionsModal('google')
                      }
                    }}
                  >
                    {googleAcct
                      ? appBusy && activeOp === 'google'
                        ? 'Syncing…'
                        : 'Sync'
                      : 'Connect Google'}
                  </ActionBtn>
                </div>
              ) : (
                <AuthProviderEditor
                  provider="google"
                  draft={googleDraft}
                  onDraftChange={setGoogleDraft}
                  secretPlaceholder={
                    googleCfg?.source === 'app' ? 'Saved — enter to replace' : 'GOCSPX-…'
                  }
                  saveLabel="Save & Sync Google"
                  savingLabel="Syncing…"
                  disabled={!liveMode || appBusy}
                  busy={appBusy && activeOp === 'google'}
                  error={errs.google}
                  onSave={() => toggleGoogle(true)}
                />
              )}
              <CopyRow
                label="Google Redirect URI"
                value={callbacks.googleRedirectUri}
                onCopy={copy}
              />
              {gMode === 'account' ? <ErrorText error={errs.google} /> : null}
            </SettingRow>
          </SettingGroup>
        </div>
      ) : null}

      {tab === 'secrets' ? (
        <div className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              Encrypted at rest with per-app keys and synced automatically.
            </span>
            <ActionBtn
              disabled={!liveMode || appBusy}
              onClick={() =>
                void runLive('sync', async () => {
                  hapticSelection()
                  const r = await live!.syncApp({ appId })
                  const n = new Set([...r.githubSynced, ...r.convexSynced]).size
                  hapticNotification('success')
                  showToast(
                    n > 0 ? `Synced ${n} secrets & connections` : 'Already up to date',
                    'success',
                  )
                })
              }
            >
              <Glyph name="refresh" size={13} />
              {appBusy && activeOp === 'sync' ? 'Syncing…' : 'Sync all'}
            </ActionBtn>
          </div>
          <SettingGroup className="bg-muted p-3.5">
            <div className="flex flex-col gap-3">
              <TextField
                label="Variable name"
                placeholder="OPENAI_API_KEY"
                upper
                value={sName}
                onChange={setSName}
              />
              <TextField
                label="Value"
                type="password"
                placeholder="Secret value"
                value={sVal}
                onChange={setSVal}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ChipGroup
                  value={sTarget}
                  options={[
                    ['convex', 'Convex'],
                    ['github', 'GitHub'],
                    ['both', 'Both'],
                  ]}
                  onChange={setSTarget}
                />
                <ActionBtn
                  variant="default"
                  disabled={!liveMode || appBusy || !sName.trim() || !sVal}
                  onClick={addSecret}
                >
                  {appBusy && activeOp === 'secret' ? 'Saving…' : 'Save & Sync'}
                </ActionBtn>
              </div>
              <ErrorText error={errs.secret} />
            </div>
          </SettingGroup>
          {customSecrets.length > 0 ? (
            <SettingGroup>
              {customSecrets.map((s) => (
                <SettingRow
                  key={s._id}
                  title={s.name}
                  subtitle={s.target}
                  mono
                  trailing={
                    <IconBtn
                      icon="trash"
                      danger
                      label={`Remove ${s.name}`}
                      disabled={!liveMode || appBusy}
                      onClick={() =>
                        void runLive(
                          'secret',
                          async () => {
                            await live!.removeSecret({ appId, name: s.name, syncRemote: true })
                            hapticSelection()
                            showToast(`${s.name} removed`, 'neutral')
                          },
                          'secret',
                        )
                      }
                    />
                  }
                />
              ))}
            </SettingGroup>
          ) : (
            <span className="px-1 text-xs text-muted-foreground">No custom secrets added yet.</span>
          )}
          {managedSecrets.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                aria-expanded={showSys}
                onClick={() => setShowSys((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1.5 self-start rounded-md border-0 bg-transparent px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Glyph name={showSys ? 'chevron-down' : 'chevron-right'} size={13} />
                Managed deploy &amp; auth secrets ({managedSecrets.length})
              </button>
              {showSys ? (
                <SettingGroup>
                  {managedSecrets.map((s) => (
                    <SettingRow
                      key={s._id}
                      title={s.name}
                      subtitle={s.target}
                      mono
                      trailing={<Badge variant="secondary">{s.category}</Badge>}
                    />
                  ))}
                </SettingGroup>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'general' ? (
        <div className="flex flex-col gap-3.5">
          <SettingGroup className="bg-muted p-3.5">
            <div className="flex flex-col gap-2.5">
              <CopyRow
                label="Package name"
                value={app.packageName ?? `com.app.${app.slug.replace(/[^a-z0-9]/gi, '')}`}
                onCopy={copy}
              />
              <CopyRow
                label="GitHub repository"
                value={`${app.githubOwner ?? ''}/${app.githubRepoName ?? app.slug}`}
                onCopy={copy}
              />
              <CopyRow label="OAuth origin" value={oauthOrigin} onCopy={copy} />
            </div>
          </SettingGroup>
          <div className="flex flex-wrap items-center gap-2">
            <ActionBtn
              onClick={() => {
                p.onClose()
                openDomainsSheet({ app })
              }}
            >
              <Glyph name="globe" size={14} />
              Custom domains
            </ActionBtn>
            <ActionBtn
              onClick={() => {
                p.onClose()
                openConnectionsModal('overview')
              }}
            >
              <Glyph name="plug" size={14} />
              Account connections
            </ActionBtn>
          </div>
          {p.showDangerZone ? (
            <SettingGroup className="mt-2">
              <SettingRow
                title={`Delete ${app.name}`}
                subtitle="Permanently remove this app and its deployments."
                trailing={
                  <ActionBtn
                    variant="destructive"
                    onClick={() => {
                      hapticNotification('warning')
                      setDelOpen(true)
                    }}
                  >
                    Delete app
                  </ActionBtn>
                }
              />
            </SettingGroup>
          ) : null}
        </div>
      ) : null}

      <DeleteAppDialog app={app} open={delOpen} onOpenChange={setDelOpen} adaptive />
    </div>
  )
}

function LiveAppSettingsBody(p: { app: AppItem; onClose: () => void; showDangerZone?: boolean }) {
  const appId = p.app._id as Id<'apps'>
  const appConn = useQuery(api.connections.index.getApp, { appId })
  const account = useQuery(api.connections.index.get, {})
  const setAppConn = useAction(api.connections.index.setApp)
  const setSecret = useAction(api.connections.index.setSecret)
  const removeSecret = useAction(api.connections.index.removeSecret)
  const syncApp = useAction(api.connections.index.syncApp)
  if (appConn === undefined || account === undefined)
    return <span className="py-3 text-xs text-muted-foreground">Loading settings…</span>
  if (!appConn)
    return <span className="py-3 text-xs text-muted-foreground">App settings are unavailable.</span>
  return (
    <AppSettingsContent
      {...p}
      live={{ appConn, account, setAppConn, setSecret, removeSecret, syncApp }}
    />
  )
}

function AppSettingsBody(p: { app: AppItem; onClose: () => void; showDangerZone?: boolean }) {
  return useIsLiveApp(p.app) ? (
    <LiveAppSettingsBody key={p.app._id} {...p} />
  ) : (
    <AppSettingsContent key={p.app._id} {...p} />
  )
}

export function AppSettingsWorkspace({
  app,
  hideHeader = false,
}: {
  app: AppItem
  hideHeader?: boolean
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
      {!hideHeader ? (
        <header className="flex min-h-14 shrink-0 items-center gap-2.5 border-b border-border px-4 py-3">
          <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={32} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="m-0 text-base font-semibold tracking-tight text-foreground">
              Secrets &amp; Settings
            </h1>
            <span className="truncate text-xs text-muted-foreground">{app.name}</span>
          </div>
        </header>
      ) : null}
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-5 pt-6 pb-12">
        <AppSettingsBody app={app} onClose={() => {}} showDangerZone />
      </div>
    </div>
  )
}

export function AppSettingsModal(p: {
  open: boolean
  onOpenChange: (o: boolean) => void
  app: AppItem
}) {
  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel={`Settings for ${p.app.name}`}
      title="App Settings"
      subtitle={p.app.name}
      leading={<Glyph name="settings" size={16} color="var(--muted-foreground)" />}
      closeLabel="Close app settings"
      size="lg"
      scrollable
      tall
    >
      <AppSettingsBody app={p.app} onClose={() => p.onOpenChange(false)} />
    </ModalShell>
  )
}
