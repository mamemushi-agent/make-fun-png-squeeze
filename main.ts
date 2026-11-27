// png-squeeze: lossless PNG re-encoder that squeezes 1280x720 RGBA screenshots
// to the smallest valid PNG it can, using only Node's standard library.
// Reads MAKEFUN_INPUT_DIR/<id>/image.png, writes MAKEFUN_OUTPUT_DIR/<id>/image.png.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync, constants } from 'node:zlib';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------- CRC32 (PNG chunk checksums) ----------
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ---------- PNG decoding (bit depth 8, non-interlaced, colour types 0/2/3/4/6) ----------
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');
  let pos = 8, width = 0, height = 0, colourType = 6, palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('bit depth not 8');
      colourType = data[9];
      if (data[12] !== 0) throw new Error('interlaced input not supported');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const ch = CHANNELS[colourType];
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const px = new Uint8Array(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[rp++];
    const rowOff = y * stride, prevOff = rowOff - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rp++];
      const a = x >= ch ? px[rowOff + x - ch] : 0;
      const b = y > 0 ? px[prevOff + x] : 0;
      const c = y > 0 && x >= ch ? px[prevOff + x - ch] : 0;
      let out;
      if (f === 0) out = v;
      else if (f === 1) out = v + a;
      else if (f === 2) out = v + b;
      else if (f === 3) out = v + ((a + b) >> 1);
      else out = v + paeth(a, b, c);
      px[rowOff + x] = out & 0xff;
    }
  }
  // Expand to RGBA.
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    if (colourType === 6) { rgba.set(px.subarray(i * 4, i * 4 + 4), o); }
    else if (colourType === 2) { rgba[o] = px[i * 3]; rgba[o + 1] = px[i * 3 + 1]; rgba[o + 2] = px[i * 3 + 2]; rgba[o + 3] = 255; }
    else if (colourType === 0) { const g = px[i]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255; }
    else if (colourType === 4) { const g = px[i * 2]; rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = px[i * 2 + 1]; }
    else { // palette
      const idx = px[i];
      rgba[o] = palette[idx * 3]; rgba[o + 1] = palette[idx * 3 + 1]; rgba[o + 2] = palette[idx * 3 + 2];
      rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { rgba, width, height };
}

// ---------- Image analysis and representation choice ----------
// Pick the smallest lossless colour model for the image: palette (type 3) when
// the image holds at most 256 distinct RGBA colours, grey (0) or grey+alpha (4)
// when every pixel has r == g == b, RGB (2) when fully opaque, else RGBA (6).
function analyse(rgba, width, height) {
  const n = width * height;
  const counts = new Map();
  let palettePossible = true;
  let allOpaque = true, allGrey = true;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], a = rgba[o + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (palettePossible) {
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (counts.size > 256) { palettePossible = false; counts.clear(); }
    }
  }
  return { counts, palettePossible, allOpaque, allGrey };
}

