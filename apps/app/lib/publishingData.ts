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
  emailId?: string
  store?: StoreKind
  from: string
  subject: string
  snippet: string
  bodyText?: string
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

export type StoreMediaAssetItem = {
  id: string
  fileName?: string
  state?: string
  width?: number
  height?: number
  url?: string
  sha256?: string
  posterFrameTimeCode?: string
  errors?: string[]
}

export type AppleScreenshotSet = {
  id: string
  displayType: string
  count: number
  items?: StoreMediaAssetItem[]
}

export type ApplePreviewSet = {
  id: string
  previewType: string
  count: number
  items?: StoreMediaAssetItem[]
}

export type AppleReviewDetail = {
  notes?: string
  demoAccountRequired?: boolean
  demoAccountName?: string
  hasDemoAccountPassword?: boolean
  contactFirstName?: string
  contactLastName?: string
  contactEmail?: string
  contactPhone?: string
}

export type AppleListingSnapshot = {
  locale: string
  locales?: string[]
  appleAppId: string
  primaryCategory?: string
  secondaryCategory?: string
  versions: Array<{
    id: string
    versionName: string
    buildNumber?: string
    rawState: string
    status: ReleaseStatus
    consoleUrl: string
  }>
  appInfo: {
    id?: string
    locale?: string
    name?: string
    subtitle?: string
    privacyPolicyUrl?: string
  } | null
  versionLocalization: {
    id?: string
    locale?: string
    description?: string
    keywords?: string
    promotionalText?: string
    whatsNew?: string
    supportUrl?: string
    marketingUrl?: string
  } | null
  reviewDetail?: AppleReviewDetail | null
  screenshotSets: AppleScreenshotSet[]
  previewSets: ApplePreviewSet[]
}

export type PlayTrackRelease = {
  name: string
  status: string
  versionCodes: string[]
  userFraction?: number
  releaseNotes?: Array<{ language: string; text: string }>
}

export type PlayTrackItem = {
  track: string
  releases: PlayTrackRelease[]
}

export type PlayListingSnapshot = {
  locale: string
  locales?: string[]
  packageName: string
  listing: {
    language?: string
    title?: string
    shortDescription?: string
    fullDescription?: string
    video?: string
  } | null
  details: {
    defaultLanguage?: string
    contactEmail?: string
    contactPhone?: string
    contactWebsite?: string
  } | null
  tracks?: PlayTrackItem[]
  images: Record<string, number>
  imageSets?: Record<string, StoreMediaAssetItem[]>
  consoleUrl: string
}

export type StoreListingSnapshot = AppleListingSnapshot | PlayListingSnapshot

export type ListingUpdateInput = {
  store: StoreKind
  locale?: string
  versionName?: string
  title?: string
  subtitle?: string
  promotionalText?: string
  shortDescription?: string
  description?: string
  keywords?: string
  whatsNew?: string
  supportUrl?: string
  marketingUrl?: string
  privacyPolicyUrl?: string
  videoUrl?: string
  defaultLanguage?: string
  track?: string
  versionCode?: string
  primaryCategory?: string
  secondaryCategory?: string
  copyright?: string
  reviewNotes?: string
  demoAccountName?: string
  demoAccountPassword?: string
  demoAccountRequired?: boolean
  contactFirstName?: string
  contactLastName?: string
  contactEmail?: string
  contactPhone?: string
  contactWebsite?: string
}

export const APPLE_DISPLAY_OPTIONS = [
  { value: 'APP_IPHONE_69', label: 'iPhone 6.9"' },
  { value: 'APP_IPHONE_67', label: 'iPhone 6.7"' },
  { value: 'APP_IPHONE_DUO', label: 'iPhone Duo' },
  { value: 'APP_IPHONE_61', label: 'iPhone 6.1"' },
  { value: 'APP_IPHONE_65', label: 'iPhone 6.5"' },
  { value: 'APP_IPAD_PRO_3GEN_129', label: 'iPad Pro 13"' },
  { value: 'APP_DESKTOP', label: 'Mac Desktop' },
] as const

