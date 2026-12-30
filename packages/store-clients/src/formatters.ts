export interface SelectOption {
  value: string
  label: string
}

export type VersionTone = 'live' | 'draft' | 'review' | 'approved' | 'rejected'

const APPLE_STATE_LABELS: Record<string, { label: string; tone: VersionTone }> = {
  READY_FOR_DISTRIBUTION: { label: 'Live', tone: 'live' },
  READY_FOR_SALE: { label: 'Live', tone: 'live' },
  PREORDER_READY_FOR_SALE: { label: 'Pre-order live', tone: 'live' },
  PREPARE_FOR_SUBMISSION: { label: 'Draft', tone: 'draft' },
  WAITING_FOR_EXPORT_COMPLIANCE: { label: 'Export compliance', tone: 'draft' },
  READY_FOR_REVIEW: { label: 'Ready for review', tone: 'review' },
  WAITING_FOR_REVIEW: { label: 'Waiting for review', tone: 'review' },
  IN_REVIEW: { label: 'In review', tone: 'review' },
  ACCEPTED: { label: 'Approved', tone: 'approved' },
  PENDING_DEVELOPER_RELEASE: { label: 'Pending manual release', tone: 'approved' },
  PENDING_APPLE_RELEASE: { label: 'Releasing', tone: 'approved' },
  PENDING_RELEASE: { label: 'Pending release', tone: 'approved' },
  PROCESSING_FOR_DISTRIBUTION: { label: 'Processing', tone: 'approved' },
  PROCESSING_FOR_APP_STORE: { label: 'Processing', tone: 'approved' },
  REJECTED: { label: 'Rejected', tone: 'rejected' },
  METADATA_REJECTED: { label: 'Metadata rejected', tone: 'rejected' },
  INVALID_BINARY: { label: 'Invalid binary', tone: 'rejected' },
  DEVELOPER_REJECTED: { label: 'Developer rejected', tone: 'rejected' },
  REPLACED_WITH_NEW_VERSION: { label: 'Replaced', tone: 'draft' },
}

export function formatAppleVersionState(state?: string): { label: string; tone: VersionTone } {
  if (!state) return { label: 'No version', tone: 'draft' }
  return (
    APPLE_STATE_LABELS[state] ?? {
      label: formatEnumLabel(state),
      tone: 'draft',
    }
  )
}

const APPLE_AGE_LABELS: Record<string, string> = {
  FOUR_PLUS: '4+',
  NINE_PLUS: '9+',
  TWELVE_PLUS: '12+',
  SEVENTEEN_PLUS: '17+',
  UNRATED: 'Unrated',
}

export function formatAppleAgeRating(rating?: string): string {
  if (!rating) return '—'
  return APPLE_AGE_LABELS[rating] ?? formatEnumLabel(rating)
}

const PLATFORM_LABELS: Record<string, string> = {
  IOS: 'iOS',
  MAC_OS: 'macOS',
  TV_OS: 'tvOS',
  VISION_OS: 'visionOS',
  ANDROID: 'Android',
}

export function formatPlatformLabel(platform?: string): string {
  if (!platform) return ''
  return PLATFORM_LABELS[platform] ?? formatEnumLabel(platform)
}

const BUILD_STATE_LABELS: Record<string, { label: string; tone: VersionTone }> = {
  VALID: { label: 'Ready', tone: 'live' },
  PROCESSING: { label: 'Processing', tone: 'review' },
  FAILED: { label: 'Failed', tone: 'rejected' },
  INVALID: { label: 'Invalid', tone: 'rejected' },
}

export function formatBuildState(state?: string): { label: string; tone: VersionTone } {
  if (!state) return { label: 'Ready', tone: 'live' }
  return BUILD_STATE_LABELS[state] ?? { label: formatEnumLabel(state), tone: 'draft' }
}

const PLAY_TRACK_LABELS: Record<string, string> = {
  production: 'Production',
  beta: 'Open testing',
  alpha: 'Closed testing',
  internal: 'Internal testing',
}

export function formatPlayTrack(track?: string): string {
  if (!track) return 'Production'
  return PLAY_TRACK_LABELS[track] ?? formatEnumLabel(track)
}

const PLAY_RELEASE_STATUS_LABELS: Record<string, { label: string; tone: VersionTone }> = {
  completed: { label: 'Live', tone: 'live' },
  inProgress: { label: 'Rolling out', tone: 'approved' },
  draft: { label: 'Draft', tone: 'draft' },
  halted: { label: 'Halted', tone: 'rejected' },
}

export function formatPlayReleaseStatus(status?: string): { label: string; tone: VersionTone } {
  if (!status) return { label: 'Unknown', tone: 'draft' }
  return PLAY_RELEASE_STATUS_LABELS[status] ?? { label: formatEnumLabel(status), tone: 'draft' }
}

