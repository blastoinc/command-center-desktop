'use strict';

// Byte-mode QR encoder for the short blasto:// login payloads. ECC level M.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

const mul = (a, b) => (a && b) ? EXP[LOG[a] + LOG[b]] : 0;

// Total codewords, ECC per block, group1 blocks, group1 data, group2 blocks, group2 data.
const VERSIONS = [
  null,
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44]
];

const ALIGN = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]
];

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= mul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, degree) {
  const gen = rsGenerator(degree);
  const ecc = new Array(degree).fill(0);
  for (const value of data) {
    const factor = value ^ ecc[0];
    ecc.shift();
    ecc.push(0);
    if (!factor) continue;
    for (let i = 0; i < degree; i++) ecc[i] ^= mul(gen[i + 1], factor);
  }
  return ecc;
}

function bitsToBytes(bits) {
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | (bits[i + j] || 0);
    bytes.push(value);
  }
  return bytes;
}

function dataCodewords(text, version) {
  const [, eccLen, g1, d1, g2, d2] = VERSIONS[version];
  const capacity = g1 * d1 + g2 * d2;
  const bytes = Buffer.from(String(text), 'utf8');
  const bits = [];
  const push = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const value of bytes) push(value, 8);
  const maxBits = capacity * 8;
  if (bits.length > maxBits) return;
  push(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = bitsToBytes(bits);
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 ? 0x11 : 0xec);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1; i++) {
    const block = data.slice(offset, offset + d1);
    offset += d1;
    blocks.push({data: block, ecc: rsEncode(block, eccLen)});
  }
  for (let i = 0; i < g2; i++) {
    const block = data.slice(offset, offset + d2);
    offset += d2;
    blocks.push({data: block, ecc: rsEncode(block, eccLen)});
  }
  const out = [];
  const maxData = Math.max(d1, d2);
  for (let i = 0; i < maxData; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < eccLen; i++) for (const block of blocks) out.push(block.ecc[i]);
  return out;
}

function sizeOf(version) {
  return 21 + (version - 1) * 4;
}

function inFinder(row, col, size) {
  return (row < 9 && col < 9) || (row < 9 && col >= size - 8) || (row >= size - 8 && col < 9);
}

function reserved(version) {
  const size = sizeOf(version);
  const mark = Array.from({length: size}, () => Array(size).fill(false));
  const paint = (row, col) => {
    if (row >= 0 && col >= 0 && row < size && col < size) mark[row][col] = true;
  };
  for (let i = 0; i < size; i++) {
    paint(6, i);
    paint(i, 6);
  }
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) paint(r, c);
  for (let r = 0; r < 9; r++) for (let c = size - 8; c < size; c++) paint(r, c);
  for (let r = size - 8; r < size; r++) for (let c = 0; c < 9; c++) paint(r, c);
  for (const row of ALIGN[version]) for (const col of ALIGN[version]) {
    if (inFinder(row, col, size)) continue;
    for (let r = row - 2; r <= row + 2; r++) for (let c = col - 2; c <= col + 2; c++) paint(r, c);
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      paint(i, size - 11 + j);
      paint(size - 11 + j, i);
    }
  }
  return mark;
}

function placeFinders(mod, size) {
  const draw = (row, col) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = row + r, cc = col + c;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
      const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      mod[rr][cc] = on ? 1 : 0;
    }
  };
  draw(0, 0);
  draw(0, size - 7);
  draw(size - 7, 0);
}

function placeAlign(mod, version) {
  const size = sizeOf(version);
  for (const row of ALIGN[version]) for (const col of ALIGN[version]) {
    if (inFinder(row, col, size)) continue;
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
      mod[row + r][col + c] = (Math.max(Math.abs(r), Math.abs(c)) !== 1) ? 1 : 0;
    }
  }
}

function maskBit(mask, row, col) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return (row * col) % 2 + (row * col) % 3 === 0;
    case 6: return ((row * col) % 2 + (row * col) % 3) % 2 === 0;
    default: return ((row + col) % 2 + (row * col) % 3) % 2 === 0;
  }
}

