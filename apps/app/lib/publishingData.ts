export type StoreKind = 'apple' | 'play'

export type ReleaseStatus =
  | 'preparing'
  | 'submitted'
  | 'reviewing'
  | 'additional_review'
  | 'approved'
  | 'rolling_out'
  | 'live'
  | 'rejected'
  | 'canceled'
  | 'failed'

export type RolloutMode = 'full' | 'phased' | 'staged_10'

export type EventSource =
  'apple_webhook' | 'apple_api' | 'play_api' | 'play_reporting' | 'resend_email' | 'user_action'

export type StoreSummaryItem = {
  configured: boolean
  identifier?: string
  status?: ReleaseStatus
  versionName?: string
  buildNumber?: string
  liveVersionName?: string
  liveBuildNumber?: string
  rolloutPercent?: number
  lastComment?: string
  updatedAt?: number
}

export type AppPublishingSummary = {
  apple: StoreSummaryItem
  play: StoreSummaryItem
  hasReviewInProgress: boolean
  hasActionNeeded: boolean
  inboundDomain?: string
  connections: {
    apple: boolean
    play: boolean
  }
}

export type StoreConfigItem = {
  store: StoreKind
  identifier: string
  externalAppId?: string
  storeAppName?: string
  autoPublish: boolean
  rolloutMode: RolloutMode
  webhookActive: boolean
  webhookWarning?: string
  playTrackSource?: string
  playReportingAvailable?: boolean
  playManagedPublishingDetected?: boolean
  notificationEmail?: string
  lastEmailReceivedAt?: number
  lastLiveVersionName?: string
  lastLiveBuildNumber?: string
  lastSyncedAt?: number
  consoleUrl: string
  updatedAt: number
}

export type StoreReleaseItem = {
  id: string
  appId: string
  store: StoreKind
  identifier: string
  versionName: string
  buildNumber: string
  status: ReleaseStatus
  rawStoreStatus?: string
  storeVersionId?: string
  reviewSubmissionId?: string
  phasedReleaseId?: string
  autoPublish: boolean
  rolloutMode: RolloutMode
  rolloutPercent?: number
  rolloutPaused?: boolean
  whatsNew?: string
  reviewNotes?: string
  lastComment?: string
  lastCommentSource?: EventSource
  consoleUrl?: string
  errorMessage?: string
  submittedAt?: number
  reviewStartedAt?: number
  approvedAt?: number
  liveAt?: number
  updatedAt: number
}

export type StoreReleaseEventItem = {
  id: string
  releaseId: string
  store: StoreKind
  ts: number
  fromStatus?: ReleaseStatus
  toStatus: ReleaseStatus
  rawStoreStatus?: string
  source: EventSource
  title: string
  comment?: string
}

export type StoreInboxEmailItem = {
  id: string
  store?: StoreKind
  from: string
  subject: string
  snippet: string
  matchedStatus?: ReleaseStatus
  receivedAt: number
}

export type StoreBuildItem = {
  id: string
  versionName: string
  buildNumber: string
  track: string
  state: string
  uploadedDate?: string
  ready: boolean
}

export type AppPublishingDetails = {
  configs: {
    apple: StoreConfigItem | null
    play: StoreConfigItem | null
  }
  releases: StoreReleaseItem[]
  events: StoreReleaseEventItem[]
  inboxEmails: StoreInboxEmailItem[]
  inboundReady: boolean
  inboundDomain?: string
  connections: {
    apple: { issuerId: string } | null
    play: { clientEmail: string } | null
  }
}

export function statusMeta(status?: ReleaseStatus): {
  label: string
  tone: 'neutral' | 'amber' | 'emerald' | 'blue' | 'error'
} {
  switch (status) {
    case 'preparing':
      return { label: 'Preparing', tone: 'neutral' }
    case 'submitted':
      return { label: 'Submitted', tone: 'amber' }
    case 'reviewing':
      return { label: 'Review in progress', tone: 'amber' }
    case 'additional_review':
      return { label: 'Needs info', tone: 'amber' }
    case 'approved':
      return { label: 'Approved · Go live', tone: 'emerald' }
    case 'rolling_out':
      return { label: 'Rolling out', tone: 'blue' }
    case 'live':
      return { label: 'Live', tone: 'emerald' }
    case 'rejected':
      return { label: 'Rejected', tone: 'error' }
    case 'canceled':
      return { label: 'Canceled', tone: 'neutral' }
    case 'failed':
      return { label: 'Failed', tone: 'error' }
    default:
      return { label: 'Not submitted', tone: 'neutral' }
  }
}

