// Zero-dependency QR encoder, ported from Exact
// (apps/apps/qr.ts:1-90): ISO/IEC 18004, Byte mode, ECC Level L, Versions 1-8.
//
// API parity with Exact: it exports qrSvgDataUri(text) (-> '' for empty
// input). Added here for One UI consumers: qrMatrix (boolean[][] modules,
// true = dark, no quiet zone) and qrSvgPath (SVG path data with the same
// 2-module quiet-zone offset Exact uses).
//
// Deliberate deviation from Exact: over-capacity input throws RangeError.
// Exact silently falls back to version 8 and truncates the payload
// (qr.ts:48 `?? VERSIONS[...last]`, qr.ts:25 `Math.min(bytes.length, …)`);
// throwing is safer for download/install URLs, which must never be
// silently shortened. Empty input: qrSvgDataUri returns '' (Exact parity);
// qrMatrix/qrSvgPath throw RangeError.

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x
  LOG[x] = i
  x <<= 1
  if (x & 256) x ^= 0x11d
}
const gfMul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)
const VERSIONS: Array<[number, number, number, number, number, number[]]> = [
  [1, 21, 19, 7, 1, []],
  [2, 25, 34, 10, 1, [6, 18]],
  [3, 29, 55, 15, 1, [6, 22]],
  [4, 33, 80, 20, 1, [6, 26]],
  [5, 37, 108, 26, 1, [6, 30]],
  [6, 41, 136, 18, 2, [6, 34]],
  [7, 45, 156, 20, 2, [6, 22, 38]],
  [8, 49, 194, 24, 2, [6, 24, 42]],
]
const MAX_BYTES = VERSIONS[VERSIONS.length - 1][2] - 2

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  let gen: Uint8Array = new Uint8Array([1])
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(gen.length + 1)
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j]
      next[j + 1] ^= gfMul(gen[j], EXP[i])
    }
    gen = next
  }
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i++) {
    const f = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (f) for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], f)
  }
  return rem
}

function buildCodewords(
  bytes: Uint8Array,
  totalData: number,
  ecPerBlock: number,
  blocks: number,
): Uint8Array {
  const n = Math.min(bytes.length, totalData - 2)
  const bits: number[] = []
  const push = (v: number, l: number) => {
    for (let i = l - 1; i >= 0; i--) bits.push((v >>> i) & 1)
  }
  push(4, 4)
  push(n, 8)
  for (let i = 0; i < n; i++) push(bytes[i], 8)
  push(0, Math.min(4, totalData * 8 - bits.length))
  while (bits.length & 7) bits.push(0)
  const data = new Uint8Array(totalData)
  for (let i = 0; i < bits.length / 8; i++)
    for (let j = 0; j < 8; j++) data[i] = (data[i] << 1) | bits[i * 8 + j]
  for (let i = bits.length / 8, t = 0; i < totalData; i++, t++) data[i] = t & 1 ? 0x11 : 0xec
  const bLen = Math.floor(totalData / blocks)
  const dBlocks: Uint8Array[] = []
  const eBlocks: Uint8Array[] = []
  const out = new Uint8Array(totalData + blocks * ecPerBlock)
  for (let b = 0; b < blocks; b++) {
    const s = data.slice(b * bLen, (b + 1) * bLen)
    dBlocks.push(s)
    eBlocks.push(rsRemainder(s, ecPerBlock))
  }
  let idx = 0
  for (let i = 0; i < bLen; i++) for (let b = 0; b < blocks; b++) out[idx++] = dBlocks[b][i]
  for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < blocks; b++) out[idx++] = eBlocks[b][i]
  return out
}

function bch(val: number, shift: number, poly: number): number {
  let rem = val << shift
  for (let i = shift + 5; i >= shift; i--) if ((rem >>> i) & 1) rem ^= poly << (i - shift)
  return (val << shift) | rem
}

