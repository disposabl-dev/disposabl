import type { AppleFullSnapshot } from '@disposabl/store-clients/apple'
import type { PlayFullSnapshot } from '@disposabl/store-clients/play'
import {
  classifyChangePolicy,
  type ChangePolicy,
  type StoreKind,
} from '@disposabl/store-clients/policies'
import type { PublishOverview } from '../../../../packages/backend/convex/publish/shared'

export interface PendingFieldDetail {
  field: string
  op: string
  before?: string
  after?: string
  policy: ChangePolicy
  policyReason: string
  draftStatus: 'draft' | 'dry_run_passed' | 'pushing' | 'submitted' | 'failed'
  revision?: number
  mediaFileName?: string
}

export interface PreviewField {
  field: string
  value: string
  liveValue?: string
  pending?: PendingFieldDetail
}

export interface PreviewMediaItem {
  id: string
  url: string
  posterUrl?: string
  mediaType?: 'image' | 'video'
  slotType: string
  locale: string
  kind: 'screenshot' | 'preview' | 'icon' | 'featureGraphic' | 'banner'
  fileName: string
  width?: number
  height?: number
  pending?: PendingFieldDetail
  deleted?: boolean
}

export interface ResolvedStorePreview {
  store: StoreKind
  isConnected: boolean
  isLive: boolean
  hasDraft: boolean
  draftStatus: 'none' | 'draft' | 'dry_run_passed' | 'pushing' | 'submitted' | 'failed'
  draftError?: string
  stagedCount: number
  syncError?: string
  syncedAt?: number
  identifier: string
  externalId?: string
  locale: string
  locales: string[]
  iconUrl: string | null
  iconPending?: PendingFieldDetail
  iconDeleted?: boolean
  // Common product-page fields
  name: PreviewField
  subtitleOrShort: PreviewField
  promotionalText?: PreviewField
  description: PreviewField
  keywords?: PreviewField
  whatsNew: PreviewField
  // Info / Contact / URLs
  copyright?: PreviewField
  primaryCategory?: PreviewField
  secondaryCategory?: PreviewField
  releaseType?: PreviewField
  phasedRelease?: PreviewField
  contentRights?: PreviewField
  supportUrl?: PreviewField
  marketingUrl?: PreviewField
  privacyPolicyUrl?: PreviewField
  privacyChoicesUrl?: PreviewField
  accessibilityUrl?: PreviewField
  videoUrl?: PreviewField
  contactEmail?: PreviewField
  contactWebsite?: PreviewField
  contactPhone?: PreviewField
  defaultLanguage?: PreviewField
  // Review Details (Apple)
  reviewNotes?: PreviewField
  reviewContact?: string
  demoAccountRequired?: boolean
  // Snapshot summary
  ageRating?: string
  liveVersion?: string
  editableVersion?: string
  editableVersionState?: string
  selectedPlatform: string
  platforms: string[]
  media: PreviewMediaItem[]
  featureGraphic?: PreviewMediaItem
  builds: Array<{
    id: string
    version: string
    appVersion?: string
    state?: string
    platform?: string
  }>
  tracks: Array<{
    track: string
    status?: string
    versionCodes: string[]
    userFraction?: number
    name?: string
  }>
  monetization: {
    inAppPurchases: number
    subscriptions: number
    appEvents: number
    customProductPages: number
    territories?: number
  }
  recentReviews: Array<{
    id: string
    author?: string
    rating?: number
    title?: string
    body?: string
    reply?: string
  }>
  pendingFieldCount: number
}

function safeParse<T>(json: string | undefined): T | null {
  if (!json) return null
  try {
    return JSON.parse(json) as T
  } catch {
    return null
  }
}

