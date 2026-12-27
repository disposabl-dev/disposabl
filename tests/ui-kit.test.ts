import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  buildDonutArcs,
  computeLineHitRegions,
  computeScale,
  formatChartNumber,
} from '../apps/app/components/ui/chart'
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
    const rollingSrc = readFileSync(resolve(UI_DIR, 'rolling-number.tsx'), 'utf8')
    expect(rollingSrc).toContain('<span className="whitespace-pre">{prefix}</span>')
    expect(rollingSrc).toContain('<span className="whitespace-pre">{suffix}</span>')
    const buttonSrc = readFileSync(resolve(UI_DIR, 'button.tsx'), 'utf8')
    expect(buttonSrc).toContain("default: 'min-h-11 px-4 py-2 text-sm sm:min-h-10'")
    expect(buttonSrc).toContain("lg: 'min-h-12 rounded-lg px-6 text-base sm:min-h-11'")
    expect(buttonSrc).toContain("icon: 'h-11 w-11 p-0 sm:h-10 sm:w-10'")
    expect(buttonSrc).toContain("variant !== 'link'")
    expect(buttonSrc).toContain('active:opacity-80')
    expect(buttonSrc).toContain('disabled:opacity-50 data-[disabled]:opacity-50')
    expect(buttonSrc).toContain('disabled:active:opacity-50')
    expect(buttonSrc).toContain('data-[disabled]:active:opacity-50')
    expect(buttonSrc).toContain('motion-reduce:transition-none')
    expect(buttonSrc).not.toContain('active:scale-')
    const copyButtonSrc = readFileSync(resolve(UI_DIR, 'copy-button.tsx'), 'utf8')
    expect(copyButtonSrc).not.toContain('transition-colors')
    expect(copyButtonSrc).toContain('group-active/copy:scale-[0.96]')
    expect(copyButtonSrc).toContain('motion-reduce:group-active/copy:scale-100')
    const holdButtonSrc = readFileSync(resolve(UI_DIR, 'hold-button.tsx'), 'utf8')
    expect(holdButtonSrc).toContain('group-data-[holding]/hold:scale-[0.97]')
    expect(existsSync(resolve(UI_DIR, 'chart.tsx'))).toBe(true)
    for (const file of ['accordion.tsx', 'collapsible.tsx']) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src).toContain('transition-[grid-template-rows,opacity,visibility,display]')
      expect(src).toContain('transition-discrete')
    }
    expect(holdButtonSrc).toContain('motion-reduce:group-data-[holding]/hold:scale-100')
    const modalCloseSrc = readFileSync(resolve(UI_DIR, 'modal-close.tsx'), 'utf8')
    expect(modalCloseSrc).toContain('h-11 w-11 min-h-11 min-w-11')
    expect(modalCloseSrc).toContain('export function ModalCloseSpacer()')
    const modalCloseIosSrc = readFileSync(resolve(UI_DIR, 'modal-close.ios.tsx'), 'utf8')
    expect(modalCloseIosSrc).toContain('width: 44, height: 44')
    expect(modalCloseIosSrc).toContain('export function ModalCloseSpacer()')
    const modalCloseAndroidSrc = readFileSync(resolve(UI_DIR, 'modal-close.android.tsx'), 'utf8')
    expect(modalCloseAndroidSrc).toContain('export function ModalCloseSpacer()')
    const modalCloseMacSrc = readFileSync(resolve(UI_DIR, 'modal-close.macos.tsx'), 'utf8')
    expect(modalCloseMacSrc).toContain('export function ModalCloseSpacer()')
    const nativeAuthDialogSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/NativeAuthDialog.tsx'),
      'utf8',
    )
    expect(nativeAuthDialogSrc).toContain('<ModalCloseSpacer />')
    expect(nativeAuthDialogSrc).not.toContain('sm:min-h-0')
    const mobileSettingsSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/settings/MobileSettingsSheet.tsx'),
      'utf8',
    )
    expect(mobileSettingsSrc).toContain('<ModalCloseSpacer />')
    expect(mobileSettingsSrc).toContain('sm:min-h-[72px]')
    expect(mobileSettingsSrc).toContain('sm:min-h-12')
    const paymentsPanelSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/payments/PaymentsPanel.tsx'),
      'utf8',
    )
    expect(paymentsPanelSrc).not.toContain('sm:min-h-0')
    const authFormSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/AuthForm.tsx'),
      'utf8',
    )
    expect(authFormSrc).not.toContain('h-10 w-10')
    expect(authFormSrc).toContain('h-11 w-11 text-muted-foreground hover:text-foreground sm:h-9')
    const mcpConsentSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/McpConsentPage.web.tsx'),
      'utf8',
    )
    expect(mcpConsentSrc).toContain('tracking-[0.18em] text-foreground tabular-nums')
    expect(mcpConsentSrc).not.toContain('rounded-xl border border-border bg-muted/60')
    const start = { prev: 10, direction: null, tick: 0 } as const
    expect(nextRollState(start, 10)).toBe(start)
    expect(nextRollState(start, 20)).toEqual({ prev: 20, direction: 'up', tick: 1 })
    expect(nextRollState({ prev: 20, direction: 'up', tick: 1 }, 5)).toEqual({
      prev: 5,
      direction: 'down',
      tick: 2,
    })
    const nanInit = { prev: Number.NaN, direction: null, tick: 0 } as const
    expect(nextRollState(nanInit, Number.NaN)).toBe(nanInit)
    expect(nextRollState({ prev: 20, direction: 'up', tick: 1 }, Number.NaN)).toEqual({
      prev: Number.NaN,
      direction: null,
      tick: 1,
    })
  })

  test('chart geometry helpers compute scales, hit regions, and non-overlapping donut arcs', () => {
    expect(computeScale([0.01, 0.04]).step).toBeLessThanOrEqual(0.02)
    expect(formatChartNumber(0.25, 0.25)).toBe('0.25')
    expect(computeLineHitRegions(2, 8, 464)).toEqual([
      { index: 0, x: 8, width: 232 },
      { index: 1, x: 240, width: 232 },
    ])
    expect(buildDonutArcs([{ value: 99 }, { value: 1 }], 66, 3)[1]!.length).toBeLessThanOrEqual(
      0.01 * 2 * Math.PI * 66,
    )
  })

  test('adapts native-backed one/ui controls for iOS and Android cleanly', () => {
    const switchSrc = readFileSync(resolve(UI_DIR, 'switch.tsx'), 'utf8')
    expect(switchSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(switchSrc).toContain("process.env.ONE_PLATFORM === 'android'")
    expect(switchSrc).toContain('[[dir=rtl]_&]:data-[checked]:-translate-x-5')
    expect(switchSrc).not.toContain('border-2 border-transparent')

    const sliderSrc = readFileSync(resolve(UI_DIR, 'slider.tsx'), 'utf8')
    expect(sliderSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(sliderSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const progressSrc = readFileSync(resolve(UI_DIR, 'progress.tsx'), 'utf8')
    expect(progressSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(progressSrc).toContain('data-[indeterminate]:animate-progress-indeterminate')
    expect(progressSrc).toContain('motion-reduce:animate-none')

    const globalsCss = readFileSync(resolve(ROOT, 'apps/app/styles/globals.css'), 'utf8')
    expect(globalsCss).toContain('@keyframes progress-indeterminate')
    expect(globalsCss).toContain('@utility animate-progress-indeterminate')

    const spinnerSrc = readFileSync(resolve(UI_DIR, 'spinner.tsx'), 'utf8')
    expect(spinnerSrc).toContain("color ?? 'currentColor'")
    expect(spinnerSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const tabsSrc = readFileSync(resolve(UI_DIR, 'tabs.tsx'), 'utf8')
    expect(tabsSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    expect(tabsSrc).toContain("process.env.ONE_PLATFORM === 'android'")

    const toggleSrc = readFileSync(resolve(UI_DIR, 'toggle.tsx'), 'utf8')
    expect(toggleSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    const toggleGroupSrc = readFileSync(resolve(UI_DIR, 'toggle-group.tsx'), 'utf8')
    expect(toggleGroupSrc).toContain("process.env.ONE_PLATFORM === 'ios'")

    const selectSrc = readFileSync(resolve(UI_DIR, 'select.tsx'), 'utf8')
    expect(selectSrc).toContain("process.env.ONE_PLATFORM === 'ios'")

    const dateFieldSrc = readFileSync(resolve(UI_DIR, 'date-field.tsx'), 'utf8')
    expect(dateFieldSrc).toContain("process.env.ONE_PLATFORM === 'ios'")
    const dateFieldAndroidSrc = readFileSync(resolve(UI_DIR, 'date-field.android.tsx'), 'utf8')
    expect(dateFieldAndroidSrc).toContain('Intl.DateTimeFormat')
    expect(dateFieldAndroidSrc).toContain("dateStyle: 'full'")
    expect(dateFieldAndroidSrc).toContain('aria-label={formatFullDateLabel(viewYear, viewMonth, day)}')
    expect(dateFieldAndroidSrc).toContain("adjustTime('minute', 1)")
    expect(dateFieldAndroidSrc).toContain('dir="ltr" className="flex items-center justify-center')
    expect(dateFieldAndroidSrc).toContain('if (disabled || readOnly) setOpen(false)')

    const appDetailSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/apps/AppDetailView.tsx'),
      'utf8',
    )
    expect(appDetailSrc).toContain("from '../ui/alert-dialog'")
    expect(appDetailSrc).not.toContain('<AlertDialog.Root')

    const feedbackDialogSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/FeedbackDialog.tsx'),
      'utf8',
    )
    expect(feedbackDialogSrc).toContain("process.env.ONE_PLATFORM === 'ios'")

    const authFormSrc = readFileSync(
      resolve(ROOT, 'apps/app/components/auth/AuthForm.tsx'),
      'utf8',
    )
    expect(authFormSrc).toContain('className="text-current"')
  })
})
