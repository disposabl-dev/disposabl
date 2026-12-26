import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextRollState } from '../apps/app/components/ui/rolling-number'

const ROOT = resolve(import.meta.dir, '..')
const UI_DIR = resolve(ROOT, 'apps/app/components/ui')

describe('Disposabl UI primitives & theme contract', () => {
  test('ships native platform overrides for core controls', () => {
    const expectedPlatformFiles = [
      'modal-close.tsx',
      'modal-close.ios.tsx',
      'modal-close.android.tsx',
      'modal-close.macos.tsx',
      'segmented.tsx',
      'segmented.ios.tsx',
      'segmented.android.tsx',
      'segmented.macos.tsx',
      'switch-row.tsx',
      'switch-row.macos.tsx',
    ]
    for (const file of expectedPlatformFiles) {
      expect(existsSync(resolve(UI_DIR, file)), `missing ${file}`).toBe(true)
    }
  })

  test('keeps globals.css 100% One-portable and linked to --ds-* tokens', () => {
    const globalsCss = readFileSync(resolve(ROOT, 'apps/app/styles/globals.css'), 'utf8')
    expect(globalsCss, 'globals.css must avoid backdrop-filter').not.toContain('backdrop-filter')
    expect(globalsCss, 'globals.css must avoid -webkit- prefixes').not.toContain('-webkit-')
    expect(globalsCss, 'globals.css must avoid appearance').not.toMatch(/\bappearance\s*:/)
    expect(globalsCss, 'globals.css must avoid scroll-behavior').not.toContain('scroll-behavior')
    expect(globalsCss, 'globals.css must avoid font-smoothing').not.toContain('font-smoothing')
    expect(globalsCss).toContain('@import \'../components/design/tokens.css\'')
    expect(globalsCss).toContain('--background: var(--ds-bg)')
    expect(globalsCss).toContain('--foreground: var(--ds-ink)')
    expect(globalsCss).toContain('[popover]:not(:popover-open):not([data-open])')
  })

  test('uses valid Android.IconButton props and guards One.AppInfo for simulator hosts', () => {
    const modalCloseAndroid = readFileSync(resolve(UI_DIR, 'modal-close.android.tsx'), 'utf8')
    const matches = modalCloseAndroid.matchAll(/<Android\.IconButton\b[^>]*>/g)
    for (const [tag] of matches) {
      expect(tag, 'Android.IconButton must use onClick, not onPress').toContain('onClick=')
      expect(tag, 'Android.IconButton must not use onPress').not.toContain('onPress=')
      expect(tag, 'Android.IconButton must use enabled, not disabled').not.toContain('disabled=')
    }

    const mobileSettingsSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/settings/MobileSettingsSheet.tsx'),
      'utf8',
    )
    expect(mobileSettingsSrc).toContain('function readAppInfo()')
    expect(mobileSettingsSrc).not.toMatch(/^\s*const\s*\{\s*version,\s*build\s*\}\s*=\s*One\.AppInfo/m)
  })

  test('ships kit docs as single source of truth and one mcp config', () => {
    expect(existsSync(resolve(ROOT, '.agents/skills'))).toBe(false)
    expect(existsSync(resolve(ROOT, 'node_modules/@disposabl/kit/docs/what-to-use-when.md'))).toBe(
      true,
    )
    expect(existsSync(resolve(ROOT, 'node_modules/@disposabl/kit/docs/design-craft.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, 'node_modules/@disposabl/kit/docs/verify-and-ship.md'))).toBe(
      true,
    )
    expect(existsSync(resolve(ROOT, 'node_modules/@disposabl/kit/docs/convex-and-mcp.md'))).toBe(
      true,
    )
    expect(existsSync(resolve(ROOT, 'docs/agent/design-craft.md'))).toBe(true)
    const mcp = JSON.parse(readFileSync(resolve(ROOT, '.mcp.json'), 'utf8')) as {
      mcpServers?: { one?: { command?: string; args?: string[] } }
    }
    expect(mcp.mcpServers?.one?.command).toBe('one')
    expect(mcp.mcpServers?.one?.args).toEqual(['mcp'])
    expect(existsSync(resolve(UI_DIR, 'rolling-number.tsx'))).toBe(true)
    expect(existsSync(resolve(UI_DIR, 'checkmark-draw.tsx'))).toBe(true)
    const start = { prev: 10, direction: null, tick: 0 } as const
    expect(nextRollState(start, 20)).toEqual({ prev: 20, direction: 'up', tick: 1 })
    expect(nextRollState({ prev: 20, direction: 'up', tick: 1 }, 5)).toEqual({
      prev: 5,
      direction: 'down',
      tick: 2,
    })
  })
})
