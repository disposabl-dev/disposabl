import { useAction, useQuery } from 'convex/react'
import { Button, Input } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { Badge } from '@disposabl/kit/client/ui'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import { hapticNotification, hapticSelection, openExternalUrl } from '../../lib/native'
import { settingsErrorMessage } from '../../lib/settingsData'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'
import {
  ActionBtn,
  AlertBox,
  INPUT_CLS,
  SettingGroup,
  SettingRow,
  useBusyTask,
  useCopyToast,
} from '../shared/SettingRow'
import { useWorkspaceActions } from '../shell/WorkspaceContext'

type AnalyticsResult = NonNullable<ReturnType<typeof useQuery<typeof api.analytics.index.status>>>
type AnalyticsError = NonNullable<AnalyticsResult['error']>

const STATUS_BADGE = {
  enabled: ['Enabled', 'success'],
  pending_connection: ['Connect PostHog', 'warning'],
  needs_attention: ['Needs attention', 'destructive'],
  disabled: ['Disabled', 'secondary'],
} as const

const CONVEX_STREAM_BADGE = {
  active: ['Active', 'success'],
  pro_plan_required: ['Convex Pro required', 'warning'],
  failed: ['Sync failed', 'destructive'],
  skipped: ['Not configured', 'secondary'],
} as const