export function sourceLabel(source: EventSource): string {
  switch (source) {
    case 'apple_webhook':
      return 'Apple webhook'
    case 'apple_api':
      return 'App Store API'
    case 'play_api':
      return 'Play API'
    case 'play_reporting':
      return 'Play live check'
    case 'resend_email':
      return 'Play email'
    case 'user_action':
      return 'Portal'
  }
}

export function defaultIdentifierForApp(
  slug: string,
  githubOwner: string,
  store: StoreKind,
): string {
  if (slug === 'disposabl') {
    return store === 'apple' ? 'dev.disposabl.mobile' : 'com.yastai.disposabl'
  }
  const cleanOwner = githubOwner.toLowerCase().replace(/[^a-z0-9]/g, '') || 'app'
  const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9]/g, '') || 'mobile'
  return `com.${cleanOwner}.${cleanSlug}`
}

const DEMO_NOW = 1_765_800_000_000

export function getDemoPublishingSummary(appId: string): AppPublishingSummary {
  if (appId === 'sample_snowglobe') {
    return {
      apple: {
        configured: true,
        identifier: 'dev.disposabl.snowglobe',
        status: 'reviewing',
        versionName: '1.2.1',
        buildNumber: '30042',
        liveVersionName: '1.2.0',
        liveBuildNumber: '30031',
        updatedAt: DEMO_NOW - 1_200_000,
      },
      play: {
        configured: true,
        identifier: 'dev.disposabl.snowglobe',
        status: 'live',
        versionName: '1.2.1',
        buildNumber: '30042',
        liveVersionName: '1.2.1',
        liveBuildNumber: '30042',
        rolloutPercent: 100,
        updatedAt: DEMO_NOW - 2_400_000,
      },
      hasReviewInProgress: true,
      hasActionNeeded: false,
      inboundDomain: 'releases.disposabl.dev',
      connections: { apple: true, play: true },
    }
  }
  return {
    apple: { configured: false },
    play: { configured: false },
    hasReviewInProgress: false,
    hasActionNeeded: false,
    inboundDomain: 'releases.disposabl.dev',
    connections: { apple: false, play: false },
  }
}