export const APPLE_PREVIEW_OPTIONS = [
  { value: 'IPHONE_67', label: 'iPhone 6.7" / 6.9"' },
  { value: 'IPHONE_DUO', label: 'iPhone Duo' },
  { value: 'IPHONE_61', label: 'iPhone 6.1"' },
  { value: 'IPHONE_65', label: 'iPhone 6.5"' },
  { value: 'IPAD_PRO_3GEN_129', label: 'iPad Pro 13"' },
] as const

export const PLAY_IMAGE_OPTIONS = [
  { value: 'phoneScreenshots', label: 'Phone' },
  { value: 'sevenInchScreenshots', label: 'Tablet 7" / Foldable' },
  { value: 'tenInchScreenshots', label: 'Tablet 10" / Duo' },
  { value: 'featureGraphic', label: 'Feature graphic (1024×500)' },
  { value: 'icon', label: 'App icon' },
  { value: 'tvBanner', label: 'TV banner' },
  { value: 'wearScreenshots', label: 'Wear OS' },
] as const

export function displayTypeLabel(store: StoreKind, key: string): string {
  const list =
    store === 'apple'
      ? [...APPLE_DISPLAY_OPTIONS, ...APPLE_PREVIEW_OPTIONS]
      : [...PLAY_IMAGE_OPTIONS]
  return list.find((item) => item.value === key)?.label ?? key
}

