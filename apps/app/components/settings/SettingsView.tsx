import { useAction, useMutation, useQuery } from 'convex/react'
import { useEffect, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { plans } from '../../../../payments'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { maskClientId } from '../../lib/settingsData'
import { useAppScheme } from '../../lib/useScheme'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph, PlatformIcon } from '../design/Icons'
import {
  AuthProviderEditor,
  buildApplePayload,
  buildGooglePayload,
  clearAppleSecret,
  clearGoogleSecret,
  emptyAppleDraft,
  emptyGoogleDraft,
  type AppleAuthDraft,
  type GoogleAuthDraft,
} from '../shared/AuthProviderEditor'
import { ActionBtn, SettingRow, SettingSection, useBusyTask } from '../shared/SettingRow'
import { useWorkspace } from '../shell/WorkspaceContext'
import { Badge } from '@disposabl/kit/client/ui'
import { ApnsCredentialsForm } from './ApnsCredentialsForm'

export type SettingsFocusSection = 'overview' | 'apple' | 'google' | 'googleCloud' | 'apns'
type Conn = ReturnType<typeof useQuery<typeof api.connections.index.get>>
type SaveFn = ReturnType<typeof useAction<typeof api.connections.index.save>>
type DiscFn = ReturnType<typeof useMutation<typeof api.connections.index.disconnect>>
type EdKey = 'apple' | 'google' | 'apns'