export function getDemoPublishingDetails(appId: string): AppPublishingDetails {
  if (appId === 'sample_snowglobe') {
    return {
      configs: {
        apple: {
          store: 'apple',
          identifier: 'dev.disposabl.snowglobe',
          externalAppId: '6805446871',
          storeAppName: 'SnowGlobe 3D',
          autoPublish: true,
          rolloutMode: 'full',
          webhookActive: true,
          lastLiveVersionName: '1.2.0',
          lastLiveBuildNumber: '30031',
          lastSyncedAt: DEMO_NOW - 600_000,
          consoleUrl: 'https://appstoreconnect.apple.com/apps',
          updatedAt: DEMO_NOW - 1_200_000,
        },
        play: {
          store: 'play',
          identifier: 'dev.disposabl.snowglobe',
          autoPublish: true,
          rolloutMode: 'full',
          webhookActive: false,
          playTrackSource: 'internal',
          playReportingAvailable: true,
          notificationEmail: 'publish+demo91a4b2@releases.disposabl.dev',
          lastEmailReceivedAt: DEMO_NOW - 2_400_000,
          lastLiveVersionName: '1.2.1',
          lastLiveBuildNumber: '30042',
          lastSyncedAt: DEMO_NOW - 900_000,
          consoleUrl: 'https://play.google.com/console/developers',
          updatedAt: DEMO_NOW - 2_400_000,
        },
      },
      releases: [
        {
          id: 'demo_rel_apple_1',
          appId,
          store: 'apple',
          identifier: 'dev.disposabl.snowglobe',
          versionName: '1.2.1',
          buildNumber: '30042',
          status: 'reviewing',
          rawStoreStatus: 'IN_REVIEW',
          autoPublish: true,
          rolloutMode: 'full',
          whatsNew: 'Pure black OLED dark mode and Astra 6.3 glass snow globe shaders.',
          consoleUrl: 'https://appstoreconnect.apple.com/apps',
          submittedAt: DEMO_NOW - 5_400_000,
          reviewStartedAt: DEMO_NOW - 1_200_000,
          updatedAt: DEMO_NOW - 1_200_000,
        },
        {
          id: 'demo_rel_play_1',
          appId,
          store: 'play',
          identifier: 'dev.disposabl.snowglobe',
          versionName: '1.2.1',
          buildNumber: '30042',
          status: 'live',
          rawStoreStatus: 'PRODUCTION_SERVING',
          autoPublish: true,
          rolloutMode: 'full',
          rolloutPercent: 100,
          whatsNew: 'Pure black OLED dark mode and Astra 6.3 glass snow globe shaders.',
          consoleUrl: 'https://play.google.com/console/developers',
          submittedAt: DEMO_NOW - 7_200_000,
          liveAt: DEMO_NOW - 2_400_000,
          updatedAt: DEMO_NOW - 2_400_000,
        },
      ],
      events: [
        {
          id: 'demo_ev_1',
          releaseId: 'demo_rel_apple_1',
          store: 'apple',
          ts: DEMO_NOW - 1_200_000,
          fromStatus: 'submitted',
          toStatus: 'reviewing',
          rawStoreStatus: 'IN_REVIEW',
          source: 'apple_webhook',
          title: 'App Store review in progress',
        },
        {
          id: 'demo_ev_2',
          releaseId: 'demo_rel_apple_1',
          store: 'apple',
          ts: DEMO_NOW - 5_400_000,
          toStatus: 'submitted',
          rawStoreStatus: 'WAITING_FOR_REVIEW',
          source: 'apple_api',
          title: 'Submitted to App Store (auto-publish after approval)',
        },
        {
          id: 'demo_ev_3',
          releaseId: 'demo_rel_play_1',
          store: 'play',
          ts: DEMO_NOW - 2_400_000,
          fromStatus: 'submitted',
          toStatus: 'live',
          rawStoreStatus: 'PRODUCTION_SERVING',
          source: 'resend_email',
          title: 'Google Play confirmed update is live',
        },
      ],
      inboxEmails: [],
      inboundReady: true,
      inboundDomain: 'releases.disposabl.dev',
      connections: {
        apple: { issuerId: '8ee12938-30bf-4a55-80b9-f920059a90a9' },
        play: { clientEmail: 'play-release@snowglobe-3d.iam.gserviceaccount.com' },
      },
    }
  }
  return {
    configs: { apple: null, play: null },
    releases: [],
    events: [],
    inboxEmails: [],
    inboundReady: true,
    inboundDomain: 'releases.disposabl.dev',
    connections: { apple: null, play: null },
  }
}

export const DEMO_BUILDS: Record<StoreKind, StoreBuildItem[]> = {
  apple: [
    {
      id: 'demo_tf_42',
      versionName: '1.2.1',
      buildNumber: '30042',
      track: 'testflight',
      state: 'VALID',
      ready: true,
    },
    {
      id: 'demo_tf_31',
      versionName: '1.2.0',
      buildNumber: '30031',
      track: 'testflight',
      state: 'VALID',
      ready: true,
    },
  ],
  play: [
    {
      id: 'internal:30042',
      versionName: '1.2.1',
      buildNumber: '30042',
      track: 'internal',
      state: 'completed',
      ready: true,
    },
    {
      id: 'internal:30031',
      versionName: '1.2.0',
      buildNumber: '30031',
      track: 'internal',
      state: 'completed',
      ready: true,
    },
  ],
}
