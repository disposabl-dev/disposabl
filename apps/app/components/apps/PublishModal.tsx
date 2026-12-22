import { useAction, useMutation, useQuery } from 'convex/react'
import { platform } from 'one'
import { AlertDialog, Dialog, Input, SafeArea, Scroll, Switch, TextArea } from 'one/ui'
import { ModalClose, Segmented } from '@disposabl/kit/client/ui'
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
  sourceLabel,
  statusMeta,
  type AppPublishingDetails,
  type ListingUpdateInput,
  type RolloutMode,
  type StoreBuildItem,
  type StoreKind,
  type StoreListingSnapshot,
} from '../../lib/publishingData'
import { formatRelativeTime, type AppItem } from '../../lib/types'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { Glyph, PlatformIcon } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'
import { PublishListingPanel } from './PublishListingPanel'
import { PublishMediaPanel, type PickedStoreFile } from './PublishMediaPanel'

type PublishSection = 'release' | 'listing' | 'media'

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

function errorText(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const data = (err as { data: unknown }).data
    if (typeof data === 'string' && data.trim()) return data.trim()
  }
  if (err instanceof Error && err.message) return err.message
  return 'Something went wrong. Please try again.'
}

function PublishModalInner({
  open,
  onOpenChange,
  app,
  initialStore,
  details,
  actions,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  initialStore: StoreKind
  details: AppPublishingDetails | null | undefined
  actions: PublishActions
}) {
  const { launchPromptInChat, showToast } = useWorkspace()
  const supportsApple = app.platforms.includes('ios')
  const supportsPlay = app.platforms.includes('android')
  const defaultStore: StoreKind =
    initialStore === 'play' && supportsPlay ? 'play' : supportsApple ? 'apple' : 'play'

  const [store, setStore] = useState<StoreKind>(defaultStore)
  const [section, setSection] = useState<PublishSection>('release')
  const [showSetup, setShowSetup] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replacePrompt, setReplacePrompt] = useState(false)

  // Live store listing & media state
  const [locale, setLocale] = useState('en-US')
  const [listing, setListing] = useState<StoreListingSnapshot | null>(null)
  const [listingLoading, setListingLoading] = useState(false)

  // Account setup fields
  const [showChangeAccount, setShowChangeAccount] = useState(false)
  const [appleIssuerId, setAppleIssuerId] = useState('')
  const [appleKeyId, setAppleKeyId] = useState('')
  const [applePrivateKey, setApplePrivateKey] = useState('')
  const [discoveredAppleApps, setDiscoveredAppleApps] = useState<
    Array<{ id: string; bundleId: string; name: string }>
  >([])
  const [playJson, setPlayJson] = useState('')

  // Per-app store binding fields
  const [identifier, setIdentifier] = useState(() =>
    defaultIdentifierForApp(app.slug, app.githubOwner, defaultStore),
  )
  const [autoPublish, setAutoPublish] = useState(true)
  const [rolloutMode, setRolloutMode] = useState<RolloutMode>('full')

  // Build & release submission fields
  const [builds, setBuilds] = useState<StoreBuildItem[]>([])
  const [buildsLoading, setBuildsLoading] = useState(false)
  const [selectedBuildId, setSelectedBuildId] = useState<string>('')
  const [manualVersion, setManualVersion] = useState('1.2.0')
  const [manualBuild, setManualBuild] = useState('')
  const [whatsNew, setWhatsNew] = useState('')
  const [reviewNotes, setReviewNotes] = useState('')
  const [showReviewNotes, setShowReviewNotes] = useState(false)

  // Store comment paste drawer
  const [showCommentBox, setShowCommentBox] = useState(false)
  const [commentDraft, setCommentDraft] = useState('')
  const [expandedEmailId, setExpandedEmailId] = useState<string | null>(null)
  const [loadingEmailId, setLoadingEmailId] = useState<string | null>(null)
  const [loadedEmailBodies, setLoadedEmailBodies] = useState<Record<string, string>>({})
  const [emailErrors, setEmailErrors] = useState<Record<string, string>>({})

  const activeConfig = store === 'apple' ? details?.configs.apple : details?.configs.play
  const accountConnected =
    store === 'apple' ? Boolean(details?.connections.apple) : Boolean(details?.connections.play)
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

  useEffect(() => {
    setError(null)
    setReplacePrompt(false)
    setShowChangeAccount(false)
    setShowCommentBox(false)
    const cfg = store === 'apple' ? details?.configs.apple : details?.configs.play
    if (cfg) {
      setIdentifier(cfg.identifier)
      setAutoPublish(cfg.autoPublish)
      setRolloutMode(cfg.rolloutMode)
      setShowSetup(false)
    } else {
      setIdentifier(defaultIdentifierForApp(app.slug, app.githubOwner, store))
      setAutoPublish(true)
      setRolloutMode('full')
      setShowSetup(true)
    }
  }, [store, app.slug, app.githubOwner, details?.configs.apple, details?.configs.play])

  const loadBuilds = useCallback(async () => {
    if (!activeConfig) return
    setBuildsLoading(true)
    setError(null)
    try {
      const res = await actions.listBuilds(store)
      setBuilds(res.builds)
      const firstReady = res.builds.find((b) => b.ready) ?? res.builds[0]
      if (firstReady) {
        setSelectedBuildId(firstReady.id)
        setManualVersion(firstReady.versionName)
        setManualBuild(firstReady.buildNumber)
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBuildsLoading(false)
    }
  }, [actions, activeConfig, store])

  const loadListing = useCallback(async () => {
    if (!activeConfig) return
    setListingLoading(true)
    setError(null)
    try {
      const snap = await actions.inspectListing({ store, locale })
      setListing(snap)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setListingLoading(false)
    }
  }, [actions, activeConfig, locale, store])

  useEffect(() => {
    setListing(null)
  }, [store, locale])

  useEffect(() => {
    if (open && activeConfig && !showSetup) {
      if (section === 'release') {
        void loadBuilds()
      } else {
        void loadListing()
      }
    }
  }, [open, activeConfig, showSetup, section, loadBuilds, loadListing])

  const selectedBuild = useMemo(
    () => builds.find((b) => b.id === selectedBuildId) ?? null,
    [builds, selectedBuildId],
  )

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
      setDiscoveredAppleApps(res.apps)
      if (res.apps.length === 1 && res.apps[0]) {
        setIdentifier(res.apps[0].bundleId)
      }
      setShowChangeAccount(false)
      setApplePrivateKey('')
      hapticNotification('success')
      showToast('Apple App Store Connect connected', 'success')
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
      showToast('Google Play account connected', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleConfigureApp = async () => {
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
      setShowSetup(false)
      hapticNotification('success')
      showToast(
        store === 'apple' ? 'App Store linked & webhook active' : 'Google Play linked',
        'success',
      )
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
      showToast(
        store === 'apple'
          ? `Submitted v${versionName} to App Store`
          : `Promoted v${versionName} to Google Play`,
        'success',
      )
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

  const handleRolloutAction = async (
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
      showToast('Review submission canceled', 'neutral')
    } catch (err) {
      setError(errorText(err))
      setConfirmCancel(false)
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
      showToast('Synced store status', 'success')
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
      showToast('Saved store comment', 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSaveListing = async (input: ListingUpdateInput) => {
    if (busy) return
    setBusy('save-listing')
    setError(null)
    try {
      await actions.updateListing(input)
      hapticNotification('success')
      showToast(
        store === 'apple' ? 'App Store listing updated' : 'Google Play listing updated',
        'success',
      )
      await loadListing()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleUploadScreenshots = async (input: {
    displayType: string
    replace: boolean
    files: PickedStoreFile[]
  }) => {
    if (busy) return
    setBusy('upload-media')
    setError(null)
    try {
      await actions.uploadScreenshots({
        store,
        locale,
        ...input,
      })
      hapticNotification('success')
      showToast(`Uploaded ${input.files.length} screenshot(s)`, 'success')
      await loadListing()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleUploadVideo = async (input: {
    previewType: string
    replace: boolean
    posterTimeCode?: string
    file: PickedStoreFile
  }) => {
    if (busy) return
    setBusy('upload-media')
    setError(null)
    try {
      await actions.uploadVideo({
        locale,
        ...input,
      })
      hapticNotification('success')
      showToast('Uploaded App Preview video', 'success')
      await loadListing()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSavePlayVideoUrl = async (videoUrl: string) => {
    if (busy) return
    setBusy('save-listing')
    setError(null)
    try {
      await actions.updateListing({ store: 'play', locale, videoUrl })
      hapticNotification('success')
      showToast('Updated Play promo video URL', 'success')
      await loadListing()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleDeleteMedia = async (
    target:
      | { store: 'apple'; kind: 'screenshot' | 'preview'; assetId: string }
      | { store: 'play'; imageType: string; assetId?: string },
  ) => {
    setBusy('delete-media')
    setError(null)
    try {
      await actions.deleteMediaAsset(
        target.store === 'apple'
          ? { store: 'apple', kind: target.kind, assetId: target.assetId }
          : { store: 'play', imageType: target.imageType, assetId: target.assetId, locale },
      )
      hapticNotification('success')
      showToast('Removed store media', 'neutral')
      await loadListing()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const handleFixInChat = () => {
    const storeName = store === 'apple' ? 'Apple App Store' : 'Google Play'
    const note = latestRelease?.lastComment || latestRelease?.errorMessage || ''
    const prompt = note
      ? `Fix this ${storeName} review issue for ${app.name} (v${latestRelease?.versionName ?? ''}):\n\n${note}`
      : `Help fix the ${storeName} review rejection for ${app.name}`
    onOpenChange(false)
    launchPromptInChat(prompt, { autoSend: false })
  }

  const maxNotes = store === 'apple' ? 4000 : 500
  const releaseStatusInfo = latestRelease ? statusMeta(latestRelease.status) : null

  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
      presentation="adaptive"
      snapPoints={[0.92]}
    >
      <Dialog.Viewport>
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup
          className="ds-dialog-popup ds-publish-sheet"
          aria-label={`Publish ${app.name} to app stores`}
        >
          <SafeArea.View
            edges={['left', 'right', 'bottom']}
            style={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              maxWidth: '100%',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <header className="ds-sheet-header">
              <ModalClose onClose={() => onOpenChange(false)} />
              <div className="ds-col" style={{ alignItems: 'center', minWidth: 0, gap: 2 }}>
                <Dialog.Title className="ds-sheet-title" style={{ margin: 0 }}>
                  Publish
                </Dialog.Title>
                <span
                  className="ds-truncate"
                  style={{ fontSize: 12, color: 'var(--ds-ink-muted)', maxWidth: 220 }}
                >
                  {app.name}
                </span>
              </div>
              {activeConfig ? (
                <button
                  type="button"
                  className="ds-btn ds-ghost-icon"
                  aria-label="Store setup settings"
                  aria-pressed={showSetup}
                  onClick={() => {
                    hapticSelection()
                    setShowSetup((v) => !v)
                  }}
                >
                  <Glyph name="settings" size={16} />
                </button>
              ) : (
                <span style={{ width: 32 }} aria-hidden="true" />
              )}
            </header>

            <div
              className="ds-col"
              style={{
                flex: 1,
                minHeight: 0,
                minWidth: 0,
                maxWidth: '100%',
                boxSizing: 'border-box',
                gap: 12,
                padding: '8px 16px 0',
              }}
            >
              {supportsApple && supportsPlay ? (
                <Segmented<StoreKind>
                  aria-label="Choose app store"
                  value={store}
                  onChange={(next) => {
                    hapticSelection()
                    setStore(next)
                  }}
                  options={[
                    { value: 'apple', label: 'App Store' },
                    { value: 'play', label: 'Google Play' },
                  ]}
                />
              ) : null}
              {activeConfig && !showSetup ? (
                <Segmented<PublishSection>
                  aria-label="Choose publishing section"
                  value={section}
                  onChange={(next) => {
                    hapticSelection()
                    setSection(next)
                  }}
                  options={[
                    { value: 'release', label: 'Release' },
                    { value: 'listing', label: 'Listing' },
                    { value: 'media', label: 'Media' },
                  ]}
                />
              ) : null}
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                <Scroll style={{ flex: 1 }} keyboardDismissMode="interactive">
                  <div
                    className="ds-col"
                    style={{
                      gap: 14,
                      paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                    }}
                  >
                    {error ? (
                      <div
                        role="alert"
                        className="ds-modal-alert"
                        style={{ flexDirection: 'column', alignItems: 'stretch' }}
                      >
                        <span style={{ overflowWrap: 'anywhere' }}>{error}</span>
                        {error.includes(
                          'play.google.com/console/developers/users-and-permissions',
                        ) ? (
                          <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <button
                              type="button"
                              className="ds-btn ds-secondary-pill ds-pill-sm"
                              onClick={() =>
                                void openExternalUrl(
                                  'https://play.google.com/console/developers/users-and-permissions',
                                )
                              }
                            >
                              <span>Open Play permissions</span>
                            </button>
                          </div>
                        ) : null}
                        {replacePrompt ? (
                          <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <button
                              type="button"
                              className="ds-btn ds-primary-pill ds-pill-sm"
                              disabled={busy !== null}
                              onClick={() => void handlePublish(true)}
                            >
                              <span>Replace in-review release</span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {showSetup || !activeConfig ? (
                      <div className="ds-col" style={{ gap: 12 }}>
                        {/* Step 1: Account-level credentials */}
                        <div className="ds-publish-card">
                          <div className="ds-row-between">
                            <div className="ds-row" style={{ gap: 8 }}>
                              <PlatformIcon
                                platform={store === 'apple' ? 'ios' : 'google-play'}
                                size={16}
                              />
                              <span style={{ fontSize: 13.5, fontWeight: 650 }}>
                                {store === 'apple'
                                  ? 'Apple Developer Account'
                                  : 'Google Play Account'}
                              </span>
                            </div>
                            {accountConnected ? (
                              <div className="ds-row" style={{ gap: 6 }}>
                                <span className="ds-publish-pill is-emerald">Connected</span>
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  onClick={() => setShowChangeAccount((v) => !v)}
                                >
                                  <span>{showChangeAccount ? 'Hide' : 'Update'}</span>
                                </button>
                              </div>
                            ) : (
                              <span className="ds-publish-pill is-amber">Required</span>
                            )}
                          </div>

                          {accountConnected && !showChangeAccount ? (
                            <div
                              className="ds-mono"
                              style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                            >
                              {store === 'apple'
                                ? `Issuer ${details?.connections.apple?.issuerId ?? ''}`
                                : (details?.connections.play?.clientEmail ?? '')}
                            </div>
                          ) : store === 'apple' ? (
                            <div className="ds-col" style={{ gap: 8 }}>
                              <Input
                                aria-label="Apple Issuer ID"
                                placeholder="Issuer ID (UUID)"
                                value={appleIssuerId}
                                onValueChange={setAppleIssuerId}
                                className="ds-publish-input"
                              />
                              <Input
                                aria-label="Apple Key ID"
                                placeholder="Key ID (e.g. ABC1234567)"
                                value={appleKeyId}
                                onValueChange={setAppleKeyId}
                                className="ds-publish-input"
                              />
                              <TextArea
                                aria-label="App Store Connect .p8 Private Key"
                                placeholder="Paste AuthKey_XXXX.p8 PEM contents"
                                value={applePrivateKey}
                                onValueChange={setApplePrivateKey}
                                className="ds-publish-textarea ds-mono"
                              />
                              <div className="ds-row-between">
                                <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                                  App Manager or Admin key recommended
                                </span>
                                <button
                                  type="button"
                                  className="ds-btn ds-primary-pill ds-pill-sm"
                                  disabled={
                                    busy !== null ||
                                    !appleIssuerId.trim() ||
                                    !appleKeyId.trim() ||
                                    !applePrivateKey.trim()
                                  }
                                  onClick={() => void handleConnectApple()}
                                >
                                  <span>
                                    {busy === 'connect-apple' ? 'Verifying…' : 'Verify & save'}
                                  </span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="ds-col" style={{ gap: 8 }}>
                              <TextArea
                                aria-label="Google Play Service Account JSON"
                                placeholder="Paste Google Play Service Account JSON"
                                value={playJson}
                                onValueChange={setPlayJson}
                                className="ds-publish-textarea ds-mono"
                              />
                              <div className="ds-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                                  Enable Manage store presence, Release to testing &amp; production
                                </span>
                                <button
                                  type="button"
                                  className="ds-btn ds-primary-pill ds-pill-sm"
                                  disabled={busy !== null || !playJson.trim()}
                                  onClick={() => void handleConnectPlay()}
                                >
                                  <span>
                                    {busy === 'connect-play' ? 'Saving…' : 'Save account'}
                                  </span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Step 2: App-specific store binding */}
                        <div className="ds-publish-card">
                          <span style={{ fontSize: 13.5, fontWeight: 650 }}>
                            {store === 'apple' ? 'Link App Store App' : 'Link Google Play App'}
                          </span>

                          {store === 'apple' && discoveredAppleApps.length > 0 ? (
                            <div className="ds-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                              {discoveredAppleApps.slice(0, 6).map((a) => (
                                <button
                                  key={a.id}
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  onClick={() => setIdentifier(a.bundleId)}
                                >
                                  <span>{a.name || a.bundleId}</span>
                                </button>
                              ))}
                            </div>
                          ) : null}

                          <Input
                            aria-label={
                              store === 'apple' ? 'iOS Bundle ID' : 'Android Package Name'
                            }
                            placeholder="com.yourname.app"
                            value={identifier}
                            onValueChange={setIdentifier}
                            className="ds-publish-input ds-mono"
                          />

                          <div className="ds-row-between" style={{ gap: 10 }}>
                            <div className="ds-col" style={{ gap: 1 }}>
                              <span style={{ fontSize: 13, fontWeight: 560 }}>
                                Auto-publish after approval
                              </span>
                              <span style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}>
                                {store === 'apple'
                                  ? 'Goes live immediately when Apple approves'
                                  : 'Keep Managed Publishing OFF in Play Console'}
                              </span>
                            </div>
                            <Switch.Root
                              checked={autoPublish}
                              onCheckedChange={setAutoPublish}
                              aria-label="Auto-publish after approval"
                              className={
                                platform === 'ios' || platform === 'android'
                                  ? undefined
                                  : 'ds-publish-switch'
                              }
                            >
                              <Switch.Thumb />
                            </Switch.Root>
                          </div>

                          <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                            {activeConfig ? (
                              <button
                                type="button"
                                className="ds-btn ds-secondary-pill ds-pill-sm"
                                onClick={() => setShowSetup(false)}
                              >
                                <span>Done</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ds-btn ds-primary-pill"
                              disabled={busy !== null || !accountConnected || !identifier.trim()}
                              onClick={() => void handleConfigureApp()}
                            >
                              <span>
                                {busy === 'configure'
                                  ? 'Connecting…'
                                  : activeConfig
                                    ? 'Save settings'
                                    : store === 'apple'
                                      ? 'Connect App Store'
                                      : 'Connect Google Play'}
                              </span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : section === 'listing' ? (
                      <PublishListingPanel
                        store={store}
                        locale={locale}
                        onLocaleChange={(next) => {
                          hapticSelection()
                          setLocale(next)
                        }}
                        listing={listing}
                        loading={listingLoading}
                        saving={busy === 'save-listing'}
                        onRefresh={() => void loadListing()}
                        onSave={handleSaveListing}
                      />
                    ) : section === 'media' ? (
                      <PublishMediaPanel
                        store={store}
                        locale={locale}
                        listing={listing}
                        loading={listingLoading}
                        uploading={busy === 'upload-media' || busy === 'save-listing'}
                        onRefresh={() => void loadListing()}
                        onUploadScreenshots={handleUploadScreenshots}
                        onUploadVideo={handleUploadVideo}
                        onSavePlayVideoUrl={handleSavePlayVideoUrl}
                        onDeleteMedia={handleDeleteMedia}
                      />
                    ) : (
                      <div className="ds-col" style={{ gap: 12 }}>
                        {/* Current Status Card */}
                        <div className="ds-publish-card">
                          <div className="ds-row-between" style={{ gap: 8 }}>
                            <div className="ds-col" style={{ gap: 2, minWidth: 0 }}>
                              <div className="ds-row" style={{ gap: 7, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 14, fontWeight: 650 }}>
                                  {latestRelease
                                    ? `v${latestRelease.versionName} (${latestRelease.buildNumber})`
                                    : activeConfig.lastLiveVersionName
                                      ? `Live v${activeConfig.lastLiveVersionName}`
                                      : activeConfig.identifier}
                                </span>
                                {releaseStatusInfo ? (
                                  <span className={`ds-publish-pill is-${releaseStatusInfo.tone}`}>
                                    {latestRelease?.status === 'rolling_out' &&
                                    latestRelease.rolloutPercent
                                      ? `${latestRelease.rolloutPaused ? 'Paused' : 'Rolling out'} ${latestRelease.rolloutPercent}%`
                                      : releaseStatusInfo.label}
                                  </span>
                                ) : (
                                  <span className="ds-publish-pill is-neutral">Ready</span>
                                )}
                              </div>
                              <span
                                className="ds-mono"
                                style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}
                              >
                                {activeConfig.identifier}
                                {store === 'apple' && activeConfig.webhookActive
                                  ? ' · live webhook'
                                  : ''}
                                {store === 'play' && activeConfig.playReportingAvailable
                                  ? ' · live check'
                                  : ''}
                              </span>
                            </div>

                            <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
                              {latestRelease ? (
                                <button
                                  type="button"
                                  className="ds-btn ds-ghost-icon"
                                  aria-label="Refresh store status"
                                  disabled={busy !== null}
                                  onClick={() => void handleSync()}
                                >
                                  <Glyph name="refresh" size={14} />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="ds-btn ds-ghost-icon"
                                aria-label="Open store console"
                                onClick={() =>
                                  void openExternalUrl(
                                    latestRelease?.consoleUrl || activeConfig.consoleUrl,
                                  )
                                }
                              >
                                <Glyph name="external" size={14} />
                              </button>
                            </div>
                          </div>

                          {latestRelease &&
                          (latestRelease.status === 'submitted' ||
                            latestRelease.status === 'reviewing' ||
                            latestRelease.status === 'additional_review') ? (
                            <div className="ds-publish-callout is-amber">
                              <Glyph name="clock" size={14} color="var(--ds-amber)" />
                              <span style={{ flex: 1 }}>
                                {latestRelease.status === 'additional_review'
                                  ? 'Store requested additional info — changes are not live.'
                                  : 'Review in progress — changes are not live yet.'}
                              </span>
                              {store === 'apple' && latestRelease.reviewSubmissionId ? (
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  disabled={busy !== null}
                                  onClick={() => {
                                    hapticNotification('warning')
                                    setConfirmCancel(true)
                                  }}
                                >
                                  <span>Cancel</span>
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          {latestRelease?.status === 'approved' ? (
                            <div className="ds-publish-callout is-emerald">
                              <Glyph name="check" size={14} color="var(--ds-emerald)" />
                              <span style={{ flex: 1 }}>
                                {store === 'play' && activeConfig.playManagedPublishingDetected
                                  ? 'Approved — publish in Play Console (Managed Publishing is ON).'
                                  : 'Approved by store — ready to push live.'}
                              </span>
                              {store === 'apple' ? (
                                <button
                                  type="button"
                                  className="ds-btn ds-primary-pill ds-pill-sm"
                                  disabled={busy !== null}
                                  onClick={() => void handleGoLive()}
                                >
                                  <span>{busy === 'go-live' ? 'Releasing…' : 'Go live'}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  onClick={() =>
                                    void openExternalUrl(
                                      latestRelease.consoleUrl || activeConfig.consoleUrl,
                                    )
                                  }
                                >
                                  <span>Open console</span>
                                </button>
                              )}
                            </div>
                          ) : null}

                          {latestRelease?.status === 'rolling_out' ? (
                            <div className="ds-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                              <button
                                type="button"
                                className="ds-btn ds-primary-pill ds-pill-sm"
                                disabled={busy !== null}
                                onClick={() => void handleRolloutAction('complete')}
                              >
                                <span>Release to 100%</span>
                              </button>
                              {store === 'play' && (latestRelease.rolloutPercent ?? 10) < 50 ? (
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  disabled={busy !== null}
                                  onClick={() => void handleRolloutAction('expand', 50)}
                                >
                                  <span>50%</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="ds-btn ds-secondary-pill ds-pill-sm"
                                disabled={busy !== null}
                                onClick={() =>
                                  void handleRolloutAction(
                                    latestRelease.rolloutPaused ? 'resume' : 'pause',
                                  )
                                }
                              >
                                <span>{latestRelease.rolloutPaused ? 'Resume' : 'Pause'}</span>
                              </button>
                            </div>
                          ) : null}

                          {latestRelease?.lastComment ||
                          latestRelease?.status === 'rejected' ||
                          latestRelease?.status === 'additional_review' ? (
                            <div
                              className="ds-publish-callout is-error"
                              style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
                            >
                              <span
                                style={{
                                  fontSize: 12.5,
                                  lineHeight: 1.45,
                                  overflowWrap: 'anywhere',
                                }}
                              >
                                {latestRelease?.lastComment ||
                                  'Open the store console to view reviewer feedback, then paste it below to fix in Chat.'}
                              </span>
                              <div className="ds-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="ds-btn ds-primary-pill ds-pill-sm"
                                  onClick={handleFixInChat}
                                >
                                  <span>Fix in Chat</span>
                                </button>
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  onClick={() => setShowCommentBox((v) => !v)}
                                >
                                  <span>{showCommentBox ? 'Hide note' : 'Paste note'}</span>
                                </button>
                              </div>
                            </div>
                          ) : null}

                          {showCommentBox && latestRelease ? (
                            <div className="ds-col" style={{ gap: 8 }}>
                              <TextArea
                                aria-label="Store reviewer feedback"
                                placeholder="Paste Resolution Center or Play Console policy note"
                                value={commentDraft}
                                onValueChange={setCommentDraft}
                                className="ds-publish-textarea"
                              />
                              <div
                                className="ds-row"
                                style={{ justifyContent: 'flex-end', gap: 6 }}
                              >
                                <button
                                  type="button"
                                  className="ds-btn ds-secondary-pill ds-pill-sm"
                                  disabled={busy !== null || !commentDraft.trim()}
                                  onClick={() => void handleSaveComment('additional_review')}
                                >
                                  <span>Save as needs info</span>
                                </button>
                                <button
                                  type="button"
                                  className="ds-btn ds-primary-pill ds-pill-sm"
                                  disabled={busy !== null || !commentDraft.trim()}
                                  onClick={() => void handleSaveComment('rejected')}
                                >
                                  <span>Save note</span>
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {/* Publish Build Card */}
                        <div className="ds-publish-card">
                          <div className="ds-row-between">
                            <span style={{ fontSize: 13.5, fontWeight: 650 }}>
                              {store === 'apple'
                                ? 'Publish from TestFlight'
                                : 'Promote from Play Testing'}
                            </span>
                            <button
                              type="button"
                              className="ds-btn ds-ghost-icon"
                              aria-label="Reload store builds"
                              disabled={buildsLoading}
                              onClick={() => void loadBuilds()}
                            >
                              <Glyph name="refresh" size={14} />
                            </button>
                          </div>

                          {buildsLoading ? (
                            <div className="ds-skeleton" style={{ height: 42, width: '100%' }} />
                          ) : builds.length > 0 ? (
                            <div className="ds-col" style={{ gap: 6 }}>
                              {builds.slice(0, 5).map((b) => {
                                const selected = b.id === selectedBuildId
                                return (
                                  <button
                                    key={b.id}
                                    type="button"
                                    aria-pressed={selected}
                                    className={`ds-btn ds-publish-build-row${selected ? ' is-selected' : ''}`}
                                    onClick={() => {
                                      hapticSelection()
                                      setSelectedBuildId(b.id)
                                      setManualVersion(b.versionName)
                                      setManualBuild(b.buildNumber)
                                    }}
                                  >
                                    <div className="ds-row" style={{ gap: 8, minWidth: 0 }}>
                                      <span style={{ fontSize: 13, fontWeight: 620 }}>
                                        v{b.versionName}
                                      </span>
                                      <span
                                        className="ds-mono"
                                        style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                                      >
                                        #{b.buildNumber} · {b.track}
                                      </span>
                                    </div>
                                    <span
                                      className={`ds-publish-pill ${b.ready ? 'is-emerald' : 'is-amber'}`}
                                    >
                                      {b.ready ? 'Ready' : b.state}
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="ds-row" style={{ gap: 8 }}>
                              <Input
                                aria-label="Version name"
                                placeholder="1.2.0"
                                value={manualVersion}
                                onValueChange={setManualVersion}
                                className="ds-publish-input"
                              />
                              <Input
                                aria-label="Build number"
                                placeholder={store === 'apple' ? 'Build #' : 'Version code'}
                                value={manualBuild}
                                onValueChange={setManualBuild}
                                className="ds-publish-input ds-mono"
                              />
                            </div>
                          )}

                          <div className="ds-col" style={{ gap: 4 }}>
                            <div className="ds-row-between">
                              <span
                                style={{
                                  fontSize: 12,
                                  color: 'var(--ds-ink-secondary)',
                                  fontWeight: 560,
                                }}
                              >
                                What’s new
                              </span>
                              <span
                                className="ds-tabular"
                                style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}
                              >
                                {whatsNew.length}/{maxNotes}
                              </span>
                            </div>
                            <TextArea
                              aria-label="What's New release notes"
                              placeholder="Bug fixes and improvements"
                              value={whatsNew}
                              onValueChange={(next) => setWhatsNew(next.slice(0, maxNotes))}
                              className="ds-publish-textarea"
                            />
                          </div>

                          {store === 'apple' ? (
                            <div className="ds-col" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="ds-btn"
                                style={{
                                  alignSelf: 'flex-start',
                                  fontSize: 12,
                                  color: 'var(--ds-ink-muted)',
                                  gap: 4,
                                }}
                                onClick={() => setShowReviewNotes((v) => !v)}
                              >
                                <Glyph
                                  name={showReviewNotes ? 'chevron-down' : 'chevron-right'}
                                  size={13}
                                />
                                <span>Reviewer notes (optional)</span>
                              </button>
                              {showReviewNotes ? (
                                <TextArea
                                  aria-label="App Review notes"
                                  placeholder="Demo credentials or notes for Apple reviewers"
                                  value={reviewNotes}
                                  onValueChange={setReviewNotes}
                                  className="ds-publish-textarea"
                                />
                              ) : null}
                            </div>
                          ) : null}

                          <div className="ds-row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                            <div className="ds-row" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="ds-btn ds-modal-pill-toggle"
                                aria-pressed={rolloutMode === 'full'}
                                onClick={() => {
                                  hapticSelection()
                                  setRolloutMode('full')
                                }}
                              >
                                <span>100%</span>
                              </button>
                              <button
                                type="button"
                                className="ds-btn ds-modal-pill-toggle"
                                aria-pressed={rolloutMode !== 'full'}
                                onClick={() => {
                                  hapticSelection()
                                  setRolloutMode(store === 'apple' ? 'phased' : 'staged_10')
                                }}
                              >
                                <span>{store === 'apple' ? '7-day phased' : '10% rollout'}</span>
                              </button>
                            </div>

                            <button
                              type="button"
                              className="ds-btn ds-primary-pill"
                              disabled={
                                busy !== null ||
                                (selectedBuild ? !selectedBuild.ready : !manualBuild.trim())
                              }
                              onClick={() => void handlePublish(false)}
                            >
                              <span>
                                {busy === 'publish'
                                  ? 'Publishing…'
                                  : store === 'apple'
                                    ? 'Publish to App Store'
                                    : 'Publish to Google Play'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {/* Google Play Optional Notification Email Card */}
                        {store === 'play' && activeConfig.notificationEmail ? (
                          <div className="ds-publish-card">
                            <div className="ds-row-between" style={{ gap: 8 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 620 }}>
                                Play Console notifications (optional)
                              </span>
                              {activeConfig.lastEmailReceivedAt ? (
                                <span className="ds-publish-pill is-emerald">
                                  Active · {formatRelativeTime(activeConfig.lastEmailReceivedAt)}
                                </span>
                              ) : (
                                <span className="ds-publish-pill is-neutral">Optional</span>
                              )}
                            </div>
                            <span
                              style={{
                                fontSize: 11.5,
                                color: 'var(--ds-ink-muted)',
                                lineHeight: 1.4,
                              }}
                            >
                              {
                                'In Play Console → Users and permissions → Email recipients → Add email recipient (no Google account needed). Enable Publishing updates & Policy to auto-log live, rejection, and policy emails.'
                              }
                            </span>
                            <div className="ds-row-between" style={{ gap: 8 }}>
                              <span
                                className="ds-mono ds-truncate"
                                style={{ fontSize: 11.5, color: 'var(--ds-ink)' }}
                              >
                                {activeConfig.notificationEmail}
                              </span>
                              <button
                                type="button"
                                className="ds-btn ds-secondary-pill ds-pill-sm"
                                onClick={() => {
                                  void copyText(activeConfig.notificationEmail!)
                                  hapticSelection()
                                  showToast('Notification email copied', 'success')
                                }}
                              >
                                <Glyph name="copy" size={12} />
                                <span>Copy</span>
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {/* Status Log / Timeline */}
                        {storeEvents.length > 0 ? (
                          <div className="ds-publish-card">
                            <span
                              style={{
                                fontSize: 12.5,
                                fontWeight: 650,
                                color: 'var(--ds-ink-secondary)',
                              }}
                            >
                              Status log
                            </span>
                            <div className="ds-col" style={{ gap: 10 }}>
                              {storeEvents.slice(0, 12).map((ev) => {
                                const info = statusMeta(ev.toStatus)
                                return (
                                  <div key={ev.id} className="ds-publish-event">
                                    <span
                                      className={`ds-publish-dot is-${info.tone}`}
                                      style={{ marginTop: 5 }}
                                    />
                                    <div
                                      className="ds-col"
                                      style={{ gap: 2, minWidth: 0, flex: 1 }}
                                    >
                                      <div className="ds-row-between" style={{ gap: 8 }}>
                                        <span style={{ fontSize: 12.5, fontWeight: 580 }}>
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
                                        {ev.rawStoreStatus ? ` · ${ev.rawStoreStatus}` : ''}
                                      </span>
                                      {ev.comment ? (
                                        <span
                                          style={{
                                            fontSize: 12,
                                            color: 'var(--ds-ink-secondary)',
                                            lineHeight: 1.4,
                                            marginTop: 2,
                                            overflowWrap: 'anywhere',
                                          }}
                                        >
                                          {ev.comment}
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ) : null}

                        {/* Recent Received Store Emails (when any exist) */}
                        {storeInbox.length > 0 ? (
                          <div className="ds-publish-card">
                            <span
                              style={{
                                fontSize: 12,
                                fontWeight: 620,
                                color: 'var(--ds-ink-muted)',
                              }}
                            >
                              Recent store emails
                            </span>
                            {storeInbox.slice(0, 5).map((m) => {
                              const isExpanded = expandedEmailId === m.id
                              const fullBody = loadedEmailBodies[m.id] ?? m.bodyText
                              const displayText = fullBody || m.snippet
                              const looksTruncated = !fullBody && m.snippet.length >= 590
                              const emailErr = emailErrors[m.id]
                              const isLoadingEmail = loadingEmailId === m.id
                              const handleToggleEmail = async () => {
                                if (isExpanded) {
                                  setExpandedEmailId(null)
                                  return
                                }
                                setExpandedEmailId(m.id)
                                if (!fullBody && m.emailId) {
                                  setLoadingEmailId(m.id)
                                  setEmailErrors((prev) => {
                                    const next = { ...prev }
                                    delete next[m.id]
                                    return next
                                  })
                                  try {
                                    const res = await actions.getInboxEmail(m.id)
                                    const body = res.bodyText || res.snippet
                                    if (body) {
                                      setLoadedEmailBodies((prev) => ({ ...prev, [m.id]: body }))
                                    }
                                    if (res.fetchError) {
                                      setEmailErrors((prev) => ({
                                        ...prev,
                                        [m.id]: res.fetchError ?? '',
                                      }))
                                    }
                                  } catch (err) {
                                    setEmailErrors((prev) => ({ ...prev, [m.id]: errorText(err) }))
                                  } finally {
                                    setLoadingEmailId(null)
                                  }
                                }
                              }
                              return (
                                <div key={m.id} className="ds-col" style={{ gap: 4 }}>
                                  <button
                                    type="button"
                                    className="ds-btn"
                                    onClick={() => void handleToggleEmail()}
                                    style={{
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'stretch',
                                      gap: 2,
                                      padding: 0,
                                      background: 'transparent',
                                      textAlign: 'left',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    <div className="ds-row-between" style={{ gap: 8 }}>
                                      <span
                                        className="ds-truncate"
                                        style={{ fontSize: 12, fontWeight: 560 }}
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
                                      className={isExpanded ? undefined : 'ds-truncate'}
                                      style={{
                                        fontSize: 11.5,
                                        lineHeight: 1.45,
                                        color: 'var(--ds-ink-muted)',
                                        whiteSpace: isExpanded ? 'pre-wrap' : undefined,
                                        overflowWrap: 'anywhere',
                                      }}
                                    >
                                      {displayText}
                                    </span>
                                  </button>
                                  {isExpanded && isLoadingEmail ? (
                                    <span style={{ fontSize: 11, color: 'var(--ds-ink-muted)' }}>
                                      Loading full email…
                                    </span>
                                  ) : null}
                                  {isExpanded && emailErr ? (
                                    <span style={{ fontSize: 11, color: 'var(--ds-danger)' }}>
                                      {emailErr}
                                    </span>
                                  ) : null}
                                  {!isExpanded && looksTruncated ? (
                                    <span style={{ fontSize: 11, color: 'var(--ds-accent)' }}>
                                      Tap to load full email
                                    </span>
                                  ) : null}
                                </div>
                              )
                            })}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </Scroll>
              </div>
            </div>
          </SafeArea.View>
          <AlertDialog.Root
            open={confirmCancel}
            onOpenChange={(next) => {
              if (busy !== 'cancel') setConfirmCancel(next)
            }}
          >
            <AlertDialog.Viewport className="ds-dialog-viewport">
              <AlertDialog.Backdrop forceRender className="ds-dialog-backdrop" />
              <AlertDialog.Popup className="ds-dialog-popup" aria-label="Cancel store review">
                <AlertDialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
                  Cancel review submission?
                </AlertDialog.Title>
                <AlertDialog.Description className="ds-modal-lead">
                  This withdraws the current build from App Store review. You can submit again at
                  any time.
                </AlertDialog.Description>
                <div className="ds-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <AlertDialog.Close
                    cancel
                    className="ds-btn ds-secondary-pill"
                    disabled={busy === 'cancel'}
                  >
                    Keep in review
                  </AlertDialog.Close>
                  <button
                    type="button"
                    className="ds-btn ds-primary-pill"
                    disabled={busy === 'cancel'}
                    onClick={() => void handleCancel()}
                    style={{
                      backgroundColor: 'var(--ds-error)',
                      color: 'light-dark(#ffffff, #190709)',
                    }}
                  >
                    <span>{busy === 'cancel' ? 'Canceling…' : 'Cancel review'}</span>
                  </button>
                </div>
              </AlertDialog.Popup>
            </AlertDialog.Viewport>
          </AlertDialog.Root>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}

function LivePublishModal({
  open,
  onOpenChange,
  app,
  initialStore,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  initialStore: StoreKind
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
      addComment: (input) => addCommentMut({ appId, ...input }),
      inspectListing: async ({ store, locale }) =>
        (await inspectListingAct({ appId, store, locale })) as StoreListingSnapshot,
      updateListing: (input) => updateListingAct({ appId, ...input }),
      uploadScreenshots: async ({ store, displayType, locale, replace, files }) => {
        const assets = []
        for (const f of files) {
          assets.push(await stagePickedFile(f))
        }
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
      updateListingAct,
      updateRolloutAct,
      uploadScreenshotsAct,
      uploadVideoAct,
    ],
  )

  return (
    <PublishModalInner
      open={open}
      onOpenChange={onOpenChange}
      app={app}
      initialStore={initialStore}
      details={details as AppPublishingDetails | null | undefined}
      actions={actions}
    />
  )
}

function DemoPublishModal({
  open,
  onOpenChange,
  app,
  initialStore,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  initialStore: StoreKind
}) {
  const [details, setDetails] = useState<AppPublishingDetails>(() =>
    getDemoPublishingDetails(app._id),
  )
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
              title:
                store === 'apple'
                  ? 'Submitted to App Store (auto-publish after approval)'
                  : 'Promoted to Google Play Production (auto-publish on approval)',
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
      inspectListing: async ({ store, locale }) => {
        const key = `${store}:${locale}`
        return demoListingsRef.current[key] ?? getDemoListingSnapshot(store, locale)
      },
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
                reviewDetail: {
                  ...current.reviewDetail,
                  notes: input.reviewNotes ?? current.reviewDetail?.notes,
                  demoAccountRequired:
                    input.demoAccountRequired ?? current.reviewDetail?.demoAccountRequired,
                  demoAccountName: input.demoAccountName ?? current.reviewDetail?.demoAccountName,
                  contactFirstName:
                    input.contactFirstName ?? current.reviewDetail?.contactFirstName,
                  contactLastName: input.contactLastName ?? current.reviewDetail?.contactLastName,
                  contactEmail: input.contactEmail ?? current.reviewDetail?.contactEmail,
                  contactPhone: input.contactPhone ?? current.reviewDetail?.contactPhone,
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
              ? current.screenshotSets.map((s) => {
                  if (s.displayType !== displayType) return s
                  const items = replace ? added : [...(s.items ?? []), ...added]
                  return { ...s, items, count: items.length }
                })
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
            ? current.previewSets.map((s) => {
                if (s.previewType !== previewType) return s
                const items = replace ? [added] : [...(s.items ?? []), added]
                return { ...s, items, count: items.length }
              })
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
        const hit = details.inboxEmails.find((m) => m.id === emailId)
        return {
          id: emailId,
          snippet: hit?.snippet ?? '',
          bodyText: hit?.bodyText ?? hit?.snippet ?? '',
          fetchedFromResend: false,
        }
      },
    }),
    [app._id, app.githubOwner, app.slug, details.inboxEmails],
  )

  return (
    <PublishModalInner
      open={open}
      onOpenChange={onOpenChange}
      app={app}
      initialStore={initialStore}
      details={details}
      actions={actions}
    />
  )
}

export function PublishModal({
  open,
  onOpenChange,
  app,
  initialStore = 'apple',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: AppItem
  initialStore?: StoreKind
}) {
  const { isDemo, isAuthenticated } = useWorkspace()
  if (!open) return null
  if (
    !isDemo &&
    isAuthenticated &&
    canUseLiveConvex() &&
    !app._id.startsWith('sample_') &&
    !app._id.startsWith('local_')
  ) {
    return (
      <LivePublishModal
        open={open}
        onOpenChange={onOpenChange}
        app={app}
        initialStore={initialStore}
      />
    )
  }
  return (
    <DemoPublishModal
      open={open}
      onOpenChange={onOpenChange}
      app={app}
      initialStore={initialStore}
    />
  )
}