function formatBits(mask) {
  let data = (0b00 << 3) | mask; // ECC M
  let bits = data << 10;
  for (let i = 14; i >= 10; i--) if ((bits >> i) & 1) bits ^= 0b10100110111 << (i - 10);
  return ((data << 10) | bits) ^ 0b101010000010010;
}

function versionBits(version) {
  let bits = version << 12;
  for (let i = 17; i >= 12; i--) if ((bits >> i) & 1) bits ^= 0b1111100100101 << (i - 12);
  return (version << 12) | bits;
}

function placeFormat(mod, size, mask) {
  const bits = formatBits(mask);
  const set = (row, col, index) => { mod[row][col] = (bits >> index) & 1; };
  for (let i = 0; i < 6; i++) set(8, i, 14 - i);
  set(8, 7, 8);
  set(8, 8, 7);
  set(7, 8, 6);
  for (let i = 0; i < 6; i++) set(5 - i, 8, 5 - i);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, 14 - i);
  for (let i = 0; i < 8; i++) set(8, size - 8 + i, 7 - i);
  mod[size - 8][8] = 1;
}

function placeVersion(mod, version) {
  if (version < 7) return;
  const size = sizeOf(version);
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >> i) & 1;
    const row = Math.floor(i / 3), col = size - 11 + (i % 3);
    mod[row][col] = bit;
    mod[col][row] = bit;
  }
}

function placeData(mod, reservedMask, codewords, mask) {
  const size = mod.length;
  const bits = [];
  for (const value of codewords) for (let i = 7; i >= 0; i--) bits.push((value >> i) & 1);
  let index = 0, upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (reservedMask[row][c]) continue;
        const bit = bits[index++] || 0;
        mod[row][c] = maskBit(mask, row, c) ? bit ^ 1 : bit;
      }
    }
    upward = !upward;
  }
}

function penalty(mod) {
  const size = mod.length;
  let score = 0;
  const run = line => {
    let last = line[0], count = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === last) count++;
      else {
        if (count >= 5) score += count - 2;
        last = line[i];
        count = 1;
      }
    }
    if (count >= 5) score += count - 2;
  };
  for (let i = 0; i < size; i++) {
    run(mod[i]);
    run(mod.map(row => row[i]));
  }
  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
    const v = mod[r][c];
    if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) score += 3;
  }
  const pattern = [1, 0, 1, 1, 1, 0, 1];
  const has = (line, i) => pattern.every((bit, j) => line[i + j] === bit);
  for (let i = 0; i < size; i++) {
    const row = mod[i], col = mod.map(item => item[i]);
    for (let j = 0; j <= size - 7; j++) {
      if (has(row, j)) score += 40;
      if (has(col, j)) score += 40;
    }
  }
  let dark = 0;
  for (const row of mod) for (const cell of row) dark += cell;
  score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  return score;
}

function encode(text) {
  const value = String(text || '');
  let version = 1, codewords;
  for (; version < VERSIONS.length; version++) {
    codewords = dataCodewords(value, version);
    if (codewords) break;
  }
  if (!codewords) throw Error('qr');
  const size = sizeOf(version);
  const reservedMask = reserved(version);
  let best, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const mod = Array.from({length: size}, () => Array(size).fill(0));
    placeFinders(mod, size);
    for (let i = 8; i < size - 8; i++) {
      mod[6][i] = i % 2 === 0 ? 1 : 0;
      mod[i][6] = i % 2 === 0 ? 1 : 0;
    }
    placeAlign(mod, version);
    placeVersion(mod, version);
    placeFormat(mod, size, mask);
    placeData(mod, reservedMask, codewords, mask);
    const score = penalty(mod);
    if (score < bestScore) {
      bestScore = score;
      best = mod;
    }
  }
  return {size, modules: best, version};
}

function svg(text, scale = 6) {
  const {size, modules} = encode(text);
  const dim = (size + 8) * scale;
  let path = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (modules[r][c]) path += `M${(c + 4) * scale} ${(r + 4) * scale}h${scale}v${scale}h-${scale}z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img"><rect width="100%" height="100%" fill="#fff"/><path fill="#111" d="${path}"/></svg>`;
}

module.exports = {encode, svg};