// Build every plausible lossless representation of the image. Grey images get
// the grey form first: palette indices ordered by frequency destroy the
// numeric locality that makes grey gradients filter well, while grey samples
// keep it. The palette form is still offered as a second candidate.
function buildRepresentations(rgba, width, height, info) {
  const reps = [];
  const n = width * height;
  if (info.allGrey && info.allOpaque) {
    const rows = new Uint8Array(n);
    for (let i = 0; i < n; i++) rows[i] = rgba[i * 4];
    reps.push({ colourType: 0, bpp: 1, rows, plte: null, trns: null });
  } else if (info.allGrey) {
    const rows = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { rows[i * 2] = rgba[i * 4]; rows[i * 2 + 1] = rgba[i * 4 + 3]; }
    reps.push({ colourType: 4, bpp: 2, rows, plte: null, trns: null });
  }
  if (info.palettePossible) reps.push(paletteRep(rgba, width, height, info));
  if (reps.length === 0) {
    if (info.allOpaque) {
      const rows = new Uint8Array(n * 3);
      for (let i = 0; i < n; i++) {
        rows[i * 3] = rgba[i * 4]; rows[i * 3 + 1] = rgba[i * 4 + 1]; rows[i * 3 + 2] = rgba[i * 4 + 2];
      }
      reps.push({ colourType: 2, bpp: 3, rows, plte: null, trns: null });
    } else {
      reps.push({ colourType: 6, bpp: 4, rows: rgba, plte: null, trns: null });
    }
  }
  return reps;
}
function paletteRep(rgba, width, height, info) {
  const n = width * height;
  // Palette: entries with alpha < 255 first (keeps tRNS short), then by
  // descending frequency so common colours get low indices.
  const entries = [...info.counts.entries()].sort((x, y) => {
    const xa = x[0] & 0xff, ya = y[0] & 0xff;
    const xt = xa < 255 ? 0 : 1, yt = ya < 255 ? 0 : 1;
    if (xt !== yt) return xt - yt;
    return y[1] - x[1];
  });
  const indexOf = new Map();
  const plte = Buffer.alloc(entries.length * 3);
  let maxTransIndex = -1;
  entries.forEach(([key], idx) => {
    indexOf.set(key, idx);
    plte[idx * 3] = (key >>> 24) & 0xff;
    plte[idx * 3 + 1] = (key >>> 16) & 0xff;
    plte[idx * 3 + 2] = (key >>> 8) & 0xff;
    if ((key & 0xff) < 255) maxTransIndex = idx;
  });
  let trns = null;
  if (maxTransIndex >= 0) {
    trns = Buffer.alloc(maxTransIndex + 1, 255);
    entries.forEach(([key], idx) => { if (idx <= maxTransIndex) trns[idx] = key & 0xff; });
  }
  const rows = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const key = ((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0;
    rows[i] = indexOf.get(key);
  }
  return { colourType: 3, bpp: 1, rows, plte, trns };
}

// ---------- Filtering ----------
// Produce a filtered scanline stream (filter byte + filtered bytes per row).
// Adaptive modes pick each row's filter by a cost estimate: 'msad' (sum of
// absolute signed byte values), 'entropy' (histogram bit estimate), 'pairs'
// (fewest distinct neighbouring byte pairs). A numeric mode fixes that filter
// for every row.
const PAIR_STAMP = new Int32Array(65536);
let pairStampCur = 0;
function filterStream(rows, width, height, bpp, mode) {
  const rowBytes = width * bpp;
  const out = new Uint8Array(height * (rowBytes + 1));
  const cand = new Uint8Array(rowBytes);
  const hist = new Int32Array(256);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes, prevOff = rowOff - rowBytes;
    const outOff = y * (rowBytes + 1);
    if (typeof mode === 'number') {
      applyFilter(cand, rows, rowOff, rows, prevOff, y, rowBytes, bpp, mode);
      out[outOff] = mode;
      out.set(cand, outOff + 1);
      continue;
    }
    let bestType = 0, bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      applyFilter(cand, rows, rowOff, rows, prevOff, y, rowBytes, bpp, f);
      let score;
      if (mode === 'msad') {
        let s = 0;
        for (let x = 0; x < rowBytes; x++) { const v = cand[x]; s += v < 128 ? v : 256 - v; }
        score = s;
      } else if (mode === 'pairs') {
        pairStampCur++;
        let distinct = 0, prevByte = 0;
        for (let x = 0; x < rowBytes; x++) {
          const key = (prevByte << 8) | cand[x];
          if (PAIR_STAMP[key] !== pairStampCur) { PAIR_STAMP[key] = pairStampCur; distinct++; }
          prevByte = cand[x];
        }
        score = distinct;
      } else {
        hist.fill(0);
        for (let x = 0; x < rowBytes; x++) hist[cand[x]]++;
        let bits = 0;
        for (let v = 0; v < 256; v++) { const c = hist[v]; if (c > 0) bits += c * Math.log2(rowBytes / c); }
        score = bits;
      }
      if (score < bestScore) { bestScore = score; bestType = f; }
    }
    applyFilter(cand, rows, rowOff, rows, prevOff, y, rowBytes, bpp, bestType);
    out[outOff] = bestType;
    out.set(cand, outOff + 1);
  }
  return out;
}
function applyFilter(out, row, rowOff, prev, prevOff, y, rowBytes, bpp, f) {
  for (let x = 0; x < rowBytes; x++) {
    const v = row[rowOff + x];
    const a = x >= bpp ? row[rowOff + x - bpp] : 0;
    const b = y > 0 ? prev[prevOff + x] : 0;
    const c = y > 0 && x >= bpp ? prev[prevOff + x - bpp] : 0;
    let pred = 0;
    if (f === 1) pred = a;
    else if (f === 2) pred = b;
    else if (f === 3) pred = (a + b) >> 1;
    else if (f === 4) pred = paeth(a, b, c);
    out[x] = (v - pred) & 0xff;
  }
}

// ---------- PNG assembly and compression trials ----------
function assemblePng(width, height, rep, idatData) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = rep.colourType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (rep.plte) parts.push(chunk('PLTE', rep.plte));
  if (rep.trns) parts.push(chunk('tRNS', rep.trns));
  parts.push(chunk('IDAT', idatData));
  parts.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// Screen candidate streams with a real deflate at level 6 and keep the best
// few for the level-9 trials. A cheap entropy estimate cannot rank the
// candidates: unfiltered rows look terrible by entropy yet often deflate
// smallest, because LZ77 matches repeat at the row stride. Deterministic:
// the screen depends only on the image bytes.
function squeeze(rgba, width, height) {
  const info = analyse(rgba, width, height);
  const reps = buildRepresentations(rgba, width, height, info);
  const modes = ['msad', 'entropy', 'pairs', 0, 1, 2, 3, 4];
  const screened = [];
  for (const rep of reps) {
    for (const mode of modes) {
      const stream = filterStream(rep.rows, width, height, rep.bpp, mode);
      screened.push({ rep, stream, size: deflateSync(stream, { level: 6 }).length });
    }
  }
  screened.sort((a, b) => a.size - b.size);
  let best = null;
  const consider = (rep, stream, opts) => {
    const png = assemblePng(width, height, rep, deflateSync(stream, opts));
    if (!best || png.length < best.length) best = png;
  };
  const top = screened.slice(0, 2);
  for (const c of top) consider(c.rep, c.stream, { level: 9, memLevel: 9 });
  if (top.length > 0) consider(top[0].rep, top[0].stream, { level: 9, memLevel: 9, strategy: constants.Z_FILTERED });
  return best;
}

// ---------- Main ----------
for (const id of readdirSync(INPUT_DIR).sort()) {
  const src = readFileSync(join(INPUT_DIR, id, 'image.png'));
  const { rgba, width, height } = decodePng(src);
  const out = squeeze(rgba, width, height);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'image.png'), out);
}
