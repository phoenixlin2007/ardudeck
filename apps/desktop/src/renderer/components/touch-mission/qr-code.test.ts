import { describe, it, expect } from 'vitest';
import { computeFormatBitsM, encodeQrCode, gfMul } from './qr-code';

function evalPolyAtAlphaPow(codewords: number[], alphaPow: number): number {
  // Compute α^alphaPow in GF(256)
  let alpha = 1;
  for (let i = 0; i < alphaPow; i++) {
    alpha <<= 1;
    if (alpha & 0x100) alpha ^= 0x11d;
  }
  let acc = 0;
  for (const c of codewords) {
    acc = gfMul(acc, alpha) ^ c;
  }
  return acc;
}

describe('ISO/IEC 18004 QR code encoder', () => {
  it('matches ISO Table C.1 format bits for ECC level M', () => {
    // M + mask 0 -> 101010000010010 (0x5412)
    expect(computeFormatBitsM(0)).toBe(0x5412);
    // M + mask 1 -> 101000100100101 (0x5125)
    expect(computeFormatBitsM(1)).toBe(0x5125);
  });

  it('encodes LAN URLs cleanly with valid finders, timing, dark module, and zero RS syndrome', () => {
    const url = 'http://192.168.1.42:14580';
    const qr = encodeQrCode(url);

    // 25 bytes fits Version 2 (25x25, 1 block: 28 data + 16 ec = 44 codewords)
    expect(qr.version).toBe(2);
    expect(qr.size).toBe(25);
    expect(qr.modules.length).toBe(25 * 25);

    const at = (r: number, c: number) => qr.modules[r * qr.size + c]!;

    // Verify dark module at (size - 8, 8)
    expect(at(qr.size - 8, 8)).toBe(1);

    // Verify top-left finder center (3, 3) and outer corner (0, 0)
    expect(at(0, 0)).toBe(1);
    expect(at(3, 3)).toBe(1);
    expect(at(1, 1)).toBe(0);

    // Verify alternating timing pattern at row 6
    for (let c = 8; c < qr.size - 8; c++) {
      expect(at(6, c)).toBe(c % 2 === 0 ? 1 : 0);
    }

    // Verify format bits read back identically from Copy 1
    const copy1Coords: Array<[number, number]> = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5],
      [8, 7], [8, 8], [7, 8],
      [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    let readFormat = 0;
    for (const [r, c] of copy1Coords) {
      readFormat = (readFormat << 1) | at(r, c);
    }
    expect(readFormat).toBe(computeFormatBitsM(qr.mask));

    // Unmask and read back all 44 codewords of Version 2 Level M
    const reserved = new Uint8Array(qr.size * qr.size);
    const markRect = (r0: number, c0: number, r1: number, c1: number) => {
      for (let r = Math.max(0, r0); r <= Math.min(qr.size - 1, r1); r++) {
        for (let c = Math.max(0, c0); c <= Math.min(qr.size - 1, c1); c++) {
          reserved[r * qr.size + c] = 1;
        }
      }
    };
    markRect(0, 0, 8, 8);
    markRect(0, qr.size - 8, 8, qr.size - 1);
    markRect(qr.size - 8, 0, qr.size - 1, 8);
    markRect(16, 16, 20, 20); // V2 alignment at (18, 18)
    for (let i = 0; i < qr.size; i++) {
      reserved[6 * qr.size + i] = 1;
      reserved[i * qr.size + 6] = 1;
    }

    const maskPred = (m: number, r: number, c: number) => {
      switch (m) {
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
    };

    const bits: number[] = [];
    let upward = true;
    for (let col = qr.size - 1; col >= 1; col -= 2) {
      if (col === 6) col = 5;
      for (let step = 0; step < qr.size; step++) {
        const row = upward ? qr.size - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          const idx = row * qr.size + c;
          if (reserved[idx]) continue;
          const v = at(row, c) ^ (maskPred(qr.mask, row, c) ? 1 : 0);
          bits.push(v);
        }
      }
      upward = !upward;
    }

    const codewords: number[] = [];
    for (let i = 0; i < 44; i++) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
      codewords.push(byte);
    }

    // Verify Reed-Solomon syndromes at α^0 .. α^15 are ALL strictly 0!
    for (let root = 0; root < 16; root++) {
      expect(evalPolyAtAlphaPow(codewords, root)).toBe(0);
    }

    // Decode Byte mode payload back to exact original URL string!
    const mode = (codewords[0]! >> 4) & 0xf;
    const len = ((codewords[0]! & 0xf) << 4) | ((codewords[1]! >> 4) & 0xf);
    expect(mode).toBe(0b0100);
    expect(len).toBe(url.length);

    const decodedBytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      decodedBytes[i] = ((codewords[i + 1]! & 0xf) << 4) | ((codewords[i + 2]! >> 4) & 0xf);
    }
    expect(new TextDecoder().decode(decodedBytes)).toBe(url);
  });

  it('supports longer URLs across multi-block Versions 4-6', () => {
    const longUrl = 'http://ardudeck-macbook-pro-16.local:14580/?session=touch-mission-demo';
    const qr = encodeQrCode(longUrl);
    expect(qr.version).toBeGreaterThanOrEqual(4);
    expect(qr.size).toBe(17 + qr.version * 4);
  });
});
