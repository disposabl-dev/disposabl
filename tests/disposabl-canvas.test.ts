import { describe, expect, test } from 'bun:test'
import { runCanvasCommand, validateSlotSelector } from '../packages/cli/canvas.mjs'
import { resolveSlotSelection, SLOTS, validateSimArgs } from '../scripts/disposabl-canvas'

describe('Disposabl Canvas slot selection & sim args', () => {
  test('selects all slots when selector is omitted or "all"', () => {
    expect(resolveSlotSelection(SLOTS, undefined).map((s) => s.id)).toEqual(SLOTS.map((s) => s.id))
    expect(resolveSlotSelection(SLOTS, 'all').map((s) => s.id)).toEqual(SLOTS.map((s) => s.id))
  })

  test('selects platform groups cleanly', () => {
    expect(resolveSlotSelection(SLOTS, 'ios').map((s) => s.id)).toEqual([
      'ios-17-pro',
      'ios-16',
      'ios-se',
      'ios-ipad-11',
    ])
    expect(resolveSlotSelection(SLOTS, 'android').map((s) => s.id)).toEqual([
      'and-pixel-10',
      'and-pixel-8-3btn',
      'and-s24',
      'and-s24-ultra',
    ])
    expect(resolveSlotSelection(SLOTS, 'duo').map((s) => s.id)).toEqual([
      'ios-duo-closed',
      'ios-duo-book',
    ])
  })

  test('resolves single and comma-separated slot IDs without dangling-else loss', () => {
    expect(resolveSlotSelection(SLOTS, 'ios-17-pro').map((s) => s.id)).toEqual(['ios-17-pro'])
    expect(
      resolveSlotSelection(SLOTS, 'ios-17-pro, and-pixel-10, ios-ipad-11, ios-duo-book').map(
        (s) => s.id,
      ),
    ).toEqual(['ios-17-pro', 'and-pixel-10', 'ios-ipad-11', 'ios-duo-book'])
  })

  test('deduplicates overlapping group + ID selections and ignores unknown IDs', () => {
    expect(resolveSlotSelection(SLOTS, 'duo,ios-17-pro,ios-duo-book,unknown').map((s) => s.id)).toEqual(
      ['ios-duo-closed', 'ios-duo-book', 'ios-17-pro'],
    )
    expect(resolveSlotSelection(SLOTS, [' and-pixel-10 ', 'ios-17-pro']).map((s) => s.id)).toEqual([
      'and-pixel-10',
      'ios-17-pro',
    ])
    expect(
      resolveSlotSelection(SLOTS, ['ios-17-pro, and-pixel-10', 'ios-ipad-11']).map((s) => s.id),
    ).toEqual(['ios-17-pro', 'and-pixel-10', 'ios-ipad-11'])
    expect(resolveSlotSelection(SLOTS, ' all ').map((s) => s.id)).toEqual(SLOTS.map((s) => s.id))
    expect(resolveSlotSelection(SLOTS, ['ios-17-pro', 'all']).map((s) => s.id)).toEqual(
      SLOTS.map((s) => s.id),
    )
    expect(resolveSlotSelection(SLOTS, '')).toEqual([])
    expect(resolveSlotSelection(SLOTS, '   ')).toEqual([])
    expect(resolveSlotSelection(SLOTS, ',')).toEqual([])
    expect(resolveSlotSelection(SLOTS, [])).toEqual([])
    expect(resolveSlotSelection(SLOTS, 'does-not-exist')).toEqual([])
  })

  test('validates simulator commands and blocks managed flags', () => {
    expect(validateSimArgs(['get', 'errors', '5'])).toEqual({ ok: true, args: ['get', 'errors', '5'] })
    expect(validateSimArgs(['do', '--port=1234']).ok).toBe(false)
    expect(validateSimArgs(['rm']).ok).toBe(false)
  })

  test('CLI validateSlotSelector rejects empty/invalid selectors before opening tunnels', () => {
    expect(validateSlotSelector(undefined)).toBe('all')
    expect(validateSlotSelector('all')).toBe('all')
    expect(validateSlotSelector('ios')).toBe('ios')
    expect(validateSlotSelector(' ios-17-pro , and-pixel-10 ')).toBe('ios-17-pro,and-pixel-10')
    expect(() => validateSlotSelector('')).toThrow(/Invalid --slots selector/)
    expect(() => validateSlotSelector('   ')).toThrow(/Invalid --slots selector/)
    expect(() => validateSlotSelector(',')).toThrow(/Invalid --slots selector/)
    expect(() => validateSlotSelector('bogus')).toThrow(/Invalid --slots selector/)
  })

  test('runCanvasCommand rejects explicit empty or invalid --slots in all flag forms before starting session', async () => {
    const invalidTails = [
      ['clear', '--slots='],
      ['clear', '--slots', ''],
      ['clear', '--slots'],
      ['capture', '--slots', '--fresh'],
      ['load', '3100', '--slots', ''],
      ['load', '3100', '--slots', 'bogus'],
      ['--slots', '', 'get', 'errors', '5'],
      ['--slots=', 'get', 'errors', '5'],
      ['--slots'],
    ]
    for (const tail of invalidTails) {
      let apiCalls = 0
      await expect(
        runCanvasCommand({
          bin: 'disposabl',
          tail,
          showHelp: false,
          callCanvasApi: async () => {
            apiCalls++
            return {}
          },
        }),
      ).rejects.toThrow(/Invalid --slots selector/)
      expect(apiCalls).toBe(0)
    }
  })
})