const FRIENDLY_ENUM_OVERRIDES: Record<string, string> = {
  AFTER_APPROVAL: 'Automatic after approval',
  MANUAL: 'Manual release',
  SCHEDULED: 'Scheduled date',
  INACTIVE: 'Off',
  ACTIVE: 'Active (7-day rollout)',
  PAUSED: 'Paused',
  COMPLETE: 'Completed (100%)',
  APPLE_HOSTED: 'Apple Hosted',
  DEVELOPER_HOSTED: 'Developer Hosted',
  DOES_NOT_USE_THIRD_PARTY_CONTENT: 'No third-party content',
  USES_THIRD_PARTY_CONTENT: 'Uses third-party content',
  inProgress: 'Rolling out',
  completed: 'Live (100%)',
  halted: 'Halted',
  draft: 'Draft',
  production: 'Production',
  beta: 'Open testing (Beta)',
  alpha: 'Closed testing (Alpha)',
  internal: 'Internal testing',
}

export function formatEnumLabel(raw?: string): string {
  if (!raw) return ''
  if (FRIENDLY_ENUM_OVERRIDES[raw]) return FRIENDLY_ENUM_OVERRIDES[raw]
  return raw
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

const ENUM_FIELD_KEYS = new Set([
  'version.releaseType',
  'phasedRelease.state',
  'app.groupPurchaseInvitationMode',
  'app.contentRightsDeclaration',
  'appInfo.primaryCategory',
  'appInfo.secondaryCategory',
])

/**
 * Formats field values for diffs & audit history so enum edits read cleanly
 * (e.g. "Automatic after approval" instead of "AFTER_APPROVAL").
 */
export function formatFieldValueForDisplay(
  fieldKey: string | undefined,
  value: string | undefined | null,
): string {
  if (!value) return ''
  if (fieldKey && ENUM_FIELD_KEYS.has(fieldKey)) {
    return formatEnumLabel(value)
  }
  return value
}

/**
 * Turns BCP-47 tags like "en-US" or "ja" into readable labels like "English (US) · en-US".
 */
export function formatLocaleLabel(locale: string): string {
  try {
    const langDisplay = new Intl.DisplayNames(['en'], { type: 'language' })
    const name = langDisplay.of(locale)
    if (name && name.toLowerCase() !== locale.toLowerCase()) {
      return `${name} (${locale})`
    }
  } catch {
    // Fall back to raw locale tag in runtimes without Intl.DisplayNames
  }
  return locale
}

export const APPLE_RELEASE_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: 'AFTER_APPROVAL', label: 'Automatic after approval' },
  { value: 'MANUAL', label: 'Manual release' },
  { value: 'SCHEDULED', label: 'Scheduled date' },
]

export const APPLE_PHASED_RELEASE_OPTIONS: readonly SelectOption[] = [
  { value: 'INACTIVE', label: 'Off' },
  { value: 'ACTIVE', label: 'Active (7-day phased rollout)' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'COMPLETE', label: 'Completed (100%)' },
]

export const APPLE_GROUP_PURCHASE_OPTIONS: readonly SelectOption[] = [
  { value: 'APPLE_HOSTED', label: 'Apple Hosted' },
  { value: 'DEVELOPER_HOSTED', label: 'Developer Hosted' },
]

export const APPLE_CONTENT_RIGHTS_OPTIONS: readonly SelectOption[] = [
  { value: 'DOES_NOT_USE_THIRD_PARTY_CONTENT', label: 'No third-party content' },
  { value: 'USES_THIRD_PARTY_CONTENT', label: 'Uses third-party content' },
]

export const APPLE_CATEGORY_OPTIONS: readonly SelectOption[] = [
  { value: 'BUSINESS', label: 'Business' },
  { value: 'DEVELOPER_TOOLS', label: 'Developer Tools' },
  { value: 'EDUCATION', label: 'Education' },
  { value: 'ENTERTAINMENT', label: 'Entertainment' },
  { value: 'FINANCE', label: 'Finance' },
  { value: 'FOOD_AND_DRINK', label: 'Food & Drink' },
  { value: 'GAMES', label: 'Games' },
  { value: 'GRAPHICS_AND_DESIGN', label: 'Graphics & Design' },
  { value: 'HEALTH_AND_FITNESS', label: 'Health & Fitness' },
  { value: 'LIFESTYLE', label: 'Lifestyle' },
  { value: 'MEDICAL', label: 'Medical' },
  { value: 'MUSIC', label: 'Music' },
  { value: 'NAVIGATION', label: 'Navigation' },
  { value: 'NEWS', label: 'News' },
  { value: 'PHOTO_AND_VIDEO', label: 'Photo & Video' },
  { value: 'PRODUCTIVITY', label: 'Productivity' },
  { value: 'REFERENCE', label: 'Reference' },
  { value: 'SHOPPING', label: 'Shopping' },
  { value: 'SOCIAL_NETWORKING', label: 'Social Networking' },
  { value: 'SPORTS', label: 'Sports' },
  { value: 'TRAVEL', label: 'Travel' },
  { value: 'UTILITIES', label: 'Utilities' },
  { value: 'WEATHER', label: 'Weather' },
]

