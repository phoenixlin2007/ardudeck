/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1–6).
 * Covers URLs up to 106 UTF-8 bytes — ideal for LAN companion URLs like http://192.168.1.42:14580.
 */

interface VersionSpec {
  version: number;
  size: number;
  alignCenter: number | null;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
}

// ISO/IEC 18004 Table 9 — Error Correction Level M, Versions 1–6
const VERSIONS_M: readonly VersionSpec[] = [
  { version: 1, size: 21, alignCenter: null, dataCodewords: 16, ecPerBlock: 10, blocks: 1 },
  { version: 2, size: 25, alignCenter: 18, dataCodewords: 28, ecPerBlock: 16, blocks: 1 },
  { version: 3, size: 29, alignCenter: 22, dataCodewords: 44, ecPerBlock: 26, blocks: 1 },
  { version: 4, size: 33, alignCenter: 26, dataCodewords: 64, ecPerBlock: 18, blocks: 2 },
  { version: 5, size: 37, alignCenter: 30, dataCodewords: 86, ecPerBlock: 24, blocks: 2 },
  { version: 6, size: 41, alignCenter: 34, dataCodewords: 108, ecPerBlock: 16, blocks: 4 },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

export function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a]! + GF_LOG[b]!) % 255]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: number[] = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

export function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

/** BCH(15,5) format bits for ECC Level M (00) + mask (0..7), XOR 0x5412. */
export function computeFormatBitsM(mask: number): number {
  const data = mask & 0x7; // ECC M = 00 -> (0 << 3) | mask
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function placeFinder(modules: Uint8Array, reserved: Uint8Array, size: number, top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const isCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const idx = r * size + c;
      reserved[idx] = 1;
      modules[idx] = inOuter && (isBorder || isCore) ? 1 : 0;
    }
  }
}

function placeAlignment(modules: Uint8Array, reserved: Uint8Array, size: number, cr: number, cc: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = cr + dr;
      const c = cc + dc;
      const idx = r * size + c;
      reserved[idx] = 1;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[idx] = dist === 0 || dist === 2 ? 1 : 0;
    }
  }
}

function placeFormatBits(modules: Uint8Array, reserved: Uint8Array, size: number, format: number): void {
  const bit = (i: number) => (format >> i) & 1;

  // Copy 1 around top-left finder
  const copy1: Array<[number, number, number]> = [
    [8, 0, 14], [8, 1, 13], [8, 2, 12], [8, 3, 11], [8, 4, 10], [8, 5, 9],
    [8, 7, 8], [8, 8, 7], [7, 8, 6],
    [5, 8, 5], [4, 8, 4], [3, 8, 3], [2, 8, 2], [1, 8, 1], [0, 8, 0],
  ];
  for (const [r, c, b] of copy1) {
    const idx = r * size + c;
    reserved[idx] = 1;
    modules[idx] = bit(b);
  }

  // Copy 2 at bottom-left and top-right
  for (let i = 0; i < 7; i++) {
    const idx = (size - 1 - i) * size + 8;
    reserved[idx] = 1;
    modules[idx] = bit(14 - i);
  }
  for (let i = 0; i < 8; i++) {
    const idx = 8 * size + (size - 8 + i);
    reserved[idx] = 1;
    modules[idx] = bit(7 - i);
  }

  // Always-dark module at (size - 8, 8)
  const darkIdx = (size - 8) * size + 8;
  reserved[darkIdx] = 1;
  modules[darkIdx] = 1;
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;

  // Rule 1: runs of >= 5 identical modules in rows & columns
  for (let r = 0; r < size; r++) {
    let runColor = modules[r * size]!;
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = modules[r * size + c]!;
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[c]!;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = modules[r * size + c]!;
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of identical color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r * size + c]!;
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i]!;
  const pct = (dark * 100) / modules.length;
  const dev = Math.floor(Math.abs(pct - 50) / 5);
  penalty += dev * 10;

  return penalty;
}

export interface QrMatrix {
  version: number;
  size: number;
  mask: number;
  modules: Uint8Array;
}

/**
 * Encode a UTF-8 string into an ISO/IEC 18004 QR Code matrix (ECC Level M).
 */
export function encodeQrCode(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  // Byte mode overhead in Versions 1-9: 4-bit mode (0100) + 8-bit length = 12 bits;
  // plus 4-bit terminator = 16 bits = 2 bytes.
  const spec = VERSIONS_M.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) {
    throw new Error('QR payload exceeds supported Version 6 capacity'); // i18n-exempt
  }

  // Build bit buffer
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const totalDataBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    dataCodewords[i] = byte;
  }

  const PAD = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p ^= 1) {
    dataCodewords[i] = PAD[p]!;
  }

  // Split into equal RS blocks (all V1-V6 Level M have equal block sizes)
  const blockDataLen = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataCodewords.slice(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const finalBytes: number[] = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b]![i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b]![i]!);
  }

  const size = spec.size;
  const baseModules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);

  // Finder patterns + separators
  placeFinder(baseModules, reserved, size, 0, 0);
  placeFinder(baseModules, reserved, size, 0, size - 7);
  placeFinder(baseModules, reserved, size, size - 7, 0);

  // Alignment pattern (Versions 2-6 have a single non-overlapping center)
  if (spec.alignCenter !== null) {
    placeAlignment(baseModules, reserved, size, spec.alignCenter, spec.alignCenter);
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const val = i % 2 === 0 ? 1 : 0;
    const hIdx = 6 * size + i;
    if (!reserved[hIdx]) {
      reserved[hIdx] = 1;
      baseModules[hIdx] = val;
    }
    const vIdx = i * size + 6;
    if (!reserved[vIdx]) {
      reserved[vIdx] = 1;
      baseModules[vIdx] = val;
    }
  }

  // Reserve format area before placing data
  placeFormatBits(baseModules, reserved, size, 0);

  // Zigzag data bit placement
  const totalStreamBits = finalBytes.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        const idx = row * size + c;
        if (reserved[idx]) continue;
        let bitVal = 0;
        if (bitIdx < totalStreamBits) {
          bitVal = (finalBytes[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseModules[idx] = bitVal;
      }
    }
    upward = !upward;
  }

  // Try all 8 masks and choose lowest penalty
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestModules = new Uint8Array(size * size);

  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(baseModules);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!reserved[idx] && maskPredicate(mask, r, c)) {
          candidate[idx] = candidate[idx]! ^ 1;
        }
      }
    }
    placeFormatBits(candidate, reserved, size, computeFormatBitsM(mask));
    const penalty = evaluatePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    mask: bestMask,
    modules: bestModules,
  };
}