function buildMatrix(text: string): { size: number; modules: Uint8Array } {
  const bytes = new TextEncoder().encode(text)
  const entry = VERSIONS.find((v) => bytes.length + 2 <= v[2])
  if (!entry) {
    throw new RangeError(
      `QR payload too long: ${bytes.length} bytes (max ${MAX_BYTES} for ECC Level L version 8)`,
    )
  }
  const [version, size, totalData, ecPerBlock, blocks, align] = entry
  const modules = new Uint8Array(size * size)
  const reserved = new Uint8Array(size * size)
  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && c >= 0 && r < size && c < size) {
      modules[r * size + c] = dark ? 1 : 0
      reserved[r * size + c] = 1
    }
  }
  for (const [r0, c0] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ])
    for (let dr = -1; dr <= 7; dr++)
      for (let dc = -1; dc <= 7; dc++)
        set(
          r0 + dr,
          c0 + dc,
          dr >= 0 &&
            dr <= 6 &&
            dc >= 0 &&
            dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)),
        )
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  for (const r of align)
    for (const c of align)
      if (!reserved[r * size + c])
        for (let dr = -2; dr <= 2; dr++)
          for (let dc = -2; dc <= 2; dc++)
            set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
  for (let i = 0; i < 9; i++)
    if (i !== 6) {
      reserved[8 * size + i] = 1
      reserved[i * size + 8] = 1
    }
  for (let i = 0; i < 8; i++) {
    reserved[8 * size + (size - 1 - i)] = 1
    reserved[(size - 1 - i) * size + 8] = 1
  }
  set(size - 8, 8, true)
  if (version >= 7) {
    const vb = bch(version, 12, 0x1f25)
    for (let i = 0; i < 18; i++) {
      const b = Boolean((vb >>> i) & 1)
      const a = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      set(a, c, b)
      set(c, a, b)
    }
  }
  const cw = buildCodewords(bytes, totalData, ecPerBlock, blocks)
  for (let right = size - 1, bitIdx = 0, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5
    for (let v = 0; v < size; v++) {
      const r = up ? size - 1 - v : v
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (reserved[r * size + c]) continue
        const bi = bitIdx++
        const ci = bi >>> 3
        const bit = ci < cw.length && Boolean((cw[ci] >>> (7 - (bi & 7))) & 1)
        modules[r * size + c] = ((r + c) % 2 === 0 ? !bit : bit) ? 1 : 0
      }
    }
  }
  const fb = bch(0b01000, 10, 0x537) ^ 0x5412
  const f1 = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ]
  for (let i = 0; i < 15; i++) {
    const b = ((fb >>> (14 - i)) & 1) ? 1 : 0
    const a = f1[i]
    modules[a[0] * size + a[1]] =
      modules[(i < 8 ? 8 : size - 15 + i) * size + (i < 8 ? size - 1 - i : 8)] =
        b
  }
  return { size, modules }
}

function buildMatrixForText(text: string): { size: number; modules: Uint8Array } {
  const value = text.trim()
  if (!value) throw new RangeError('QR payload is empty')
  return buildMatrix(value)
}

/**
 * QR modules as a boolean matrix (rows top-to-bottom, true = dark module).
 * No quiet zone. Input is trimmed (as in Exact's qrSvgDataUri).
 * Throws RangeError on empty or over-capacity (>192 UTF-8 bytes) input.
 */
export function qrMatrix(text: string): boolean[][] {
  const { size, modules } = buildMatrixForText(text)
  const matrix: boolean[][] = []
  for (let r = 0; r < size; r++) {
    const row: boolean[] = []
    for (let c = 0; c < size; c++) row.push(modules[r * size + c] === 1)
    matrix.push(row)
  }
  return matrix
}

/**
 * SVG path data for the dark modules, one `M{x} {y}h1v1h-1z` per module,
 * offset by a 2-module quiet zone (Exact qr.ts:86-88). Pair with a
 * `viewBox="0 0 {size+4} {size+4}"` (size = matrix length).
 * Throws RangeError on empty or over-capacity input.
 */
export function qrSvgPath(text: string): string {
  const { size, modules } = buildMatrixForText(text)
  const quiet = 2
  let d = ''
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++)
      if (modules[r * size + c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`
  return d
}

/**
 * Exact parity: returns a data-URI SVG (white rounded rect + ink modules),
 * or '' for empty/blank input. Throws RangeError on over-capacity input
 * (Exact silently truncated instead — see header note).
 */
export function qrSvgDataUri(text: string): string {
  const value = text.trim()
  if (!value) return ''
  const { size, modules } = buildMatrix(value)
  const quiet = 2
  const dim = size + quiet * 2
  let d = ''
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++)
      if (modules[r * size + c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" rx="1.6" fill="#ffffff"/><path fill="#101a32" d="${d}"/></svg>`,
  )}`
}
