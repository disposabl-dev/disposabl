import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../../..')
const UI_DIR = resolve(ROOT, 'packages/legacy-ui/client/ui')

describe('@disposabl/kit/client/ui contract', () => {
  test('exports the full auto-native component surface', () => {
    const barrel = readFileSync(resolve(UI_DIR, 'index.ts'), 'utf8')
    const requiredExports = [
      'Screen',
      'HScroll',
      'ActionMenu',
      'AlertDialog',
      'Avatar',
      'Badge',
      'Banner',
      'Button',
      'Card',
      'Dialog',
      'Disclosure',
      'EmptyState',
      'Field',
      'FilterChips',
      'GlassCard',
      'GroupedList',
      'Input',
      'ListRow',
      'Metric',
      'SearchField',
      'Section',
      'Segmented',
      'Select',
      'Separator',
      'Sheet',
      'Skeleton',
      'SwitchRow',
      'Tabs',
      'TextArea',
    ]
    for (const name of requiredExports) {
      expect(barrel).toContain(name)
    }
  })

  test('ships native platform overrides for core controls', () => {
    const expectedPlatformFiles = [
      'Button.ios.tsx',
      'Button.android.tsx',
      'Button.macos.tsx',
      'Segmented.ios.tsx',
      'Segmented.android.tsx',
      'Segmented.macos.tsx',
      'FilterChips.ios.tsx',
      'FilterChips.android.tsx',
      'FilterChips.macos.tsx',
      'Select.macos.tsx',
      'SwitchRow.macos.tsx',
      'ModalClose.ios.tsx',
      'ModalClose.macos.tsx',
      'Screen.web.tsx',
    ]
    for (const file of expectedPlatformFiles) {
      expect(existsSync(resolve(UI_DIR, file))).toBe(true)
    }
  })

  test('keeps ui.css 100% One-portable and linked to --app-* tokens', () => {
    const uiCss = readFileSync(resolve(UI_DIR, 'ui.css'), 'utf8')
    expect(uiCss, 'ui.css must use light-dark()').toContain('light-dark(')
    expect(uiCss, 'ui.css must avoid backdrop-filter').not.toContain('backdrop-filter')
    expect(uiCss, 'ui.css must avoid -webkit- prefixes').not.toContain('-webkit-')
    expect(uiCss, 'ui.css must avoid appearance').not.toMatch(/\bappearance\s*:/)
    expect(uiCss, 'ui.css must avoid scroll-behavior').not.toContain('scroll-behavior')
    expect(uiCss, 'ui.css must avoid font-smoothing').not.toContain('font-smoothing')
    expect(uiCss).toContain('var(--app-background')
    expect(uiCss).toContain('var(--app-surface')
    expect(uiCss).toContain('var(--app-accent')

    const globalsPath = resolve(ROOT, 'apps/app/styles/globals.css')
    if (existsSync(globalsPath)) {
      const globalsCss = readFileSync(globalsPath, 'utf8')
      expect(globalsCss, 'globals.css must avoid backdrop-filter').not.toContain('backdrop-filter')
      expect(globalsCss, 'globals.css must avoid -webkit- prefixes').not.toContain('-webkit-')
      expect(globalsCss, 'globals.css must avoid appearance').not.toMatch(/\bappearance\s*:/)
      expect(globalsCss, 'globals.css must avoid scroll-behavior').not.toContain('scroll-behavior')
      expect(globalsCss, 'globals.css must avoid font-smoothing').not.toContain('font-smoothing')
    }

    const themePath = resolve(ROOT, 'apps/app/components/theme.css')
    if (existsSync(themePath)) {
      const themeCss = readFileSync(themePath, 'utf8')
      const globalsImportsTokens =
        existsSync(globalsPath) &&
        readFileSync(globalsPath, 'utf8').includes('../components/design/tokens.css')
      if (!themeCss.includes('./design/tokens.css') && !globalsImportsTokens) {
        expect(themeCss, 'starter theme.css must use light-dark()').toContain('light-dark(')
        expect(themeCss).toContain('--app-accent:')
        expect(themeCss).toContain('--app-surface:')
      }
    }
  })

  test('ships design-craft skill and one mcp config', () => {
    expect(existsSync(resolve(ROOT, '.agents/skills/design-craft/SKILL.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, '.agents/skills/design-craft/references/ui-kit.md'))).toBe(true)
    expect(existsSync(resolve(ROOT, '.agents/skills/design-craft/references/surface-modes.md'))).toBe(true)
    const mcp = JSON.parse(readFileSync(resolve(ROOT, '.mcp.json'), 'utf8')) as {
      mcpServers?: { one?: { command?: string; args?: string[] } }
    }
    expect(mcp.mcpServers?.one?.command).toBe('one')
    expect(mcp.mcpServers?.one?.args).toEqual(['mcp'])
  })

  test('uses valid Android.IconButton props and guards One.AppInfo for Peach simulator hosts', () => {
    for (const file of ['ModalClose.android.tsx', 'Button.android.tsx']) {
      const fullPath = resolve(UI_DIR, file)
      if (!existsSync(fullPath)) continue
      const src = readFileSync(fullPath, 'utf8')
      const matches = src.matchAll(/<Android\.IconButton\b[^>]*>/g)
      for (const [tag] of matches) {
        expect(tag, `${file} Android.IconButton must use onClick, not onPress`).toContain('onClick=')
        expect(tag, `${file} Android.IconButton must not use onPress`).not.toContain('onPress=')
        expect(tag, `${file} Android.IconButton must use enabled, not disabled`).not.toContain('disabled=')
      }
    }
    const mobileSrc = readFileSync(resolve(ROOT, 'packages/legacy-ui/client/welcome/Mobile.tsx'), 'utf8')
    expect(mobileSrc).toContain('function readAppInfo()')
    expect(mobileSrc).not.toMatch(/^\s*const\s*\{\s*version,\s*build\s*\}\s*=\s*One\.AppInfo/m)
  })

  test('never forces closed Select/ActionMenu popups or Disclosure panels open on Web', () => {
    const uiCss = readFileSync(resolve(UI_DIR, 'ui.css'), 'utf8')
    const basePopupMatch = uiCss.match(/\.dsui-menu-popup,\s*\.dsui-select-popup\s*\{([^}]*)\}/)
    expect(basePopupMatch, 'base .dsui-menu-popup, .dsui-select-popup rule must exist').toBeTruthy()
    expect(
      basePopupMatch![1],
      'base popup rule must not set display: flex unconditionally (breaks UA [popover]:not(:popover-open))',
    ).not.toMatch(/\bdisplay\s*:/)
    expect(uiCss).toContain('.dsui-select-popup[data-open]')
    expect(uiCss).toContain('.dsui-select-popup[data-closed]')
    expect(uiCss).toContain('.dsui-menu-popup[data-closed]')
    expect(uiCss).toContain('.dsui-disclosure-panel[hidden]')
    expect(uiCss).toContain('.dsui-overlay-backdrop[data-closed]')
    const primitives = readFileSync(resolve(UI_DIR, 'Primitives.tsx'), 'utf8')
    expect(primitives).not.toMatch(/<UiDialog\.Backdrop[^>]*\/>\s*<UiDialog\.Viewport/)
    expect(primitives).not.toMatch(/<UiAlertDialog\.Backdrop[^>]*\/>\s*<UiAlertDialog\.Viewport/)
  })
})
