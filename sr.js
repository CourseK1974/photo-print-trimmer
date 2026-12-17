// AI 拡大(waifu2x の写真用モデル upconv_7/photo・2 倍)。GPU(WebGPU)で計算する。
// 写真を小さなタイルに分けて 2 倍にし、すぐ目標の大きさに縮める(拡大した全体は持たないので、メモリが少なくて済む)
(function (root) {
  "use strict";
  const C = typeof module !== "undefined" ? require("./trim-core.js") : root.TrimCore;
  const LABEL = "waifu2x upconv_7/photo";
  const FROM = 1.2;                                  // これ以下の拡大では、差がほとんど見えないので AI を使わない
  const N = 270, M = 7, S = 2, U = N - 2 * M;        // 入力の一辺・重ねる幅・倍率・1 タイルで進む画素
  const EDGE = 8;                                    // 切り抜く範囲の外側も少し使う(端の画質のため)

  // 2 倍を大きく超える時は 2 回かける。1 回目のあと目標の半分の大きさにするので、計算は増えすぎない
  function plan(W, H, rect, outW, outH) {
    const area = (w, h, r) => {
      const X0 = Math.max(0, Math.floor(r.x) - EDGE), X1 = Math.min(w, Math.ceil(r.x + r.w) + EDGE);
      const Y0 = Math.max(0, Math.floor(r.y) - EDGE), Y1 = Math.min(h, Math.ceil(r.y + r.h) + EDGE);
      return { W: w, H: h, rect: r, X0, X1, Y0, Y1, tiles: Math.ceil((X1 - X0) / U) * Math.ceil((Y1 - Y0) / U) };
    };
    const first = area(W, H, rect);
    if (C.scaleFor(rect, outW, outH) / S <= FROM) return [{ ...first, outW, outH }];
    const w = Math.ceil(outW / S), h = Math.ceil(outH / S);
    return [{ ...first, outW: w, outH: h }, { ...area(w, h, { x: 0, y: 0, w, h }), outW, outH }];
  }
  const tiles = (...a) => plan(...a).reduce((n, p) => n + p.tiles, 0);

  // 拡大後の座標(範囲 X0, Y0 を原点とする)で RGBA を返す関数を作る
  function upscaledReader({ X0, X1, Y0, W, H, read, run, onTile }) {
    const cols = Math.ceil((X1 - X0) / U), wide = cols * U * S, T = U * S, cache = new Map();
    async function tileRow(r) {
      if (cache.has(r)) return cache.get(r);
      for (const k of cache.keys()) if (k < r - 1) cache.delete(k);
      const out = new Uint8ClampedArray(wide * T * 4), ty = Y0 + r * U - M;
      const sy = Math.max(0, ty), sh = Math.min(H, ty + N) - sy;
      for (let c = 0; c < cols; c++) {
        const tx = X0 + c * U - M, sx = Math.max(0, tx), sw = Math.min(W, tx + N) - sx;
        const px = read(sx, sy, sw, sh), nn = N * N, chw = new Float32Array(3 * nn);
        for (let y = 0, i = 0; y < N; y++) {         // 写真の外は、端の画素を延ばす
          const yy = Math.min(Math.max(ty + y - sy, 0), sh - 1) * sw;
          for (let x = 0; x < N; x++, i++) {
            const p = (yy + Math.min(Math.max(tx + x - sx, 0), sw - 1)) * 4;
            chw[i] = px[p] / 255; chw[i + nn] = px[p + 1] / 255; chw[i + 2 * nn] = px[p + 2] / 255;
          }
        }
        const y = await run(chw), q = T * T;
        if (y.length !== 3 * q) throw new Error("AI の出力の大きさが違います。");
        for (let j = 0, i = 0; j < T; j++) {
          for (let k = 0, o = (j * wide + c * T) * 4; k < T; k++, i++, o += 4) {
            out[o] = y[i] * 255; out[o + 1] = y[i + q] * 255; out[o + 2] = y[i + 2 * q] * 255; out[o + 3] = 255;
          }
        }
        await onTile();
      }
      cache.set(r, out);
      return out;
    }
    return async (x, y, w, h) => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let j = 0; j < h; j++) {
        const row = await tileRow(Math.floor((y + j) / T)), at = (((y + j) % T) * wide + x) * 4;
        out.set(row.subarray(at, at + w * 4), j * w * 4);
      }
      return out;
    };
  }

  // read・write は trim-core の resample と同じ。onTile(済んだ割合) は、やめる時に Error を投げる
  async function enlarge({ W, H, rect, outW, outH, read, write, run, onTile }) {
    const passes = plan(W, H, rect, outW, outH), total = tiles(W, H, rect, outW, outH);
    let done = 0, mid = null;
    for (const [i, p] of passes.entries()) {
      const last = i === passes.length - 1, from = mid;
      const src = !from ? read : (x, y, w, h) => {
        const d = new Uint8ClampedArray(w * h * 4);
        for (let j = 0; j < h; j++) d.set(from.subarray(((y + j) * p.W + x) * 4, ((y + j) * p.W + x + w) * 4), j * w * 4);
        return d;
      };
      const next = last ? null : new Uint8ClampedArray(p.outW * p.outH * 4);
      await C.resample({
        W: (p.X1 - p.X0) * S, H: (p.Y1 - p.Y0) * S, outW: p.outW, outH: p.outH,
        rect: { x: (p.rect.x - p.X0) * S, y: (p.rect.y - p.Y0) * S, w: p.rect.w * S, h: p.rect.h * S },
        read: upscaledReader({ ...p, read: src, run, onTile: () => onTile(++done / total) }),
        write: last ? write : (y, h, d) => next.set(d, y * p.outW * 4),
      });
      mid = next;
    }
  }

  // ---------------------------------------------------------------- モデル
  async function available() {
    try { return !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch (e) { return false; }
  }
  // 部品とモデルを読み込む(初めての時だけ通信する)。使い終わったら close() でメモリを返す
  async function open() {
    const ort = await import("./ort/ort.webgpu.min.mjs");
    ort.env.wasm.wasmPaths = new URL("./ort/", document.baseURI).href;
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create("models/waifu2x.onnx", { executionProviders: ["webgpu"] });
    const run = async (chw) => {
      const r = await s.run({ x: new ort.Tensor("float32", chw, [1, 3, N, N]) }), d = r.y.data;
      r.y.dispose();
      return d;
    };
    return { run, close: () => s.release() };
  }

  const api = { LABEL, FROM, plan, tiles, enlarge, available, open };
  if (typeof module !== "undefined") module.exports = api;
  else root.SR = api;
})(this);