function SettingsContent(p: {
  liveMode: boolean
  initialSection?: SettingsFocusSection
  embeddedPage?: boolean
  conn?: Conn
  save?: SaveFn
  disc?: DiscFn
}) {
  const ws = useWorkspace()
  const { value: scheme, set: setScheme, canToggle } = useAppScheme()
  const { isBusy, errs, setErr, run } = useBusyTask<'apple' | 'google'>()
  const [openEd, setOpenEd] = useState<EdKey | null>(
    p.initialSection === 'apple' || p.initialSection === 'google' || p.initialSection === 'apns'
      ? p.initialSection
      : null,
  )
  const [pendingGc, setPendingGc] = useState<{ url: string; prev?: number } | null>(null)
  const [gcOp, setGcOp] = useState<'connect' | 'disconnect' | null>(null)

  const planName = ws.activePlan
    ? (plans.find((x) => x.id === ws.activePlan)?.name ?? ws.activePlan)
    : null
  const apple = p.conn?.appleAuth ?? null
  const google = p.conn?.googleAuth ?? null
  const gc = p.conn?.googleCloud ?? null
  const apns = p.conn?.apns ?? null

  const [appleDraft, setAppleDraft] = useState<AppleAuthDraft>(() => emptyAppleDraft(apple))
  const [googleDraft, setGoogleDraft] = useState<GoogleAuthDraft>(() =>
    emptyGoogleDraft(google?.clientId),
  )

  const appleTeamId = apple?.teamId
  const appleKeyId = apple?.keyId
  useEffect(() => {
    if (!appleTeamId && !appleKeyId) return
    setAppleDraft((d) =>
      d.teamId && d.keyId
        ? d
        : { ...d, teamId: d.teamId || appleTeamId || '', keyId: d.keyId || appleKeyId || '' },
    )
  }, [appleTeamId, appleKeyId])

  useEffect(() => {
    if (!google?.clientId) return
    setGoogleDraft((d) => (d.clientId ? d : { ...d, clientId: google.clientId }))
  }, [google?.clientId])

  const connect = (prov: 'github' | 'convex' | 'googleCloud') =>
    p.liveMode &&
    void run(prov, async () => {
      if (prov === 'googleCloud') setGcOp('connect')
      try {
        hapticSelection()
        const flow = await ws.connectProvider(prov)
        if (flow?.url) {
          if (prov === 'googleCloud') setPendingGc({ url: flow.url, prev: gc?.connectedAt })
          await openExternalUrl(flow.url)
        } else
          ws.showToast(
            `Sign in first to connect ${prov === 'github' ? 'GitHub' : prov === 'convex' ? 'Convex' : 'Google Cloud'}`,
            'neutral',
          )
      } finally {
        if (prov === 'googleCloud') setGcOp(null)
      }
    })

  const disconnect = (
    slot: 'cloudflare' | 'googleCloud' | 'appleAuth' | 'googleAuth',
    lbl: string,
    errSlot?: 'apple' | 'google',
  ) =>
    p.disc &&
    run(
      errSlot ?? slot,
      async () => {
        if (slot === 'googleCloud') setGcOp('disconnect')
        try {
          hapticSelection()
          await p.disc!({ slot })
          if (slot === 'googleCloud') setPendingGc(null)
          if (slot === 'appleAuth') setAppleDraft(emptyAppleDraft(null))
          if (slot === 'googleAuth') setGoogleDraft(emptyGoogleDraft())
          if (errSlot) setOpenEd(null)
          ws.showToast(`${lbl} disconnected`, 'neutral')
        } finally {
          if (slot === 'googleCloud') setGcOp(null)
        }
      },
      { slot: errSlot },
    )

  const saveAuth = (slot: 'apple' | 'google') =>
    p.save
      ? run(
          slot,
          async () => {
            if (slot === 'google')
              setGoogleDraft((d) => (d.parseErr ? { ...d, parseErr: null } : d))
            await p.save!(
              slot === 'apple'
                ? { appleAuth: buildApplePayload(appleDraft, apple) }
                : { googleAuth: buildGooglePayload(googleDraft) },
            )
            if (slot === 'apple') setAppleDraft(clearAppleSecret)
            else setGoogleDraft(clearGoogleSecret)
            hapticNotification('success')
            setOpenEd(null)
            ws.showToast(
              slot === 'apple' ? 'Apple Sign-In connection saved' : 'Google OAuth connection saved',
              'success',
            )
          },
          { slot },
        )
      : Promise.resolve(false)

  const edBtn = (k: EdKey, saved: boolean) => (
    <>
      {saved ? <Badge variant="success">Saved</Badge> : null}
      <ActionBtn
        aria-expanded={openEd === k}
        onClick={() => {
          hapticSelection()
          if (k !== 'apns') setErr(k, null)
          setOpenEd((c) => (c === k ? null : k))
        }}
      >
        {openEd === k ? 'Hide' : saved ? 'Edit' : 'Configure'}
      </ActionBtn>
    </>
  )

  return (
    <div
      className={
        p.embeddedPage
          ? 'mx-auto flex w-full max-w-[720px] flex-col gap-5 px-5 pt-6 pb-12'
          : 'flex flex-col gap-5'
      }
    >
      {p.embeddedPage ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">Settings</h2>
            <span className="text-sm text-muted-foreground">
              Account-level connections shared automatically across your apps.
            </span>
          </div>
          {!p.liveMode && !ws.isAuthenticated && ws.onOpenLogin ? (
            <ActionBtn variant="default" onClick={ws.onOpenLogin}>
              Sign in
            </ActionBtn>
          ) : ws.onOpenSettings ? (
            <ActionBtn onClick={ws.onOpenSettings}>
              <Glyph name="user" size={14} />
              {ws.userLabel ? 'Account' : 'Sign in'}
            </ActionBtn>
          ) : null}
        </div>
      ) : null}

      <SettingSection label="Build & Deploy">
        {(
          [
            [
              'github',
              'GitHub',
              ws.connections.github
                ? `Connected as ${ws.connections.github.owner}`
                : 'Repos and automated CI builds',
              Boolean(ws.connections.github),
            ],
            [
              'convex',
              'Convex',
              ws.connections.convex
                ? `Team ${ws.connections.convex.teamSlug}`
                : 'Realtime backend and environment sync',
              Boolean(ws.connections.convex),
            ],
          ] as const
        ).map(([k, title, sub, ok]) => (
          <SettingRow
            key={k}
            icon={<Glyph name={k} size={18} />}
            title={title}
            subtitle={sub}
            trailing={
              p.liveMode ? (
                <ActionBtn
                  variant={ok ? 'outline' : 'default'}
                  disabled={isBusy(k)}
                  onClick={() => connect(k)}
                >
                  {isBusy(k) ? 'Opening…' : ok ? 'Reconnect' : 'Connect'}
                </ActionBtn>
              ) : (
                <Badge variant={ok ? 'success' : 'secondary'}>{ok ? 'Connected' : 'Connect'}</Badge>
              )
            }
          />
        ))}
        {p.conn?.cloudflare ? (
          <SettingRow
            icon={<Glyph name="globe" size={18} />}
            title="Cloudflare"
            subtitle={p.conn.cloudflare.accountName}
            trailing={
              <ActionBtn
                danger
                disabled={isBusy('cloudflare')}
                onClick={() => void disconnect('cloudflare', 'Cloudflare')}
              >
                {isBusy('cloudflare') ? 'Disconnecting…' : 'Disconnect'}
              </ActionBtn>
            }
          />
        ) : null}
      </SettingSection>

      <SettingSection label="Sign-In Defaults">
        <SettingRow
          icon={<PlatformIcon platform="ios" size={18} monochrome />}
          title="Sign in with Apple"
          subtitle={
            apple
              ? `Team ${apple.teamId} · Key ${apple.keyId}`
              : 'Save Team ID & .p8 key once, reuse on every app'
          }
          trailing={edBtn('apple', Boolean(apple))}
        >
          {openEd === 'apple' ? (
            <AuthProviderEditor
              provider="apple"
              saved={apple}
              draft={appleDraft}
              onDraftChange={setAppleDraft}
              saveLabel="Save Apple connection"
              disabled={!p.liveMode}
              demoNote={
                p.liveMode
                  ? undefined
                  : 'Sign in to save encrypted Apple Sign-In defaults across your apps.'
              }
              busy={isBusy('apple')}
              error={errs.apple}
              onSave={() => saveAuth('apple')}
              onRemove={async () => {
                await disconnect('appleAuth', 'Apple Sign-In', 'apple')
              }}
            />
          ) : null}
        </SettingRow>
        <SettingRow
          icon={<Glyph name="globe" size={18} />}
          title="Sign in with Google"
          subtitle={
            google
              ? maskClientId(google.clientId)
              : 'Optional default OAuth client shared across apps'
          }
          trailing={edBtn('google', Boolean(google))}
        >
          {openEd === 'google' ? (
            <AuthProviderEditor
              provider="google"
              hasSaved={Boolean(google)}
              draft={googleDraft}
              onDraftChange={setGoogleDraft}
              saveLabel="Save Google connection"
              disabled={!p.liveMode}
              demoNote={
                p.liveMode
                  ? undefined
                  : 'Sign in to upload Google Cloud client_secret.json or enter Client ID & Secret.'
              }
              busy={isBusy('google')}
              error={errs.google}
              onSave={() => saveAuth('google')}
              onRemove={async () => {
                await disconnect('googleAuth', 'Google OAuth', 'google')
              }}
            />
          ) : null}
        </SettingRow>
      </SettingSection>

      {p.liveMode ? (
        <SettingSection label="Push Notifications">
          <SettingRow
            icon={<PlatformIcon platform="android" size={18} monochrome />}
            title="Google Cloud"
            subtitle={gc ? gc.email : 'Android push provisioning via Firebase Cloud Messaging'}
            trailing={
              <>
                {gc ? (
                  <ActionBtn
                    danger
                    disabled={isBusy('googleCloud')}
                    onClick={() => void disconnect('googleCloud', 'Google Cloud')}
                  >
                    {isBusy('googleCloud') && gcOp === 'disconnect'
                      ? 'Disconnecting…'
                      : 'Disconnect'}
                  </ActionBtn>
                ) : null}
                <ActionBtn
                  variant={gc ? 'outline' : 'default'}
                  disabled={isBusy('googleCloud')}
                  onClick={() => connect('googleCloud')}
                >
                  {isBusy('googleCloud') && gcOp === 'connect'
                    ? 'Opening…'
                    : gc
                      ? 'Reconnect'
                      : 'Connect'}
                </ActionBtn>
              </>
            }
          >
            {pendingGc && gc?.connectedAt === pendingGc.prev ? (
              <>
                <span className="text-xs text-muted-foreground">
                  If your browser blocked the new tab, open Google Cloud authorization directly:
                </span>
                <ActionBtn
                  variant="default"
                  className="self-start"
                  onClick={() => {
                    hapticSelection()
                    void openExternalUrl(pendingGc.url)
                  }}
                >
                  Open Google Cloud OAuth
                  <Glyph name="external" size={13} />
                </ActionBtn>
              </>
            ) : null}
          </SettingRow>
          <SettingRow
            icon={<PlatformIcon platform="ios" size={18} monochrome />}
            title="Apple Push Notifications (APNs)"
            subtitle={
              apns
                ? `Team ${apns.teamId}${apns.production ? ` · Prod ${apns.production.keyId}` : ''}${apns.sandbox ? ` · Sandbox ${apns.sandbox.keyId}` : ''}`
                : 'Team-scoped .p8 key for iOS push notifications'
            }
            trailing={edBtn('apns', Boolean(apns))}
          >
            {openEd === 'apns' && p.conn !== undefined ? (
              <ApnsCredentialsForm
                saved={apns}
                compact
                onSaved={() => {
                  setOpenEd(null)
                  ws.showToast('APNs key saved', 'success')
                }}
              />
            ) : null}
          </SettingRow>
        </SettingSection>
      ) : null}

      <SettingSection label="Native Signing & Delivery">
        <SettingRow
          icon={<PlatformIcon platform="testflight" size={18} />}
          title="App Store Connect"
          subtitle={
            p.conn?.apple
              ? `Issuer ${p.conn.apple.issuerId.slice(0, 8)}…${p.conn.apple.macosCert ? ' · macOS signing ready' : ''}`
              : 'Configure via CLI (disposabl connections save)'
          }
          trailing={
            <Badge variant={p.conn?.apple ? 'success' : 'secondary'}>
              {p.conn?.apple ? 'Connected' : 'Not set'}
            </Badge>
          }
        />
        <SettingRow
          icon={<PlatformIcon platform="google-play" size={18} />}
          title="Google Play Console"
          subtitle={
            p.conn?.play
              ? p.conn.play.clientEmail
              : 'Configure via CLI (disposabl connections save)'
          }
          trailing={
            <Badge variant={p.conn?.play ? 'success' : 'secondary'}>
              {p.conn?.play ? 'Connected' : 'Not set'}
            </Badge>
          }
        />
      </SettingSection>

      {p.embeddedPage ? (
        <SettingSection label="Workspace">
          <SettingRow
            icon={<Glyph name="credit" size={18} color="var(--muted-foreground)" />}
            title="Plans & credits"
            subtitle={
              ws.credits !== null ? (
                <span className="tabular-nums">
                  {`${planName ? `${planName} · ` : ''}${Math.floor(ws.credits).toLocaleString()} credits`}
                </span>
              ) : (
                'Manage subscription and top-ups'
              )
            }
            trailing={<ActionBtn onClick={ws.openPlans}>Manage</ActionBtn>}
          />
          {canToggle ? (
            <SettingRow
              icon={
                <Glyph
                  name={scheme === 'dark' ? 'moon' : 'sun'}
                  size={18}
                  color="var(--muted-foreground)"
                />
              }
              title="Appearance"
              subtitle={scheme === 'dark' ? 'Dark' : 'Light'}
              trailing={
                <ActionBtn
                  onClick={() => {
                    hapticSelection()
                    setScheme(scheme === 'dark' ? 'light' : 'dark')
                  }}
                >
                  {scheme === 'dark' ? 'Light' : 'Dark'}
                </ActionBtn>
              }
            />
          ) : null}
        </SettingSection>
      ) : null}
    </div>
  )
}

function LiveSettingsData(props: {
  initialSection?: SettingsFocusSection
  embeddedPage?: boolean
}) {
  const { isAuthenticated } = useWorkspace()
  const conn = useQuery(api.connections.index.get, isAuthenticated ? {} : 'skip')
  const save = useAction(api.connections.index.save)
  const disc = useMutation(api.connections.index.disconnect)
  return <SettingsContent {...props} liveMode conn={conn} save={save} disc={disc} />
}

export function SettingsView(props: {
  initialSection?: SettingsFocusSection
  embeddedPage?: boolean
}) {
  const { isDemo } = useWorkspace()
  return canUseLiveConvex() && !isDemo ? (
    <LiveSettingsData {...props} />
  ) : (
    <SettingsContent {...props} liveMode={false} />
  )
}
