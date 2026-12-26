import { storeCompliancePages } from '@disposabl/kit/routes'
import { useAction, useMutation, useQuery } from 'convex/react'
import { AlertDialog, SafeArea, Scroll } from 'one/ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../../packages/backend/convex/_generated/dataModel'
import {
  copyText,
  hapticNotification,
  hapticSelection,
  openExternalUrl,
  revokePreviewUri,
} from '../../lib/native'
import {
  DEMO_BUILDS,
  defaultIdentifierForApp,
  getDemoListingSnapshot,
  getDemoPublishingDetails,
  getReleasePipelineState,
  sourceLabel,
  statusMeta,
  stripEmailNoise,
  summarizeStoreFeedback,
  type AppPublishingDetails,
  type ListingUpdateInput,
  type RolloutMode,
  type StoreBuildItem,
  type StoreKind,
  type StoreListingSnapshot,
} from '../../lib/publishingData'
import { formatRelativeTime, type AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { AppGlyphTile } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion'
import { Badge } from '../ui/badge'
import { Banner } from '../ui/banner'
import { Button } from '../ui/button'
import { Field, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Skeleton } from '../ui/skeleton'
import { SwitchRow } from '../ui/switch-row'
import { Textarea } from '../ui/textarea'
import { PublishListingPanel } from './PublishListingPanel'
import { PublishMediaPanel, type PickedStoreFile } from './PublishMediaPanel'

const BADGE_TONE_CLASS = {
  neutral: 'border-transparent bg-secondary text-muted-foreground',
  info: 'border-transparent bg-[light-dark(#eef5ff,#111f33)] text-[light-dark(#1d5fb8,#6bb3ff)]',
  success: 'border-transparent bg-[light-dark(#e7f5ed,#10261b)] text-[light-dark(#146c43,#34d399)]',
  warning: 'border-transparent bg-[light-dark(#fef5e1,#2e1f07)] text-[light-dark(#9a4d04,#fbbf24)]',
  danger: 'border-transparent bg-[light-dark(#fef1f2,#2b1215)] text-[light-dark(#b91c2e,#ff6b7a)]',
} as const

function OptionSelect({
  value,
  options,
  onChange,
  disabled,
  'aria-label': ariaLabel,
}: {
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (next: string) => void
  disabled?: boolean
  'aria-label'?: string
}) {
  return (
    <Select
      presentation="adaptive"
      items={options.map((opt) => ({ value: opt.value, label: opt.label }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== value) onChange(next)
      }}
    >
      <SelectTrigger aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value} label={opt.label}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

type PublishActions = {
  connectApple: (input: {
    issuerId: string
    keyId: string
    privateKey: string
    p12?: string
    password?: string
  }) => Promise<{ issuerId: string; apps: Array<{ id: string; bundleId: string; name: string }> }>
  connectPlay: (input: {
    serviceAccountJson: string
    packageName?: string
  }) => Promise<{ clientEmail: string; verified: boolean; reportingAvailable?: boolean }>
  configure: (input: {
    store: StoreKind
    identifier: string
    autoPublish: boolean
    rolloutMode: RolloutMode
  }) => Promise<unknown>
  listBuilds: (store: StoreKind) => Promise<{
    builds: StoreBuildItem[]
    liveVersionName?: string
    liveBuildNumber?: string
    reportingAvailable?: boolean
  }>
  publish: (input: {
    store: StoreKind
    buildId?: string
    versionName: string
    buildNumber: string
    whatsNew?: string
    reviewNotes?: string
    autoPublish: boolean
    rolloutMode: RolloutMode
    replaceInReview?: boolean
  }) => Promise<unknown>
  goLive: (releaseId: string) => Promise<unknown>
  updateRollout: (input: {
    releaseId: string
    action: 'expand' | 'complete' | 'pause' | 'resume'
    percent?: number
  }) => Promise<unknown>
  cancel: (releaseId: string) => Promise<unknown>
  sync: (releaseId: string) => Promise<unknown>
  syncAll: () => Promise<unknown>
  addComment: (input: {
    releaseId: string
    comment: string
    markStatus?: 'rejected' | 'additional_review'
  }) => Promise<unknown>
  inspectListing: (input: { store: StoreKind; locale: string }) => Promise<StoreListingSnapshot>
  updateListing: (input: ListingUpdateInput) => Promise<unknown>
  uploadScreenshots: (input: {
    store: StoreKind
    displayType: string
    locale: string
    replace: boolean
    files: PickedStoreFile[]
  }) => Promise<unknown>
  uploadVideo: (input: {
    previewType: string
    locale: string
    posterTimeCode?: string
    replace: boolean
    file: PickedStoreFile
  }) => Promise<unknown>
  deleteMediaAsset: (input: {
    store: StoreKind
    kind?: 'screenshot' | 'preview'
    assetId?: string
    imageType?: string
    locale?: string
  }) => Promise<unknown>
  getInboxEmail: (emailId: string) => Promise<{
    id: string
    bodyText?: string
    snippet: string
    fetchedFromResend: boolean
    fetchError?: string
  }>
}

const PLAY_USERS_PERMISSIONS_URL =
  'https://play.google.com/console/developers/users-and-permissions'

function errorText(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const data = (err as { data: unknown }).data
    if (typeof data === 'string' && data.trim()) return data.trim()
  }
  if (err instanceof Error && err.message) return err.message
  return 'Something went wrong. Please try again.'
}

function badgeToneFromStatus(
  tone: 'neutral' | 'amber' | 'emerald' | 'blue' | 'error',
): 'neutral' | 'warning' | 'success' | 'info' | 'danger' {
  if (tone === 'amber') return 'warning'
  if (tone === 'emerald') return 'success'
  if (tone === 'blue') return 'info'
  if (tone === 'error') return 'danger'
  return 'neutral'
}

function ReleasePipelineTrack({
  status,
}: {
  status?: AppPublishingDetails['releases'][number]['status']
}) {
  const { steps } = getReleasePipelineState(status)
  return (
    <div className="ds-sm-track" role="list" aria-label="Release progress">
      {steps.map((step, i) => {
        const leftDone =
          i > 0 &&
          (step.visual === 'done' ||
            step.visual === 'current' ||
            step.visual === 'error' ||
            step.visual === 'warning')
        const rightDone = i < steps.length - 1 && step.visual === 'done'
        return (
          <div key={step.id} className="ds-sm-step" role="listitem">
            <div className="ds-sm-rail">
              {i > 0 ? (
                <span className={`ds-sm-line is-left${leftDone ? ' is-done' : ''}`} />
              ) : null}
              <span className={`ds-sm-node is-${step.visual}`} />
              {i < steps.length - 1 ? (
                <span className={`ds-sm-line is-right${rightDone ? ' is-done' : ''}`} />
              ) : null}
            </div>
            <span className={`ds-sm-label is-${step.visual}`}>{step.label}</span>
          </div>
        )
      })}
    </div>
  )
}

function StorePipelineCard({
  app,
  store,
  details,
  actions,
  setupOpen,
  onSetupOpenChange,
}: {
  app: AppItem
  store: StoreKind
  details: AppPublishingDetails | null | undefined
  actions: PublishActions
  setupOpen: boolean
  onSetupOpenChange: (open: boolean) => void
}) {
  const { launchPromptInChat, showToast } = useWorkspace()
  const config = store === 'apple' ? details?.configs.apple : details?.configs.play
  const accountConnected =
    store === 'apple' ? Boolean(details?.connections.apple) : Boolean(details?.connections.play)
  const storeName = store === 'apple' ? 'App Store' : 'Google Play'
  const storeIcon = store === 'apple' ? 'ios' : 'google-play'
  const maxNotes = store === 'apple' ? 4000 : 500

  const storeReleases = useMemo(
    () => (details?.releases ?? []).filter((r) => r.store === store),
    [details?.releases, store],
  )
  const latestRelease = storeReleases[0] ?? null
  const storeEvents = useMemo(
    () => (details?.events ?? []).filter((e) => e.store === store),
    [details?.events, store],
  )
  const storeInbox = useMemo(
    () => (details?.inboxEmails ?? []).filter((m) => !m.store || m.store === store),
    [details?.inboxEmails, store],
  )

  const [showChangeAccount, setShowChangeAccount] = useState(false)
  const [identifier, setIdentifier] = useState(() =>
    defaultIdentifierForApp(app.slug, app.githubOwner, store),
  )
  const [autoPublish, setAutoPublish] = useState(true)
  const [rolloutMode, setRolloutMode] = useState<RolloutMode>('full')
  const [appleIssuerId, setAppleIssuerId] = useState('')
  const [appleKeyId, setAppleKeyId] = useState('')
  const [applePrivateKey, setApplePrivateKey] = useState('')
  const [playJson, setPlayJson] = useState('')
  const [discoveredApps, setDiscoveredApps] = useState<
    Array<{ id: string; bundleId: string; name: string }>
  >([])

  const [builds, setBuilds] = useState<StoreBuildItem[]>([])
  const [buildsLoading, setBuildsLoading] = useState(false)
  const [selectedBuildId, setSelectedBuildId] = useState('')
  const [manualVersion, setManualVersion] = useState('1.2.0')
  const [manualBuild, setManualBuild] = useState('')
  const [whatsNew, setWhatsNew] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')
  const [showReviewNotes, setShowReviewNotes] = useState(false)
  const [showCommentBox, setShowCommentBox] = useState(false)
  const [commentDraft, setCommentDraft] = useState('')
  const [showFullFeedback, setShowFullFeedback] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [replacePrompt, setReplacePrompt] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [locale, setLocale] = useState('en-US')
  const [listing, setListing] = useState<StoreListingSnapshot | null>(null)
  const [listingLoading, setListingLoading] = useState(false)
  const [expandedEmailId, setExpandedEmailId] = useState<string | null>(null)
  const [loadingEmailId, setLoadingEmailId] = useState<string | null>(null)
  const [loadedEmailBodies, setLoadedEmailBodies] = useState<Record<string, string>>({})
  const [emailErrors, setEmailErrors] = useState<Record<string, string>>({})

  const configId = config?.identifier ?? null
  const configAutoPublish = config?.autoPublish
  const configRolloutMode = config?.rolloutMode

  useEffect(() => {
    if (configId) {
      setIdentifier(configId)
      if (configAutoPublish !== undefined) setAutoPublish(configAutoPublish)
      if (configRolloutMode !== undefined) setRolloutMode(configRolloutMode)
    } else {
      setIdentifier(defaultIdentifierForApp(app.slug, app.githubOwner, store))
    }
  }, [app.githubOwner, app.slug, configAutoPublish, configId, configRolloutMode, store])

  const loadBuilds = useCallback(async () => {
    if (!configId) return
    setBuildsLoading(true)
    try {
      const res = await actions.listBuilds(store)
      setBuilds(res.builds)
      const latest = res.builds.find((b) => b.ready) ?? res.builds[0]
      if (latest) {
        setSelectedBuildId((prev) => {
          if (prev === '__manual__') return prev
          if (prev && res.builds.some((b) => b.id === prev)) return prev
          setManualVersion(latest.versionName)
          setManualBuild(latest.buildNumber)
          return latest.id
        })
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBuildsLoading(false)
    }
  }, [actions, configId, store])

  const loadListing = useCallback(async () => {
    if (!configId) return
    setListingLoading(true)
    try {
      const snap = await actions.inspectListing({ store, locale })
      setListing(snap)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setListingLoading(false)
    }
  }, [actions, configId, locale, store])

  useEffect(() => {
    if (configId && !setupOpen) {
      void loadBuilds()
      void loadListing()
    }
  }, [configId, loadBuilds, loadListing, setupOpen])

  const latestBuild = useMemo(() => builds.find((b) => b.ready) ?? builds[0] ?? null, [builds])
  const selectedBuild = useMemo(() => {
    if (selectedBuildId === '__manual__') return null
    return builds.find((b) => b.id === selectedBuildId) ?? latestBuild
  }, [builds, latestBuild, selectedBuildId])

  const buildOptions = useMemo(() => {
    const items = builds.map((b, idx) => ({
      value: b.id,
      label: `${idx === 0 ? 'Latest · ' : ''}v${b.versionName} (#${b.buildNumber})${b.ready ? '' : ` · ${b.state}`}`,
    }))
    items.push({ value: '__manual__', label: 'Enter version manually…' })
    return items
  }, [builds])

  const releaseStatusInfo = latestRelease ? statusMeta(latestRelease.status) : null
  const isSetupOpen = !config || setupOpen
  const liveWebUrl = useMemo(() => {
    const prod = app.deployments.find(
      (d) => d.platform === 'web' && d.environment === 'production' && d.url,
    )
    const fallback = app.deployments.find((d) => d.platform === 'web' && d.url)
    return (prod?.url ?? fallback?.url)?.replace(/\/+$/, '')
  }, [app.deployments])
  const rawFeedback = latestRelease?.lastComment || latestRelease?.errorMessage || ''
  const feedbackSummary = summarizeStoreFeedback(rawFeedback)
  const cleanedFeedback = stripEmailNoise(rawFeedback)
  const hasLongFeedback = cleanedFeedback.length > feedbackSummary.length + 24

  const handleConnectApple = async () => {
    if (busy) return
    setBusy('connect-apple')
    setError(null)
    try {
      const res = await actions.connectApple({
        issuerId: appleIssuerId,
        keyId: appleKeyId,
        privateKey: applePrivateKey,
      })
      setDiscoveredApps(res.apps)
      if (res.apps.length === 1 && res.apps[0]) setIdentifier(res.apps[0].bundleId)
      setShowChangeAccount(false)
      setApplePrivateKey('')
      hapticNotification('success')
      showToast('App Store Connect connected', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleConnectPlay = async () => {
    if (busy) return
    setBusy('connect-play')
    setError(null)
    try {
      await actions.connectPlay({
        serviceAccountJson: playJson,
        packageName: identifier.trim() || undefined,
      })
      setShowChangeAccount(false)
      setPlayJson('')
      hapticNotification('success')
      showToast('Google Play connected', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleConfigure = async () => {
    if (busy) return
    setBusy('configure')
    setError(null)
    try {
      await actions.configure({
        store,
        identifier: identifier.trim(),
        autoPublish,
        rolloutMode,
      })
      onSetupOpenChange(false)
      hapticNotification('success')
      showToast(`${storeName} linked`, 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handlePublish = async (replaceInReview = false) => {
    if (busy) return
    const versionName = (selectedBuild?.versionName ?? manualVersion).trim()
    const buildNumber = (selectedBuild?.buildNumber ?? manualBuild).trim()
    if (!versionName || !buildNumber) {
      setError('Select a build or enter version and build number.')
      return
    }
    setBusy('publish')
    setError(null)
    setReplacePrompt(false)
    try {
      await actions.publish({
        store,
        buildId: selectedBuild?.id,
        versionName,
        buildNumber,
        whatsNew: whatsNew.trim() || undefined,
        reviewNotes: reviewNotes.trim() || undefined,
        autoPublish,
        rolloutMode,
        replaceInReview,
      })
      hapticNotification('success')
      showToast(`Submitted v${versionName} to ${storeName}`, 'success')
    } catch (err) {
      const msg = errorText(err)
      setError(msg)
      if (store === 'play' && /in review|failed_precondition/i.test(msg)) {
        setReplacePrompt(true)
      }
    } finally {
      setBusy(null)
    }
  }

  const handleSync = async () => {
    if (!latestRelease || busy) return
    setBusy('sync')
    setError(null)
    try {
      await actions.sync(latestRelease.id)
      hapticSelection()
      showToast(`${storeName} status refreshed`, 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleGoLive = async () => {
    if (!latestRelease || busy) return
    setBusy('go-live')
    setError(null)
    try {
      await actions.goLive(latestRelease.id)
      hapticNotification('success')
      showToast('Release pushed live', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleRollout = async (
    action: 'expand' | 'complete' | 'pause' | 'resume',
    percent?: number,
  ) => {
    if (!latestRelease || busy) return
    setBusy(`rollout-${action}`)
    setError(null)
    try {
      await actions.updateRollout({ releaseId: latestRelease.id, action, percent })
      hapticNotification('success')
      showToast(action === 'complete' ? 'Rollout set to 100%' : 'Rollout updated', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleCancel = async () => {
    if (!latestRelease || busy) return
    setBusy('cancel')
    setError(null)
    try {
      await actions.cancel(latestRelease.id)
      setConfirmCancel(false)
      hapticNotification('success')
      showToast('Review submission canceled', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSaveComment = async (markStatus?: 'rejected' | 'additional_review') => {
    if (!latestRelease || !commentDraft.trim() || busy) return
    setBusy('comment')
    setError(null)
    try {
      await actions.addComment({
        releaseId: latestRelease.id,
        comment: commentDraft.trim(),
        markStatus,
      })
      setCommentDraft('')
      setShowCommentBox(false)
      hapticNotification('success')
      showToast('Reviewer feedback saved', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleFixInChat = () => {
    const snippet = feedbackSummary || rawFeedback
    launchPromptInChat(
      snippet
        ? `Fix this ${storeName} review issue for ${app.name}:\n\n${snippet}`
        : `Prepare ${app.name} to pass ${storeName} review.`,
      { autoSend: false },
    )
  }

  const handleToggleEmail = async (mail: AppPublishingDetails['inboxEmails'][number]) => {
    if (expandedEmailId === mail.id) {
      setExpandedEmailId(null)
      return
    }
    setExpandedEmailId(mail.id)
    const cached = loadedEmailBodies[mail.id] ?? mail.bodyText
    if (!cached && mail.emailId) {
      setLoadingEmailId(mail.id)
      setEmailErrors((prev) => {
        const next = { ...prev }
        delete next[mail.id]
        return next
      })
      try {
        const res = await actions.getInboxEmail(mail.id)
        const body = res.bodyText || res.snippet
        if (body) setLoadedEmailBodies((prev) => ({ ...prev, [mail.id]: body }))
        if (res.fetchError) {
          setEmailErrors((prev) => ({ ...prev, [mail.id]: res.fetchError ?? '' }))
        }
      } catch (err) {
        setEmailErrors((prev) => ({ ...prev, [mail.id]: errorText(err) }))
      } finally {
        setLoadingEmailId(null)
      }
    }
  }

  return (
    <section className="ds-pubpage-card" aria-label={storeName}>
      <div className="ds-pubpage-card-head">
        <div className="ds-col" style={{ gap: 4, minWidth: 0 }}>
          <div className="ds-pubpage-store-title">
            <PlatformIcon platform={storeIcon} size={16} />
            <span>{storeName}</span>
            {config ? (
              <Badge
                variant="secondary"
                className={BADGE_TONE_CLASS[badgeToneFromStatus(releaseStatusInfo?.tone ?? 'neutral')]}
              >
                {latestRelease?.status === 'rolling_out' && latestRelease.rolloutPercent
                  ? `${latestRelease.rolloutPaused ? 'Paused' : 'Rollout'} ${latestRelease.rolloutPercent}%`
                  : (releaseStatusInfo?.label ?? 'Ready')}
              </Badge>
            ) : (
              <Badge variant="secondary" className={BADGE_TONE_CLASS.neutral}>
                Not connected
              </Badge>
            )}
          </div>
          <span
            className="ds-mono ds-truncate"
            style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
          >
            {config?.identifier ?? identifier}
            {latestRelease ? ` · v${latestRelease.versionName} (${latestRelease.buildNumber})` : ''}
          </span>
        </div>

        {config ? (
          <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
            {latestRelease ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Refresh ${storeName} status`}
                disabled={busy !== null}
                onClick={() => void handleSync()}
              >
                <Glyph name="refresh" size={14} />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Open ${storeName} console`}
              onClick={() => void openExternalUrl(latestRelease?.consoleUrl || config.consoleUrl)}
            >
              <Glyph name="external" size={14} />
            </Button>
          </div>
        ) : null}
      </div>

      {error ? (
        <Banner
          tone="danger"
          title={error}
          action={
            error.includes('users-and-permissions') || replacePrompt ? (
              <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {error.includes('users-and-permissions') ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void openExternalUrl(PLAY_USERS_PERMISSIONS_URL)}
                  >
                    Open Play permissions
                  </Button>
                ) : null}
                {replacePrompt ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void handlePublish(true)}
                  >
                    Replace in-review release
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        />
      ) : null}

      {isSetupOpen ? (
        <div className="ds-col" style={{ gap: 12 }}>
          {!accountConnected || showChangeAccount ? (
            <div className="ds-col" style={{ gap: 10 }}>
              {store === 'apple' ? (
                <>
                  <Field>
                    <FieldLabel>Issuer ID</FieldLabel>
                    <Input
                      aria-label="Apple Issuer ID"
                      placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                      value={appleIssuerId}
                      onValueChange={setAppleIssuerId}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Key ID</FieldLabel>
                    <Input
                      aria-label="Apple Key ID"
                      placeholder="XXXXXXXXXX"
                      value={appleKeyId}
                      onValueChange={setAppleKeyId}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Private key (.p8)</FieldLabel>
                    <Textarea
                      aria-label="Apple private key"
                      placeholder="-----BEGIN PRIVATE KEY-----"
                      value={applePrivateKey}
                      onValueChange={setApplePrivateKey}
                    />
                  </Field>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={
                      busy !== null ||
                      !appleIssuerId.trim() ||
                      !appleKeyId.trim() ||
                      !applePrivateKey.trim()
                    }
                    onClick={() => void handleConnectApple()}
                  >
                    {busy === 'connect-apple' ? 'Connecting…' : 'Connect App Store Connect'}
                  </Button>
                </>
              ) : (
                <>
                  <Field>
                    <FieldLabel>Service account JSON</FieldLabel>
                    <Textarea
                      aria-label="Google Play service account JSON"
                      placeholder='{"type":"service_account",...}'
                      value={playJson}
                      onValueChange={setPlayJson}
                    />
                  </Field>
                  <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)', lineHeight: 1.4 }}>
                    Enable View app information, Manage store presence, Release apps to testing
                    tracks &amp; Release to production
                  </span>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={busy !== null || !playJson.trim()}
                    onClick={() => void handleConnectPlay()}
                  >
                    {busy === 'connect-play' ? 'Connecting…' : 'Connect Google Play'}
                  </Button>
                </>
              )}
            </div>
          ) : (
            <div className="ds-row-between" style={{ gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--ds-ink-secondary)' }}>
                {store === 'apple'
                  ? `Connected · ${details?.connections.apple?.issuerId.slice(0, 8)}…`
                  : `Connected · ${details?.connections.play?.clientEmail}`}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setShowChangeAccount(true)}>
                Change
              </Button>
            </div>
          )}

          {discoveredApps.length > 1 ? (
            <OptionSelect
              aria-label="Select Apple app bundle ID"
              value={identifier}
              options={discoveredApps.map((a) => ({
                value: a.bundleId,
                label: `${a.name} (${a.bundleId})`,
              }))}
              onChange={setIdentifier}
            />
          ) : null}

          <Field>
            <FieldLabel>{store === 'apple' ? 'Bundle ID' : 'Package name'}</FieldLabel>
            <Input
              aria-label={store === 'apple' ? 'Bundle ID' : 'Package name'}
              value={identifier}
              onValueChange={setIdentifier}
            />
          </Field>
          <SwitchRow
            title="Auto-publish after approval"
            subtitle="Release automatically when review passes"
            checked={autoPublish}
            onCheckedChange={setAutoPublish}
          />
          <div className="ds-row" style={{ gap: 8, justifyContent: 'flex-end' }}>
            {config ? (
              <Button variant="secondary" size="sm" onClick={() => onSetupOpenChange(false)}>
                Cancel
              </Button>
            ) : null}
            <Button
              variant="default"
              size="sm"
              disabled={busy !== null || !accountConnected || !identifier.trim()}
              onClick={() => void handleConfigure()}
            >
              {busy === 'configure' ? 'Saving…' : `Save ${storeName}`}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <ReleasePipelineTrack status={latestRelease?.status} />

          {/* Single calm contextual banner per store (never stack warning + danger banners) */}
          {(() => {
            if (!latestRelease) return null
            const canCancelApple = store === 'apple' && Boolean(latestRelease.reviewSubmissionId)
            const hasFeedbackIssue =
              latestRelease.status === 'rejected' ||
              latestRelease.status === 'failed' ||
              latestRelease.status === 'additional_review' ||
              Boolean(rawFeedback)

            if (hasFeedbackIssue) {
              const tone = latestRelease.status === 'additional_review' ? 'warning' : 'danger'
              const title =
                latestRelease.status === 'rejected'
                  ? 'Action required'
                  : latestRelease.status === 'failed'
                    ? 'Submission needs attention'
                    : latestRelease.status === 'additional_review'
                      ? 'Store needs more information'
                      : 'Review note'
              return (
                <div className="ds-col" style={{ gap: 8 }}>
                  <Banner
                    tone={tone}
                    title={title}
                    description={
                      showFullFeedback
                        ? cleanedFeedback
                        : feedbackSummary || 'Open the store console for full review details.'
                    }
                    action={
                      <Button variant="default" size="sm" onClick={handleFixInChat}>
                        Fix in Chat
                      </Button>
                    }
                  />
                  <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {hasLongFeedback ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowFullFeedback((v) => !v)}
                      >
                        {showFullFeedback ? 'Show summary' : 'Full message'}
                      </Button>
                    ) : null}
                    {canCancelApple &&
                    (latestRelease.status === 'submitted' ||
                      latestRelease.status === 'reviewing' ||
                      latestRelease.status === 'additional_review') ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => setConfirmCancel(true)}
                      >
                        Cancel review
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => setShowCommentBox((v) => !v)}>
                      {showCommentBox ? 'Hide note' : 'Add note'}
                    </Button>
                  </div>
                </div>
              )
            }

            if (latestRelease.status === 'submitted' || latestRelease.status === 'reviewing') {
              return (
                <Banner
                  tone="info"
                  title={
                    latestRelease.status === 'reviewing'
                      ? 'In store review'
                      : 'Waiting for store review'
                  }
                  action={
                    canCancelApple ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => setConfirmCancel(true)}
                      >
                        Cancel review
                      </Button>
                    ) : undefined
                  }
                />
              )
            }

            if (latestRelease.status === 'approved') {
              return (
                <Banner
                  tone="success"
                  title={
                    store === 'play' && config.playManagedPublishingDetected
                      ? 'Approved — publish in Play Console'
                      : 'Approved and ready to go live'
                  }
                  action={
                    store === 'apple' ? (
                      <Button
                        variant="default"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void handleGoLive()}
                      >
                        {busy === 'go-live' ? 'Releasing…' : 'Go live'}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          void openExternalUrl(latestRelease.consoleUrl || config.consoleUrl)
                        }
                      >
                        Open console
                      </Button>
                    )
                  }
                />
              )
            }

            if (latestRelease.status === 'rolling_out') {
              return (
                <div className="ds-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void handleRollout('complete')}
                  >
                    Release to 100%
                  </Button>
                  {store === 'play' && (latestRelease.rolloutPercent ?? 10) < 50 ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void handleRollout('expand', 50)}
                    >
                      50%
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void handleRollout(latestRelease.rolloutPaused ? 'resume' : 'pause')
                    }
                  >
                    {latestRelease.rolloutPaused ? 'Resume' : 'Pause'}
                  </Button>
                </div>
              )
            }

            return null
          })()}

          {showCommentBox && latestRelease ? (
            <div className="ds-col" style={{ gap: 8 }}>
              <Textarea
                aria-label={`${storeName} reviewer feedback`}
                placeholder="Paste store feedback or resolution notes"
                value={commentDraft}
                onValueChange={setCommentDraft}
              />
              <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null || !commentDraft.trim()}
                  onClick={() => void handleSaveComment('additional_review')}
                >
                  Needs info
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  disabled={busy !== null || !commentDraft.trim()}
                  onClick={() => void handleSaveComment('rejected')}
                >
                  Save note
                </Button>
              </div>
            </div>
          ) : null}

          {/* Latest Build Selector (single clean row — dropdown for older versions when >1 build) */}
          <div className="ds-col" style={{ gap: 10 }}>
            <div className="ds-pubpage-section-head">
              <div className="ds-row" style={{ gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Build</span>
                {builds.length > 0 && !buildsLoading ? (
                  <Badge
                    variant="secondary"
                    className={
                      BADGE_TONE_CLASS[
                        selectedBuild ? (selectedBuild.ready ? 'success' : 'warning') : 'neutral'
                      ]
                    }
                  >
                    {selectedBuild
                      ? selectedBuild.ready
                        ? 'Ready'
                        : selectedBuild.state
                      : 'Custom'}
                  </Badge>
                ) : null}
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Reload ${storeName} builds`}
                disabled={buildsLoading}
                onClick={() => void loadBuilds()}
              >
                <Glyph name="refresh" size={13} />
              </Button>
            </div>

            {buildsLoading ? (
              <Skeleton className="h-11 w-full" />
            ) : builds.length > 1 || selectedBuildId === '__manual__' ? (
              <div className="ds-col" style={{ gap: 8 }}>
                <OptionSelect
                  aria-label={`${storeName} build version`}
                  value={selectedBuildId || latestBuild?.id || '__manual__'}
                  options={buildOptions}
                  onChange={(val) => {
                    setSelectedBuildId(val)
                    const match = builds.find((b) => b.id === val)
                    if (match) {
                      setManualVersion(match.versionName)
                      setManualBuild(match.buildNumber)
                    }
                  }}
                />

                {selectedBuildId === '__manual__' ? (
                  <div className="ds-row" style={{ gap: 8 }}>
                    <Input
                      aria-label={`${storeName} version name`}
                      placeholder="1.2.0"
                      value={manualVersion}
                      onValueChange={setManualVersion}
                    />
                    <Input
                      aria-label={`${storeName} build number`}
                      placeholder={store === 'apple' ? 'Build #' : 'Version code'}
                      value={manualBuild}
                      onValueChange={setManualBuild}
                    />
                  </div>
                ) : null}
              </div>
            ) : builds.length === 1 && selectedBuild ? (
              <div className="ds-pubpage-build-bar">
                <div className="ds-pubpage-build-summary">
                  <span className="ds-tabular" style={{ fontSize: 13.5, fontWeight: 600 }}>
                    v{selectedBuild.versionName} (#{selectedBuild.buildNumber})
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                    Latest · {selectedBuild.track}
                  </span>
                </div>
              </div>
            ) : (
              <div className="ds-row" style={{ gap: 8 }}>
                <Input
                  aria-label={`${storeName} version name`}
                  placeholder="1.2.0"
                  value={manualVersion}
                  onValueChange={setManualVersion}
                />
                <Input
                  aria-label={`${storeName} build number`}
                  placeholder={store === 'apple' ? 'Build #' : 'Version code'}
                  value={manualBuild}
                  onValueChange={setManualBuild}
                />
              </div>
            )}

            <Field>
              <FieldLabel>{`What’s new (${whatsNew.length}/${maxNotes})`}</FieldLabel>
              <Textarea
                aria-label={`${storeName} What's New`}
                placeholder="Tell users what’s new in simple words"
                value={whatsNew}
                onValueChange={(next) => setWhatsNew(next.slice(0, maxNotes))}
              />
            </Field>

            {store === 'apple' ? (
              <div className="ds-col" style={{ gap: 6 }}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowReviewNotes((v) => !v)}
                  style={{ alignSelf: 'flex-start' }}
                >
                  {showReviewNotes ? 'Hide reviewer notes' : 'Reviewer notes (optional)'}
                </Button>
                {showReviewNotes ? (
                  <Textarea
                    aria-label="App Review notes"
                    placeholder="Demo account or testing notes"
                    value={reviewNotes}
                    onValueChange={setReviewNotes}
                  />
                ) : null}
              </div>
            ) : null}

            <div className="ds-pubpage-actions-row">
              <div style={{ flex: '0 1 176px', minWidth: 152 }}>
                <OptionSelect
                  aria-label={`${storeName} rollout`}
                  value={rolloutMode}
                  options={
                    store === 'apple'
                      ? [
                          { value: 'full', label: '100% rollout' },
                          { value: 'phased', label: '7-day phased' },
                        ]
                      : [
                          { value: 'full', label: '100% rollout' },
                          { value: 'staged_10', label: '10% staged' },
                        ]
                  }
                  onChange={(val) => setRolloutMode(val as RolloutMode)}
                />
              </div>
              <Button
                variant="default"
                disabled={
                  busy !== null || (selectedBuild ? !selectedBuild.ready : !manualBuild.trim())
                }
                onClick={() => void handlePublish(false)}
              >
                {busy === 'publish' ? 'Submitting…' : `Submit to ${storeName}`}
              </Button>
            </div>
          </div>

          {/* Merged Store Listing, Media & Activity right on the same Publishing page */}
          <Accordion multiple className="overflow-hidden rounded-xl border border-border bg-card px-4">
            <AccordionItem value="listing">
              <AccordionTrigger>Store listing</AccordionTrigger>
              <AccordionContent>
                <div className="ds-col" style={{ gap: 14 }}>
                  <PublishListingPanel
                    store={store}
                    locale={locale}
                    onLocaleChange={setLocale}
                    listing={listing}
                    loading={listingLoading}
                    saving={busy === 'listing'}
                    onRefresh={() => void loadListing()}
                    onSave={async (input) => {
                      setBusy('listing')
                      setError(null)
                      try {
                        await actions.updateListing(input)
                        await loadListing()
                        showToast(`${storeName} listing saved`, 'success')
                      } catch (err) {
                        setError(errorText(err))
                      } finally {
                        setBusy(null)
                      }
                    }}
                  />
                  <div
                    className="ds-col"
                    style={{
                      gap: 6,
                      paddingTop: 12,
                      borderTop: '1px solid var(--ds-border)',
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>Store compliance URLs</span>
                    <div className="ds-col">
                      {storeCompliancePages.map((page, idx) => {
                        const target = liveWebUrl
                          ? `${liveWebUrl}${page.canonicalPath}`
                          : page.canonicalPath
                        return (
                          <div
                            key={page.id}
                            className="ds-row-between"
                            style={{
                              gap: 8,
                              padding: '6px 0',
                              borderBottom:
                                idx < storeCompliancePages.length - 1
                                  ? '1px solid var(--ds-border)'
                                  : undefined,
                            }}
                          >
                            <div className="ds-col" style={{ gap: 1, minWidth: 0 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 560 }}>
                                {page.title}
                              </span>
                              <span
                                className="ds-mono ds-truncate"
                                style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}
                              >
                                {page.canonicalPath}
                              </span>
                            </div>
                            <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`Copy ${page.title} URL`}
                                onClick={() => {
                                  void copyText(target)
                                  showToast(`${page.title} URL copied`, 'success')
                                }}
                              >
                                Copy
                              </Button>
                              {liveWebUrl ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Open ${page.title}`}
                                  onClick={() => void openExternalUrl(target)}
                                >
                                  <Glyph name="external" size={13} />
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="media">
              <AccordionTrigger>Screenshots &amp; video</AccordionTrigger>
              <AccordionContent>
                <PublishMediaPanel
                  store={store}
                  locale={locale}
                  listing={listing}
                  loading={listingLoading}
                  uploading={busy === 'media'}
                  onRefresh={() => void loadListing()}
                  onUploadScreenshots={async (input) => {
                    setBusy('media')
                    setError(null)
                    try {
                      await actions.uploadScreenshots({ store, locale, ...input })
                      await loadListing()
                      showToast('Screenshots uploaded', 'success')
                    } catch (err) {
                      setError(errorText(err))
                    } finally {
                      setBusy(null)
                    }
                  }}
                  onUploadVideo={async (input) => {
                    setBusy('media')
                    setError(null)
                    try {
                      await actions.uploadVideo({ locale, ...input })
                      await loadListing()
                      showToast('Video uploaded', 'success')
                    } catch (err) {
                      setError(errorText(err))
                    } finally {
                      setBusy(null)
                    }
                  }}
                  onSavePlayVideoUrl={async (videoUrl) => {
                    setBusy('media')
                    setError(null)
                    try {
                      await actions.updateListing({ store: 'play', locale, videoUrl })
                      await loadListing()
                      showToast('Promo video saved', 'success')
                    } catch (err) {
                      setError(errorText(err))
                    } finally {
                      setBusy(null)
                    }
                  }}
                  onDeleteMedia={async (target) => {
                    setBusy('media')
                    setError(null)
                    try {
                      if (target.store === 'apple') {
                        await actions.deleteMediaAsset({
                          store: 'apple',
                          kind: target.kind,
                          assetId: target.assetId,
                        })
                      } else {
                        await actions.deleteMediaAsset({
                          store: 'play',
                          imageType: target.imageType,
                          assetId: target.assetId,
                          locale,
                        })
                      }
                      await loadListing()
                      showToast('Media removed', 'success')
                    } catch (err) {
                      setError(errorText(err))
                    } finally {
                      setBusy(null)
                    }
                  }}
                />
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="activity">
              <AccordionTrigger>
                {`Activity & emails${storeEvents.length + storeInbox.length > 0 ? ` (${storeEvents.length + storeInbox.length})` : ''}`}
              </AccordionTrigger>
              <AccordionContent>
                <div className="ds-col" style={{ gap: 14 }}>
                  {storeEvents.length > 0 ? (
                    <div className="ds-col" style={{ gap: 10 }}>
                      {storeEvents.slice(0, 10).map((ev) => {
                        const info = statusMeta(ev.toStatus)
                        const summary = ev.comment ? summarizeStoreFeedback(ev.comment) : ''
                        return (
                          <div key={ev.id} className="ds-publish-event">
                            <span
                              className={`ds-publish-dot is-${info.tone}`}
                              style={{ marginTop: 5 }}
                            />
                            <div className="ds-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                              <div className="ds-row-between" style={{ gap: 8 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 560 }}>
                                  {ev.title}
                                </span>
                                <span
                                  className="ds-tabular"
                                  style={{
                                    fontSize: 11,
                                    color: 'var(--ds-ink-muted)',
                                    flexShrink: 0,
                                  }}
                                >
                                  {formatRelativeTime(ev.ts)}
                                </span>
                              </div>
                              <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                                {sourceLabel(ev.source)}
                              </span>
                              {summary ? (
                                <span
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--ds-ink-secondary)',
                                    lineHeight: 1.45,
                                    overflowWrap: 'anywhere',
                                  }}
                                >
                                  {summary}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : null}

                  {storeInbox.length > 0 ? (
                    <div className="ds-col" style={{ gap: 0 }}>
                      {storeInbox.slice(0, 5).map((m) => {
                        const expanded = expandedEmailId === m.id
                        const body = loadedEmailBodies[m.id] ?? m.bodyText
                        const display = expanded
                          ? stripEmailNoise(body || m.snippet)
                          : summarizeStoreFeedback(body || m.snippet)
                        return (
                          <div key={m.id} className="ds-pubpage-email-row">
                            <button
                              type="button"
                              className="ds-btn"
                              onClick={() => void handleToggleEmail(m)}
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'stretch',
                                gap: 3,
                                padding: 0,
                                background: 'transparent',
                                textAlign: 'left',
                              }}
                            >
                              <div className="ds-row-between" style={{ gap: 8 }}>
                                <span
                                  className="ds-truncate"
                                  style={{ fontSize: 12.5, fontWeight: 560 }}
                                >
                                  {m.subject}
                                </span>
                                <span
                                  className="ds-tabular"
                                  style={{
                                    fontSize: 11,
                                    color: 'var(--ds-ink-muted)',
                                    flexShrink: 0,
                                  }}
                                >
                                  {formatRelativeTime(m.receivedAt)}
                                </span>
                              </div>
                              <span
                                className={expanded ? undefined : 'ds-truncate'}
                                style={{
                                  fontSize: 11.5,
                                  lineHeight: 1.45,
                                  color: 'var(--ds-ink-muted)',
                                  whiteSpace: expanded ? 'pre-wrap' : undefined,
                                  overflowWrap: 'anywhere',
                                }}
                              >
                                {display}
                              </span>
                            </button>
                            {expanded && loadingEmailId === m.id ? (
                              <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                                Loading full email…
                              </span>
                            ) : null}
                            {expanded && emailErrors[m.id] ? (
                              <span style={{ fontSize: 11, color: 'var(--ds-error)' }}>
                                {emailErrors[m.id]}
                              </span>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}

                  {storeEvents.length === 0 && storeInbox.length === 0 ? (
                    <span style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}>
                      No store activity yet.
                    </span>
                  ) : null}
                </div>
              </AccordionContent>
            </AccordionItem>

            {store === 'play' && config.notificationEmail ? (
              <AccordionItem value="notifications">
                <AccordionTrigger>Email notifications</AccordionTrigger>
                <AccordionContent>
                  <div className="ds-col" style={{ gap: 8 }}>
                    <span
                      style={{ fontSize: 12, color: 'var(--ds-ink-muted)', lineHeight: 1.45 }}
                    >
                      Add this address under Play Console → Users and permissions → Email
                      recipients to auto-capture rejections and live notices.
                    </span>
                    <div className="ds-row-between" style={{ gap: 8 }}>
                      <span className="ds-mono ds-truncate" style={{ fontSize: 11.5 }}>
                        {config.notificationEmail}
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          void copyText(config.notificationEmail!)
                          showToast('Notification email copied', 'success')
                        }}
                      >
                        Copy
                      </Button>
                    </div>
                  </div>
                </AccordionContent>
              </AccordionItem>
            ) : null}
          </Accordion>
        </>
      )}

      <AlertDialog.Root
        open={confirmCancel}
        onOpenChange={(next) => {
          if (busy !== 'cancel') setConfirmCancel(next)
        }}
      >
        <AlertDialog.Viewport className="ds-dialog-viewport">
          <AlertDialog.Backdrop forceRender className="ds-dialog-backdrop" />
          <AlertDialog.Popup className="ds-dialog-popup" aria-label="Cancel review">
            <AlertDialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
              Cancel review submission?
            </AlertDialog.Title>
            <AlertDialog.Description className="ds-modal-lead">
              This withdraws the build from {storeName} review. You can submit again anytime.
            </AlertDialog.Description>
            <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <AlertDialog.Close
                cancel
                className="ds-btn ds-secondary-pill"
                disabled={busy === 'cancel'}
              >
                Keep
              </AlertDialog.Close>
              <Button
                variant="destructive"
                disabled={busy === 'cancel'}
                onClick={() => void handleCancel()}
              >
                {busy === 'cancel' ? 'Canceling…' : 'Cancel review'}
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Root>
    </section>
  )
}

function PublishingWorkspaceInner({
  app,
  details,
  actions,
  onBack,
  hideHeader = false,
  showBack = false,
}: {
  app: AppItem
  details: AppPublishingDetails | null | undefined
  actions: PublishActions
  onBack: () => void
  hideHeader?: boolean
  showBack?: boolean
}) {
  const supportsApple = app.platforms.includes('ios')
  const supportsPlay = app.platforms.includes('android')
  const stores: StoreKind[] = [
    ...(supportsApple ? (['apple'] as const) : []),
    ...(supportsPlay ? (['play'] as const) : []),
  ]
  const { showToast } = useWorkspace()
  const [setupOpenByStore, setSetupOpenByStore] = useState<Partial<Record<StoreKind, boolean>>>({})
  const [syncingAll, setSyncingAll] = useState(false)
  const configuredStores = stores.filter((s) =>
    s === 'apple' ? Boolean(details?.configs.apple) : Boolean(details?.configs.play),
  )
  const allConfiguredSetupOpen =
    configuredStores.length > 0 && configuredStores.every((s) => Boolean(setupOpenByStore[s]))

  const handleSyncAll = async () => {
    if (syncingAll) return
    setSyncingAll(true)
    try {
      await actions.syncAll()
      hapticSelection()
      showToast('Store statuses refreshed', 'success')
    } catch (err) {
      showToast(errorText(err), 'error')
    } finally {
      setSyncingAll(false)
    }
  }

  const headerActions =
    details !== undefined && configuredStores.length > 0 ? (
      <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Sync all stores"
          disabled={syncingAll}
          onClick={() => void handleSyncAll()}
        >
          <Glyph name="refresh" size={15} />
          <span>{syncingAll ? 'Syncing…' : 'Sync all'}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Store connections"
          onClick={() => {
            const next = !allConfiguredSetupOpen
            setSetupOpenByStore(Object.fromEntries(configuredStores.map((s) => [s, next])))
          }}
        >
          <Glyph name="settings" size={16} />
        </Button>
      </div>
    ) : null

  return (
    <SafeArea.View
      edges={hideHeader ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}
      className="ds-pubpage-shell"
    >
      {!hideHeader ? (
        <header className="ds-pubpage-header">
          <div className="ds-row" style={{ gap: 10, minWidth: 0 }}>
            {showBack ? (
              <Button variant="ghost" size="sm" aria-label="Back to app" onClick={onBack}>
                <Glyph name="back" size={16} />
                <span>Back</span>
              </Button>
            ) : (
              <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={32} />
            )}
            <div className="ds-col" style={{ gap: 1, minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-0.02em' }}>
                Publishing
              </h1>
              <span className="ds-truncate" style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {app.name}
              </span>
            </div>
          </div>
          {headerActions}
        </header>
      ) : null}

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <div className="ds-pubpage-inner">
          {hideHeader && headerActions ? (
            <div className="ds-pubpage-toolbar-inline">
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink-secondary)' }}>
                Store releases
              </span>
              {headerActions}
            </div>
          ) : null}
          {stores.length === 0 ? (
            <Banner tone="info" title="No mobile store platforms enabled for this app." />
          ) : details === undefined ? (
            <div className={`ds-pubpage-grid${stores.length > 1 ? ' is-dual' : ''}`}>
              {stores.map((store) => (
                <section
                  key={store}
                  className="ds-pubpage-card"
                  aria-label={`Loading ${store === 'apple' ? 'App Store' : 'Google Play'}`}
                >
                  <Skeleton className="h-6 w-40" />
                  <Skeleton className="h-11 w-full" />
                  <Skeleton className="h-16 w-full" />
                </section>
              ))}
            </div>
          ) : (
            <div className={`ds-pubpage-grid${stores.length > 1 ? ' is-dual' : ''}`}>
              {stores.map((store) => (
                <StorePipelineCard
                  key={store}
                  app={app}
                  store={store}
                  details={details}
                  actions={actions}
                  setupOpen={Boolean(setupOpenByStore[store])}
                  onSetupOpenChange={(open) =>
                    setSetupOpenByStore((prev) => ({ ...prev, [store]: open }))
                  }
                />
              ))}
            </div>
          )}
        </div>
      </Scroll>
    </SafeArea.View>
  )
}

function LivePublishingWorkspace({
  app,
  onBack,
  hideHeader,
  showBack,
}: {
  app: AppItem
  onBack: () => void
  hideHeader?: boolean
  showBack?: boolean
}) {
  const appId = app._id as Id<'apps'>
  const details = useQuery(api.publishing.index.getDetails, { appId })
  const connectAppleAct = useAction(api.publishing.index.connectApple)
  const connectPlayAct = useAction(api.publishing.index.connectPlay)
  const configureAct = useAction(api.publishing.index.configure)
  const listBuildsAct = useAction(api.publishing.index.listBuilds)
  const publishAct = useAction(api.publishing.index.publish)
  const goLiveAct = useAction(api.publishing.index.goLive)
  const updateRolloutAct = useAction(api.publishing.index.updateRollout)
  const cancelAct = useAction(api.publishing.index.cancel)
  const syncAct = useAction(api.publishing.index.sync)
  const syncAllAct = useAction(api.publishing.index.syncAll)
  const addCommentMut = useMutation(api.publishing.index.addComment)
  const inspectListingAct = useAction(api.publishing.index.inspectListing)
  const updateListingAct = useAction(api.publishing.index.updateListing)
  const generateUploadUrlMut = useMutation(api.publishing.index.generateAssetUploadUrl)
  const uploadScreenshotsAct = useAction(api.publishing.media.uploadScreenshots)
  const uploadVideoAct = useAction(api.publishing.media.uploadVideo)
  const deleteMediaAct = useAction(api.publishing.index.deleteMediaAsset)
  const getInboxEmailAct = useAction(api.publishing.index.getInboxEmail)

  const stagePickedFile = useCallback(
    async (
      file: PickedStoreFile,
    ): Promise<{ storageId: Id<'_storage'>; fileName: string; contentType: string }> => {
      try {
        const { uploadUrl, maxBytes } = await generateUploadUrlMut({})
        const localRes = await fetch(file.uri)
        const blob = await localRes.blob()
        if (blob.size > maxBytes) {
          throw new Error(`"${file.fileName}" exceeds the maximum upload size.`)
        }
        const uploadRes = await fetch(uploadUrl, {
          method: 'POST',
          headers: { 'Content-Type': file.contentType || blob.type || 'application/octet-stream' },
          body: blob,
        })
        if (!uploadRes.ok) {
          throw new Error(`Failed staging "${file.fileName}" (HTTP ${uploadRes.status}).`)
        }
        const payload = (await uploadRes.json().catch(() => null)) as {
          storageId?: Id<'_storage'>
        } | null
        if (!payload?.storageId) {
          throw new Error(`Storage did not return an ID for "${file.fileName}".`)
        }
        return {
          storageId: payload.storageId,
          fileName: file.fileName,
          contentType: file.contentType || blob.type || 'application/octet-stream',
        }
      } finally {
        revokePreviewUri(file.uri)
      }
    },
    [generateUploadUrlMut],
  )

  const actions: PublishActions = useMemo(
    () => ({
      connectApple: (input) => connectAppleAct(input),
      connectPlay: (input) => connectPlayAct(input),
      configure: (input) => configureAct({ appId, ...input }),
      listBuilds: (store) => listBuildsAct({ appId, store }),
      publish: (input) => publishAct({ appId, ...input }),
      goLive: (releaseId) => goLiveAct({ appId, releaseId }),
      updateRollout: (input) => updateRolloutAct({ appId, ...input }),
      cancel: (releaseId) => cancelAct({ appId, releaseId }),
      sync: (releaseId) => syncAct({ appId, releaseId }),
      syncAll: () => syncAllAct({ appId }),
      addComment: (input) => addCommentMut({ appId, ...input }),
      inspectListing: async ({ store, locale }) =>
        (await inspectListingAct({ appId, store, locale })) as StoreListingSnapshot,
      updateListing: (input) => updateListingAct({ appId, ...input }),
      uploadScreenshots: async ({ store, displayType, locale, replace, files }) => {
        const assets = []
        for (const f of files) assets.push(await stagePickedFile(f))
        return uploadScreenshotsAct({ appId, store, displayType, locale, replace, assets })
      },
      uploadVideo: async ({ previewType, locale, posterTimeCode, replace, file }) => {
        const staged = await stagePickedFile(file)
        return uploadVideoAct({
          appId,
          previewType,
          locale,
          ...(posterTimeCode ? { previewFrameTimeCode: posterTimeCode } : {}),
          replace,
          storageId: staged.storageId,
          fileName: staged.fileName,
        })
      },
      deleteMediaAsset: (input) => deleteMediaAct({ appId, ...input }),
      getInboxEmail: (emailId) => getInboxEmailAct({ appId, emailId }),
    }),
    [
      addCommentMut,
      appId,
      cancelAct,
      configureAct,
      connectAppleAct,
      connectPlayAct,
      deleteMediaAct,
      getInboxEmailAct,
      goLiveAct,
      inspectListingAct,
      listBuildsAct,
      publishAct,
      stagePickedFile,
      syncAct,
      syncAllAct,
      updateListingAct,
      updateRolloutAct,
      uploadScreenshotsAct,
      uploadVideoAct,
    ],
  )

  return (
    <PublishingWorkspaceInner
      app={app}
      details={details as AppPublishingDetails | null | undefined}
      actions={actions}
      onBack={onBack}
      hideHeader={hideHeader}
      showBack={showBack}
    />
  )
}

function DemoPublishingWorkspace({
  app,
  onBack,
  hideHeader,
  showBack,
}: {
  app: AppItem
  onBack: () => void
  hideHeader?: boolean
  showBack?: boolean
}) {
  const [details, setDetails] = useState<AppPublishingDetails>(() =>
    getDemoPublishingDetails(app._id),
  )
  const detailsRef = useRef(details)
  detailsRef.current = details
  const demoListingsRef = useRef<Record<string, StoreListingSnapshot>>({
    'apple:en-US': getDemoListingSnapshot('apple', 'en-US'),
    'play:en-US': getDemoListingSnapshot('play', 'en-US'),
  })
  const updateDemoListings = (
    fn: (prev: Record<string, StoreListingSnapshot>) => Record<string, StoreListingSnapshot>,
  ) => {
    demoListingsRef.current = fn(demoListingsRef.current)
  }

  const actions: PublishActions = useMemo(
    () => ({
      connectApple: async ({ issuerId }) => {
        setDetails((prev) => ({
          ...prev,
          connections: { ...prev.connections, apple: { issuerId } },
        }))
        return { issuerId, apps: [] }
      },
      connectPlay: async () => {
        setDetails((prev) => ({
          ...prev,
          connections: {
            ...prev.connections,
            play: { clientEmail: 'demo@play.gserviceaccount.com' },
          },
        }))
        return {
          clientEmail: 'demo@play.gserviceaccount.com',
          verified: true,
          reportingAvailable: true,
        }
      },
      configure: async ({ store, identifier, autoPublish, rolloutMode }) => {
        const now = Date.now()
        setDetails((prev) => ({
          ...prev,
          configs: {
            ...prev.configs,
            [store]: {
              store,
              identifier,
              autoPublish,
              rolloutMode,
              webhookActive: store === 'apple',
              playReportingAvailable: store === 'play',
              notificationEmail:
                store === 'play' ? 'publish+demo91a4b2@releases.disposabl.dev' : undefined,
              consoleUrl:
                store === 'apple'
                  ? 'https://appstoreconnect.apple.com/apps'
                  : 'https://play.google.com/console/developers',
              updatedAt: now,
            },
          },
        }))
      },
      listBuilds: async (store) => ({ builds: DEMO_BUILDS[store] }),
      publish: async ({ store, versionName, buildNumber, whatsNew, autoPublish, rolloutMode }) => {
        const now = Date.now()
        const id = `demo_rel_${now}`
        setDetails((prev) => ({
          ...prev,
          releases: [
            {
              id,
              appId: app._id,
              store,
              identifier:
                (store === 'apple'
                  ? prev.configs.apple?.identifier
                  : prev.configs.play?.identifier) ??
                defaultIdentifierForApp(app.slug, app.githubOwner, store),
              versionName,
              buildNumber,
              status: 'submitted',
              rawStoreStatus: store === 'apple' ? 'WAITING_FOR_REVIEW' : 'PRODUCTION_COMMITTED',
              autoPublish,
              rolloutMode,
              whatsNew,
              submittedAt: now,
              updatedAt: now,
            },
            ...prev.releases,
          ],
          events: [
            {
              id: `demo_ev_${now}`,
              releaseId: id,
              store,
              ts: now,
              toStatus: 'submitted',
              source: store === 'apple' ? 'apple_api' : 'play_api',
              title: `Submitted to ${store === 'apple' ? 'App Store' : 'Google Play'}`,
            },
            ...prev.events,
          ],
        }))
      },
      goLive: async (releaseId) => {
        const now = Date.now()
        setDetails((prev) => ({
          ...prev,
          releases: prev.releases.map((r) =>
            r.id === releaseId ? { ...r, status: 'live', liveAt: now, updatedAt: now } : r,
          ),
        }))
      },
      updateRollout: async ({ releaseId, action }) => {
        const now = Date.now()
        setDetails((prev) => ({
          ...prev,
          releases: prev.releases.map((r) =>
            r.id === releaseId
              ? {
                  ...r,
                  status: action === 'complete' ? 'live' : 'rolling_out',
                  rolloutPercent: action === 'complete' ? 100 : 50,
                  rolloutPaused: action === 'pause',
                  updatedAt: now,
                }
              : r,
          ),
        }))
      },
      cancel: async (releaseId) => {
        const now = Date.now()
        setDetails((prev) => ({
          ...prev,
          releases: prev.releases.map((r) =>
            r.id === releaseId ? { ...r, status: 'canceled', updatedAt: now } : r,
          ),
        }))
      },
      sync: async () => {},
      syncAll: async () => {},
      addComment: async ({ releaseId, comment, markStatus }) => {
        const now = Date.now()
        setDetails((prev) => ({
          ...prev,
          releases: prev.releases.map((r) =>
            r.id === releaseId
              ? { ...r, status: markStatus ?? r.status, lastComment: comment, updatedAt: now }
              : r,
          ),
        }))
      },
      inspectListing: async ({ store, locale }) =>
        demoListingsRef.current[`${store}:${locale}`] ?? getDemoListingSnapshot(store, locale),
      updateListing: async (input) => {
        const key = `${input.store}:${input.locale ?? 'en-US'}`
        updateDemoListings((prev) => {
          const current = prev[key] ?? getDemoListingSnapshot(input.store, input.locale ?? 'en-US')
          if (input.store === 'apple' && 'appInfo' in current) {
            return {
              ...prev,
              [key]: {
                ...current,
                primaryCategory: input.primaryCategory ?? current.primaryCategory,
                secondaryCategory: input.secondaryCategory ?? current.secondaryCategory,
                appInfo: {
                  ...current.appInfo,
                  name: input.title ?? current.appInfo?.name,
                  subtitle: input.subtitle ?? current.appInfo?.subtitle,
                  privacyPolicyUrl: input.privacyPolicyUrl ?? current.appInfo?.privacyPolicyUrl,
                },
                versionLocalization: {
                  ...current.versionLocalization,
                  promotionalText:
                    input.promotionalText ?? current.versionLocalization?.promotionalText,
                  keywords: input.keywords ?? current.versionLocalization?.keywords,
                  description: input.description ?? current.versionLocalization?.description,
                  whatsNew: input.whatsNew ?? current.versionLocalization?.whatsNew,
                  supportUrl: input.supportUrl ?? current.versionLocalization?.supportUrl,
                  marketingUrl: input.marketingUrl ?? current.versionLocalization?.marketingUrl,
                },
              },
            }
          }
          if (input.store === 'play' && 'listing' in current) {
            return {
              ...prev,
              [key]: {
                ...current,
                listing: {
                  ...current.listing,
                  title: input.title ?? current.listing?.title,
                  shortDescription: input.shortDescription ?? current.listing?.shortDescription,
                  fullDescription: input.description ?? current.listing?.fullDescription,
                  video: input.videoUrl ?? current.listing?.video,
                },
                details: {
                  ...current.details,
                  defaultLanguage: input.defaultLanguage ?? current.details?.defaultLanguage,
                  contactEmail: input.contactEmail ?? current.details?.contactEmail,
                  contactPhone: input.contactPhone ?? current.details?.contactPhone,
                  contactWebsite: input.contactWebsite ?? current.details?.contactWebsite,
                },
              },
            }
          }
          return prev
        })
      },
      uploadScreenshots: async ({ store, displayType, locale, replace, files }) => {
        const key = `${store}:${locale}`
        updateDemoListings((prev) => {
          const current = prev[key] ?? getDemoListingSnapshot(store, locale)
          const added = files.map((f, idx) => ({
            id: `demo_up_${Date.now()}_${idx}`,
            fileName: f.fileName,
            state: store === 'apple' ? 'COMPLETE' : 'UPLOADED',
          }))
          if (store === 'apple' && 'screenshotSets' in current) {
            const exists = current.screenshotSets.some((s) => s.displayType === displayType)
            const nextSets = exists
              ? current.screenshotSets.map((s) =>
                  s.displayType === displayType
                    ? {
                        ...s,
                        items: replace ? added : [...(s.items ?? []), ...added],
                        count: (replace ? added : [...(s.items ?? []), ...added]).length,
                      }
                    : s,
                )
              : [
                  ...current.screenshotSets,
                  { id: `demo_set_${displayType}`, displayType, count: added.length, items: added },
                ]
            return { ...prev, [key]: { ...current, screenshotSets: nextSets } }
          }
          if (store === 'play' && 'images' in current) {
            const existing = current.imageSets?.[displayType] ?? []
            const items = replace ? added : [...existing, ...added]
            return {
              ...prev,
              [key]: {
                ...current,
                images: { ...current.images, [displayType]: items.length },
                imageSets: { ...(current.imageSets ?? {}), [displayType]: items },
              },
            }
          }
          return prev
        })
      },
      uploadVideo: async ({ previewType, locale, posterTimeCode, replace, file }) => {
        const key = `apple:${locale}`
        updateDemoListings((prev) => {
          const current = prev[key] ?? getDemoListingSnapshot('apple', locale)
          if (!('previewSets' in current)) return prev
          const added = {
            id: `demo_vid_${Date.now()}`,
            fileName: file.fileName,
            state: 'COMPLETE',
            posterFrameTimeCode: posterTimeCode,
          }
          const exists = current.previewSets.some((s) => s.previewType === previewType)
          const nextSets = exists
            ? current.previewSets.map((s) =>
                s.previewType === previewType
                  ? {
                      ...s,
                      items: replace ? [added] : [...(s.items ?? []), added],
                      count: (replace ? [added] : [...(s.items ?? []), added]).length,
                    }
                  : s,
              )
            : [
                ...current.previewSets,
                { id: `demo_pset_${previewType}`, previewType, count: 1, items: [added] },
              ]
          return { ...prev, [key]: { ...current, previewSets: nextSets } }
        })
      },
      deleteMediaAsset: async ({ store, kind, assetId, imageType, locale }) => {
        const key = `${store}:${locale ?? 'en-US'}`
        updateDemoListings((prev) => {
          const current = prev[key] ?? getDemoListingSnapshot(store, locale ?? 'en-US')
          if (store === 'apple' && 'screenshotSets' in current) {
            if (kind === 'preview') {
              return {
                ...prev,
                [key]: {
                  ...current,
                  previewSets: current.previewSets.map((s) => {
                    const items = (s.items ?? []).filter((i) => i.id !== assetId)
                    return { ...s, items, count: items.length }
                  }),
                },
              }
            }
            return {
              ...prev,
              [key]: {
                ...current,
                screenshotSets: current.screenshotSets.map((s) => {
                  const items = (s.items ?? []).filter((i) => i.id !== assetId)
                  return { ...s, items, count: items.length }
                }),
              },
            }
          }
          if (store === 'play' && 'images' in current && imageType) {
            const items = assetId
              ? (current.imageSets?.[imageType] ?? []).filter((i) => i.id !== assetId)
              : []
            return {
              ...prev,
              [key]: {
                ...current,
                images: { ...current.images, [imageType]: items.length },
                imageSets: { ...(current.imageSets ?? {}), [imageType]: items },
              },
            }
          }
          return prev
        })
      },
      getInboxEmail: async (emailId) => {
        const hit = detailsRef.current.inboxEmails.find((m) => m.id === emailId)
        return {
          id: emailId,
          snippet: hit?.snippet ?? '',
          bodyText: hit?.bodyText ?? hit?.snippet ?? '',
          fetchedFromResend: false,
        }
      },
    }),
    [app._id, app.githubOwner, app.slug],
  )

  return (
    <PublishingWorkspaceInner
      app={app}
      details={details}
      actions={actions}
      onBack={onBack}
      hideHeader={hideHeader}
      showBack={showBack}
    />
  )
}

export function PublishingWorkspace({
  app,
  onBack,
  hideHeader = false,
  showBack = false,
}: {
  app: AppItem
  onBack: () => void
  hideHeader?: boolean
  showBack?: boolean
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
  if (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  ) {
    return (
      <LivePublishingWorkspace
        app={app}
        onBack={onBack}
        hideHeader={hideHeader}
        showBack={showBack}
      />
    )
  }
  return (
    <DemoPublishingWorkspace
      app={app}
      onBack={onBack}
      hideHeader={hideHeader}
      showBack={showBack}
    />
  )
}