function LiveAppAnalyticsTab({ app }: { app: AppItem }) {
  const { connectProvider, showToast } = useWorkspaceActions()
  const copy = useCopyToast()
  const { isBusy, anyBusy: writeBusy, errs, run } = useBusyTask<'req' | 'key'>()
  const { isBusy: isAuxBusy, errs: auxErrs, run: runAux } = useBusyTask<'req'>()
  const appId = app._id as Id<'apps'>

  const status = useQuery(api.analytics.index.status, { appId })
  const enableAction = useAction(api.analytics.index.enable)
  const disableAction = useAction(api.analytics.index.disable)
  const syncAction = useAction(api.analytics.index.syncIntegrations)
  const listProjectsAction = useAction(api.analytics.index.listProjects)

  const [actionError, setActionError] = useState<AnalyticsError | null>(null)
  const [oauth, setOauth] = useState<{ connectUrl?: string; connectUrlError?: string } | null>(null)
  const [projectPicker, setProjectPicker] = useState<Array<{ id: number; name: string }> | null>(
    null,
  )
  const [showPersonalKey, setShowPersonalKey] = useState(false)
  const [personalKeyDraft, setPersonalKeyDraft] = useState('')
  const prevConnectedRef = useRef<boolean | undefined>(undefined)
  const prevEnabledRef = useRef<boolean | undefined>(undefined)
  const prevStatusErrorKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!status) return
    const connected = status.account.posthogConnected
    const enabled = status.enabled
    const statusErrorKey = status.error ? `${status.error.code}:${status.error.message}` : null
    if (connected) {
      if (prevConnectedRef.current === false) {
        setOauth(null)
        setActionError((prev) =>
          prev && (prev.code === 'posthog_not_connected' || prev.code === 'posthog_auth_revoked')
            ? null
            : prev,
        )
      } else {
        setActionError((prev) => (prev?.code === 'posthog_not_connected' ? null : prev))
      }
    }
    // Clear stale local actionError/oauth whenever backend status.error transitions to a different
    // error (e.g. posthog_auth_revoked -> posthog_project_limit after reconnect) or clears to null,
    // and clear ephemeral app_not_ready as soon as provisioning finishes and records a real error.
    if (statusErrorKey !== prevStatusErrorKeyRef.current) {
      if (prevStatusErrorKeyRef.current !== null) {
        setActionError(null)
        setOauth(null)
      } else if (statusErrorKey !== null) {
        setActionError((prev) => (prev?.code === 'app_not_ready' ? null : prev))
      }
    }
    if (prevEnabledRef.current === false && enabled && !status.error) {
      setActionError(null)
      setOauth(null)
      setProjectPicker(null)
    }
    prevConnectedRef.current = connected
    prevEnabledRef.current = enabled
    prevStatusErrorKeyRef.current = statusErrorKey
  }, [status])

  if (!status) {
    return (
      <span className="py-3 text-xs text-muted-foreground">
        {status === undefined ? 'Loading analytics…' : 'Analytics settings unavailable.'}
      </span>
    )
  }

  const openPostHogOAuth = () => {
    hapticSelection()
    // Always start a fresh PostHog OAuth flow so clicking Connect PostHog never reopens a
    // 10-minute expired or superseded authorization URL from an earlier attempt.
    void runAux('ph:oauth', async () => {
      let url: string | undefined
      try {
        const flow = await connectProvider('posthog')
        url = flow?.url
        if (url) {
          setOauth({ connectUrl: url, connectUrlError: undefined })
          await openExternalUrl(url)
        } else {
          setOauth({
            connectUrl: undefined,
            connectUrlError: 'Could not start PostHog OAuth flow.',
          })
        }
      } catch (err) {
        setOauth({ connectUrl: url, connectUrlError: settingsErrorMessage(err) })
      }
    })
  }

  const runEnable = (opts?: { projectId?: number; personalApiKey?: string | null }) =>
    void run(
      opts?.personalApiKey !== undefined ? 'key' : 'enable',
      async () => {
        const res = await enableAction({
          appId,
          ...(opts?.projectId !== undefined ? { projectId: opts.projectId } : {}),
          ...(opts?.personalApiKey !== undefined ? { personalApiKey: opts.personalApiKey } : {}),
        })
        if (res.enabled && !res.error) {
          setActionError(null)
          setOauth(null)
          setProjectPicker(null)
          if (opts?.personalApiKey !== undefined) {
            setPersonalKeyDraft('')
            setShowPersonalKey(false)
          }
          hapticNotification('success')
          showToast(
            opts?.personalApiKey !== undefined
              ? opts.personalApiKey
                ? 'Convex local flag evaluation key saved'
                : 'Convex local flag evaluation key cleared'
              : opts?.projectId !== undefined
                ? `Linked PostHog project #${opts.projectId}`
                : 'PostHog analytics enabled',
            'success',
          )
        } else {
          setActionError(res.error ?? null)
          if (
            res.error?.code === 'posthog_not_connected' ||
            res.error?.code === 'posthog_auth_revoked'
          ) {
            setOauth({
              connectUrl: res.error.connectUrl,
              connectUrlError: res.error.connectUrlError,
            })
          } else {
            setOauth(null)
          }
          hapticNotification('error')
        }
      },
      { slot: opts?.personalApiKey !== undefined ? 'key' : 'req', exclusive: true },
    )

  const runDisable = () =>
    void run(
      'disable',
      async () => {
        const res = await disableAction({ appId })
        setOauth(null)
        setProjectPicker(null)
        if (res.error) {
          setActionError(res.error)
          hapticNotification('error')
        } else {
          setActionError(null)
          hapticSelection()
          showToast('Analytics disabled', 'neutral')
        }
      },
      { slot: 'req', exclusive: true },
    )

  const runSync = () =>
    void run(
      'sync',
      async () => {
        const res = await syncAction({ appId })
        if (res.error) {
          setActionError(res.error)
          if (
            res.error.code === 'posthog_not_connected' ||
            res.error.code === 'posthog_auth_revoked'
          ) {
            setOauth({
              connectUrl: res.error.connectUrl,
              connectUrlError: res.error.connectUrlError,
            })
          }
          hapticNotification('error')
        } else if (res.convexIntegrations.status === 'failed') {
          setActionError(null)
          setOauth(null)
          hapticNotification('error')
          showToast(
            res.convexIntegrations.note
              ? `Convex stream sync failed: ${res.convexIntegrations.note}`
              : 'PostHog secrets synced, but Convex Pro stream sync failed',
            'error',
          )
        } else {
          setActionError(null)
          setOauth(null)
          hapticNotification('success')
          showToast(
            res.convexIntegrations.status === 'active'
              ? 'PostHog & Convex streams synced'
              : 'PostHog secrets synced',
            'success',
          )
        }
      },
      { slot: 'req', exclusive: true },
    )

  const loadProjects = () =>
    void runAux(
      'projects',
      async () => {
        const res = await listProjectsAction({ appId })
        setProjectPicker(res.projects)
      },
      { slot: 'req' },
    )

  const busy = writeBusy
  const oauthBusy = isAuxBusy('ph:oauth')
  const keyBusy = isBusy('key')
  const projectsBusy = isAuxBusy('projects')

  const [statusLabel, statusVariant] = STATUS_BADGE[status.status]
  const [streamLabel, streamVariant] = CONVEX_STREAM_BADGE[status.convexIntegrations.status]

  const baseError: AnalyticsError | null = actionError ?? status.error ?? null
  const resolvedError: AnalyticsError | null =
    baseError &&
    (baseError.code === 'posthog_not_connected' || baseError.code === 'posthog_auth_revoked') &&
    oauth
      ? { ...baseError, ...oauth }
      : baseError

  const limitProjects =
    resolvedError?.code === 'posthog_project_limit'
      ? (resolvedError.existingProjects ?? projectPicker ?? [])
      : []

  return (
    <div className="flex flex-col gap-3.5">
      <SettingGroup>
        <SettingRow
          icon={<Glyph name="analytics" size={18} color="var(--ds-ink)" />}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>Analytics (PostHog)</span>
              <Badge variant={statusVariant}>{statusLabel}</Badge>
            </span>
          }
          subtitle={
            status.enabled
              ? 'Events, session replay, error tracking, feature flags, logs & AI usage active across all platforms.'
              : 'Pre-wired across Web, iOS, Android, macOS, CLI & Convex. Enable anytime — even after launch.'
          }
          trailing={
            status.enabled ? (
              <ActionBtn variant="outline" disabled={busy} onClick={runDisable}>
                {isBusy('disable') ? 'Disabling…' : 'Disable'}
              </ActionBtn>
            ) : status.featureEnabled ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <ActionBtn variant="outline" disabled={busy} onClick={runDisable}>
                  {isBusy('disable') ? 'Disabling…' : 'Disable'}
                </ActionBtn>
                <ActionBtn variant="default" disabled={busy} onClick={() => runEnable()}>
                  {isBusy('enable') ? 'Enabling…' : status.error ? 'Retry' : 'Enable'}
                </ActionBtn>
              </div>
            ) : (
              <ActionBtn variant="default" disabled={busy} onClick={() => runEnable()}>
                {isBusy('enable') ? 'Enabling…' : 'Enable Analytics'}
              </ActionBtn>
            )
          }
        >
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Glyph name="plug" size={14} color="var(--muted-foreground)" />
                <span className="truncate text-sm text-foreground">
                  {status.account.posthogConnected
                    ? `PostHog · ${status.account.organizationName ?? 'Connected'}${
                        status.account.region ? ` (${status.account.region.toUpperCase()})` : ''
                      }`
                    : 'PostHog account · OAuth required'}
                </span>
              </div>
              <Badge variant={status.account.posthogConnected ? 'success' : 'secondary'}>
                {status.account.posthogConnected ? 'Connected' : 'Not connected'}
              </Badge>
            </div>

            {status.project ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Glyph name="analytics" size={14} color="var(--muted-foreground)" />
                  <span className="truncate text-sm text-foreground">
                    {`Project · ${status.project.projectName}`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge variant="secondary">{`${status.project.region.toUpperCase()} Cloud`}</Badge>
                  <ActionBtn
                    compact
                    endIcon="external"
                    onClick={() => {
                      hapticSelection()
                      void openExternalUrl(status.project!.dashboardUrl)
                    }}
                  >
                    Open in PostHog
                  </ActionBtn>
                </div>
              </div>
            ) : null}

            {status.enabled ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Glyph name="convex" size={14} color="var(--muted-foreground)" />
                    <span className="truncate text-sm text-foreground">
                      Convex Logs &amp; Error Tracking
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={streamVariant}>{streamLabel}</Badge>
                    <ActionBtn compact icon="refresh" disabled={busy} onClick={runSync}>
                      {isBusy('sync') ? 'Syncing…' : 'Sync'}
                    </ActionBtn>
                  </div>
                </div>
                {status.convexIntegrations.note ? (
                  <span className="text-xs leading-snug text-muted-foreground">
                    {status.convexIntegrations.note}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {status.enabled ? (
            <div className="flex flex-col gap-2 border-t border-border pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  aria-expanded={showPersonalKey}
                  onClick={() => {
                    hapticSelection()
                    setShowPersonalKey((v) => !v)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <Glyph name={showPersonalKey ? 'chevron-down' : 'chevron-right'} size={13} />
                  <span>Convex local flag evaluation key (optional)</span>
                </Button>
                {status.project?.hasPersonalApiKey ? (
                  <Badge variant="success">Configured</Badge>
                ) : null}
              </div>

              {showPersonalKey ? (
                <div className="flex flex-col gap-2">
                  <span className="text-xs text-muted-foreground">
                    Optional PostHog Personal API Key (<code className="font-mono">phx_…</code>) for
                    low-latency server-side local feature flag evaluation in Convex. Events, error
                    tracking, AI usage, and remote flags work without it.
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="password"
                      aria-label="PostHog Personal API Key"
                      className={`${INPUT_CLS} min-w-[200px] flex-1`}
                      placeholder={
                        status.project?.hasPersonalApiKey
                          ? 'Saved — enter to replace (phx_…)'
                          : 'phx_…'
                      }
                      autoCapitalize="none"
                      value={personalKeyDraft}
                      onValueChange={setPersonalKeyDraft}
                    />
                    <ActionBtn
                      variant="default"
                      disabled={busy || !personalKeyDraft.trim()}
                      onClick={() =>
                        runEnable({
                          projectId: status.project?.projectId,
                          personalApiKey: personalKeyDraft.trim(),
                        })
                      }
                    >
                      {keyBusy ? 'Saving…' : 'Save key'}
                    </ActionBtn>
                    {status.project?.hasPersonalApiKey ? (
                      <ActionBtn
                        danger
                        disabled={busy}
                        onClick={() =>
                          runEnable({
                            projectId: status.project?.projectId,
                            personalApiKey: null,
                          })
                        }
                      >
                        Clear
                      </ActionBtn>
                    ) : null}
                  </div>
                  {errs.key ? (
                    <span role="alert" className="text-xs text-destructive">
                      {errs.key}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </SettingRow>
      </SettingGroup>

      {errs.req || auxErrs.req ? <AlertBox>{errs.req ?? auxErrs.req}</AlertBox> : null}

      {resolvedError ? (
        <AlertBox className="border-transparent bg-ds-error-soft p-3 text-foreground">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <div className="flex items-center gap-1.5">
              <Glyph name="alert" size={14} color="var(--destructive)" />
              <span className="text-sm font-medium text-destructive">{resolvedError.title}</span>
            </div>
            <span className="text-xs leading-snug text-muted-foreground">
              {resolvedError.message}
            </span>
            {resolvedError.connectUrlError ? (
              <span className="text-xs text-muted-foreground">{resolvedError.connectUrlError}</span>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {resolvedError.action === 'connect_posthog' ? (
                <>
                  <ActionBtn
                    variant="default"
                    endIcon="external"
                    disabled={oauthBusy}
                    onClick={() => openPostHogOAuth()}
                  >
                    {oauthBusy ? 'Opening…' : 'Connect PostHog'}
                  </ActionBtn>
                  {resolvedError.connectUrl ? (
                    <ActionBtn
                      icon="copy"
                      disabled={oauthBusy}
                      onClick={() => copy(resolvedError.connectUrl!, 'PostHog OAuth link copied')}
                    >
                      Copy link
                    </ActionBtn>
                  ) : null}
                </>
              ) : null}

              {resolvedError.action === 'upgrade_or_link_project' ? (
                <>
                  {resolvedError.billingUrl ? (
                    <ActionBtn
                      variant="default"
                      endIcon="external"
                      onClick={() => {
                        hapticSelection()
                        void openExternalUrl(resolvedError.billingUrl!)
                      }}
                    >
                      Open PostHog Billing
                    </ActionBtn>
                  ) : null}
                  <ActionBtn variant="outline" disabled={busy} onClick={() => runEnable()}>
                    {isBusy('enable') ? 'Retrying…' : 'Retry creating project'}
                  </ActionBtn>
                  {limitProjects.length === 0 ? (
                    <ActionBtn variant="outline" disabled={projectsBusy} onClick={loadProjects}>
                      {projectsBusy ? 'Loading projects…' : 'Browse existing projects'}
                    </ActionBtn>
                  ) : null}
                </>
              ) : null}

              {resolvedError.action === 'retry_cleanup' ? (
                <ActionBtn variant="default" disabled={busy} onClick={runDisable}>
                  {isBusy('disable') ? 'Retrying cleanup…' : 'Retry cleanup'}
                </ActionBtn>
              ) : null}

              {resolvedError.action === 'retry' ? (
                <ActionBtn
                  variant="default"
                  disabled={busy}
                  onClick={() =>
                    resolvedError.code === 'cleanup_failed'
                      ? runDisable()
                      : status.enabled
                        ? runSync()
                        : runEnable()
                  }
                >
                  {resolvedError.code === 'cleanup_failed'
                    ? isBusy('disable')
                      ? 'Retrying cleanup…'
                      : 'Retry cleanup'
                    : status.enabled
                      ? isBusy('sync')
                        ? 'Retrying sync…'
                        : 'Retry sync'
                      : isBusy('enable')
                        ? 'Retrying…'
                        : 'Retry'}
                </ActionBtn>
              ) : null}

              {resolvedError.cliCommand ? (
                <ActionBtn
                  icon="terminal"
                  onClick={() => copy(resolvedError.cliCommand!, 'CLI command copied')}
                >
                  Copy CLI
                </ActionBtn>
              ) : null}
            </div>

            {resolvedError.code === 'posthog_project_limit' && limitProjects.length > 0 ? (
              <div className="flex flex-col gap-2 border-t border-border pt-2.5">
                <span className="text-xs font-medium text-foreground">
                  Or link an existing PostHog project
                </span>
                <div className="flex flex-col gap-1.5">
                  {limitProjects.map((proj) => (
                    <div
                      key={proj.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-xs font-medium text-foreground">
                          {proj.name}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {`Project #${proj.id}`}
                        </span>
                      </div>
                      <ActionBtn
                        compact
                        variant="outline"
                        disabled={busy}
                        onClick={() => runEnable({ projectId: proj.id })}
                      >
                        Link project
                      </ActionBtn>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </AlertBox>
      ) : null}
    </div>
  )
}

export const AppAnalyticsTab = ({ app, liveMode }: { app: AppItem; liveMode: boolean }) =>
  liveMode ? (
    <LiveAppAnalyticsTab app={app} />
  ) : (
    <SettingGroup>
      <SettingRow
        icon={<Glyph name="analytics" size={18} color="var(--ds-ink)" />}
        title="Analytics (PostHog)"
        subtitle="Sign in to connect PostHog via OAuth and enable analytics on any app — even after launch."
        trailing={<Badge variant="secondary">Disabled</Badge>}
      />
    </SettingGroup>
  )
