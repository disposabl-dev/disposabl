import { expect, test } from 'one/test'
import { qrMatrix, qrSvgDataUri, qrSvgPath } from '../lib/qr'
import { LEGAL_DOCS } from '../lib/legalContent'

test('qrMatrix for a short string is square and non-empty', () => {
  const m = qrMatrix('HELLO')
  expect(m.length > 0).toBe(true)
  expect(m.every((row) => row.length === m.length)).toBe(true)
  expect(m.length).toBe(21)
  expect(m.some((row) => row.some((cell) => cell))).toBe(true)
})

test('qrMatrix is deterministic and input-sensitive', () => {
  const a = qrMatrix('https://disposabl.dev')
  const b = qrMatrix('https://disposabl.dev')
  const c = qrMatrix('https://disposabl.dev/apps')
  expect(JSON.stringify(a) === JSON.stringify(b)).toBe(true)
  expect(JSON.stringify(a) === JSON.stringify(c)).toBe(false)
})

test('qrMatrix throws RangeError on over-capacity input', () => {
  let caught: unknown = null
  try {
    qrMatrix('x'.repeat(500))
  } catch (e) {
    caught = e
  }
  expect(caught instanceof RangeError).toBe(true)
})

test('qrSvgPath and qrSvgDataUri encode the same modules', () => {
  const text = 'https://disposabl.dev'
  const m = qrMatrix(text)
  const path = qrSvgPath(text)
  let darkCount = 0
  for (const row of m) for (const cell of row) if (cell) darkCount++
  expect(path.length > 0).toBe(true)
  expect(path.split('M').length - 1).toBe(darkCount)
  expect(qrSvgDataUri(text).startsWith('data:image/svg+xml')).toBe(true)
  expect(qrSvgDataUri('   ')).toBe('')
})

test('legal docs expose both keys with correct titles and metadata', () => {
  expect(Object.keys(LEGAL_DOCS).sort()).toEqual(['privacy', 'terms'])
  expect(LEGAL_DOCS.privacy.title).toBe('Privacy policy')
  expect(LEGAL_DOCS.terms.title).toBe('Terms of service')
  for (const key of ['privacy', 'terms'] as const) {
    const doc = LEGAL_DOCS[key]
    expect(doc.sections.length >= 1).toBe(true)
    expect(doc.effectiveDate.length > 0).toBe(true)
    expect(doc.effectiveDate).toBe('2026-11-16')
    expect(doc.contactEmail).toBe('vivek@yast.ai')
    expect(doc.description.length > 0).toBe(true)
    expect(doc.sections.every((s) => s.heading.length > 0 && s.paragraphs.length >= 1)).toBe(true)
  }
})

test('privacy sections carry no Terms headings (no title mixup)', () => {
  expect(LEGAL_DOCS.privacy.sections.some((s) => s.heading.includes('Terms'))).toBe(false)
  expect(LEGAL_DOCS.terms.sections.some((s) => s.heading.includes('terms'))).toBe(true)
})
