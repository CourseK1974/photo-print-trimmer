# DigiPriTrim

Photo Print Trimmer（プリント用トリミング）

写真をプリントのサイズに合わせてトリミングする、iPhone 用の Web アプリ。

https://coursek1974.github.io/photo-print-trimmer/

- ましかくから A3ノビまで 17 サイズ。決まった画素数の JPEG（300dpi、A3 と A3ノビは 254dpi・sRGB）で保存する
- トリミング後に残る面積は、元の写真の 25% 以上に限る
- 画素数が足りない時は拡大する（4 倍まで）。標準は Lanczos。1.2 倍を超える時は、画面のスイッチで AI（waifu2x の写真用モデル）も選べる（最初は切）
- AI を使った写真は、Exif の Software にモデル名と倍率を記録する
- 撮影情報（Exif）は位置情報も含めて引き継ぐ。向き・画素数・解像度・色空間・ソフト名は書き換え、サムネイルは外す
- 写真は端末の中だけで処理し、どこにも送らない

## ファイル
- `index.html` … 画面
- `trim-core.js` … 枠の計算、拡大縮小、JPEG の仕上げ、HEIC からの Exif の取り出し
- `exif-edit.js` … Exif の読み書き（[Photo Exif Editor](https://github.com/CourseK1974/photo-exif-editor) と同じもの）
- `sr.js` … AI 拡大（タイルごとに 2 倍にして、すぐ目標の大きさに縮める。WebGPU が必要）
- `models/waifu2x.onnx` … [nagadomi/waifu2x](https://github.com/nagadomi/waifu2x) の upconv_7/photo/scale2.0x を ONNX に変換したもの（MIT）
- `ort/` … onnxruntime-web 1.31.1（MIT）
- `manual.html`・`manual_img/` … 使い方ページと図（図の写真は説明用に描いた絵）
- `licenses/`・`licenses.html` … ライセンスの全文
- `sizes.json` … サイズ表
- `sw.js` … オフライン用の保存（名前の頭は `trimtool-`）

直したら index.html の版番号・script の `?v=`・sw.js の VERSION をそろえて上げる。 `ort/`・`models/` は初めて AI を使った時に別の名前（`trimtool-ai-1`）で保存し、版が上がっても残すので、中身を変えた時だけ番号を上げる。
