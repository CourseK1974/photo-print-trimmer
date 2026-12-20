// アプリのファイルを端末に保存する。中身を直したら VERSION を上げる
// 同じドメインの他のアプリ(Photo Geotag Editor など)の保存分は消さないよう、名前の頭を 'trimtool-' にそろえる
const PREFIX = 'trimtool-';
const VERSION = PREFIX + 'v6';
// AI 拡大の部品とモデル。初めて使った時に保存し、アプリの版が上がっても残す(中身を変えたら番号を上げる)
const AI = PREFIX + 'ai-1';
const FILES = ['./', './index.html', './exif-edit.js', './trim-core.js', './sr.js', './licenses.html', './manual.html', './sizes.json', './manifest.webmanifest',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  ...['1_start', '2_edit', '3_result', '4_limit', '5_compare'].map(n => `./manual_img/${n}.jpg`)];

self.addEventListener('install', e => {
  // ブラウザが前に読んだ古いファイルを使わないよう、配布元から読み直して保存する
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION && k !== AI).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// まずネットから最新を取り、つながらないときは保存分を使う
// ブラウザの一時保存(10 分ほど)に古い版が残っていても使わないよう、毎回配布元に確かめる
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  if (/\/(ort|models)\/[^/]+$/.test(new URL(e.request.url).pathname)) {
    e.respondWith(caches.open(AI).then(async c => {
      const hit = await c.match(e.request.url);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) e.waitUntil(c.put(e.request.url, res.clone()).catch(() => {}));   // 空きが無くて保存できなくても、使うことはできる
      return res;
    }));
    return;
  }
  const fresh = e.request.mode === 'navigate'
    ? new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
    : new Request(e.request, { cache: 'no-cache' });
  e.respondWith(
    fetch(fresh)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(VERSION).then(c => c.put(e.request, copy)));
        }
        return res;
      })
      .catch(() => caches.open(VERSION).then(c => c.match(e.request, { ignoreSearch: true })))   // このアプリの保存分だけから探す
  );
});
