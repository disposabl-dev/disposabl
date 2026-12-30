import type { AppleFullSnapshot } from '@disposabl/store-clients/apple'
import type { PlayFullSnapshot } from '@disposabl/store-clients/play'
import { classifyChangePolicy, type ChangePolicy, type StoreKind } from '@disposabl/store-clients/policies'
import type { PublishOverview } from '../../../../packages/backend/convex/publish/shared'

export interface PendingFieldDetail {
  field: string
  op: string
  before?: string
  after?: string
  policy: ChangePolicy
  policyReason: string
  draftStatus: 'draft' | 'dry_run_passed' | 'pushing' | 'failed'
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
  draftStatus: 'none' | 'draft' | 'dry_run_passed' | 'pushing' | 'failed'
  draftError?: string
  stagedCount: number
  syncError?: string
  syncedAt?: number
  identifier: string
  externalId?: string
  locale: string
  locales: string[]
  iconUrl: string | null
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
  platforms: string[]
  media: PreviewMediaItem[]
  featureGraphic?: PreviewMediaItem
  builds: Array<{ id: string; version: string; appVersion?: string; state?: string; platform?: string }>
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
      : draft.state.kind === 'failed'
        ? 'failed'
        : draft.state.kind === 'draft' &&
            draft.state.dryRun?.ok &&
            draft.state.dryRun.revision === draft.state.revision
          ? 'dry_run_passed'
          : 'draft'

  const draftError = draft?.state.kind === 'failed' ? draft.state.error : undefined
  const draftRevision =
    draft && 'revision' in draft.state ? draft.state.revision : undefined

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
    requestedLocale && locales.includes(requestedLocale) ? requestedLocale : locales[0] ?? 'en-US'

  // Determine live state on this store
  const appleLiveVer = appleSnap?.versions.find((v) => v.isLive)
  const appleEditVer = appleSnap?.versions.find((v) => v.isEditable)
  const appleActiveVer = appleEditVer ?? appleLiveVer ?? appleSnap?.versions[0]
  const playLiveTrack = playSnap?.tracks.find(
    (t) =>
      t.track === 'production' &&
      t.releases.some((r) => r.status === 'completed' || r.status === 'inProgress'),
  )
  const hasLiveSubmission = overview.submissions.some(
    (s) => s.store === store && (s.state.kind === 'live' || s.state.kind === 'rolling_out'),
  )
  const isLive =
    isConnected &&
    (store === 'apple'
      ? Boolean(appleLiveVer || hasLiveSubmission)
      : Boolean(playLiveTrack || playSnap?.servingReleases?.length || hasLiveSubmission))

  const findChange = (field: string, localized: boolean) =>
    changes.find(
      (c) =>
        c.op === 'set' &&
        c.field === field &&
        (!localized || !c.locale || c.locale === locale),
    )

