// JPEG・PNG の撮影情報(Exif・XMP)を読み書きする(画像データは再圧縮しない)。
// Windows 版 Photo Checker の exif_tools.py と同じ項目・同じ入力の決まりにしてある。
// XMP の部分はブラウザの DOMParser を使う(Node では Exif の部分だけ試験できる)。
(function (root) {
  "use strict";
  const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  const ascii = (b, at, n) => String.fromCharCode.apply(null, b.subarray(at, at + n));
  const startsWith = (b, at, s) => at + s.length <= b.length && ascii(b, at, s.length) === s;
  const utf8 = new TextEncoder();
  const fail = (msg) => { const e = new Error(msg); e.exifEdit = true; return e; };

  const JPEG_EXIF = "Exif\0\0";
  const JPEG_XMP = "http://ns.adobe.com/xap/1.0/\0";
  const PNG_XMP_KEY = "XML:com.adobe.xmp";

  // ---------------------------------------------------------------- 形式
  function notSupported(b) {
    const brand = b.length >= 12 && ascii(b, 4, 4) === "ftyp" ? ascii(b, 8, 4) : "";
    let kind = "";
    if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") kind = "WebP";
    else if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) kind = "HEIC";
    else if (/^avi[fs]$/.test(brand)) kind = "AVIF";
    else if (b.length >= 3 && ascii(b, 0, 3) === "GIF") kind = "GIF";
    else if (isTiff(b)) kind = "RAW・TIFF";
    return fail((kind ? `${kind} 形式の写真です。` : "") + "書き込めるのは JPEG と PNG の写真です。");
  }

  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const isPng = (b) => b.length >= 8 && PNG_SIG.every((x, i) => b[i] === x);
  const isJpeg = (b) => b.length >= 2 && b[0] === 0xff && b[1] === 0xd8;
  // TIFF の作りのファイル(iPhone の ProRAW などの DNG、一部のカメラの RAW)。撮影情報を読むだけに使う
  const isTiff = (b) => b.length >= 8 && (ascii(b, 0, 4) === "II*\0" || ascii(b, 0, 4) === "MM\0*");

  // ---------------------------------------------------------------- JPEG
  // 画像データより前の区切り(セグメント)の一覧
  function segments(b) {
    if (!isJpeg(b)) throw notSupported(b);
    const list = [];
    let p = 2;
    while (p + 2 <= b.length) {
      if (b[p] !== 0xff) throw fail("JPEG の作りが壊れています。");
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker === 0xda || marker === 0xd9) return { list, data: p };   // 画像データの始まり
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        list.push({ marker, start: p, end: p + 2 }); p += 2; continue;
      }
      if (p + 4 > b.length) break;
      const len = (b[p + 2] << 8) | b[p + 3];
      if (len < 2 || p + 2 + len > b.length) throw fail("JPEG の作りが壊れています。");
      list.push({ marker, start: p, end: p + 2 + len });
      p += 2 + len;
      if (list.length > 10000) throw fail("JPEG の中に異常に多くの情報が入っています。");
    }
    throw fail("JPEG ファイルが途中で終わっています。");
  }
  const isExifSeg = (b, s) => s.marker === 0xe1 && startsWith(b, s.start + 4, JPEG_EXIF);
  const isXmpSeg = (b, s) => s.marker === 0xe1 && startsWith(b, s.start + 4, JPEG_XMP);

  // ---------------------------------------------------------------- PNG
  let crcTable = null;
  function crc32(b, c = 0xffffffff) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let x = n;
        for (let k = 0; k < 8; k++) x = x & 1 ? 0xedb88320 ^ (x >>> 1) : x >>> 1;
        crcTable[n] = x >>> 0;
      }
    }
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8);
    return c;
  }
  const crcDone = (c) => (c ^ 0xffffffff) >>> 0;

  // チャンクの一覧。長さ・種類・検査値(CRC)・終わりの印(IEND)を確かめる
  function pngChunks(b) {
    const list = [];
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = 8;
    while (p + 12 <= b.length) {
      const len = v.getUint32(p);
      const type = ascii(b, p + 4, 4);
      const end = p + 12 + len;
      if (!/^[A-Za-z]{4}$/.test(type) || len > 0x7fffffff || end > b.length) throw fail("PNG の作りが壊れています。");
      if (crcDone(crc32(b.subarray(p + 4, p + 8 + len))) !== v.getUint32(p + 8 + len)) {
        throw fail(`PNG ファイルが壊れています(${type} の検査値が合いません)。`);
      }
      list.push({ type, start: p, data: p + 8, dataEnd: p + 8 + len, end });
      if (type === "IEND") {
        if (list[0].type !== "IHDR" || list[0].dataEnd - list[0].data !== 13) throw fail("PNG の作りが壊れています。");
        if (!list.some((c) => c.type === "IDAT")) throw fail("PNG の画像データが見つかりません。");
        return list;
      }
      p = end;
    }
    throw fail("PNG ファイルが途中で終わっています(終わりの印がありません)。");
  }
  function pngChunk(type, data) {
    const c = new Uint8Array(data.length + 12);
    const v = new DataView(c.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
    c.set(data, 8);
    v.setUint32(8 + data.length, crcDone(crc32(c.subarray(4, 8 + data.length))));
    return c;
  }
  // iTXt の(キーワード, 圧縮されているか, 文字のバイト列)
  function itxt(b, c) {
    const d = b.subarray(c.data, c.dataEnd);
    let p = d.indexOf(0);
    if (p < 0) return null;
    const key = ascii(d, 0, p);
    if (key !== PNG_XMP_KEY) return { key };
    const bad = () => fail("PNG の中の XMP の作りが読めないため、書き込みを中止しました。");
    if (p + 3 > d.length) throw bad();
    const flag = d[p + 1], method = d[p + 2];
    if (flag > 1 || (flag === 1 && method !== 0)) throw bad();
    const compressed = flag === 1;
    p += 3;
    for (let i = 0; i < 2; i++) {                     // 言語・訳したキーワード
      const q = d.indexOf(0, p);
      if (q < 0) throw bad();
      p = q + 1;
    }
    return { key, compressed, text: d.subarray(p) };
  }
  async function inflate(bytes) {
    if (typeof DecompressionStream === "undefined") throw fail("この写真の XMP は圧縮されていて、このブラウザでは読めません。");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    const reader = stream.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 16 << 20) { await reader.cancel(); throw fail("PNG の中の文字情報(XMP)が異常に大きいため、中止しました。"); }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    parts.forEach((x) => { out.set(x, at); at += x.length; });
    return out;
  }
  const pngTiff = (t) => (t.length >= 6 && ascii(t, 0, 6) === "Exif\0\0" ? t.subarray(6) : t);

  // ---------------------------------------------------------------- 画像の中の Exif・XMP
  // 戻り値: { kind, exif: TIFF 部分 or null, xmp: 文字 or null }
  async function readMetadata(bytes) {
    let exif = null, xmp = null;
    if (isTiff(bytes)) return { kind: "RAW", exif: rawExif(bytes), xmp: null };
    if (isPng(bytes)) {
      for (const c of pngChunks(bytes)) {
        if (c.type === "eXIf" && !exif) exif = pngTiff(bytes.subarray(c.data, c.dataEnd));
        else if (c.type === "iTXt" && xmp === null) {
          const t = itxt(bytes, c);
          if (t && t.key === PNG_XMP_KEY) xmp = decodeUtf8(t.compressed ? await inflate(t.text) : t.text);
        }
      }
      return { kind: "PNG", exif, xmp };
    }
    const { list } = segments(bytes);
    for (const s of list) {
      if (!exif && isExifSeg(bytes, s)) exif = bytes.subarray(s.start + 10, s.end);
      else if (xmp === null && isXmpSeg(bytes, s)) xmp = decodeUtf8(bytes.subarray(s.start + 4 + JPEG_XMP.length, s.end));
    }
    return { kind: "JPEG", exif, xmp };
  }

  // ---------------------------------------------------------------- TIFF(Exif の中身)を読む
  function tiffView(t) {
    if (t.length < 8) throw fail("Exif が壊れています。");
    const little = t[0] === 0x49 && t[1] === 0x49;
    if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) throw fail("Exif が壊れています。");
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    if (v.getUint16(2, little) !== 42) throw fail("Exif が壊れています。");
    return { little, v, u16: (o) => v.getUint16(o, little), u32: (o) => v.getUint32(o, little) };
  }

  function readIfd(t, r, offset) {
    if (offset < 8 || offset + 2 > t.length) throw fail("Exif が壊れています。");
    const count = r.u16(offset);
    const end = offset + 2 + count * 12;
    if (end + 4 > t.length) throw fail("Exif が壊れています。");
    const entries = [];
    for (let i = 0; i < count; i++) {
      const at = offset + 2 + i * 12;
      const type = r.u16(at + 2);
      const count1 = r.u32(at + 4);
      const size = (SIZES[type] || 0) * count1;
      const valueAt = size > 4 ? r.u32(at + 8) : at + 8;
      entries.push({ tag: r.u16(at), type, count: count1, size, at, valueAt });
    }
    return { offset, end: end + 4, entries, next: r.u32(end) };
  }
  const inside = (t, e) => e.size > 0 && e.size <= 1 << 20 && e.valueAt + e.size <= t.length;

  function decodeUtf8(b) {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); }
    catch (e) { return String.fromCharCode.apply(null, b); }   // UTF-8 でなければ 1 バイト 1 文字
  }

  // 1 つの欄の値。文字は文字列、数は数(個数が 2 以上なら配列)、分数は { n: 分子, d: 分母 }
  function entryValue(t, r, e) {
    if (!inside(t, e)) return undefined;
    const at = e.valueAt;
    if (e.type === 2) {
      let b = t.subarray(at, at + e.size);
      const z = b.indexOf(0);
      if (z >= 0) b = b.subarray(0, z);   // 最初の \0 まで(著作権の「撮影者\0編集者」は撮影者側だけ)
      return decodeUtf8(b).trim();
    }
    if (e.type === 1 || e.type === 7) return t.slice(at, at + e.size);
    const out = [];
    for (let i = 0; i < e.count; i++) {
      const o = at + i * SIZES[e.type];
      if (e.type === 3) out.push(r.u16(o));
      else if (e.type === 8) out.push(r.v.getInt16(o, r.little));
      else if (e.type === 4) out.push(r.u32(o));
      else if (e.type === 9) out.push(r.v.getInt32(o, r.little));
      else if (e.type === 5) out.push({ n: r.u32(o), d: r.u32(o + 4) });
      else if (e.type === 10) out.push({ n: r.v.getInt32(o, r.little), d: r.v.getInt32(o + 4, r.little) });
      else return undefined;
    }
    return out.length === 1 ? out[0] : out;
  }

  // 戻り値: { ifd0: {タグ: 値}, exif: {...}, gps: {...} }
  function readTags(tiff) {
    const res = { ifd0: {}, exif: {}, gps: {} };
    if (!tiff) return res;
    const r = tiffView(tiff);
    const ifd0 = readIfd(tiff, r, r.u32(4));
    const fill = (ifd, into) => ifd.entries.forEach((e) => { into[e.tag] = entryValue(tiff, r, e); });
    fill(ifd0, res.ifd0);
    const ex = ifd0.entries.find((e) => e.tag === 0x8769);
    if (ex) fill(readIfd(tiff, r, r.u32(ex.at + 8)), res.exif);
    const gps = ifd0.entries.find((e) => e.tag === 0x8825);
    if (gps) {
      try { fill(readIfd(tiff, r, r.u32(gps.at + 8)), res.gps); } catch (e) { /* 位置情報だけ壊れている時は省く */ }
    }
    return res;
  }

  // ---------------------------------------------------------------- RAW(DNG)から撮影情報だけを取り出す
  // DNG はファイル全体が TIFF なので、撮影情報の欄(IFD0 の一部・Exif・位置情報)だけで小さな TIFF を組み直す。
  // RAW 本体・プレビュー画像・色の変換表などは入れない。値のバイトは元の並び(II/MM)のまま写す
  const RAW_IFD0 = [0x010e, 0x010f, 0x0110, 0x0112, 0x011a, 0x011b, 0x0128, 0x0131, 0x0132, 0x013b, 0x8298];
  function rawExif(b) {
    const r = tiffView(b);
    // 一覧の欄の数が多すぎるものは壊れているとみなす(壊れた RAW で重くならないように、読む前に数を確かめる)
    const readRawIfd = (offset) => {
      if (offset + 2 <= b.length && r.u16(offset) > 1000) throw fail("この RAW の撮影情報が壊れています。");
      return readIfd(b, r, offset);
    };
    const ifd0 = readRawIfd(r.u32(4));
    // 同じ欄が 2 つある時は最初のほうだけ使う
    const take = (ifd, keep) => {
      const seen = new Set();
      return ifd.entries
        .filter((e) => keep(e) && SIZES[e.type] && e.size > 0 && e.size <= 0xffff && e.valueAt + e.size <= b.length)
        .filter((e) => !seen.has(e.tag) && seen.add(e.tag))
        .map((e) => ({ tag: e.tag, type: e.type, count: e.count, data: b.subarray(e.valueAt, e.valueAt + e.size) }));
    };
    const sub = (tag) => {
      const e = ifd0.entries.find((x) => x.tag === tag);
      if (!e) return null;
      const offset = r.u32(e.at + 8);
      if (offset + 2 <= b.length && r.u16(offset) > 1000) throw fail("この RAW の撮影情報が壊れています。");
      try { return readIfd(b, r, offset); } catch (er) { return null; }
    };
    const list0 = take(ifd0, (e) => RAW_IFD0.includes(e.tag));
    const exIfd = sub(0x8769), gpsIfd = sub(0x8825);
    // メーカーノートは、中の位置がメーカーノート自身からの距離で書かれているもの(iPhone・ニコン)だけ移す。
    // ほかのメーカーのものはファイルの先頭からの位置で書かれていて、組み直すと壊れるので外す
    const selfContained = (e) => {
      const head = ascii(b, e.valueAt, Math.min(10, e.size));
      return head.startsWith("Apple iOS") || head.startsWith("Nikon\0\x02");
    };
    const listX = exIfd ? take(exIfd, (e) => e.tag !== 0xa005 && (e.tag !== 0x927c || selfContained(e))) : [];
    const listG = gpsIfd ? take(gpsIfd, () => true) : [];
    if (!list0.length && !listX.length && !listG.length) return null;
    // JPEG の Exif で必ずある決まりの欄が RAW には無いので、足しておく(値は JPEG の標準)
    const add = (l, tag, type, data) => { if (!l.some((e) => e.tag === tag)) l.push({ tag, type, count: type === 3 ? 1 : data.length, data: new Uint8Array(data) }); };
    add(list0, 0x0213, 3, r.little ? [1, 0] : [0, 1]);                  // YCbCrPositioning: 中央
    if (listX.length) add(listX, 0x9101, 7, [1, 2, 3, 0]);              // ComponentsConfiguration: Y Cb Cr
    if (listG.length) add(listG, 0x0000, 1, [2, 3, 0, 0]);              // GPSVersionID: 2.3(測位誤差の欄に必要)
    const ifds = [list0];
    // Exif・位置情報の一覧を指す欄。to に指す先の一覧を持たせ、書く時にその一覧の位置を入れる
    if (listX.length) { list0.push({ tag: 0x8769, type: 4, count: 1, data: null, to: listX }); ifds.push(listX); }
    if (listG.length) { list0.push({ tag: 0x8825, type: 4, count: 1, data: null, to: listG }); ifds.push(listG); }
    ifds.forEach((l) => l.sort((x, y) => x.tag - y.tag));
    // 大きさ: 見出し 8 + 一覧(2 + 12n + 4) + 4 バイトを超える値(偶数の位置にそろえる)
    let size = 8;
    ifds.forEach((l) => { size += 6 + 12 * l.length; l.forEach((e) => { if (e.data && e.data.length > 4) size += e.data.length + (e.data.length & 1); }); });
    if (size > 0xfff0) throw fail("この RAW の撮影情報が大きすぎて移せません。");
    const out = new Uint8Array(size), v = new DataView(out.buffer), little = r.little;
    out.set(b.subarray(0, 4));
    v.setUint32(4, 8, little);
    const at = [];
    let p = 8;
    ifds.forEach((l) => { at.push(p); p += 6 + 12 * l.length; });
    let data = p;
    ifds.forEach((l, k) => {
      let q = at[k];
      v.setUint16(q, l.length, little); q += 2;
      l.forEach((e) => {
        v.setUint16(q, e.tag, little); v.setUint16(q + 2, e.type, little); v.setUint32(q + 4, e.count, little);
        if (e.to) v.setUint32(q + 8, at[ifds.indexOf(e.to)], little);
        else if (e.data.length <= 4) out.set(e.data, q + 8);
        else { v.setUint32(q + 8, data, little); out.set(e.data, data); data += e.data.length + (e.data.length & 1); }
        q += 12;
      });
      v.setUint32(q, 0, little);
    });
    return out;
  }

  // ---------------------------------------------------------------- 表示用の撮影情報
  const PROGRAMS = { 1: "マニュアル", 2: "プログラム", 3: "絞り優先", 4: "シャッター優先",
    5: "クリエイティブ（被写界深度優先）", 6: "アクション（高速シャッター優先）", 7: "ポートレート", 8: "風景" };
  const EXPOSURE_MODES = { 0: "オート", 1: "マニュアル", 2: "オートブラケット" };
  const METERING = { 1: "平均測光", 2: "中央重点測光", 3: "スポット測光", 4: "マルチスポット測光",
    5: "評価（分割）測光", 6: "部分測光", 255: "その他" };
  const LIGHT = { 1: "太陽光", 2: "蛍光灯", 3: "電球", 4: "フラッシュ", 9: "晴天", 10: "曇天", 11: "日陰",
    12: "昼光色蛍光灯", 13: "昼白色蛍光灯", 14: "白色蛍光灯", 15: "温白色蛍光灯", 17: "標準光A",
    18: "標準光B", 19: "標準光C", 20: "D55", 21: "D65", 22: "D75", 23: "D50", 24: "スタジオ電球" };

  // 表示する項目(キー, 見出し)。この順に並べる
  const INFO_ITEMS = [
    ["shutter", "シャッター速度"], ["aperture", "絞り値"], ["iso", "ISO 感度"], ["bias", "露出補正"],
    ["focal", "焦点距離"], ["program", "撮影モード"], ["metering", "測光モード"],
    ["wb", "ホワイトバランス"], ["flash", "フラッシュ"], ["datetime", "撮影日時"],
    ["maker", "カメラメーカー"], ["lensmaker", "レンズメーカー"],
    ["camera", "カメラ"], ["lens", "レンズ"], ["pixels", "画素数・向き"],
    ["artist", "撮影者"], ["copyright", "著作権"], ["gps", "位置情報"],
  ];

  function num(v) {
    if (Array.isArray(v)) v = v[0];
    if (v && typeof v === "object" && "d" in v) return v.d ? v.n / v.d : null;   // 分数
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "" && isFinite(+v)) return +v;
    return null;
  }
  const text = (v) => (typeof v === "string" ? v.replace(/\0/g, "").trim() : "");
  const g = (x) => String(+x.toPrecision(6));          // Python の f"{x:g}" に近い形

  function fmtShutter(t) {
    if (!(t > 0)) return "";
    if (t >= 1 || (t >= 0.3 && Math.abs(1 / t - Math.round(1 / t)) > 0.05)) return `${g(t)} 秒`;
    return `1/${Math.round(1 / t)} 秒`;
  }
  function gpsDegrees(v, ref) {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => x && x.d)) return null;
    const d = v[0].n / v[0].d + v[1].n / v[1].d / 60 + v[2].n / v[2].d / 3600;
    return /^[SW]/i.test(text(ref)) ? -d : d;
  }

  function shootingInfo(tags) {
    const t = Object.assign({}, tags.ifd0, tags.exif);
    const info = {};
    let v = num(t[0x829a]);
    if (v) info.shutter = fmtShutter(v);
    v = num(t[0x829d]);
    if (v) info.aperture = "F" + v.toFixed(1).replace(/\.0$/, "");
    v = num(t[0x8827] !== undefined ? t[0x8827] : t[0x8833]);
    if (v) info.iso = `ISO ${Math.trunc(v)}`;
    v = num(t[0x9204]);
    if (v !== null) {
      v = Math.round(v * 10) / 10;
      info.bias = v === 0 ? "±0 EV" : (v > 0 ? "+" : "") + v.toFixed(1).replace(/\.0$/, "") + " EV";
    }
    v = num(t[0x920a]);
    if (v) {
      const s35 = num(t[0xa405]);
      info.focal = `${g(v)}mm` + (s35 && Math.abs(s35 - v) >= 0.5 ? `（35mm換算 ${Math.trunc(s35)}mm）` : "");
    }
    const prog = num(t[0x8822]), mode = num(t[0xa402]);
    if (PROGRAMS[prog]) info.program = PROGRAMS[prog];
    else if (mode !== null && EXPOSURE_MODES[mode]) info.program = EXPOSURE_MODES[mode];
    const m = num(t[0x9207]);
    if (METERING[m]) info.metering = METERING[m];
    const wb = num(t[0xa403]);
    if (wb !== null) {
      const ls = num(t[0x9208]);
      info.wb = (wb === 0 ? "オート" : "マニュアル") + (wb === 1 && LIGHT[ls] ? `（${LIGHT[ls]}）` : "");
    }
    let fl = num(t[0x9209]);
    if (fl !== null) {
      fl = Math.trunc(fl);
      if (fl & 0x20) info.flash = "フラッシュなし";
      else {
        const fm = (fl >> 3) & 3;
        info.flash = fm === 2 && !(fl & 1) ? "発光禁止" : (fl & 1 ? "発光" : "発光せず") + (fm === 3 ? "（オート）" : "");
      }
    }
    const dt = text(t[0x9003]) || text(t[0x9004]);   // 撮影日時(ファイルの保存日時は使わない)
    if (dt && !dt.startsWith("0000")) info.datetime = dt.slice(0, 10).replace(/:/g, "/") + dt.slice(10);
    if (text(t[0x010f])) info.maker = text(t[0x010f]);
    if (text(t[0x0110])) info.camera = text(t[0x0110]);
    if (text(t[0xa433])) info.lensmaker = text(t[0xa433]);
    if (text(t[0xa434])) info.lens = text(t[0xa434]);
    const w = num(t[0xa002]), h = num(t[0xa003]), o = num(t[0x0112]) || 1;
    const rotated = [5, 6, 7, 8].includes(o);
    if (w && h) {
      const [vw, vh] = rotated ? [h, w] : [w, h];
      info.pixels = `${w} × ${h}（${vw === vh ? "正方形" : vh > vw ? "縦位置" : "横位置"}）`;
    } else if (rotated) info.pixels = "縦位置";
    if (text(t[0x013b])) info.artist = text(t[0x013b]);
    if (text(t[0x8298])) info.copyright = text(t[0x8298]);
    const lat = gpsDegrees(tags.gps[2], tags.gps[1]), lon = gpsDegrees(tags.gps[4], tags.gps[3]);
    if (lat !== null && lon !== null && !(lat === 0 && lon === 0)) info.gps = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
    return info;
  }

  // ---------------------------------------------------------------- 分数(BigInt で正確に計算する)
  const B = BigInt;
  const babs = (x) => (x < 0n ? -x : x);
  function bgcd(a, b) { a = babs(a); b = babs(b); while (b) [a, b] = [b, a % b]; return a; }
  function frac(n, d = 1n) {
    n = B(n); d = B(d);
    if (d === 0n) throw new RangeError("分母が 0");
    if (d < 0n) { n = -n; d = -d; }
    const c = bgcd(n, d) || 1n;
    return [n / c, d / c];
  }
  // "5.6" → 56/10
  function fracOf(s) {
    const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
    const dec = m[2] || "";
    return frac(B(m[1] + dec), 10n ** B(dec.length));
  }
  const fdiv = (a, b) => frac(a[0] * b[1], a[1] * b[0]);
  const fadd = (a, b) => frac(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
  const fneg = (a) => [-a[0], a[1]];
  const fcmp = (a, b) => { const x = a[0] * b[1], y = b[0] * a[1]; return x < y ? -1 : x > y ? 1 : 0; };
  // Python の Fraction.limit_denominator と同じ(いちばん近い、分母が max 以下の分数)
  function limitDen(f, max) {
    max = B(max);
    const [n0, d0] = f;
    if (d0 <= max) return f;
    const neg = n0 < 0n;
    let n = babs(n0), d = d0;
    let p0 = 0n, q0 = 1n, p1 = 1n, q1 = 0n;
    for (;;) {
      const a = n / d;
      const q2 = q0 + a * q1;
      if (q2 > max) break;
      [p0, q0, p1, q1] = [p1, q1, p0 + a * p1, q2];
      [n, d] = [d, n - a * d];
    }
    const k = (max - q0) / q1;
    const b1 = [p0 + k * p1, q0 + k * q1], b2 = [p1, q1];
    const x = [babs(n0), d0];
    // x に近い方(同じ近さなら分母の小さい b2)
    const dist = (b) => { const t = fadd(b, fneg(x)); return [babs(t[0]), t[1]]; };
    const r = fcmp(dist(b2), dist(b1)) <= 0 ? b2 : b1;
    return frac(neg ? -r[0] : r[0], r[1]);
  }

  // ---------------------------------------------------------------- 入力を Exif の値にする
  // 書き込める項目(キー, 見出し)。この順に入力欄を並べる
  const WRITABLE_ITEMS = [
    ["datetime", "撮影日時"], ["maker", "カメラメーカー"], ["camera", "カメラ"],
    ["lensmaker", "レンズメーカー"], ["lens", "レンズ"],
    ["shutter", "シャッター速度"], ["aperture", "絞り値"], ["iso", "ISO 感度"], ["bias", "露出補正"],
    ["focal", "焦点距離"], ["program", "撮影モード"], ["metering", "測光モード"],
    ["artist", "撮影者"], ["copyright", "著作権"],
  ];
  const LABEL = Object.fromEntries(WRITABLE_ITEMS);
  const TEXT_KEYS = ["maker", "camera", "lensmaker", "lens", "artist", "copyright"];
  const EXAMPLES = {
    datetime: "2025/09/18 19:31:59", shutter: "1/250 または 2（秒）", aperture: "5.6 または F5.6",
    iso: "400", bias: "+0.7 または -1/3", focal: "50（35mm換算もあれば 50 / 75）",
  };
  const RANGES = {
    shutter: [frac(1, 100000), frac(36000), "1/100000〜36000 秒"],
    aperture: [frac(1, 2), frac(1000), "F0.5〜F1000"],
    bias: [frac(-100), frac(100), "-100〜+100 EV"],
    focal: [frac(1, 10), frac(100000), "0.1〜100000 mm"],
  };
  const U32 = 0xffffffffn, S32 = 0x7fffffffn;
  const D = "\\d{1,9}(?:\\.\\d{1,6})?";   // 数字は 9 桁・小数 6 桁まで
  const RE = {
    datetime: /^(\d{4})[/:\-.年](\d{1,2})[/:\-.月](\d{1,2})日?(?:[ T]+(\d{1,2})[:時](\d{1,2})(?:[:分](\d{1,2})秒?)?)?$/,
    shutter: new RegExp(`^(?:(${D})\\s*/\\s*(${D})|(${D}))\\s*(?:秒|s|sec|")?$`, "i"),
    aperture: new RegExp(`^(?:F\\s*/?\\s*)?(${D})$`, "i"),
    iso: /^(?:ISO\s*)?(\d+)$/i,
    bias: new RegExp(`^([-+]?)(?:(\\d+)\\s+(\\d+)\\s*/\\s*(\\d+)|(\\d+)\\s*/\\s*(\\d+)|(${D}))\\s*(?:EV)?$`, "i"),
    focal: new RegExp(`^(${D})\\s*(?:mm)?\\s*(?:(?:/|[（(]\\s*35\\s*mm\\s*換算)\\s*(${D})\\s*(?:mm)?\\s*[）)]?)?$`, "i"),
  };
  const WIDE = "０１２３４５６７８９／．＋－：（）", NARROW = "0123456789/.+-:()";

  function rational(f, limit, signed) {
    const x = limitDen(f, limit);
    const top = signed ? S32 : U32;
    if (babs(x[0]) > top || x[1] > top || (!signed && x[0] < 0n)) throw fail("値が大きすぎて Exif に書けません");
    return [Number(x[0]), Number(x[1])];
  }
  function inRange(key, x, label, src) {
    const [lo, hi, desc] = RANGES[key];
    if (fcmp(x, lo) < 0 || fcmp(x, hi) > 0) throw fail(`${label}は ${desc} の範囲で入力してください: ${src}`);
    return x;
  }
  function positive(x, label, src) {
    if (x[0] <= 0n) throw fail(`${label}は 0 より大きい値を入力してください: ${src}`);
    return x;
  }
  function ratio(n, d, label, src) {
    const dd = fracOf(d);
    if (dd[0] === 0n) throw fail(`${label}の分母が 0 です: ${src}`);
    return fdiv(fracOf(n), dd);
  }

  // 入力された文字を Exif に書く値にする。読めない時は理由つきの Error
  function parseValue(key, src) {
    const s = [...String(src).trim()].map((c) => { const i = WIDE.indexOf(c); return i >= 0 ? NARROW[i] : c; }).join("");
    const label = LABEL[key];
    let m;
    if (key === "datetime") {
      m = RE.datetime.exec(s);
      if (!m) throw fail(`${label}は「2025/09/18 19:31:59」の形で入力してください: ${src}`);
      const [y, mo, d, hh, mm, ss] = m.slice(1).map((x) => (x ? +x : 0));
      const dt = new Date(0);
      dt.setUTCFullYear(y, mo - 1, d);                 // Date.UTC は 0〜99 年を 1900 年代にするので使わない
      if (y < 1 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d ||
          hh > 23 || mm > 59 || ss > 59) {
        throw fail(`${label}にありえない日付・時刻が入っています: ${src}`);
      }
      const p = (n, w = 2) => String(n).padStart(w, "0");
      return `${p(y, 4)}:${p(mo)}:${p(d)} ${p(hh)}:${p(mm)}:${p(ss)}`;
    }
    if (TEXT_KEYS.includes(key)) return s;
    if (key === "shutter") {
      m = RE.shutter.exec(s);
      if (!m) throw fail(`${label}は「1/250」または「2」（秒）の形で入力してください: ${src}`);
      const v = m[1] ? ratio(m[1], m[2], label, src) : limitDen(fracOf(m[3]), 100);
      return rational(inRange("shutter", positive(v, label, src), label, src), 100000);
    }
    if (key === "aperture") {
      m = RE.aperture.exec(s);
      if (!m) throw fail(`${label}は「5.6」または「F5.6」の形で入力してください: ${src}`);
      return rational(inRange("aperture", positive(fracOf(m[1]), label, src), label, src), 100);
    }
    if (key === "iso") {
      m = RE.iso.exec(s);
      if (!m) throw fail(`${label}は「400」のように数字で入力してください: ${src}`);
      const v = +m[1];
      if (!(v >= 1 && v <= 65535)) throw fail(`${label}は 1〜65535 の範囲で入力してください: ${src}`);
      return v;
    }
    if (key === "bias") {
      if (["±0", "±0EV", "±0 EV"].includes(s)) return [0, 1];
      m = RE.bias.exec(s);
      if (!m) throw fail(`${label}は「+0.7」「-1/3」「-1 1/3」の形で入力してください: ${src}`);
      const [, sign, whole, n1, d1, n2, d2, dec] = m;
      let v;
      if (whole !== undefined) v = fadd(fracOf(whole), ratio(n1, d1, label, src));
      else if (n2 !== undefined) v = ratio(n2, d2, label, src);
      else v = fracOf(dec);
      return rational(inRange("bias", sign === "-" ? fneg(v) : v, label, src), 100, true);
    }
    if (key === "focal") {
      m = RE.focal.exec(s);
      if (!m) throw fail(`${label}は「50」または「50 / 75」（35mm換算）の形で入力してください: ${src}`);
      const focal = inRange("focal", positive(fracOf(m[1]), label, src), label, src);
      let s35 = null;
      if (m[2]) {
        s35 = Math.round(+m[2]);
        if (!(s35 >= 1 && s35 <= 65535)) throw fail(`${label}の 35mm 換算の値が範囲外です: ${src}`);
      }
      return { focal: rational(focal, 100), s35 };
    }
    if (key === "program" || key === "metering") {
      const table = key === "program" ? PROGRAMS : METERING;
      for (const code in table) if (s === table[code]) return +code;
      throw fail(`${label}は一覧から選んでください: ${src}`);
    }
    throw new Error("unknown key " + key);
  }

  // {キー: 入力された文字} → {キー: Exif の値}。読めない項目はまとめて知らせる
  function parseChanges(values) {
    const out = {}, errs = [];
    for (const key in values) {
      try { out[key] = parseValue(key, values[key]); }
      catch (e) { errs.push(e.exifEdit ? e.message : `${LABEL[key]}の値が読めません: ${values[key]}`); }
    }
    if (errs.length) throw fail(errs.join("\n"));
    return out;
  }

  // ---------------------------------------------------------------- Exif(TIFF)を作る
  // 元の TIFF の後ろに、新しい IFD0・Exif IFD と変えた値を書き足す。元のデータは動かさないので、
  // メーカーノート・サムネイル・位置情報などの参照は壊れない(書き換えた古い値と古い一覧は 0 で消す)
  const emptyTiff = () => new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]);

  // more: 写真の情報を移す時に使う。({ set0, setX, drop0, dropX, short, long, tags }) を受け取り、
  // 足す・消す欄を加える。{ clearNext: true } を返すとサムネイル(IFD1 以降)を外す
  function buildExif(old, changes, more) {
    const t = (old && old.length ? old : emptyTiff()).slice();
    const r = tiffView(t);
    const little = r.little;
    const ifd0 = readIfd(t, r, r.u32(4));
    const exPtr = ifd0.entries.find((e) => e.tag === 0x8769);
    const exIfd = exPtr ? readIfd(t, r, r.u32(exPtr.at + 8)) : null;
    // 値の場所が壊れていないかを確かめる(壊れていたら、元の情報を失わないよう中止する)
    [ifd0, exIfd].forEach((ifd) => ifd && ifd.entries.forEach((e) => {
      if (!SIZES[e.type] || (e.size > 4 && e.valueAt + e.size > t.length)) {
        throw fail("この写真に入っている Exif が壊れているため、書き込みを中止しました(元の情報が消えるのを防ぐため)。");
      }
    }));
    // 位置情報・Interop・サムネイル(IFD1 以降)の一覧と値の場所。ここは使い回さない。
    // 読めない時は、どこが使われているか分からないので、空いた場所の使い回しをやめる(後ろに足すだけにする)
    const guard = [];
    let guardOk = true;
    const parts = { gps: [], interop: [], next: [] };   // 欄を外した時に 0 で消す場所
    const guardIfd = (offset, bucket) => {
      try {
        const ifd = readIfd(t, r, offset);
        const add = (range) => { guard.push(range); bucket.push(range); };
        add([ifd.offset, ifd.end]);
        ifd.entries.forEach((e) => { if (e.size > 4) add([e.valueAt, e.valueAt + e.size]); });
        return ifd;
      } catch (er) { guardOk = false; return null; }
    };
    const gpsPtr = ifd0.entries.find((e) => e.tag === 0x8825);
    if (gpsPtr) guardIfd(r.u32(gpsPtr.at + 8), parts.gps);
    const interopPtr = exIfd && exIfd.entries.find((e) => e.tag === 0xa005);
    if (interopPtr) guardIfd(r.u32(interopPtr.at + 8), parts.interop);
    let nextIfd = ifd0.next;
    for (let i = 0; nextIfd && i < 8; i++) {
      const ifd = guardIfd(nextIfd, parts.next);
      if (!ifd) break;
      const val = (tag) => { const e = ifd.entries.find((x) => x.tag === tag); return e ? num(entryValue(t, r, e)) : null; };
      const at = val(0x0201), len = val(0x0202);   // サムネイルの JPEG
      if (at && len && at + len <= t.length) { guard.push([at, at + len]); parts.next.push([at, at + len]); }
      nextIfd = ifd.next;
    }
    if (nextIfd) guardOk = false;

    // 新しい値: [タグ, 種類, 個数, バイト列]
    const bytesOf = (n, fn) => { const b = new Uint8Array(n); fn(new DataView(b.buffer)); return b; };
    const asc = (s) => { const u = utf8.encode(s); const b = new Uint8Array(u.length + 1); b.set(u); return [2, b.length, b]; };
    const short = (x) => [3, 1, bytesOf(2, (v) => v.setUint16(0, x, little))];
    const rat = ([n, d], signed) => [signed ? 10 : 5, 1, bytesOf(8, (v) => {
      if (signed) { v.setInt32(0, n, little); v.setInt32(4, d, little); }
      else { v.setUint32(0, n, little); v.setUint32(4, d, little); }
    })];
    const set0 = new Map(), setX = new Map(), drop0 = new Set(), dropX = new Set();
    for (const key in changes) {
      const v = changes[key];
      if (key === "datetime") setX.set(0x9003, asc(v));   // 撮影日時だけ(デジタル化した日時は変えない)
      else if (key === "maker") set0.set(0x010f, asc(v));
      else if (key === "camera") set0.set(0x0110, asc(v));
      else if (key === "lensmaker") setX.set(0xa433, asc(v));
      else if (key === "lens") setX.set(0xa434, asc(v));
      else if (key === "artist") {
        set0.set(0x013b, asc(v));
        const u = new Uint8Array((v.length + 1) * 2);            // Windows の「作成者」(UTF-16)
        for (let i = 0; i < v.length; i++) { u[i * 2] = v.charCodeAt(i) & 255; u[i * 2 + 1] = v.charCodeAt(i) >> 8; }
        set0.set(0x9c9d, [1, u.length, u]);
      } else if (key === "copyright") set0.set(0x8298, asc(v));
      else if (key === "shutter") setX.set(0x829a, rat(v));
      else if (key === "aperture") setX.set(0x829d, rat(v));
      else if (key === "iso") setX.set(0x8827, short(v));
      else if (key === "bias") setX.set(0x9204, rat(v, true));
      else if (key === "focal") {
        setX.set(0x920a, rat(v.focal));
        if (v.s35) setX.set(0xa405, short(v.s35));
        else dropX.add(0xa405);                               // 合わなくなる古い換算値は消す
      } else if (key === "program") setX.set(0x8822, short(v));
      else if (key === "metering") setX.set(0x9207, short(v));
    }
    const long = (x) => [4, 1, bytesOf(4, (v) => v.setUint32(0, x, little))];
    const opt = (more && more({ set0, setX, drop0, dropX, short, long, ifd0, exIfd })) || {};
    const exifOld = exIfd ? exIfd.entries : [];
    const verEntry = exifOld.find((e) => e.tag === 0x9000);
    const ver = verEntry && verEntry.size === 4 ? ascii(t, verEntry.valueAt, 4) : "";
    if (!verEntry) {
      setX.set(0x9000, [7, 4, new Uint8Array([0x30, 0x32, 0x33, 0x32])]);   // Exif のバージョン "0232"
    } else if ((setX.has(0xa433) || setX.has(0xa434)) && /^\d{4}$/.test(ver) && ver < "0230") {
      // レンズメーカー・レンズは Exif 2.3 で決まった欄なので、古い版の写真は版の番号を 2.3 にする
      setX.set(0x9000, [7, 4, new Uint8Array([0x30, 0x32, 0x33, 0x30])]);
    }

    // 古い値と古い一覧を消す(書き換えた文字などが残らないように)。消した場所は、新しい一覧・値を置くのに使い回す
    // (Exif は JPEG では 64KB までなので、上限近くまで使っている写真でも書き込めるように)
    const keptRanges = [];                           // 残す欄の値の場所(ここは使い回さない)
    const freed = [];
    const wipe = (ifd, replaced) => {
      if (!ifd) return;
      ifd.entries.forEach((e) => {
        if (replaced(e.tag)) { if (e.size > 4 && inside(t, e)) freed.push([e.valueAt, e.valueAt + e.size]); }
        else if (e.size > 4) keptRanges.push([e.valueAt, e.valueAt + e.size]);
      });
      freed.push([ifd.offset, ifd.end]);
    };
    wipe(exIfd, (tag) => setX.has(tag) || dropX.has(tag));
    wipe(ifd0, (tag) => set0.has(tag) || drop0.has(tag));
    const free = freed
      .filter(([a, b]) => guardOk && ![...keptRanges, ...guard].some(([c, d]) => a < d && c < b))
      .sort((x, y) => x[0] - y[0])
      .reduce((acc, r) => {                          // 重なる場所はまとめる
        const last = acc[acc.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else acc.push(r.slice());
        return acc;
      }, []);
    free.forEach(([a, b]) => t.fill(0, a, b));
    // 外した位置情報・Interop・サムネイルの中身も 0 で消す(加工前の写真のサムネイルなどを残さない)
    const orphan = [
      ...(drop0.has(0x8825) ? parts.gps : []), ...(dropX.has(0xa005) ? parts.interop : []),
      ...(opt.clearNext ? parts.next : []),
    ];
    const keep = [...keptRanges,                     // 残す欄・残す位置情報・Interop・サムネイルの場所は消さない
      ...(drop0.has(0x8825) ? [] : parts.gps), ...(dropX.has(0xa005) ? [] : parts.interop),
      ...(opt.clearNext ? [] : parts.next)];
    orphan.filter(([a, b]) => b <= t.length && !keep.some(([c, d]) => a < d && c < b))
      .forEach(([a, b]) => t.fill(0, a, b));
    let end = t.length;
    const alloc = (n) => {                           // 偶数の位置に n バイトの場所を取る
      for (const f of free) {
        const a = f[0] + (f[0] & 1);
        if (a + n <= f[1]) { f[0] = a + n; return a; }
      }
      const a = end + (end & 1);
      end = a + n;
      return a;
    };

    // 新しい一覧(元の欄は 12 バイトをそのまま写す。値の場所は元のまま)
    const src = old && old.length ? old : null;     // 一覧を消す前の元のバイト列
    const rawOf = (e) => ({ tag: e.tag, raw: src.slice(e.at, e.at + 12) });
    const listX = exifOld.filter((e) => !setX.has(e.tag) && !dropX.has(e.tag)).map(rawOf);
    const list0 = ifd0.entries.filter((e) => !set0.has(e.tag) && !drop0.has(e.tag) && e.tag !== 0x8769).map(rawOf);
    const add = (map, list) => map.forEach(([type, count, data], tag) => list.push({ tag, type, count, data, valueAt: null }));
    add(setX, listX);
    add(set0, list0);
    list0.push({ tag: 0x8769, type: 4, count: 1, data: null, valueAt: null });   // Exif IFD の場所(あとで入れる)

    // 置く場所を決める: 大きい一覧から先に
    const exAt = alloc(2 + listX.length * 12 + 4);
    const ifd0At = alloc(2 + list0.length * 12 + 4);
    list0[list0.length - 1].data = bytesOf(4, (v) => v.setUint32(0, exAt, little));
    const values = [];
    [...listX, ...list0].forEach((e) => {
      if (e.data && e.data.length > 4) { e.valueAt = alloc(e.data.length); values.push([e.valueAt, e.data]); }
    });

    const out = new Uint8Array(Math.max(end, t.length));
    out.set(t);
    values.forEach(([p, data]) => out.set(data, p));
    const v = new DataView(out.buffer);
    const writeIfd = (p, list, next) => {
      list.sort((a, b) => a.tag - b.tag);
      v.setUint16(p, list.length, little);
      list.forEach((e, i) => {
        const q = p + 2 + i * 12;
        if (e.raw) { out.set(e.raw, q); return; }
        v.setUint16(q, e.tag, little);
        v.setUint16(q + 2, e.type, little);
        v.setUint32(q + 4, e.count, little);
        if (e.valueAt !== null) v.setUint32(q + 8, e.valueAt, little);
        else out.set(e.data, q + 8);
      });
      v.setUint32(p + 2 + list.length * 12, next, little);
    };
    writeIfd(exAt, listX, 0);
    writeIfd(ifd0At, list0, opt.clearNext ? 0 : ifd0.next);
    v.setUint32(4, ifd0At, little);
    return out;
  }

  // ---------------------------------------------------------------- XMP(日本語なども正しく扱える欄)
  const NS = {
    x: "adobe:ns:meta/", rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    dc: "http://purl.org/dc/elements/1.1/", tiff: "http://ns.adobe.com/tiff/1.0/",
    exif: "http://ns.adobe.com/exif/1.0/", exifEX: "http://cipa.jp/exif/1.0/",
    aux: "http://ns.adobe.com/exif/1.0/aux/", photoshop: "http://ns.adobe.com/photoshop/1.0/",
    xmp: "http://ns.adobe.com/xap/1.0/",
  };
  const XML_NS = "http://www.w3.org/XML/1998/namespace";
  const XMLNS = "http://www.w3.org/2000/xmlns/";
  // 文字の項目: 必ず XMP にも書く
  const XMP_TEXT = {
    maker: [["tiff", "Make", "text"]], camera: [["tiff", "Model", "text"]],
    lensmaker: [["exifEX", "LensMake", "text"]], lens: [["exifEX", "LensModel", "text"], ["aux", "Lens", "text"]],
    artist: [["dc", "creator", "seq"]], copyright: [["dc", "rights", "alt"]],
  };
  // 数値・日時の項目: 元の XMP に同じ欄がある時だけ直す(古い値が残って食い違わないように)
  const XMP_IF_PRESENT = {
    datetime: [["exif", "DateTimeOriginal", "text"], ["photoshop", "DateCreated", "text"]],
    shutter: [["exif", "ExposureTime", "text"]], aperture: [["exif", "FNumber", "text"]],
    iso: [["exif", "ISOSpeedRatings", "seq"], ["exifEX", "PhotographicSensitivity", "text"]],
    bias: [["exif", "ExposureBiasValue", "text"]],
    focal: [["exif", "FocalLength", "text"], ["exif", "FocalLengthIn35mmFilm", "text"]],
    program: [["exif", "ExposureProgram", "text"]], metering: [["exif", "MeteringMode", "text"]],
  };
  function xmpValue(key, v, name) {
    if (key === "datetime") return v.slice(0, 10).replace(/:/g, "-") + "T" + v.slice(11);
    if (key === "shutter" || key === "aperture" || key === "bias") return `${v[0]}/${v[1]}`;
    if (key === "focal") {
      if (name === "FocalLengthIn35mmFilm") return v.s35 ? String(v.s35) : null;
      return `${v.focal[0]}/${v.focal[1]}`;
    }
    return String(v);
  }

  // XMP を作る・直す。書く必要がなければ null。元の XMP が読めない時は Error
  // opts.onlyPresent: すでにある欄だけを直す(欄を足さない)。opts.extra: { キー: [[接頭辞, 名前, 形], ...] } 追加で直す欄
  function buildXmp(existing, changes, opts = {}) {
    const props = [];
    for (const key in changes) {
      (XMP_TEXT[key] || []).forEach((p) => props.push([key, changes[key], ...p, !opts.onlyPresent]));
      (XMP_IF_PRESENT[key] || []).forEach((p) => props.push([key, changes[key], ...p, false]));
      ((opts.extra || {})[key] || []).forEach((p) => props.push([key, changes[key], ...p, false]));
    }
    if (!props.length) return null;
    if (opts.onlyPresent && !(existing && existing.trim())) return null;
    let doc, rdf;
    if (existing && existing.trim()) {
      const body = existing.replace(/^[\s\S]*?<\?xpacket begin=[\s\S]*?\?>/, "")
        .replace(/<\?xpacket end=[\s\S]*$/, "").replace(/\0+$/, "").trim();
      doc = new DOMParser().parseFromString(body, "application/xml");
      if (doc.getElementsByTagName("parsererror").length) {
        throw fail("この写真に入っている XMP を正しく読めないため、書き込みを中止しました。");
      }
      rdf = doc.getElementsByTagNameNS(NS.rdf, "RDF")[0];
      if (!rdf) throw fail("この写真に入っている XMP の作りが読めないため、書き込みを中止しました。");
    } else {
      doc = new DOMParser().parseFromString(
        `<x:xmpmeta xmlns:x="${NS.x}"><rdf:RDF xmlns:rdf="${NS.rdf}"/></x:xmpmeta>`, "application/xml");
      rdf = doc.getElementsByTagNameNS(NS.rdf, "RDF")[0];
    }
    let descs = [...rdf.children].filter((e) => e.namespaceURI === NS.rdf && e.localName === "Description");
    if (!descs.length) {
      const d = doc.createElementNS(NS.rdf, "rdf:Description");
      d.setAttributeNS(NS.rdf, "rdf:about", "");
      rdf.appendChild(d);
      descs = [d];
    }
    const kids = (d, ns, name) => [...d.children].filter((e) => e.namespaceURI === ns && e.localName === name);
    const present = (ns, name) => descs.some((d) => d.hasAttributeNS(ns, name) || kids(d, ns, name).length);
    const first = descs[0];
    const prefixFor = (p) => {
      const ns = NS[p];
      const known = first.lookupPrefix(ns);
      if (known) return known;
      let name = p, i = 1;
      while (first.lookupNamespaceURI(name)) name = p + i++;   // 同じ接頭辞が別の意味で使われている時
      first.setAttributeNS(XMLNS, "xmlns:" + name, ns);
      return name;
    };
    let touched = false;
    for (const [key, v, p, name, form, always] of props) {
      const ns = NS[p];
      if (!always && !present(ns, name)) continue;
      touched = true;
      const val = xmpValue(key, v, name);
      descs.forEach((d) => { d.removeAttributeNS(ns, name); kids(d, ns, name).forEach((e) => d.removeChild(e)); });
      if (val === null) continue;
      const el = doc.createElementNS(ns, prefixFor(p) + ":" + name);
      if (form === "text") el.textContent = val;
      else {
        const rp = prefixFor("rdf");
        const box = doc.createElementNS(NS.rdf, `${rp}:${form === "seq" ? "Seq" : "Alt"}`);
        const li = doc.createElementNS(NS.rdf, `${rp}:li`);
        if (form === "alt") li.setAttributeNS(XML_NS, "xml:lang", "x-default");
        li.textContent = val;
        box.appendChild(li);
        el.appendChild(box);
      }
      first.appendChild(el);
    }
    if (!touched) return null;
    const xml = new XMLSerializer().serializeToString(doc.documentElement);
    return '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' + xml +
      "\n" + " ".repeat(2048) + '\n<?xpacket end="w"?>';
  }

  // ---------------------------------------------------------------- 写真に書く(画像データはそのまま写す)
  function concat(parts) {
    const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
    let at = 0;
    parts.forEach((x) => { out.set(x, at); at += x.length; });
    return out;
  }
  function app1(head, body) {
    const h = utf8.encode(head);
    const len = h.length + body.length + 2;
    if (len > 0xffff) throw fail(head.startsWith("Exif") ? "Exif が大きすぎて書き込めません。" : "XMP が大きすぎて書き込めません。");
    return concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 255]), h, body]);
  }

  // iPhone の HDR 写真などは MPF に 1 枚目の大きさと 2 枚目以降の位置を持つので直す
  // total: 1 枚目の増えた大きさ / after: MPF より後ろで増えた大きさ(2 枚目以降の位置がずれる分)
  function fixMpf(seg, total, after) {
    if (seg.length < 16 || !startsWith(seg, 4, "MPF\0")) return;
    const t = seg.subarray(8);
    let r;
    try { r = tiffView(t); } catch (e) { return; }
    let e;
    try { e = readIfd(t, r, r.u32(4)).entries.find((x) => x.tag === 0xb002); } catch (er) { return; }
    if (!e || !inside(t, e)) return;
    const add = (at, d) => { const x = r.u32(at); if (x && d) r.v.setUint32(at, x + d, r.little); };
    add(e.valueAt + 4, total);
    for (let i = 16; i + 16 <= e.size; i += 16) add(e.valueAt + i + 8, after);
  }

  function writeJpeg(bytes, exif, xmp) {
    const { list, data } = segments(bytes);
    const exifSeg = app1(JPEG_EXIF, exif);
    const xmpSeg = xmp === null ? null : app1(JPEG_XMP, utf8.encode(xmp));
    const items = [];                                 // { bytes, delta }
    const keep = (s) => items.push({ bytes: bytes.slice(s.start, s.end), delta: 0, mpf: s.marker === 0xe2 });
    let exifDone = false, xmpDone = xmpSeg === null;
    const jfif = list.length && list[0].marker === 0xe0 ? 1 : 0;
    const hasExif = list.some((x) => isExifSeg(bytes, x));
    const hasXmp = list.some((x) => isXmpSeg(bytes, x));
    list.forEach((s, i) => {
      // 元に Exif が無い時は、先頭(JFIF の後ろ)に置く。Exif は JPEG のいちばん前の方に置く決まりのため
      if (!exifDone && !hasExif && i === jfif) {
        items.push({ bytes: exifSeg, delta: exifSeg.length }); exifDone = true;
        if (!xmpDone && !hasXmp) { items.push({ bytes: xmpSeg, delta: xmpSeg.length }); xmpDone = true; }
      }
      if (isExifSeg(bytes, s)) {
        if (!exifDone) { items.push({ bytes: exifSeg, delta: exifSeg.length - (s.end - s.start) }); exifDone = true; }
        else items.push({ bytes: new Uint8Array(0), delta: -(s.end - s.start) });   // 2 つ目以降の Exif は捨てる
        return;
      }
      if (isXmpSeg(bytes, s) && xmpSeg) {
        if (!xmpDone) { items.push({ bytes: xmpSeg, delta: xmpSeg.length - (s.end - s.start) }); xmpDone = true; }
        else items.push({ bytes: new Uint8Array(0), delta: -(s.end - s.start) });
        return;
      }
      keep(s);
    });
    if (!exifDone) { items.push({ bytes: exifSeg, delta: exifSeg.length }); exifDone = true; }
    if (!xmpDone) {
      // 元に XMP が無い時は Exif のすぐ後ろに置く
      const k = items.findIndex((x) => x.bytes === exifSeg);
      items.splice(k + 1, 0, { bytes: xmpSeg, delta: xmpSeg.length });
    }
    const total = items.reduce((n, x) => n + x.delta, 0);
    items.forEach((x, i) => {
      if (x.mpf) fixMpf(x.bytes, total, items.slice(i + 1).reduce((n, y) => n + y.delta, 0));
    });
    return concat([bytes.subarray(0, 2), ...items.map((x) => x.bytes), bytes.subarray(data)]);
  }

  function writePng(bytes, exif, xmp, chunks) {
    const fresh = [pngChunk("eXIf", exif)];
    if (xmp !== null) {
      const key = utf8.encode(PNG_XMP_KEY);
      fresh.push(pngChunk("iTXt", concat([key, new Uint8Array(5), utf8.encode(xmp)])));
    }
    const isOld = (c) => c.type === "eXIf" || (xmp !== null && c.type === "iTXt" && (itxt(bytes, c) || {}).key === PNG_XMP_KEY);
    // 新しい Exif・XMP は IHDR のすぐ後ろ(画像データより前)に置く。Apple の iDOT は自分から画像データまでの
    // 距離を持つので、取り除くチャンクが iDOT より後ろにある時だけ iDOT を外す(無くても表示は同じ)
    const idot = chunks.find((c) => c.type === "iDOT");
    const dropIdot = idot && chunks.some((c) => isOld(c) && c.start > idot.start);
    const parts = [bytes.subarray(0, chunks[0].end), ...fresh];
    chunks.slice(1).forEach((c) => {
      if (isOld(c) || (dropIdot && c === idot)) return;
      parts.push(bytes.subarray(c.start, c.end));
    });
    parts.push(bytes.subarray(chunks[chunks.length - 1].end));   // IEND の後ろのデータもそのまま
    return concat(parts);
  }

  // 変更を書き込んだ新しい写真のバイト列を返す(元のバイト列は変えない)
  async function writeChanges(bytes, changes) {
    if (!Object.keys(changes).length) throw fail("書き込む項目がありません。");
    if (isTiff(bytes)) throw notSupported(bytes);
    const meta = await readMetadata(bytes);
    let exif;
    try {
      exif = buildExif(meta.exif, changes);
    } catch (e) {
      if (/壊れ/.test(e.message) && !/中止/.test(e.message)) {
        throw fail("この写真に入っている Exif が壊れているため、書き込みを中止しました(元の情報が消えるのを防ぐため)。");
      }
      throw e;
    }
    let xmp;
    try {
      xmp = buildXmp(meta.xmp, changes);
    } catch (e) {
      if (e.exifEdit) throw e;
      throw fail("この写真の XMP を書き換えられないため、書き込みを中止しました。");
    }
    return meta.kind === "PNG" ? writePng(bytes, exif, xmp, pngChunks(bytes)) : writeJpeg(bytes, exif, xmp);
  }


  // ---------------------------------------------------------------- 元の写真から撮影情報を移す
  // 加工した写真の大きさ・カラープロファイルの有無・今の向き
  function imageFacts(bytes, meta) {
    const f = { width: 0, height: 0, icc: false, orientation: null };
    if (meta.kind === "PNG") {
      const chunks = pngChunks(bytes);
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      f.width = v.getUint32(chunks[0].data);
      f.height = v.getUint32(chunks[0].data + 4);
      f.icc = chunks.some((c) => c.type === "iCCP");
    } else {
      const { list } = segments(bytes);
      f.icc = list.some((s) => s.marker === 0xe2 && startsWith(bytes, s.start + 4, "ICC_PROFILE\0"));
      // 画像の大きさ(SOF)は、画像データより前のどこかにある
      const sof = list.find((s) => [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(s.marker));
      if (sof && sof.end - sof.start >= 9) {
        f.height = (bytes[sof.start + 5] << 8) | bytes[sof.start + 6];
        f.width = (bytes[sof.start + 7] << 8) | bytes[sof.start + 8];
      }
    }
    if (meta.exif) {
      try { const o = num(readTags(meta.exif).ifd0[0x0112]); if (o >= 1 && o <= 8) f.orientation = o; } catch (e) { /* 読めなければ使わない */ }
    }
    return f;
  }

  // 元の写真の Exif をまるごと、加工した写真に移した新しいバイト列を返す。
  // 向きは加工した写真の今の値(無ければ「回転なし」)、画素数は加工した写真の大きさにし、サムネイルは移さない。
  // opts.gps が false なら位置情報は移さない。加工した写真の XMP・カラープロファイル・画像データはそのまま
  async function transferExif(srcBytes, dstBytes, opts = {}) {
    const src = await readMetadata(srcBytes);
    if (!src.exif) throw fail("元の写真に撮影情報（Exif）が入っていません。");
    if (isTiff(dstBytes)) throw notSupported(dstBytes);
    const dst = await readMetadata(dstBytes);
    const facts = imageFacts(dstBytes, dst);
    let exif;
    try {
      exif = buildExif(src.exif, {}, ({ set0, setX, drop0, dropX, short, long }) => {
        set0.set(0x0112, short(facts.orientation || 1));
        drop0.add(0x0100); drop0.add(0x0101);          // 画像の幅・高さ(JPEG では使わない欄。古い値が残らないように)
        if (facts.width && facts.height) {
          setX.set(0xa002, long(facts.width));
          setX.set(0xa003, long(facts.height));
        }
        // 色の扱いは加工した写真に合わせる: プロファイルがあれば「プロファイルに従う」、無ければ sRGB
        setX.set(0xa001, short(facts.icc ? 0xffff : 1));
        dropX.add(0xa005);                             // Interop(Adobe RGB などの目印)は元の写真のものなので外す
        if (!opts.gps) drop0.add(0x8825);
        return { clearNext: true };
      });
    } catch (e) {
      if (/壊れ/.test(e.message) && !/中止/.test(e.message)) {
        throw fail("元の写真に入っている Exif が壊れているため、移せません。");
      }
      throw e;
    }
    // 加工した写真に XMP があれば、すでにある撮影情報の欄だけを元の写真の値に合わせる(食い違わないように)
    let xmp = null;
    if (dst.xmp && dst.xmp.trim()) {
      try {
        xmp = buildXmp(dst.xmp, xmpChangesFrom(readTags(src.exif)), {
          onlyPresent: true, extra: { datetime: [["xmp", "CreateDate", "text"]] },
        });
      } catch (e) {
        throw fail("加工した写真に入っている XMP を正しく読めないため、移すのを中止しました(撮影情報が食い違うのを防ぐため)。");
      }
    }
    return dst.kind === "PNG" ? writePng(dstBytes, exif, xmp, pngChunks(dstBytes)) : writeJpeg(dstBytes, exif, xmp);
  }

  // 元の写真の Exif から、XMP に合わせる値(parseValue と同じ形)を作る
  function xmpChangesFrom(tags) {
    const t = Object.assign({}, tags.ifd0, tags.exif), out = {};
    const rat = (v) => (Array.isArray(v) ? v[0] : v);
    const pair = (v) => { v = rat(v); return v && typeof v === "object" && v.d ? [v.n, v.d] : null; };
    const dt = text(t[0x9003]);
    if (/^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d$/.test(dt)) {
      const off = text(t[0x9011]);                    // 撮影時の時差(+09:00 など)
      out.datetime = dt + (/^[+-]\d\d:\d\d$/.test(off) ? off : "");
    }
    [["maker", 0x010f], ["camera", 0x0110], ["lensmaker", 0xa433], ["lens", 0xa434], ["artist", 0x013b], ["copyright", 0x8298]]
      .forEach(([k, tag]) => { if (text(t[tag])) out[k] = text(t[tag]); });
    if (pair(t[0x829a])) out.shutter = pair(t[0x829a]);
    if (pair(t[0x829d])) out.aperture = pair(t[0x829d]);
    if (pair(t[0x9204])) out.bias = pair(t[0x9204]);
    const iso = num(t[0x8827]);
    if (iso) out.iso = iso;
    if (pair(t[0x920a])) out.focal = { focal: pair(t[0x920a]), s35: num(t[0xa405]) || null };
    if (num(t[0x8822]) !== null) out.program = num(t[0x8822]);
    if (num(t[0x9207]) !== null) out.metering = num(t[0x9207]);
    return out;
  }

  // 元の写真に位置情報があるか
  async function hasGps(bytes) {
    const m = await readMetadata(bytes);
    if (!m.exif) return false;
    return !!shootingInfo(readTags(m.exif)).gps;
  }

  // 写真の撮影情報(表示用)。読めない時は Error
  async function readInfo(bytes) {
    const meta = await readMetadata(bytes);
    return shootingInfo(readTags(meta.exif));
  }

  // 入力欄に入れる今の値(Windows 版と同じく表示用の文字。そのまま読み直せる形)
  function currentValues(info) {
    const out = {};
    WRITABLE_ITEMS.forEach(([k]) => { out[k] = info[k] || ""; });
    return out;
  }

  const api = {
    readInfo, readTags, readMetadata, shootingInfo, parseValue, parseChanges, buildExif, buildXmp,
    writeChanges, currentValues, isPng, isJpeg, isTiff, transferExif, hasGps, xmpChangesFrom,
    INFO_ITEMS, WRITABLE_ITEMS, EXAMPLES, PROGRAMS, METERING, TEXT_KEYS,
  };
  if (typeof module !== "undefined") module.exports = api;
  else root.ExifEdit = api;
})(this);
