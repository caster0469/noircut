# NoirCut

ローカル文字起こしと3Dレイヤーを備えた、ミニマルなモノクロ・デスクトップ動画エディタ（Tauri v2 + React + TypeScript + pnpm）です。

- **構成**: Tauri v2（`src-tauri/`）と React / TypeScript / Vite フロントエンド（`src/`）による M0 土台
- **スキーマ**: `src/types/project.ts` に `.noircut.json` の最小型定義（`Project` / `Track` / `Clip` / `Transform` / `TranscriptToken` / `Scene3DObject`）を収録
- **デザイン**: `src/styles/tokens.css` にモノクロ配色（`#0A0A0A` / `#121212` / `#262626` / `#F5F5F5` / `#8A8A8A`）と低彩度トラック色を定義
- **UIシェル**: `TopBar` / `MediaBin` / `PreviewMonitor` / `Inspector` / `Timeline`（V2・V1・T1・A1・A2 + Canvas プレースホルダ）の空状態シェルを配置
- **コマンド**: `pnpm dev` / `pnpm typecheck` / `pnpm build` / `pnpm tauri dev`