  const makeField = (field: string, liveValue: string | undefined, localized: boolean, fallback = ''): PreviewField => {
    const ch = findChange(field, localized)
    if (!ch) {
      return { field, value: liveValue ?? fallback, liveValue }
    }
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

  // Build media list merging live snapshot media + staged media changes
  const media: PreviewMediaItem[] = []
  let featureGraphic: PreviewMediaItem | undefined
  let stagedIconUrl: string | undefined

  if (appleSnap) {
    for (const m of appleSnap.media) {
      if (m.locale !== locale) continue
      const url = m.kind === 'preview' ? (m.previewImageUrl ?? m.sourceUrl) : m.sourceUrl
      if (!url) continue
      media.push({
        id: m.id,
        url,
        slotType: m.displayType,
        locale: m.locale,
        kind: m.kind,
        fileName: m.fileName,
        width: m.width,
        height: m.height,
      })
    }
  } else if (playSnap) {
    for (const m of playSnap.media) {
      if (m.locale !== locale) continue
      const item: PreviewMediaItem = {
        id: m.id,
        url: m.url,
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
      else if (m.imageType === 'icon') stagedIconUrl = m.url
      else media.push(item)
    }
  }

  // Apply staged media operations
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!
    if (c.op === 'set') continue
    if (c.locale && c.locale !== locale) continue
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
    if (c.op === 'delete' && c.externalMediaId) {
      const hit = media.find((m) => m.id === c.externalMediaId)
      if (hit) {
        hit.deleted = true
        hit.pending = pendingDetail
      }
      continue
    }
    const url = c.mediaStorageId ? overview.mediaUrls[c.mediaStorageId] : undefined
    if (!url) continue
    const slotType =
      c.slotType ?? (store === 'apple' ? 'APP_IPHONE_67' : 'phoneScreenshots')
    const stagedItem: PreviewMediaItem = {
      id: `staged-${i}-${c.mediaStorageId ?? slotType}`,
      url,
      slotType,
      locale: c.locale ?? locale,
      kind:
        slotType === 'icon'
          ? 'icon'
          : slotType === 'featureGraphic'
            ? 'featureGraphic'
            : slotType === 'tvBanner'
              ? 'banner'
              : c.field === 'media.preview'
                ? 'preview'
                : 'screenshot',
      fileName: c.mediaFileName ?? `${slotType}.png`,
      pending: pendingDetail,
    }
    if (slotType === 'featureGraphic') featureGraphic = stagedItem
    else if (slotType === 'icon') stagedIconUrl = url
    else if (c.op === 'replace' && c.externalMediaId) {
      const idx = media.findIndex((m) => m.id === c.externalMediaId)
      if (idx >= 0) media[idx] = stagedItem
      else media.push(stagedItem)
    } else {
      media.push(stagedItem)
    }
  }

  if (store === 'apple') {
    const appInfo = appleSnap?.appInfos[0]
    const infoLoc = appInfo?.localizations.find((l) => l.locale === locale)
    const verLoc = appleActiveVer?.localizations.find((l) => l.locale === locale)
    const rd = appleActiveVer?.reviewDetail

    const fields = {
      name: makeField('appInfoLocalization.name', infoLoc?.name ?? appleSnap?.app.name, true, overview.app.name),
      subtitleOrShort: makeField('appInfoLocalization.subtitle', infoLoc?.subtitle, true, ''),
      promotionalText: makeField('versionLocalization.promotionalText', verLoc?.promotionalText, true, ''),
      description: makeField('versionLocalization.description', verLoc?.description, true, ''),
      keywords: makeField('versionLocalization.keywords', verLoc?.keywords, true, ''),
      whatsNew: makeField('versionLocalization.whatsNew', verLoc?.whatsNew, true, ''),
      copyright: makeField('version.copyright', appleActiveVer?.copyright, false, ''),
      primaryCategory: makeField('appInfo.primaryCategory', appInfo?.primaryCategoryId, false, ''),
      secondaryCategory: makeField('appInfo.secondaryCategory', appInfo?.secondaryCategoryId, false, ''),
      releaseType: makeField('version.releaseType', appleActiveVer?.releaseType, false, ''),
      phasedRelease: makeField('phasedRelease.state', appleActiveVer?.phasedRelease?.phasedReleaseState, false, ''),
      contentRights: makeField('app.contentRightsDeclaration', appleSnap?.app.contentRightsDeclaration, false, ''),
      supportUrl: makeField('versionLocalization.supportUrl', verLoc?.supportUrl, true, overview.app.siteUrl ?? ''),
      marketingUrl: makeField('versionLocalization.marketingUrl', verLoc?.marketingUrl, true, overview.app.siteUrl ?? ''),
      privacyPolicyUrl: makeField(
        'appInfoLocalization.privacyPolicyUrl',
        infoLoc?.privacyPolicyUrl,
        true,
        overview.app.siteUrl ? `${overview.app.siteUrl.replace(/\/+$/, '')}/privacy` : '',
      ),
      privacyChoicesUrl: makeField('appInfoLocalization.privacyChoicesUrl', infoLoc?.privacyChoicesUrl, true, ''),
      accessibilityUrl: makeField('app.accessibilityUrl', appleSnap?.app.accessibilityUrl, false, ''),
      reviewNotes: makeField('reviewDetail.notes', rd?.notes, false, ''),
    }

    const pendingFieldCount =
      Object.values(fields).filter((f) => Boolean(f.pending)).length +
      media.filter((m) => Boolean(m.pending)).length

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
      ...fields,
      reviewContact: reviewContact || undefined,
      demoAccountRequired: rd?.demoAccountRequired,
      ageRating: appInfo?.appStoreAgeRating,
      liveVersion: appleLiveVer?.versionString,
      editableVersion: appleEditVer?.versionString,
      editableVersionState: appleActiveVer?.state,
      platforms: appleSnap?.versions.length
        ? Array.from(new Set(appleSnap.versions.map((v) => v.platform)))
        : overview.app.platforms.includes('macos')
          ? ['IOS', 'MAC_OS']
          : ['IOS'],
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
  const prodTrack =
    playSnap?.tracks.find((t) => t.track === 'production') ?? playSnap?.tracks[0]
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
    defaultLanguage: makeField('details.defaultLanguage', playSnap?.details.defaultLanguage, false, 'en-US'),
  }

  const pendingFieldCount =
    Object.values(fields).filter((f) => Boolean(f.pending)).length +
    media.filter((m) => Boolean(m.pending)).length +
    (featureGraphic?.pending ? 1 : 0)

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
    ...fields,
    platforms: ['ANDROID'],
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
