import { expect, test } from 'one/test'
import { ACCENTS, CONTENT_WIDTHS, RADII, TILE_PALETTE, TOKENS, ld } from '../lib/tokens'
import { DEFAULT_PREFS, parsePrefs, serializePrefs } from '../lib/prefs'

test('ld() formats a light-dark() pair', () => {
  expect(ld('#ffffff', '#000000')).toBe('light-dark(#ffffff, #000000)')
  expect(TOKENS.paper).toBe('light-dark(#f8f5ef, #000000)')
})

test('coral token differs between light and dark', () => {
  expect(TOKENS.coral.includes('#d94f3b')).toBe(true)
  expect(TOKENS.coral.includes('#ff6b57')).toBe(true)
})

test('token sanity: radii, widths, tile palette', () => {
  expect(RADII.pill).toBe(999)
  expect(RADII.dialogAndroid > RADII.dialog).toBe(true)
  expect(CONTENT_WIDTHS.chat).toBe('52rem')
  expect(CONTENT_WIDTHS.detail).toBe('46rem')
  expect(TILE_PALETTE.light.length).toBe(TILE_PALETTE.dark.length)
  expect(TILE_PALETTE.light.length > 0).toBe(true)
})

test('ACCENTS contains cobalt and the other Exact accent ids', () => {
  expect(ACCENTS.cobalt.startsWith('#')).toBe(true)
  expect('emerald' in ACCENTS).toBe(true)
  expect('coral' in ACCENTS).toBe(true)
  expect('iris' in ACCENTS).toBe(true)
  expect('amber' in ACCENTS).toBe(true)
})

test('parsePrefs falls back to defaults for missing or invalid JSON', () => {
  expect(parsePrefs(null)).toEqual(DEFAULT_PREFS)
  expect(parsePrefs(undefined)).toEqual(DEFAULT_PREFS)
  expect(parsePrefs('')).toEqual(DEFAULT_PREFS)
  expect(parsePrefs('not json')).toEqual(DEFAULT_PREFS)
  expect(parsePrefs('{}')).toEqual(DEFAULT_PREFS)
  expect(parsePrefs('null')).toEqual(DEFAULT_PREFS)
})

test('parsePrefs falls back field-wise for invalid fields', () => {
  expect(
    parsePrefs(JSON.stringify({ appearance: 'bogus', accent: 'iris', haptics: false })),
  ).toEqual({ appearance: 'system', accent: 'iris', haptics: false })
  expect(parsePrefs(JSON.stringify({ appearance: 'dark', accent: 123, haptics: false }))).toEqual({
    appearance: 'dark',
    accent: 'cobalt',
    haptics: false,
  })
  expect(parsePrefs(JSON.stringify({ appearance: 'light', accent: '', haptics: true }))).toEqual({
    appearance: 'light',
    accent: 'cobalt',
    haptics: true,
  })
  expect(
    parsePrefs(JSON.stringify({ appearance: 'system', accent: 'amber', haptics: 'yes' })),
  ).toEqual({ appearance: 'system', accent: 'amber', haptics: true })
})

test('serializePrefs round-trips through parsePrefs', () => {
  const prefs = { appearance: 'dark' as const, accent: 'amber', haptics: false }
  expect(parsePrefs(serializePrefs(prefs))).toEqual(prefs)
  expect(parsePrefs(serializePrefs(DEFAULT_PREFS))).toEqual(DEFAULT_PREFS)
})