export function getDemoListingSnapshot(store: StoreKind, locale = 'en-US'): StoreListingSnapshot {
  if (store === 'apple') {
    return {
      locale,
      locales: ['en-US', 'en-GB'],
      appleAppId: '6805446871',
      primaryCategory: 'DEVELOPER_TOOLS',
      secondaryCategory: 'PRODUCTIVITY',
      versions: [
        {
          id: 'demo_ver_121',
          versionName: '1.2.1',
          buildNumber: '30042',
          rawState: 'PREPARE_FOR_SUBMISSION',
          status: 'preparing',
          consoleUrl: 'https://appstoreconnect.apple.com/apps',
        },
      ],
      appInfo: {
        id: 'demo_info_loc',
        locale,
        name: 'Disposabl: Build Apps',
        subtitle: 'Apps, Games & AI Agents',
        privacyPolicyUrl: 'https://www.disposabl.dev/legal/privacy',
      },
      versionLocalization: {
        id: 'demo_ver_loc',
        locale,
        promotionalText:
          'Split-screen studio now ready for iPhone Duo. Build RunClub, Neon Drift, and Scout right from your pocket.',
        keywords:
          'app builder,ai coder,game maker,agent builder,iphone duo,foldable,swift,react native',
        description:
          'Build real mobile apps, arcade games, and AI agents directly from your phone or Mac.',
        whatsNew:
          'Added iPhone Duo split-screen studio, refreshed showcase templates (RunClub, Neon Drift, Scout), and direct store management.',
        supportUrl: 'https://www.disposabl.dev/legal/support',
        marketingUrl: 'https://www.disposabl.dev',
      },
      reviewDetail: {
        notes: 'Sign in with demo account or explore Guest Demo mode.',
        demoAccountRequired: false,
        contactFirstName: 'Disposabl',
        contactLastName: 'Team',
        contactEmail: 'support@disposabl.dev',
      },
      screenshotSets: [
        {
          id: 'demo_set_69',
          displayType: 'APP_IPHONE_69',
          count: 3,
          items: [
            {
              id: 'demo_s1',
              fileName: '01-apps-games-agents.png',
              state: 'COMPLETE',
              width: 1320,
              height: 2868,
            },
            {
              id: 'demo_s2',
              fileName: '02-iphone-duo.png',
              state: 'COMPLETE',
              width: 1320,
              height: 2868,
            },
            {
              id: 'demo_s3',
              fileName: '03-voice-agent-dark.png',
              state: 'COMPLETE',
              width: 1320,
              height: 2868,
            },
          ],
        },
        {
          id: 'demo_set_duo',
          displayType: 'APP_IPHONE_DUO',
          count: 2,
          items: [
            {
              id: 'demo_d1',
              fileName: 'iphone-duo-inner-2853x2007.png',
              state: 'COMPLETE',
              width: 2853,
              height: 2007,
            },
            {
              id: 'demo_d2',
              fileName: 'iphone-duo-outer-1398x2034.png',
              state: 'COMPLETE',
              width: 1398,
              height: 2034,
            },
          ],
        },
      ],
      previewSets: [
        {
          id: 'demo_prev_set',
          previewType: 'IPHONE_69',
          count: 1,
          items: [
            {
              id: 'demo_p1',
              fileName: 'ios-app-preview-886x1920.mp4',
              state: 'COMPLETE',
              width: 886,
              height: 1920,
              posterFrameTimeCode: '00:00:02:00',
            },
          ],
        },
      ],
    }
  }
  return {
    locale,
    locales: ['en-US', 'en-GB'],
    packageName: 'com.yastai.disposabl',
    listing: {
      language: locale,
      title: 'Disposabl: Build Apps',
      shortDescription: 'Build real apps, games & AI agents from your phone and publish fast.',
      fullDescription:
        'Describe what you want and ship real apps like RunClub, games like Neon Drift, and AI agents like Scout from your phone.',
      video: '',
    },
    details: {
      defaultLanguage: 'en-US',
      contactEmail: 'support@disposabl.dev',
      contactWebsite: 'https://www.disposabl.dev',
    },
    tracks: [
      {
        track: 'production',
        releases: [
          {
            name: '1.2.0 (29001)',
            status: 'completed',
            versionCodes: ['29001'],
            releaseNotes: [
              { language: 'en-US', text: 'Refreshed app studio and faster previews.' },
            ],
          },
        ],
      },
      {
        track: 'internal',
        releases: [
          {
            name: '1.2.1 (30042)',
            status: 'completed',
            versionCodes: ['30042'],
            releaseNotes: [
              { language: 'en-US', text: 'Direct Play listing and media management.' },
            ],
          },
        ],
      },
    ],
    images: {
      phoneScreenshots: 2,
      sevenInchScreenshots: 0,
      tenInchScreenshots: 1,
      featureGraphic: 1,
      icon: 1,
      tvBanner: 0,
      wearScreenshots: 0,
    },
    imageSets: {
      phoneScreenshots: [
        { id: 'demo_g1', fileName: '01-apps-games-agents.png', state: 'UPLOADED' },
        { id: 'demo_g2', fileName: '02-apps-with-soul.png', state: 'UPLOADED' },
      ],
      tenInchScreenshots: [
        { id: 'demo_gt1', fileName: 'iphone-duo-inner-2853x2007.png', state: 'UPLOADED' },
      ],
      featureGraphic: [
        { id: 'demo_fg1', fileName: 'feature-graphic-1024x500.png', state: 'UPLOADED' },
      ],
      icon: [{ id: 'demo_ic1', fileName: 'app-icon.png', state: 'UPLOADED' }],
      sevenInchScreenshots: [],
      tvBanner: [],
      wearScreenshots: [],
    },
    consoleUrl: 'https://play.google.com/console/developers',
  }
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
  githubOwner: string | undefined,
  store: StoreKind,
): string {
  if (slug === 'disposabl') {
    return store === 'apple' ? 'dev.disposabl.mobile' : 'com.yastai.disposabl'
  }
  const cleanOwner = (githubOwner ?? '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'app'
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

export type PipelineStepId =
  'preparing' | 'submitted' | 'reviewing' | 'approved' | 'rolling_out' | 'live'

export type PipelineStepVisual = 'done' | 'current' | 'error' | 'warning' | 'upcoming'

export type PipelineStepState = {
  id: PipelineStepId
  label: string
  visual: PipelineStepVisual
}

export const RELEASE_PIPELINE_STEPS: ReadonlyArray<{ id: PipelineStepId; label: string }> = [
  { id: 'preparing', label: 'Draft' },
  { id: 'submitted', label: 'Submitted' },
  { id: 'reviewing', label: 'Review' },
  { id: 'approved', label: 'Approved' },
  { id: 'rolling_out', label: 'Rollout' },
  { id: 'live', label: 'Live' },
]

export function getReleasePipelineState(status?: ReleaseStatus): {
  steps: PipelineStepState[]
  activeIndex: number
  isError: boolean
  isWarning: boolean
} {
  if (!status) {
    return {
      steps: RELEASE_PIPELINE_STEPS.map((s) => ({ ...s, visual: 'upcoming' as const })),
      activeIndex: -1,
      isError: false,
      isWarning: false,
    }
  }
  const indexMap: Record<ReleaseStatus, number> = {
    preparing: 0,
    failed: 1,
    canceled: 1,
    submitted: 1,
    reviewing: 2,
    additional_review: 2,
    rejected: 2,
    approved: 3,
    rolling_out: 4,
    live: 5,
  }
  const activeIndex = indexMap[status]
  const isError = status === 'rejected' || status === 'failed'
  const isWarning = status === 'additional_review'
  const steps: PipelineStepState[] = RELEASE_PIPELINE_STEPS.map((step, i) => {
    if (status === 'live') return { ...step, visual: 'done' }
    if (i < activeIndex) return { ...step, visual: 'done' }
    if (i === activeIndex) {
      if (isError) return { ...step, visual: 'error' }
      if (isWarning) return { ...step, visual: 'warning' }
      if (status === 'canceled') return { ...step, visual: 'upcoming' }
      return { ...step, visual: 'current' }
    }
    return { ...step, visual: 'upcoming' }
  })
  return { steps, activeIndex, isError, isWarning }
}

function truncateAtWord(text: string, maxLen: number): string {
  const clean = text.trim()
  if (clean.length <= maxLen) return clean
  const cut = clean
    .slice(0, maxLen)
    .replace(/\s+\S*$/, '')
    .trim()
  return `${cut || clean.slice(0, maxLen).trim()}…`
}

function cleanApiNoise(raw: string): string {
  let text = raw.trim()
  // Extract embedded JSON error message if present
  const jsonMsg = /"message"\s*:\s*"([^"]{8,400})"/.exec(text)
  if (jsonMsg?.[1]) {
    text = jsonMsg[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim()
  }
  // Strip raw HTTP verb + endpoint prefixes like "POST /edits/123:commit failed (400):"
  text = text
    .replace(
      /^(?:Google Play(?: API)?|App Store(?: Connect)?(?: API)?)\s*(?:error|request failed)?\s*(?:\(\d{3}\))?\s*:?\s*/i,
      '',
    )
    .replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+\s*(?:failed\s*)?(?:\(\d{3}\))?\s*:?\s*/i, '')
    .replace(/^HTTP\s+\d{3}\s*:?\s*/i, '')
    .trim()

  if (/changesNotSentForReview/i.test(text)) {
    return 'Changes were saved in Play Console. Open Publishing overview to send them for review.'
  }
  if (/FAILED_PRECONDITION/i.test(text) && /review/i.test(text)) {
    return 'A release is already in review. Replace the in-review release or wait for review to complete.'
  }
  return text
}

