import { describe, expect, test } from 'bun:test'
import {
  buildAppIconSvg,
  deriveDefaultPackageName,
  isValidPackageName,
  resolveAppIconDesign,
} from '../../../apps/app/lib/appIcon'
import { resolveApp } from '../one'
import { detectNativeChanges } from '../scripts/plan-release'

describe('app branding, SVG logo generation, and native icon config', () => {
  test('resolveAppIconDesign selects domain-appropriate motifs and cycles variants cleanly', () => {
    expect(resolveAppIconDesign('Pocket Chef', 'pocket-chef').motif).toBe('cloche')
    expect(resolveAppIconDesign('Neon Drift', 'neon-drift').motif).toBe('chevron')
    expect(resolveAppIconDesign('Inbox Zero', 'inbox-zero').motif).toBe('envelope')

    const v0 = resolveAppIconDesign('Custom App', 'custom-app', 0)
    const v1 = resolveAppIconDesign('Custom App', 'custom-app', 1)
    expect(v0.palette.id).not.toBe(v1.palette.id)
    expect(v0.motif).not.toBe(v1.motif)
  })

  test('buildAppIconSvg produces clean self-contained 1024x1024 SVG without initials or scripts', () => {
    const svg = buildAppIconSvg('Pocket Chef', 'pocket-chef')
    expect(svg.startsWith('<svg ')).toBe(true)
    expect(svg.endsWith('</svg>')).toBe(true)
    expect(svg).toContain('width="1024"')
    expect(svg).toContain('height="1024"')
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('>PC<')
  })

  test('deriveDefaultPackageName and isValidPackageName validate reverse-DNS IDs', () => {
    expect(deriveDefaultPackageName('Pocket Chef', 'vivek-dev')).toBe('com.vivekdev.pocketchef')
    expect(deriveDefaultPackageName('99 Bottles', '42labs')).toBe('com.a42labs.a99bottles')
    expect(isValidPackageName('com.acme.pocketchef')).toBe(true)
    expect(isValidPackageName('dev.disposabl.mobile')).toBe(true)
    expect(isValidPackageName('pocketchef')).toBe(false)
    expect(isValidPackageName('com.acme.pocket-chef')).toBe(false)
  })

  test('resolveApp supports custom icon path and iconBackgroundColor in disposabl.json', () => {
    const resolved = resolveApp({
      name: 'Pocket Chef',
      id: 'com.acme.pocketchef',
      scheme: 'pocketchef',
      icon: './public/app-icon.svg',
      iconBackgroundColor: '#C93828',
      platforms: ['web', 'android', 'ios'],
    })
    expect(resolved.options.app.name).toBe('Pocket Chef')
    expect(resolved.options.app.icon).toEqual({
      source: './public/app-icon.svg',
      backgroundColor: '#C93828',
    })
  })

  test('detectNativeChanges triggers rebuild on app-icon.svg or disposabl.json icon changes', () => {
    const svgTriggers = detectNativeChanges({
      platform: 'android',
      changedFiles: ['apps/app/public/app-icon.svg'],
      headProject: {
        name: 'Pocket Chef',
        id: 'com.acme.pocketchef',
        scheme: 'pocketchef',
        platforms: ['web', 'android'],
      },
    })
    expect(svgTriggers).toContain('apps/app/public/app-icon.svg')

    const manifestTriggers = detectNativeChanges({
      platform: 'android',
      changedFiles: ['disposabl.json'],
      baseManifestText: JSON.stringify({
        name: 'Pocket Chef',
        id: 'com.acme.pocketchef',
        scheme: 'pocketchef',
        iconBackgroundColor: '#F8F5EF',
        platforms: ['web', 'android'],
      }),
      headProject: {
        name: 'Pocket Chef',
        id: 'com.acme.pocketchef',
        scheme: 'pocketchef',
        iconBackgroundColor: '#C93828',
        platforms: ['web', 'android'],
      },
    })
    expect(manifestTriggers).toContain('disposabl.json (iconBackgroundColor)')
  })
})
