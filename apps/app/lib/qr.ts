// Zero-dependency ISO/IEC 18004 QR code encoder (Byte mode, ECC Level L, Versions 1-8).

const VERSIONS: ReadonlyArray<readonly [number, number, number, number, readonly number[]]> = [
  [1, 21, 19, 7, []],
  [2, 25, 34, 10, [6, 18]],
  [3, 29, 55, 15, [6, 22]],
  [4, 33, 80, 20, [6, 26]],
  [5, 37, 108, 26, [6, 30]],
  [6, 41, 136, 18, [6, 34]],
  [7, 45, 156, 20, [6, 22, 38]],
  [8, 49, 194, 24, [6, 24, 42]],
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  GF_EXP[i] = GF_EXP[i + 255] = x
  GF_LOG[x] = i
  x = x & 0x80 ? (x << 1) ^ 0x11d : x << 1
}

const gfMul = (a: number, b: number) => (a && b ? GF_EXP[GF_LOG[a]! + GF_LOG[b]!]! : 0)

function rsEncode(data: Uint8Array, ecLen: number): Uint8Array {
  let gen = new Uint8Array([1])
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(gen.length + 1)
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j]!
      next[j + 1] ^= gfMul(gen[j]!, GF_EXP[i]!)
    }
    gen = next
  }
  const out = new Uint8Array(ecLen)
  for (const byte of data) {
    const factor = byte ^ out[0]!
    out.copyWithin(0, 1)
    out[ecLen - 1] = 0
    if (factor) for (let j = 0; j < ecLen; j++) out[j] ^= gfMul(gen[j + 1]!, factor)
  }
  return out
}

function bch(val: number, shift: number, poly: number): number {
  let d = val << shift
  const top = 31 - Math.clz32(poly)
  while (31 - Math.clz32(d) >= top) d ^= poly << (31 - Math.clz32(d) - top)
  return (val << shift) | d
}

export type QrVector = { size: number; path: string }

export function encodeQrVector(text: string): QrVector | null {
  if (!text) return null
  const bytes = new TextEncoder().encode(text)
  const spec = VERSIONS.find((v) => bytes.length + 2 <= v[2])
  if (!spec) return null
  const [ver, n, dataCap, ecPerBlock, aligns] = spec
  const blocks = ver >= 6 ? 2 : 1

  const data = new Uint8Array(dataCap)
  let bitPos = 0
  const writeBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--, bitPos++) {
      if ((val >> i) & 1) data[bitPos >> 3] |= 1 << (7 - (bitPos & 7))
    }
  }
  writeBits(0b0100, 4)
  writeBits(bytes.length, 8)
  for (const b of bytes) writeBits(b, 8)
  bitPos = Math.min(dataCap * 8, Math.ceil((bitPos + Math.min(4, dataCap * 8 - bitPos)) / 8) * 8)
  for (let i = bitPos >> 3, p = 0; i < dataCap; i++, p++) data[i] = p & 1 ? 0x11 : 0xec

  const perBlock = dataCap / blocks
  const dBlocks = Array.from({ length: blocks }, (_, b) =>
    data.subarray(b * perBlock, (b + 1) * perBlock),
  )
  const eBlocks = dBlocks.map((b) => rsEncode(b, ecPerBlock))
  const codewords: number[] = []
  for (let i = 0; i < perBlock; i++) for (const b of dBlocks) codewords.push(b[i]!)
  for (let i = 0; i < ecPerBlock; i++) for (const b of eBlocks) codewords.push(b[i]!)

  const mod = new Int8Array(n * n)
  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < n && c >= 0 && c < n) mod[r * n + c] = dark ? 1 : -1
  }
  for (const [tr, tc] of [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ] as const) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6
        set(
          tr + r,
          tc + c,
          inside &&
            (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)),
        )
      }
    }
  }
  for (let i = 8; i < n - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  for (const ar of aligns) {
    for (const ac of aligns) {
      if ((ar < 9 && ac < 9) || (ar < 9 && ac > n - 9) || (ar > n - 9 && ac < 9)) continue
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) set(ar + r, ac + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
      }
    }
  }
  const fmt = bch(0b01000, 10, 0x537) ^ 0x5412
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >> i) & 1) === 1
    set(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, bit)
    set(8, i < 8 ? n - 1 - i : i < 9 ? 15 - i : 14 - i, bit)
  }
  set(n - 8, 8, true)
  if (ver >= 7) {
    const vb = bch(ver, 12, 0x1f25)
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >> i) & 1) === 1
      set(Math.floor(i / 3), n - 11 + (i % 3), bit)
      set(n - 11 + (i % 3), Math.floor(i / 3), bit)
    }
  }

  for (let col = n - 1, bi = 0, up = true; col > 0; col -= 2, up = !up) {
    if (col === 6) col--
    for (let k = 0; k < n; k++) {
      const row = up ? n - 1 - k : k
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx
        if (mod[row * n + c]) continue
        const byteIdx = bi >> 3
        const bit =
          byteIdx < codewords.length && ((codewords[byteIdx]! >> (7 - (bi & 7))) & 1) === 1
        bi++
        set(row, c, bit !== ((row + c) % 2 === 0))
      }
    }
  }

  const quiet = 2
  const parts: string[] = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++)
      if (mod[r * n + c] === 1) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
  }
  return { size: n + quiet * 2, path: parts.join('') }
}