/**
 * Strips repetitive Google Play / Apple email framing and raw HTTP paths so
 * pipeline banners highlight the actual actionable issue cleanly without mid-word truncation.
 */
export function summarizeStoreFeedback(raw?: string): string {
  const clean = stripEmailNoise(raw)
  if (!clean) return ''
  const issueMatches = [
    ...clean.matchAll(
      /Issue found:\s*([^\n]+(?:\n(?!\n|Submit an Appeal|Learn More|About the User Data)[^\n]+){0,3})/gi,
    ),
  ]
  const urlIssues = [...clean.matchAll(/URL provided\s+https?:\/\/\S+[^"\n]*/gi)]
  if (urlIssues.length > 0) {
    return truncateAtWord(urlIssues.map((m) => m[0].trim()).join(' '), 220)
  }
  if (issueMatches.length > 0) {
    return truncateAtWord(issueMatches.map((m) => m[0].trim()).join(' '), 220)
  }
  const firstMeaningful = clean
    .split(/\n+/)
    .map((line) => cleanApiNoise(line))
    .find(
      (line) =>
        line.length > 12 &&
        !/^(google play|developer update|hi developers|publishing status|app status:)/i.test(line),
    )
  return truncateAtWord(firstMeaningful || cleanApiNoise(clean), 200)
}

export function stripEmailNoise(raw?: string): string {
  if (!raw) return ''
  return raw
    .replace(/\[image:[^\]]*\]/gi, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
