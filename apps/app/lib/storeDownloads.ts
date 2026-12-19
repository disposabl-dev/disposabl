import type { PlatformKey } from './types'

export type StoreDownloadItem = {
  key: Extract<PlatformKey, 'ios' | 'android' | 'macos'>
  name: string
  subtitle: string
  cta: string
  href: string
}

export const STORE_DOWNLOADS: readonly StoreDownloadItem[] = [
  {
    key: 'ios',
    name: 'iOS & iPadOS',
    subtitle: 'iPhone · iPad · Duo',
    cta: 'App Store',
    href: 'https://apps.apple.com/app/disposabl-build-apps-agents/id6805446871',
  },
  {
    key: 'android',
    name: 'Android',
    subtitle: 'Phones · Foldables',
    cta: 'Google Play',
    href: 'https://play.google.com/store/apps/details?id=com.yastai.disposabl',
  },
  {
    key: 'macos',
    name: 'macOS',
    subtitle: 'Apple Silicon',
    cta: 'Mac App',
    href: 'https://appdrop.app/d/gfreugzvhb',
  },
]