export function buildStorePreviewModel(
  overview: PublishOverview,
  store: StoreKind,
  requestedLocale?: string,
  requestedPlatform?: string,
): ResolvedStorePreview {
  const storeRow = store === 'apple' ? overview.stores.apple : overview.stores.play
  const draft = store === 'apple' ? overview.drafts.apple : overview.drafts.play
  const isConnected = storeRow?.state.kind === 'connected'
  const syncError = storeRow?.state.kind === 'error' ? storeRow.state.errorMessage : undefined
  const syncedAt =
    storeRow?.state.kind === 'connected' || storeRow?.state.kind === 'error'
      ? storeRow.state.syncedAt
      : undefined
  const snapshotJson =
    storeRow?.state.kind === 'connected' || storeRow?.state.kind === 'error'
      ? storeRow.state.snapshotJson
      : undefined
  const identifier =
    storeRow?.state.identifier ??
    (store === 'apple' ? overview.appLinks.apple?.bundleId : overview.appLinks.play?.packageName) ??
    overview.app.slug
  const externalId =
    storeRow?.state.kind === 'connected' || storeRow?.state.kind === 'error'
      ? storeRow.state.externalId
      : store === 'apple'
        ? overview.appLinks.apple?.externalId
        : overview.appLinks.play?.packageName

  const draftStatus: ResolvedStorePreview['draftStatus'] = !draft
    ? 'none'
    : draft.state.kind === 'pushing'
      ? 'pushing'
      : draft.state.kind === 'pushed'
        ? 'submitted'
        : draft.state.kind === 'failed'
          ? 'failed'
          : draft.state.kind === 'draft' &&
              draft.state.dryRun?.ok &&
              draft.state.dryRun.revision === draft.state.revision
            ? 'dry_run_passed'
            : 'draft'

  const draftError = draft?.state.kind === 'failed' ? draft.state.error : undefined
  const draftRevision = draft && 'revision' in draft.state ? draft.state.revision : undefined

  const changes = draft?.changes ?? []
  const appleSnap = store === 'apple' ? safeParse<AppleFullSnapshot>(snapshotJson) : null
  const playSnap = store === 'play' ? safeParse<PlayFullSnapshot>(snapshotJson) : null

  // Determine available locales
  const localeSet = new Set<string>()
  if (appleSnap) {
    localeSet.add(appleSnap.app.primaryLocale || 'en-US')
    for (const info of appleSnap.appInfos) {
      for (const l of info.localizations) localeSet.add(l.locale)
    }
    for (const v of appleSnap.versions) {
      for (const l of v.localizations) localeSet.add(l.locale)
    }
  } else if (playSnap) {
    localeSet.add(playSnap.details.defaultLanguage || 'en-US')
    for (const l of playSnap.listings) localeSet.add(l.language)
  }
  for (const c of changes) {
    if (c.locale) localeSet.add(c.locale)
  }
  if (localeSet.size === 0) localeSet.add('en-US')
  const locales = [...localeSet]
  const locale =
    requestedLocale && locales.includes(requestedLocale) ? requestedLocale : (locales[0] ?? 'en-US')

  // Determine available platforms and active platform before selecting versions/changes
  let platforms: string[]
  if (store === 'apple') {
    const platSet = new Set<string>()
    for (const v of appleSnap?.versions ?? []) {
      if (v.platform) platSet.add(v.platform)
    }
    for (const c of changes) {
      if (c.platform && c.platform !== 'ANDROID') platSet.add(c.platform)
    }
    if (platSet.size === 0) {
      platSet.add('IOS')
      if (overview.app.platforms.includes('macos')) platSet.add('MAC_OS')
    }
    platforms = [...platSet]
  } else {
    platforms = ['ANDROID']
  }
  const selectedPlatform =
    requestedPlatform && platforms.includes(requestedPlatform)
      ? requestedPlatform
      : store === 'apple' && platforms.includes('IOS')
        ? 'IOS'
        : (platforms[0] ?? (store === 'apple' ? 'IOS' : 'ANDROID'))

  // Determine live state on this store & selected platform
  const applePlatformVersions =
    appleSnap?.versions.filter((v) => v.platform === selectedPlatform) ?? []
  const appleLiveVer = applePlatformVersions.find((v) => v.isLive)
  const appleEditVer = applePlatformVersions.find((v) => v.isEditable)
  // Always use the live version as baseline when live so unreleased editable-version changes
  // are surfaced with `!` pending diffs rather than appearing already live.
  const appleBaselineVer = appleLiveVer ?? appleEditVer ?? applePlatformVersions[0]
  const hasRemoteAppleDraftDiff = Boolean(
    appleLiveVer && appleEditVer && appleEditVer.id !== appleLiveVer.id,
  )
  const playLiveTrack = playSnap?.tracks.find(
    (t) =>
      t.track === 'production' &&
      t.releases.some((r) => r.status === 'completed' || r.status === 'inProgress'),
  )
  const playProdVersionCodes = new Set(
    (playSnap?.tracks ?? [])
      .filter((t) => t.track === 'production')
      .flatMap((t) =>
        t.releases.filter((r) => r.status !== 'draft').flatMap((r) => r.versionCodes ?? []),
      ),
  )
  const playServingProduction = Boolean(
    playSnap?.servingReleases?.some((r) => {
      if (r.versionCodes.length === 0) return false
      if (r.track) return r.track.trim().toLowerCase() === 'production'
      return r.versionCodes.some((vc) => playProdVersionCodes.has(vc))
    }),
  )
  const hasLiveSubmissionForPlatform = overview.submissions.some((s) => {
    if (s.store !== store || (s.state.kind !== 'live' && s.state.kind !== 'rolling_out')) {
      return false
    }
    if (store === 'apple') {
      const upper = `${s.label} ${s.targetKey}`.toUpperCase()
      const mentionsKnownPlat =
        upper.includes('MAC_OS') ||
        upper.includes('MACOS') ||
        upper.includes('TV_OS') ||
        upper.includes('TVOS') ||
        upper.includes('VISION_OS') ||
        upper.includes('VISIONOS') ||
        /\bIOS\b/.test(upper)
      if (!mentionsKnownPlat) return selectedPlatform === 'IOS'
      if (selectedPlatform === 'MAC_OS') return upper.includes('MAC_OS') || upper.includes('MACOS')
      if (selectedPlatform === 'TV_OS') return upper.includes('TV_OS') || upper.includes('TVOS')
      if (selectedPlatform === 'VISION_OS') {
        return upper.includes('VISION_OS') || upper.includes('VISIONOS')
      }
      return /\bIOS\b/.test(upper)
    }
    const lower = `${s.label} ${s.targetKey}`.toLowerCase()
    if (
      lower.includes('internal') ||
      lower.includes('closed') ||
      lower.includes('alpha') ||
      lower.includes('beta')
    ) {
      return false
    }
    return true
  })
  const isLive =
    isConnected &&
    (store === 'apple'
      ? Boolean(
          appleLiveVer ||
          (appleSnap === null && hasLiveSubmissionForPlatform) ||
          (appleSnap !== null && appleSnap.versions.length === 0 && hasLiveSubmissionForPlatform),
        )
      : Boolean(
          playLiveTrack ||
          playServingProduction ||
          (playSnap === null && hasLiveSubmissionForPlatform),
        ))

  const isPlatformScopedField = (field: string) =>
    store === 'apple' &&
    !field.startsWith('app.') &&
    !field.startsWith('appInfo.') &&
    !field.startsWith('appInfoLocalization.')

  const findChange = (field: string, localized: boolean) =>
    changes.find(
      (c) =>
        c.op === 'set' &&
        c.field === field &&
        (!localized || !c.locale || c.locale === locale) &&
        (!isPlatformScopedField(field) || (c.platform ?? 'IOS') === selectedPlatform),
    )

  const makeField = (
    field: string,
    liveValue: string | undefined,
    localized: boolean,
    fallback = '',
    remoteDraftValue?: string,
  ): PreviewField => {
    const ch = findChange(field, localized)
    if (ch) {
      const { policy, reason } = classifyChangePolicy({
        store,
        fieldKey: field,
        appleHasEditableVersion: Boolean(appleEditVer),
        appleVersionState: appleEditVer?.state,
        playManagedPublishing: overview.appLinks.play?.managedPublishingDetected,
      })
      return {
        field,
        value: ch.after ?? liveValue ?? fallback,
        liveValue,
        pending: {
          field,
          op: ch.op,
          before: ch.before ?? liveValue,
          after: ch.after,
          policy,
          policyReason: reason,
          draftStatus: draftStatus === 'none' ? 'draft' : draftStatus,
          revision: draftRevision,
        },
      }
    }
    if (
      hasRemoteAppleDraftDiff &&
      remoteDraftValue !== undefined &&
      remoteDraftValue !== (liveValue ?? '')
    ) {
      const { policy } = classifyChangePolicy({
        store,
        fieldKey: field,
        appleHasEditableVersion: true,
        appleVersionState: appleEditVer?.state,
      })
      return {
        field,
        value: remoteDraftValue,
        liveValue,
        pending: {
          field,
          op: 'set',
          before: liveValue ?? '',
          after: remoteDraftValue,
          policy,
          policyReason: `Staged in App Store Connect version ${appleEditVer?.versionString ?? ''} (${appleEditVer?.state ?? 'draft'}) — not yet live.`,
          draftStatus: 'draft',
        },
      }
    }
    return { field, value: liveValue ?? fallback, liveValue }
  }

  // Build media list merging live snapshot media + remote editable media diff + staged media changes
  const media: PreviewMediaItem[] = []
  const mediaAliasToDisplayId = new Map<string, string>()
  let featureGraphic: PreviewMediaItem | undefined
  let playIconItem: PreviewMediaItem | undefined
  let stagedIconUrl: string | undefined
  let iconPending: PendingFieldDetail | undefined
  let iconDeleted = false

  if (appleSnap) {
    const localeMedia = appleSnap.media.filter(
      (m) => m.locale === locale && (!m.platform || m.platform === selectedPlatform),
    )
    const baselineMedia = appleLiveVer
      ? localeMedia.filter((m) => !m.versionId || m.versionId === appleLiveVer.id)
      : appleBaselineVer
        ? localeMedia.filter((m) => !m.versionId || m.versionId === appleBaselineVer.id)
        : localeMedia
    const baselineIds = new Set(baselineMedia.map((m) => m.id))

    const toAppleMediaItem = (
      m: AppleFullSnapshot['media'][number],
      pending?: PendingFieldDetail,
    ): PreviewMediaItem | null => {
      const hasVideoUrl = m.kind === 'preview' && Boolean(m.videoUrl)
      const url =
        m.kind === 'preview' ? (m.videoUrl ?? m.previewImageUrl ?? m.sourceUrl) : m.sourceUrl
      if (!url) return null
      return {
        id: m.id,
        url,
        ...(hasVideoUrl && m.previewImageUrl ? { posterUrl: m.previewImageUrl } : {}),
        mediaType: hasVideoUrl ? 'video' : 'image',
        slotType: m.displayType,
        locale: m.locale,
        kind: m.kind,
        fileName: m.fileName,
        width: m.width,
        height: m.height,
        ...(pending ? { pending } : {}),
      }
    }

    const mediaFingerprint = (m: AppleFullSnapshot['media'][number]) =>
      m.checksum
        ? `${m.displayType}::sha::${m.checksum}`
        : `${m.displayType}::${m.fileName}::${m.fileSize ?? ''}`
    const baselineIdByFingerprint = new Map<string, string>()
    for (const m of baselineMedia) {
      const fp = mediaFingerprint(m)
      if (!baselineIdByFingerprint.has(fp)) baselineIdByFingerprint.set(fp, m.id)
      const item = toAppleMediaItem(m)
      if (item) media.push(item)
    }

    if (hasRemoteAppleDraftDiff && appleEditVer) {
      const editMedia: AppleFullSnapshot['media'] = []
      for (const m of localeMedia) {
        if (m.versionId !== appleEditVer.id || baselineIds.has(m.id)) continue
        const aliasedBaselineId = baselineIdByFingerprint.get(mediaFingerprint(m))
        if (aliasedBaselineId) {
          mediaAliasToDisplayId.set(m.id, aliasedBaselineId)
          continue
        }
        editMedia.push(m)
      }
      for (const m of editMedia) {
        const { policy } = classifyChangePolicy({
          store: 'apple',
          fieldKey: m.kind === 'preview' ? 'media.preview' : 'media.screenshot',
          appleHasEditableVersion: true,
          appleVersionState: appleEditVer.state,
        })
        const item = toAppleMediaItem(m, {
          field: m.kind === 'preview' ? 'media.preview' : 'media.screenshot',
          op: 'upload',
          policy,
          policyReason: `Staged in App Store Connect version ${appleEditVer.versionString} — not yet live.`,
          draftStatus: 'draft',
          mediaFileName: m.fileName,
          after: m.fileName,
        })
        if (item) media.push(item)
      }
    }
  } else if (playSnap) {
    for (const m of playSnap.media) {
      if (m.locale !== locale) continue
      const item: PreviewMediaItem = {
        id: m.id,
        url: m.url,
        mediaType: 'image',
        slotType: m.imageType,
        locale: m.locale,
        kind:
          m.imageType === 'icon'
            ? 'icon'
            : m.imageType === 'featureGraphic'
              ? 'featureGraphic'
              : m.imageType === 'tvBanner'
                ? 'banner'
                : 'screenshot',
        fileName: `${m.imageType}-${m.position + 1}.png`,
      }
      if (m.imageType === 'featureGraphic') featureGraphic = item
      else if (m.imageType === 'icon') {
        playIconItem = item
        stagedIconUrl = m.url
      } else media.push(item)
    }
  }

  // Apply staged media operations (including icons and feature graphics)
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!
    if (c.op === 'set') continue
    if (c.locale && c.locale !== locale) continue
    if (store === 'apple' && (c.platform ?? 'IOS') !== selectedPlatform) continue
    const { policy, reason } = classifyChangePolicy({
      store,
      fieldKey: c.field,
      appleHasEditableVersion: Boolean(appleEditVer),
      appleVersionState: appleEditVer?.state,
      playManagedPublishing: overview.appLinks.play?.managedPublishingDetected,
    })
    const pendingDetail: PendingFieldDetail = {
      field: c.field,
      op: c.op,
      policy,
      policyReason: reason,
      draftStatus: draftStatus === 'none' ? 'draft' : draftStatus,
      revision: draftRevision,
      mediaFileName: c.mediaFileName,
      after: c.mediaFileName ?? c.slotType,
    }
    if (c.op === 'delete') {
      const isFeatureGraphic =
        c.field === 'media.featureGraphic' ||
        c.slotType === 'featureGraphic' ||
        Boolean(c.externalMediaId && featureGraphic?.id === c.externalMediaId)
      const isIcon =
        c.field === 'media.icon' ||
        c.slotType === 'icon' ||
        Boolean(c.externalMediaId && playIconItem?.id === c.externalMediaId)
      if (isFeatureGraphic && featureGraphic) {
        featureGraphic = { ...featureGraphic, deleted: true, pending: pendingDetail }
        continue
      }
      if (isIcon) {
        iconDeleted = true
        iconPending = pendingDetail
        continue
      }
      if (c.externalMediaId) {
        const resolvedId = mediaAliasToDisplayId.get(c.externalMediaId) ?? c.externalMediaId
        const hit = media.find((m) => m.id === resolvedId)
        if (hit) {
          hit.deleted = true
          hit.pending = pendingDetail
        }
      }
      continue
    }
    const url = c.mediaStorageId ? overview.mediaUrls[c.mediaStorageId] : undefined
    if (!url) continue
    const slotType = c.slotType ?? (store === 'apple' ? 'APP_IPHONE_67' : 'phoneScreenshots')
    const fileName = c.mediaFileName ?? `${slotType}.png`
    const isVideo =
      c.field === 'media.preview' ||
      Boolean(c.mediaMimeType?.startsWith('video/')) ||
      /\.(mp4|mov|m4v)$/i.test(fileName)
    const stagedItem: PreviewMediaItem = {
      id: `staged-${i}-${c.mediaStorageId ?? slotType}`,
      url,
      mediaType: isVideo ? 'video' : 'image',
      slotType,
      locale: c.locale ?? locale,
      kind:
        slotType === 'icon'
          ? 'icon'
          : slotType === 'featureGraphic'
            ? 'featureGraphic'
            : slotType === 'tvBanner'
              ? 'banner'
              : isVideo
                ? 'preview'
                : 'screenshot',
      fileName,
      pending: pendingDetail,
    }
    if (slotType === 'featureGraphic') featureGraphic = stagedItem
    else if (slotType === 'icon' || c.field === 'media.icon') {
      stagedIconUrl = url
      iconPending = pendingDetail
      iconDeleted = false
    } else if (c.op === 'replace' && c.externalMediaId) {
      const resolvedId = mediaAliasToDisplayId.get(c.externalMediaId) ?? c.externalMediaId
      const idx = media.findIndex((m) => m.id === resolvedId)
      if (idx >= 0) media[idx] = stagedItem
      else media.push(stagedItem)
    } else {
      media.push(stagedItem)
    }
  }

  if (store === 'apple') {
    const liveAppInfo =
      appleSnap?.appInfos.find(
        (i) => i.state === 'READY_FOR_DISTRIBUTION' || i.state === 'READY_FOR_SALE',
      ) ?? appleSnap?.appInfos[0]
    const editAppInfo =
      appleSnap && liveAppInfo
        ? appleSnap.appInfos.find(
            (i) =>
              i.id !== liveAppInfo.id &&
              i.state !== 'REPLACED_WITH_NEW_INFO' &&
              i.state !== 'READY_FOR_DISTRIBUTION' &&
              i.state !== 'READY_FOR_SALE',
          )
        : undefined
    const hasRemoteInfoDiff = Boolean(liveAppInfo && editAppInfo)
    const infoLoc = liveAppInfo?.localizations.find((l) => l.locale === locale)
    const editInfoLoc = hasRemoteInfoDiff
      ? editAppInfo?.localizations.find((l) => l.locale === locale)
      : undefined
    const liveVerLoc = appleBaselineVer?.localizations.find((l) => l.locale === locale)
    const editVerLoc = hasRemoteAppleDraftDiff
      ? appleEditVer?.localizations.find((l) => l.locale === locale)
      : undefined
    const liveRd = appleBaselineVer?.reviewDetail
    const editRd = hasRemoteAppleDraftDiff ? appleEditVer?.reviewDetail : undefined

    const makeInfoField = (
      field: string,
      liveValue: string | undefined,
      localized: boolean,
      fallback = '',
      remoteEditValue?: string,
    ): PreviewField => {
      const ch = findChange(field, localized)
      if (ch) return makeField(field, liveValue, localized, fallback)
      if (
        hasRemoteInfoDiff &&
        remoteEditValue !== undefined &&
        remoteEditValue !== (liveValue ?? '')
      ) {
        const { policy } = classifyChangePolicy({
          store: 'apple',
          fieldKey: field,
          appleHasEditableVersion: true,
          appleVersionState: appleEditVer?.state,
        })
        return {
          field,
          value: remoteEditValue,
          liveValue,
          pending: {
            field,
            op: 'set',
            before: liveValue ?? '',
            after: remoteEditValue,
            policy,
            policyReason: `Staged in App Store Connect app info (${editAppInfo?.state ?? 'draft'}) — not yet live.`,
            draftStatus: 'draft',
          },
        }
      }
      return { field, value: liveValue ?? fallback, liveValue }
    }

    const fields = {
      name: makeInfoField(
        'appInfoLocalization.name',
        infoLoc?.name ?? appleSnap?.app.name,
        true,
        overview.app.name,
        editInfoLoc?.name,
      ),
      subtitleOrShort: makeInfoField(
        'appInfoLocalization.subtitle',
        infoLoc?.subtitle,
        true,
        '',
        editInfoLoc?.subtitle,
      ),
      promotionalText: makeField(
        'versionLocalization.promotionalText',
        liveVerLoc?.promotionalText,
        true,
        '',
        editVerLoc?.promotionalText,
      ),
      description: makeField(
        'versionLocalization.description',
        liveVerLoc?.description,
        true,
        '',
        editVerLoc?.description,
      ),
      keywords: makeField(
        'versionLocalization.keywords',
        liveVerLoc?.keywords,
        true,
        '',
        editVerLoc?.keywords,
      ),
      whatsNew: makeField(
        'versionLocalization.whatsNew',
        liveVerLoc?.whatsNew,
        true,
        '',
        editVerLoc?.whatsNew,
      ),
      copyright: makeField(
        'version.copyright',
        appleBaselineVer?.copyright,
        false,
        '',
        hasRemoteAppleDraftDiff ? appleEditVer?.copyright : undefined,
      ),
      primaryCategory: makeInfoField(
        'appInfo.primaryCategory',
        liveAppInfo?.primaryCategoryId,
        false,
        '',
        editAppInfo?.primaryCategoryId,
      ),
      secondaryCategory: makeInfoField(
        'appInfo.secondaryCategory',
        liveAppInfo?.secondaryCategoryId,
        false,
        '',
        editAppInfo?.secondaryCategoryId,
      ),
      releaseType: makeField(
        'version.releaseType',
        appleBaselineVer?.releaseType,
        false,
        '',
        hasRemoteAppleDraftDiff ? appleEditVer?.releaseType : undefined,
      ),
      phasedRelease: makeField(
        'phasedRelease.state',
        appleBaselineVer?.phasedRelease?.phasedReleaseState,
        false,
        '',
        hasRemoteAppleDraftDiff ? appleEditVer?.phasedRelease?.phasedReleaseState : undefined,
      ),
      contentRights: makeField(
        'app.contentRightsDeclaration',
        appleSnap?.app.contentRightsDeclaration,
        false,
        '',
      ),
      supportUrl: makeField(
        'versionLocalization.supportUrl',
        liveVerLoc?.supportUrl,
        true,
        overview.app.siteUrl ?? '',
        editVerLoc?.supportUrl,
      ),
      marketingUrl: makeField(
        'versionLocalization.marketingUrl',
        liveVerLoc?.marketingUrl,
        true,
        overview.app.siteUrl ?? '',
        editVerLoc?.marketingUrl,
      ),
      privacyPolicyUrl: makeInfoField(
        'appInfoLocalization.privacyPolicyUrl',
        infoLoc?.privacyPolicyUrl,
        true,
        overview.app.siteUrl ? `${overview.app.siteUrl.replace(/\/+$/, '')}/privacy` : '',
        editInfoLoc?.privacyPolicyUrl,
      ),
      privacyChoicesUrl: makeInfoField(
        'appInfoLocalization.privacyChoicesUrl',
        infoLoc?.privacyChoicesUrl,
        true,
        '',
        editInfoLoc?.privacyChoicesUrl,
      ),
      accessibilityUrl: makeField(
        'app.accessibilityUrl',
        appleSnap?.app.accessibilityUrl,
        false,
        '',
      ),
      reviewNotes: makeField('reviewDetail.notes', liveRd?.notes, false, '', editRd?.notes),
    }

    const pendingFieldCount =
      Object.values(fields).filter((f) => Boolean(f.pending)).length +
      media.filter((m) => Boolean(m.pending)).length +
      (iconPending ? 1 : 0)

    const rd = editRd ?? liveRd
    const reviewContact = rd
      ? [
          [rd.contactFirstName, rd.contactLastName].filter(Boolean).join(' '),
          rd.contactEmail,
          rd.contactPhone,
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined

    return {
      store,
      isConnected,
      isLive,
      hasDraft: changes.length > 0,
      draftStatus,
      draftError,
      stagedCount: changes.length,
      syncError,
      syncedAt,
      identifier,
      externalId,
      locale,
      locales,
      iconUrl: stagedIconUrl ?? appleSnap?.app.iconUrl ?? overview.app.iconUrl,
      ...(iconPending ? { iconPending } : {}),
      ...(iconDeleted ? { iconDeleted } : {}),
      ...fields,
      reviewContact: reviewContact || undefined,
      demoAccountRequired: rd?.demoAccountRequired,
      ageRating: liveAppInfo?.appStoreAgeRating,
      liveVersion: appleLiveVer?.versionString,
      editableVersion: appleEditVer?.versionString,
      editableVersionState: (appleEditVer ?? appleBaselineVer)?.state,
      selectedPlatform,
      platforms,
      media,
      builds: (appleSnap?.builds ?? []).map((b) => ({
        id: b.id,
        version: b.version,
        appVersion: b.appVersion,
        state: b.processingState,
        platform: b.platform,
      })),
      tracks: [],
      monetization: {
        inAppPurchases: appleSnap?.monetizationSummary.inAppPurchaseCount ?? 0,
        subscriptions: appleSnap?.monetizationSummary.subscriptionGroupCount ?? 0,
        appEvents: appleSnap?.monetizationSummary.appEventCount ?? 0,
        customProductPages: appleSnap?.monetizationSummary.customProductPageCount ?? 0,
        territories: appleSnap?.monetizationSummary.availableTerritoryCount,
      },
      recentReviews: (appleSnap?.recentCustomerReviews ?? []).map((r) => ({
        id: r.id,
        author: r.reviewerNickname,
        rating: r.rating,
        title: r.title,
        body: r.body,
      })),
      pendingFieldCount,
    }
  }

  // Google Play model
  const listing = playSnap?.listings.find((l) => l.language === locale)
  const prodTrack = playSnap?.tracks.find((t) => t.track === 'production') ?? playSnap?.tracks[0]
  const prodNote = prodTrack?.releases[0]?.releaseNotes.find((n) => n.language === locale)?.text

  const fields = {
    name: makeField('listing.title', listing?.title, true, overview.app.name),
    subtitleOrShort: makeField('listing.shortDescription', listing?.shortDescription, true, ''),
    description: makeField('listing.fullDescription', listing?.fullDescription, true, ''),
    whatsNew: makeField('track.releaseNotes', prodNote, true, ''),
    videoUrl: makeField('listing.video', listing?.video, true, ''),
    contactEmail: makeField('details.contactEmail', playSnap?.details.contactEmail, false, ''),
    contactWebsite: makeField(
      'details.contactWebsite',
      playSnap?.details.contactWebsite,
      false,
      overview.app.siteUrl ?? '',
    ),
    contactPhone: makeField('details.contactPhone', playSnap?.details.contactPhone, false, ''),
    defaultLanguage: makeField(
      'details.defaultLanguage',
      playSnap?.details.defaultLanguage,
      false,
      'en-US',
    ),
  }

  const pendingFieldCount =
    Object.values(fields).filter((f) => Boolean(f.pending)).length +
    media.filter((m) => Boolean(m.pending)).length +
    (featureGraphic?.pending ? 1 : 0) +
    (iconPending ? 1 : 0)

  return {
    store,
    isConnected,
    isLive,
    hasDraft: changes.length > 0,
    draftStatus,
    draftError,
    stagedCount: changes.length,
    syncError,
    syncedAt,
    identifier,
    externalId,
    locale,
    locales,
    iconUrl: stagedIconUrl ?? overview.app.iconUrl,
    ...(iconPending ? { iconPending } : {}),
    ...(iconDeleted ? { iconDeleted } : {}),
    ...fields,
    selectedPlatform,
    platforms,
    media,
    featureGraphic,
    builds: (playSnap?.bundles ?? []).map((b, i) => ({
      id: String(b.versionCode ?? i),
      version: String(b.versionCode ?? '—'),
      platform: 'ANDROID',
    })),
    tracks: (playSnap?.tracks ?? []).map((t) => ({
      track: t.track,
      status: t.releases[0]?.status,
      versionCodes: t.releases[0]?.versionCodes ?? [],
      userFraction: t.releases[0]?.userFraction,
      name: t.releases[0]?.name,
    })),
    monetization: {
      inAppPurchases: playSnap?.monetizationSummary.inAppProductCount ?? 0,
      subscriptions: playSnap?.monetizationSummary.subscriptionCount ?? 0,
      appEvents: 0,
      customProductPages: 0,
    },
    recentReviews: (playSnap?.recentReviews ?? []).map((r) => ({
      id: r.reviewId,
      author: r.authorName,
      rating: r.starRating,
      body: r.text,
      reply: r.developerReply,
    })),
    pendingFieldCount,
  }
}
