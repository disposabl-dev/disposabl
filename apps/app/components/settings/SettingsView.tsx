import { useAction, useMutation, useQuery } from 'convex/react'
import { useEffect, useState } from 'react'
import { Badge, Switch } from '@disposabl/kit/client/ui'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { plans } from '../../../../payments'
import { useAnalyticsOptOut } from '../../lib/analytics'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { maskClientId } from '../../lib/settingsData'
import { useAppScheme } from '../../lib/useScheme'
import { useCanUseLiveConvex } from '../../lib/workspaceData'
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
import { ApnsCredentialsForm } from './ApnsCredentialsForm'

export type SettingsFocusSection =
  'overview' | 'apple' | 'google' | 'googleCloud' | 'apns' | 'posthog'
type Props = { initialSection?: SettingsFocusSection; embeddedPage?: boolean }
type LiveProps = Props & {
  liveMode: boolean
  conn?: ReturnType<typeof useQuery<typeof api.connections.index.get>>
  save?: ReturnType<typeof useAction<typeof api.connections.index.save>>
  disc?: ReturnType<typeof useMutation<typeof api.connections.index.disconnect>>
}
type EdKey = 'apple' | 'google' | 'apns'

function SettingsContent(p: LiveProps) {
  const ws = useWorkspace()
  const { value: scheme, set: setScheme, canToggle } = useAppScheme()
  const analyticsPrivacy = useAnalyticsOptOut()
  const { isBusy, errs, setErr, run } = useBusyTask<'apple' | 'google'>()
  const [openEd, setOpenEd] = useState<EdKey | null>(
    p.initialSection === 'apple' || p.initialSection === 'google' || p.initialSection === 'apns'
      ? p.initialSection
      : null,
  )
  const [pendingGc, setPendingGc] = useState<{ url: string; prev?: number } | null>(null)
  const [pendingPh, setPendingPh] = useState<{ url: string; prev?: number } | null>(null)

  const planName = ws.activePlan
    ? (plans.find((x) => x.id === ws.activePlan)?.name ?? ws.activePlan)
    : null
  const apple = p.conn?.appleAuth ?? null
  const google = p.conn?.googleAuth ?? null
  const gc = p.conn?.googleCloud ?? null
  const ph = p.conn?.posthog ?? null
  const apns = p.conn?.apns ?? null
  const [appleDraft, setAppleDraft] = useState<AppleAuthDraft>(() => emptyAppleDraft(apple))
  const [googleDraft, setGoogleDraft] = useState<GoogleAuthDraft>(() =>
    emptyGoogleDraft(google?.clientId),
  )

  useEffect(() => {
    if (apple?.teamId || apple?.keyId)
      setAppleDraft((d) =>
        d.teamId && d.keyId
          ? d
          : { ...d, teamId: d.teamId || apple.teamId || '', keyId: d.keyId || apple.keyId || '' },
      )
  }, [apple?.teamId, apple?.keyId])
  useEffect(() => {
    if (google?.clientId)
      setGoogleDraft((d) => (d.clientId ? d : { ...d, clientId: google.clientId }))
  }, [google?.clientId])

  const connect = (prov: 'github' | 'convex' | 'googleCloud' | 'posthog') =>
    p.liveMode &&
    void run(
      prov === 'googleCloud' ? 'gc:connect' : prov === 'posthog' ? 'ph:connect' : prov,
      async () => {
        hapticSelection()
        const flow = await ws.connectProvider(prov)
        if (flow?.url) {
          if (prov === 'googleCloud') setPendingGc({ url: flow.url, prev: gc?.connectedAt })
          if (prov === 'posthog') setPendingPh({ url: flow.url, prev: ph?.connectedAt })
          await openExternalUrl(flow.url)
        } else {
          const label =
            prov === 'github'
              ? 'GitHub'
              : prov === 'convex'
                ? 'Convex'
                : prov === 'posthog'
                  ? 'PostHog'
                  : 'Google Cloud'
          ws.showToast(`Sign in first to connect ${label}`, 'neutral')
        }
      },
    )

  const disconnect = (
    slot: 'cloudflare' | 'googleCloud' | 'posthog' | 'appleAuth' | 'googleAuth',
    lbl: string,
    errSlot?: 'apple' | 'google',
  ) =>
    p.disc &&
    run(
      slot === 'googleCloud'
        ? 'gc:disconnect'
        : slot === 'posthog'
          ? 'ph:disconnect'
          : (errSlot ?? slot),
      async () => {
        hapticSelection()
        await p.disc!({ slot })
        if (slot === 'googleCloud') setPendingGc(null)
        if (slot === 'posthog') setPendingPh(null)
        if (slot === 'appleAuth') setAppleDraft(emptyAppleDraft(null))
        if (slot === 'googleAuth') setGoogleDraft(emptyGoogleDraft())
        if (errSlot) setOpenEd(null)
        ws.showToast(`${lbl} disconnected`, 'neutral')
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
  const authBase = (
    k: 'apple' | 'google',
    saveLabel: string,
    demoNote: string,
    discSlot: 'appleAuth' | 'googleAuth',
    discLbl: string,
  ) => ({
    saveLabel,
    disabled: !p.liveMode,
    demoNote: p.liveMode ? undefined : demoNote,
    busy: isBusy(k),
    error: errs[k],
    onSave: () => saveAuth(k),
    onRemove: async () => {
      await disconnect(discSlot, discLbl, k)
    },
  })
  const gcBusy = isBusy('gc:connect') || isBusy('gc:disconnect')
  const phBusy = isBusy('ph:connect') || isBusy('ph:disconnect')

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
            <ActionBtn icon="user" onClick={ws.onOpenSettings}>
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

      <SettingSection label="Analytics">
        <SettingRow
          icon={<Glyph name="analytics" size={18} />}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>PostHog</span>
              {ph ? <Badge variant="secondary">{`${ph.region.toUpperCase()} Cloud`}</Badge> : null}
            </span>
          }
          subtitle={
            ph
              ? `${ph.organizationName}${ph.email ? ` · ${ph.email}` : ''}`
              : 'Events, session replay, error tracking, feature flags & AI usage via OAuth'
          }
          trailing={
            p.liveMode ? (
              <>
                {ph ? (
                  <ActionBtn
                    danger
                    disabled={phBusy}
                    onClick={() => void disconnect('posthog', 'PostHog')}
                  >
                    {isBusy('ph:disconnect') ? 'Disconnecting…' : 'Disconnect'}
                  </ActionBtn>
                ) : null}
                <ActionBtn
                  variant={ph ? 'outline' : 'default'}
                  disabled={phBusy}
                  onClick={() => connect('posthog')}
                >
                  {isBusy('ph:connect') ? 'Opening…' : ph ? 'Reconnect' : 'Connect'}
                </ActionBtn>
              </>
            ) : (
              <Badge variant={ws.connections.posthog ? 'success' : 'secondary'}>
                {ws.connections.posthog ? 'Connected' : 'Connect'}
              </Badge>
            )
          }
        >
          {p.liveMode && pendingPh && ph?.connectedAt === pendingPh.prev ? (
            <>
              <span className="text-xs text-muted-foreground">
                If your browser blocked the new tab, open PostHog authorization directly:
              </span>
              <ActionBtn
                variant="default"
                endIcon="external"
                className="self-start"
                onClick={() => {
                  hapticSelection()
                  void openExternalUrl(pendingPh.url)
                }}
              >
                Open PostHog OAuth
              </ActionBtn>
            </>
          ) : null}
        </SettingRow>
      </SettingSection>

      <SettingSection label="Sign-In Defaults">
        <SettingRow
          icon={<PlatformIcon platform="ios" size={18} />}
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
              {...authBase(
                'apple',
                'Save Apple connection',
                'Sign in to save encrypted Apple Sign-In defaults across your apps.',
                'appleAuth',
                'Apple Sign-In',
              )}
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
              {...authBase(
                'google',
                'Save Google connection',
                'Sign in to upload Google Cloud client_secret.json or enter Client ID & Secret.',
                'googleAuth',
                'Google OAuth',
              )}
            />
          ) : null}
        </SettingRow>
      </SettingSection>

      {p.liveMode ? (
        <SettingSection label="Push Notifications">
          <SettingRow
            icon={<PlatformIcon platform="android" size={18} />}
            title="Google Cloud"
            subtitle={gc ? gc.email : 'Android push provisioning via Firebase Cloud Messaging'}
            trailing={
              <>
                {gc ? (
                  <ActionBtn
                    danger
                    disabled={gcBusy}
                    onClick={() => void disconnect('googleCloud', 'Google Cloud')}
                  >
                    {isBusy('gc:disconnect') ? 'Disconnecting…' : 'Disconnect'}
                  </ActionBtn>
                ) : null}
                <ActionBtn
                  variant={gc ? 'outline' : 'default'}
                  disabled={gcBusy}
                  onClick={() => connect('googleCloud')}
                >
                  {isBusy('gc:connect') ? 'Opening…' : gc ? 'Reconnect' : 'Connect'}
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
                  endIcon="external"
                  className="self-start"
                  onClick={() => {
                    hapticSelection()
                    void openExternalUrl(pendingGc.url)
                  }}
                >
                  Open Google Cloud OAuth
                </ActionBtn>
              </>
            ) : null}
          </SettingRow>
          <SettingRow
            icon={<PlatformIcon platform="ios" size={18} />}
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
        {(
          [
            [
              'testflight',
              'App Store Connect',
              p.conn?.apple
                ? `Issuer ${p.conn.apple.issuerId.slice(0, 8)}…${p.conn.apple.macosCert ? ' · macOS signing ready' : ''}`
                : 'Configure via CLI (disposabl connections save)',
              Boolean(p.conn?.apple),
            ],
            [
              'google-play',
              'Google Play Console',
              p.conn?.play
                ? p.conn.play.clientEmail
                : 'Configure via CLI (disposabl connections save)',
              Boolean(p.conn?.play),
            ],
          ] as const
        ).map(([plat, title, sub, ok]) => (
          <SettingRow
            key={plat}
            icon={<PlatformIcon platform={plat} size={18} />}
            title={title}
            subtitle={sub}
            trailing={
              <Badge variant={ok ? 'success' : 'secondary'}>{ok ? 'Connected' : 'Not set'}</Badge>
            }
          />
        ))}
      </SettingSection>

      {p.embeddedPage ? (
        <SettingSection label="Workspace">
          <SettingRow
            icon={<Glyph name="credit" size={18} color="var(--muted-foreground)" />}
            title="Plans & credits"
            subtitle={
              ws.credits !== null ? (
                <span className="tabular-nums">{`${planName ? `${planName} · ` : ''}${Math.floor(ws.credits).toLocaleString()} credits`}</span>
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
          {analyticsPrivacy.enabled ? (
            <SettingRow
              icon={<Glyph name="shield" size={18} color="var(--muted-foreground)" />}
              title="Usage analytics & crash reports"
              subtitle="Help improve Disposabl by sharing anonymous usage and crash diagnostics"
              trailing={
                <Switch
                  aria-label="Usage analytics & crash reports"
                  checked={!analyticsPrivacy.optedOut}
                  onCheckedChange={(enabled) => {
                    hapticSelection()
                    analyticsPrivacy.setOptedOut(!enabled)
                  }}
                />
              }
            />
          ) : null}
        </SettingSection>
      ) : null}
    </div>
  )
}

function LiveSettingsData(props: Props) {
  const { isAuthenticated } = useWorkspace()
  return (
    <SettingsContent
      {...props}
      liveMode
      conn={useQuery(api.connections.index.get, isAuthenticated ? {} : 'skip')}
      save={useAction(api.connections.index.save)}
      disc={useMutation(api.connections.index.disconnect)}
    />
  )
}

export function SettingsView(props: Props) {
  const { isDemo } = useWorkspace()
  const liveConvex = useCanUseLiveConvex()
  return liveConvex && !isDemo ? (
    <LiveSettingsData {...props} />
  ) : (
    <SettingsContent {...props} liveMode={false} />
  )
}
