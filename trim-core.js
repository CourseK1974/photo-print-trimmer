// トリミングの計算・拡大縮小(Lanczos)・JPEG の仕上げ(dpi と Exif の引き継ぎ)。
// 画面の部品は使わないので、Node でも試験できる。Exif の読み書きは exif-edit.js(Photo Exif Editor と同じもの)を使う
(function (root) {
  "use strict";
  const E = typeof module !== "undefined" ? require("./exif-edit.js") : root.ExifEdit;

  const APP_NAME = "DigiPriTrim";
  const DPI = 300;                                   // サイズ表に dpi が無い時の値(A3 と A3ノビは 254)
  const MIN_PERCENT = 25;                            // 残る面積は元の写真のこの割合(%)以上
  const MIN_AREA = MIN_PERCENT / 100 + 1e-6;         // 計算の誤差で下回らないよう、わずかに大きくする
  const MAX_SCALE = 4;                               // 拡大はここまで
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));

  // ---------------------------------------------------------------- 枠の計算
  // 写真 W×H に縦横比 a(幅÷高さ)の枠を置く時の、最大の枠と、縮められる下限(最大の枠に対する長さの割合)
  function limits(W, H, a) {
    const w = Math.min(W, H * a), h = w / a;
    const area = (w * h) / (W * H);
    return { w, h, area, ok: area >= MIN_AREA, min: Math.min(1, Math.sqrt(MIN_AREA / area)) };
  }
  // 中心 (cx, cy)・大きさの割合 k の枠を、制限と写真の端の内側に収める
  function cropRect(W, H, a, cx, cy, k) {
    const m = limits(W, H, a);
    k = clamp(k, m.min, 1);
    const w = m.w * k, h = m.h * k;
    const x = clamp(cx - w / 2, 0, W - w), y = clamp(cy - h / 2, 0, H - h);
    return { x, y, w, h, k, cx: x + w / 2, cy: y + h / 2, area: (w * h) / (W * H), atMin: k <= m.min + 1e-9 };
  }
  const scaleFor = (rect, outW, outH) => Math.max(outW / rect.w, outH / rect.h);

  // ---------------------------------------------------------------- Lanczos
  const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
  // 出力 outN 画素のそれぞれが、入力のどの画素をどの割合で使うか。範囲は入力の start から len 画素分
  function weights(outN, start, len, inN) {
    const scale = len / outN, fs = Math.max(scale, 1), sup = 3 * fs;
    const list = [];
    for (let i = 0; i < outN; i++) {
      const c = start + (i + 0.5) * scale;
      const lo = Math.max(0, Math.floor(c - sup + 0.5)), hi = Math.min(inN, Math.floor(c + sup + 0.5));
      const w = new Float32Array(hi - lo);
      let sum = 0;
      for (let j = lo; j < hi; j++) {
        const x = (j + 0.5 - c) / fs;
        const v = Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0;
        w[j - lo] = v; sum += v;
      }
      for (let j = 0; j < w.length; j++) w[j] /= sum;
      list.push({ lo, hi, w });
    }
    return list;
  }

  // 写真の rect の範囲を outW×outH にする。メモリを抑えるため横長の帯ごとに処理する(帯の継ぎ目は出ない)
  // read(x, y, w, h): 元の写真の一部の RGBA(Promise でもよい) / write(y, h, rgba): 仕上がりの帯 / step(割合): false を返すと中止
  async function resample({ W, H, rect, outW, outH, read, write, step }) {
    const wx = weights(outW, rect.x, rect.w, W), wy = weights(outH, rect.y, rect.h, H);
    const x0 = Math.min(...[wx[0].lo, wx[outW - 1].lo]), x1 = wx[outW - 1].hi, inW = x1 - x0;
    const band = clamp(Math.floor(768 / Math.max(1, rect.h / outH)), 16, 128);
    for (let top = 0; top < outH; top += band) {
      if (step && (await step(top / outH)) === false) return false;
      const n = Math.min(band, outH - top);
      const y0 = wy[top].lo, rows = wy[top + n - 1].hi - y0;
      const src = await read(x0, y0, inW, rows);
      const mid = new Float32Array(rows * outW * 3);
      for (let y = 0, m = 0; y < rows; y++) {
        const line = y * inW - x0;
        for (let x = 0; x < outW; x++, m += 3) {
          const { lo, w } = wx[x];
          let r = 0, g = 0, b = 0;
          for (let j = 0, p = (line + lo) * 4; j < w.length; j++, p += 4) {
            const k = w[j];
            r += src[p] * k; g += src[p + 1] * k; b += src[p + 2] * k;
          }
          mid[m] = r; mid[m + 1] = g; mid[m + 2] = b;
        }
      }
      const out = new Uint8ClampedArray(n * outW * 4);
      const acc = new Float32Array(outW * 3);
      for (let y = 0; y < n; y++) {
        const { lo, w } = wy[top + y];
        acc.fill(0);
        for (let j = 0; j < w.length; j++) {
          const k = w[j];
          for (let i = 0, p = (lo - y0 + j) * outW * 3; i < acc.length; i++, p++) acc[i] += mid[p] * k;
        }
        for (let x = 0, i = 0, q = y * outW * 4; x < outW; x++, q += 4) {
          out[q] = acc[i++]; out[q + 1] = acc[i++]; out[q + 2] = acc[i++]; out[q + 3] = 255;
        }
      }
      write(top, n, out);
    }
    return true;
  }

  // ---------------------------------------------------------------- 元の写真の Exif
  const ascii = (b, at, n) => String.fromCharCode.apply(null, b.subarray(at, at + n));
  const isHeic = (b) => b.length >= 12 && ascii(b, 4, 4) === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(ascii(b, 8, 4));

  // HEIC の中の Exif(TIFF 部分)。無ければ null
  function heicExif(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const boxes = (p, end) => {
      const list = [];
      while (p + 8 <= end) {
        let len = v.getUint32(p), head = 8;
        if (len === 1 && p + 16 <= end) { len = v.getUint32(p + 8) * 2 ** 32 + v.getUint32(p + 12); head = 16; }
        else if (len === 0) len = end - p;
        if (len < head || p + len > end) break;
        list.push({ type: ascii(b, p + 4, 4), at: p + head, end: p + len });
        p += len;
      }
      return list;
    };
    const meta = boxes(0, b.length).find((x) => x.type === "meta");
    if (!meta) return null;
    const inner = boxes(meta.at + 4, meta.end);
    const iinf = inner.find((x) => x.type === "iinf"), iloc = inner.find((x) => x.type === "iloc");
    if (!iinf || !iloc) return null;
    let id = null;
    for (const x of boxes(iinf.at + (b[iinf.at] === 0 ? 6 : 8), iinf.end)) {
      const ver = b[x.at];
      if (x.type !== "infe" || ver < 2) continue;
      const wide = ver === 2 ? 2 : 4;
      if (ascii(b, x.at + 4 + wide + 2, 4) === "Exif") { id = wide === 2 ? v.getUint16(x.at + 4) : v.getUint32(x.at + 4); break; }
    }
    if (id === null) return null;
    const ver = b[iloc.at];
    let p = iloc.at + 4;
    const sOff = b[p] >> 4, sLen = b[p] & 15, sBase = b[p + 1] >> 4, sIdx = ver ? b[p + 1] & 15 : 0;
    p += 2;
    const int = (n) => {
      let x = 0;
      for (let i = 0; i < n; i++) x = x * 256 + v.getUint8(p++);
      return x;
    };
    const count = int(ver < 2 ? 2 : 4);
    for (let i = 0; i < count; i++) {
      const item = int(ver < 2 ? 2 : 4);
      const method = ver ? int(2) & 15 : 0;
      int(2);
      const base = int(sBase), n = int(2), parts = [];
      for (let k = 0; k < n; k++) { int(sIdx); const off = int(sOff), len = int(sLen); parts.push([base + off, len]); }
      if (item !== id) continue;
      if (method !== 0 || parts.length !== 1) return null;
      const [at, len] = parts[0];
      if (len < 12 || at + len > b.length) return null;
      const skip = 4 + v.getUint32(at);
      return skip + 8 <= len ? b.slice(at + skip, at + len) : null;
    }
    return null;
  }

  async function sourceExif(bytes) {
    if (isHeic(bytes)) return heicExif(bytes);
    return (await E.readMetadata(bytes)).exif;
  }

  // ---------------------------------------------------------------- 仕上げ
  // 元の写真の Exif(無ければ新しく作る)を、トリミングした写真に合わせて直す。note: AI を使った記録(ソフト名の後ろに書く)
  function trimmedExif(old, width, height, note, dpi = DPI) {
    const little = !!(old && old.length) && old[0] === 0x49;
    const rational = (n) => {
      const d = new Uint8Array(8), v = new DataView(d.buffer);
      v.setUint32(0, n, little); v.setUint32(4, 1, little);
      return [5, 1, d];
    };
    return E.buildExif(old, {}, ({ set0, setX, drop0, dropX, short, long }) => {
      set0.set(0x0112, short(1));                    // 画素はもう正しい向き
      drop0.add(0x0100); drop0.add(0x0101);          // JPEG では使わない幅・高さ
      set0.set(0x011a, rational(dpi)); set0.set(0x011b, rational(dpi));
      set0.set(0x0128, short(2));                    // 単位はインチ
      const name = new TextEncoder().encode(APP_NAME + (note ? ` (${note})` : "") + "\0");
      set0.set(0x0131, [2, name.length, name]);
      setX.set(0xa002, long(width)); setX.set(0xa003, long(height));
      setX.set(0xa001, short(1));                    // 仕上がりは sRGB
      dropX.add(0xa005);                             // Adobe RGB などの目印
      return { clearNext: true };                    // トリミング前のサムネイル
    });
  }

  // ブラウザが作った JPEG の先頭を作り直す: JFIF(dpi) → Exif → 残り(ブラウザが付けた Exif は捨てる)
  function finishJpeg(jpeg, exif, dpi = DPI) {
    if (!E.isJpeg(jpeg)) throw new Error("JPEG を作れませんでした。");
    if (exif.length + 8 > 0xffff) throw new Error("Exif が大きすぎます。");
    const jfif = new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0]);
    const n = exif.length + 8;
    const parts = [jpeg.subarray(0, 2), jfif, new Uint8Array([0xff, 0xe1, n >> 8, n & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]), exif];
    let p = 2;
    while (p + 4 <= jpeg.length && jpeg[p] === 0xff && jpeg[p + 1] !== 0xda) {
      const end = p + 2 + ((jpeg[p + 2] << 8) | jpeg[p + 3]);
      if (jpeg[p + 1] !== 0xe0 && jpeg[p + 1] !== 0xe1) parts.push(jpeg.subarray(p, end));
      p = end;
    }
    if (jpeg[p] !== 0xff || jpeg[p + 1] !== 0xda) throw new Error("JPEG を作れませんでした。");
    parts.push(jpeg.subarray(p));
    const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
    let at = 0;
    parts.forEach((x) => { out.set(x, at); at += x.length; });
    return out;
  }

  const api = { APP_NAME, DPI, MIN_PERCENT, MAX_SCALE, limits, cropRect, scaleFor, weights, resample, isHeic, heicExif, sourceExif, trimmedExif, finishJpeg };
  if (typeof module !== "undefined") module.exports = api;
  else root.TrimCore = api;
})(this);