export interface DiffSegment {
  type: 'same' | 'added' | 'removed'
  text: string
}

/**
 * Lightweight line + word diff tailored for store listing copy so reviewers
 * immediately spot the exact words added or removed instead of scanning walls of text.
 */
export function computeTextDiff(beforeRaw: string, afterRaw: string): DiffSegment[] {
  const before = beforeRaw ?? ''
  const after = afterRaw ?? ''
  if (before === after) {
    return before ? [{ type: 'same', text: before }] : []
  }
  if (!before) return [{ type: 'added', text: after }]
  if (!after) return [{ type: 'removed', text: before }]

  // Tokenize preserving whitespace/newlines for natural inline rendering
  const a = before.match(/\S+|\s+/g) ?? []
  const b = after.match(/\S+|\s+/g) ?? []

  // Trim shared prefix and suffix so LCS stays tiny and instant even on 4,000-char descriptions
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++

  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }

  const out: DiffSegment[] = []
  if (start > 0) {
    out.push({ type: 'same', text: a.slice(0, start).join('') })
  }

  const midA = a.slice(start, endA + 1)
  const midB = b.slice(start, endB + 1)

  if (midA.length === 0) {
    if (midB.length > 0) out.push({ type: 'added', text: midB.join('') })
  } else if (midB.length === 0) {
    out.push({ type: 'removed', text: midA.join('') })
  } else if (midA.length * midB.length > 60_000) {
    // Fallback for massive full-text rewrites
    out.push({ type: 'removed', text: midA.join('') })
    out.push({ type: 'added', text: midB.join('') })
  } else {
    const m = midA.length
    const n = midB.length
    const dp = new Uint16Array((m + 1) * (n + 1))
    const cols = n + 1
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1
        } else {
          const down = dp[(i + 1) * cols + j]!
          const right = dp[i * cols + (j + 1)]!
          dp[i * cols + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    const pushSeg = (type: DiffSegment['type'], text: string) => {
      const last = out[out.length - 1]
      if (last && last.type === type) last.text += text
      else out.push({ type, text })
    }
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        pushSeg('same', midA[i]!)
        i++
        j++
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        pushSeg('removed', midA[i]!)
        i++
      } else {
        pushSeg('added', midB[j]!)
        j++
      }
    }
    while (i < m) pushSeg('removed', midA[i++]!)
    while (j < n) pushSeg('added', midB[j++]!)
  }

  if (endA + 1 < a.length) {
    const tail = a.slice(endA + 1).join('')
    const last = out[out.length - 1]
    if (last && last.type === 'same') last.text += tail
    else out.push({ type: 'same', text: tail })
  }

  return out
}

/**
 * Produces a focused excerpt around the first change so audit log & sidebar previews
 * highlight what actually changed instead of repeating identical opening lines.
 */
export function computeFocusedDiff(
  beforeRaw: string,
  afterRaw: string,
  contextChars = 90,
): { segments: DiffSegment[]; clipped: boolean } {
  const segs = computeTextDiff(beforeRaw, afterRaw)
  const firstChange = segs.findIndex((s) => s.type !== 'same')
  if (firstChange === -1) return { segments: segs, clipped: false }

  let lastChange = segs.length - 1
  while (lastChange >= 0 && segs[lastChange]?.type === 'same') lastChange--

  let clipped = false
  const out: DiffSegment[] = []

  if (firstChange > 0) {
    const pre = segs[firstChange - 1]!.text
    if (pre.length > contextChars) {
      clipped = true
      out.push({ type: 'same', text: `…${pre.slice(-contextChars)}` })
    } else {
      out.push({ type: 'same', text: pre })
    }
  }

  for (let i = firstChange; i <= lastChange; i++) {
    const s = segs[i]!
    if (s.type === 'same' && s.text.length > contextChars * 2) {
      clipped = true
      out.push({
        type: 'same',
        text: `${s.text.slice(0, contextChars)} … ${s.text.slice(-contextChars)}`,
      })
    } else {
      out.push(s)
    }
  }

  if (lastChange + 1 < segs.length) {
    const post = segs[lastChange + 1]!.text
    if (post.length > contextChars) {
      clipped = true
      out.push({ type: 'same', text: `${post.slice(0, contextChars)}…` })
    } else {
      out.push({ type: 'same', text: post })
    }
  }

  return { segments: out, clipped }
}
