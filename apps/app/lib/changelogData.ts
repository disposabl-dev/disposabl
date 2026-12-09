// Changelog document shapes, mirroring Exact's kit
// (packages/disposabl-kit/client/changelog.contract:3-26). Pure data types.
//
// Backend/API data does not exist yet: EMPTY_CHANGELOG is the placeholder
// document both changelog routes render until a loader supplies real days.

export interface ChangelogItem {
  title: string
  bullets: string[]
}

/** One platform's changes within a day (Exact: ChangelogPlatformGroup). */
export interface PlatformSection {
  platform: string
  label: string
  items: ChangelogItem[]
  changeCount: number
}

export interface ChangelogDay {
  date: string
  label: string
  platforms: PlatformSection[]
  changeCount: number
  markdown: string
}

export interface ChangelogPlatformSummary {
  platform: string
  label: string
  count: number
}

export interface ChangelogDocument {
  appName: string
  platforms: ChangelogPlatformSummary[]
  days: ChangelogDay[]
  totalChanges: number
  markdown: string
}

export const EMPTY_CHANGELOG: ChangelogDocument = {
  appName: 'Disposabl',
  platforms: [],
  days: [],
  totalChanges: 0,
  markdown: '',
}
