import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open } from '@tauri-apps/plugin-dialog';
import { FilmIcon, PlusIcon, UploadIcon } from './Icons';
import {
  dismissToast,
  importMediaPaths,
  removeAsset,
  selectAsset,
  showToast,
  useMediaStore,
} from '../store/mediaStore';
import { addMediaAssetToTimeline, addTextClip, addTrack } from '../store/timelineStore';
import type { MediaAsset, MediaKind } from '../types/project';

type ViewMode = 'grid' | 'list';
type SortMode = 'added' | 'name-asc' | 'name-desc' | 'duration-desc' | 'kind';
type RailTab = 'media' | 'text' | 'audio' | 'caption' | 'scene3d';

const IMAGE_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tif', 'tiff', 'avif', 'heic', 'heif',
];
const VIDEO_EXTENSIONS = [
  'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'mts', 'm2ts', 'wmv', 'flv', 'ogv', 'mpg', 'mpeg',
];
const AUDIO_EXTENSIONS = [
  'mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma', 'aiff', 'aif',
];

const KIND_SORT_ORDER: Record<MediaKind, number> = {
  video: 0,
  image: 1,
  audio: 2,
};

function toAssetSrc(filePath: string): string {
  try {
    return convertFileSrc(filePath);
  } catch {
    return filePath;
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '00:00';
  }
  const totalSeconds = Math.floor(ms / 1000);
  const tenths = Math.floor((ms % 1000) / 100);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}.${tenths}`;
}

function formatAssetMeta(asset: MediaAsset): string {
  const parts: string[] = [];
  if (asset.kind === 'image') {
    parts.push('IMG');
  } else {
    parts.push(formatDuration(asset.durationMs));
  }

  if (asset.width !== null && asset.height !== null) {
    parts.push(`${asset.width}×${asset.height}`);
  } else if (asset.kind === 'audio') {
    parts.push(asset.audioCodec ? asset.audioCodec.toUpperCase() : 'AUDIO');
  }

  if (asset.kind === 'video' && asset.hasAudio) {
    parts.push('A');
  }

  return parts.join(' · ');
}

function formatAssetTooltip(asset: MediaAsset): string {
  const lines = [asset.path];
  const details: string[] = [];

  if (asset.kind === 'video') {
    details.push(`動画 (${formatDuration(asset.durationMs)})`);
  } else if (asset.kind === 'image') {
    details.push('画像');
  } else {
    details.push(`音声 (${formatDuration(asset.durationMs)})`);
  }

  if (asset.width !== null && asset.height !== null) {
    details.push(`${asset.width}×${asset.height}`);
  }
  if (asset.fps !== null) {
    details.push(`${asset.fps}fps`);
  }
  if (asset.codec) {
    details.push(asset.codec);
  }
  if (asset.kind === 'video') {
    details.push(asset.hasAudio ? '音声あり' : '音声なし');
  }

  lines.push(details.join(' / '));
  lines.push('タイムラインへドラッグ、ダブルクリック、または＋ボタンで追加');
  return lines.join('\n');
}

function MediaKindIcon({ kind }: { kind: MediaKind }) {
  if (kind === 'video') {
    return <FilmIcon size={13} />;
  }

  if (kind === 'image') {
    return (
      <svg
        width={13}
        height={13}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="square"
        strokeLinejoin="miter"
        aria-hidden="true"
      >
        <rect x="2" y="3" width="12" height="10" />
        <circle cx="5.5" cy="6.2" r="1" />
        <path d="M2.5 11.5L6.2 8.2L9 10.5L11.2 8.6L13.5 11" />
      </svg>
    );
  }

  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M2.5 8H4L5.5 4.5L7.5 11.5L9.5 3.5L11.5 10L12.5 8H13.5" />
    </svg>
  );
}

function kindAccentColor(kind: MediaKind): string {
  switch (kind) {
    case 'video':
      return 'var(--color-track-video)';
    case 'audio':
      return 'var(--color-track-audio)';
    case 'image':
      return 'var(--color-text-secondary)';
  }
}

function GridIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="4.8" height="4.8" />
      <rect x="9.2" y="2" width="4.8" height="4.8" />
      <rect x="2" y="9.2" width="4.8" height="4.8" />
      <rect x="9.2" y="9.2" width="4.8" height="4.8" />
    </svg>
  );
}

function ListIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M2.5 4H13.5" />
      <path d="M2.5 8H13.5" />
      <path d="M2.5 12H13.5" />
    </svg>
  );
}

function MiniWaveform({ peaks, color }: { peaks: number[]; color: string }) {
  const sampleCount = Math.min(48, peaks.length);
  if (sampleCount === 0) return null;

  const width = 100;
  const height = 40;
  const midY = height / 2;
  const step = width / Math.max(1, sampleCount - 1);
  const points: string[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const start = Math.floor((i * peaks.length) / sampleCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / sampleCount));
    let maxPeak = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      const val = Number.isFinite(peaks[j]) ? Math.abs(peaks[j]) : 0;
      if (val > maxPeak) maxPeak = val;
    }
    const amp = Math.min(1, maxPeak) * (midY - 3);
    const x = i * step;
    points.push(`${x.toFixed(1)},${(midY - amp).toFixed(1)}`);
  }

  for (let i = sampleCount - 1; i >= 0; i--) {
    const start = Math.floor((i * peaks.length) / sampleCount);
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / sampleCount));
    let maxPeak = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      const val = Number.isFinite(peaks[j]) ? Math.abs(peaks[j]) : 0;
      if (val > maxPeak) maxPeak = val;
    }
    const amp = Math.min(1, maxPeak) * (midY - 3);
    const x = i * step;
    points.push(`${x.toFixed(1)},${(midY + amp).toFixed(1)}`);
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        opacity: 0.72,
      }}
    >
      <polygon points={points.join(' ')} fill={color} />
    </svg>
  );
}

function SearchIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L13.5 13.5" />
    </svg>
  );
}

function TextRailIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M3 3.5H13" />
      <path d="M8 3.5V12.5" />
      <path d="M5.5 12.5H10.5" />
    </svg>
  );
}

function AudioRailIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M2.5 8H4L5.5 4L7.5 12L9.5 3.5L11.5 10.5L12.5 8H13.5" />
    </svg>
  );
}

function CaptionRailIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <rect x="2" y="3.5" width="12" height="9" />
      <path d="M4.5 9H8" />
      <path d="M9.5 9H11.5" />
      <path d="M4.5 11H6.5" />
      <path d="M8 11H11.5" />
    </svg>
  );
}

function Scene3DRailIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M8 2L13.5 5V11L8 14L2.5 11V5L8 2Z" />
      <path d="M8 8V14" />
      <path d="M8 8L13.5 5" />
      <path d="M8 8L2.5 5" />
    </svg>
  );
}

const RAIL_ITEMS: ReadonlyArray<{
  id: RailTab;
  label: string;
  renderIcon: () => ReactNode;
}> = [
  { id: 'media', label: '素材', renderIcon: () => <FilmIcon size={15} /> },
  { id: 'text', label: 'テキスト', renderIcon: () => <TextRailIcon size={15} /> },
  { id: 'audio', label: '音声', renderIcon: () => <AudioRailIcon size={15} /> },
  { id: 'caption', label: '字幕', renderIcon: () => <CaptionRailIcon size={15} /> },
  { id: 'scene3d', label: '3D', renderIcon: () => <Scene3DRailIcon size={15} /> },
];

function AssetThumbnail({
  asset,
  thumbnailPath,
  waveform,
  selected,
  variant,
}: {
  asset: MediaAsset;
  thumbnailPath?: string;
  waveform?: number[];
  selected: boolean;
  variant: ViewMode;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = thumbnailPath ? toAssetSrc(thumbnailPath) : null;
  const showImage = Boolean(src && failedSrc !== src);
  const showWaveform = asset.kind === 'audio' && waveform && waveform.length > 0;
  const badgeLabel =
    asset.kind === 'image' ? 'IMG' : formatDuration(asset.durationMs);

  return (
    <div
      className="mediabin-thumb-wrap"
      style={{
        width: variant === 'grid' ? '100%' : '54px',
        height: variant === 'grid' ? undefined : '32px',
        aspectRatio: variant === 'grid' ? '16 / 9' : undefined,
        color: selected
          ? 'var(--color-text-primary)'
          : 'var(--color-text-secondary)',
      }}
    >
      {showImage && src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailedSrc(src)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      ) : showWaveform && waveform ? (
        <div
          style={{
            width: '100%',
            height: '100%',
            padding: '2px 3px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <MiniWaveform peaks={waveform} color="var(--color-text-secondary)" />
        </div>
      ) : (
        <MediaKindIcon kind={asset.kind} />
      )}
      {variant === 'grid' && (
        <span className="mediabin-duration-badge">{badgeLabel}</span>
      )}
    </div>
  );
}

interface WhisperModelSpec {
  id: string;
  label: string;
  fileName: string;
  description: string;
  sizeBytes: number;
  recommended: boolean;
  url: string;
}

interface DownloadedWhisperModel {
  id: string;
  fileName: string;
  path: string;
  sizeBytes: number;
}

interface WhisperDownloadProgress {
  modelId: string;
  fileName: string;
  status: 'starting' | 'downloading' | 'completed' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number | null;
  progress: number;
  message: string | null;
}

interface WhisperStatus {
  available: boolean;
  path: string | null;
  binaryName: string | null;
  modelsDir: string;
  downloadedModels: DownloadedWhisperModel[];
  catalog: WhisperModelSpec[];
  activeDownloads: WhisperDownloadProgress[];
}

const WHISPER_PROGRESS_EVENT = 'whisper-download-progress';

const FALLBACK_WHISPER_CATALOG: ReadonlyArray<WhisperModelSpec> = [
  {
    id: 'base',
    label: '軽量',
    fileName: 'ggml-base.bin',
    description: '高速・省容量。動作確認や短い音声向け',
    sizeBytes: 147_951_465,
    recommended: false,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
  },
  {
    id: 'small',
    label: '標準・おすすめ',
    fileName: 'ggml-small.bin',
    description: '日本語の認識精度と速度のバランスが良好',
    sizeBytes: 487_601_967,
    recommended: true,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin',
  },
  {
    id: 'medium',
    label: '高精度',
    fileName: 'ggml-medium.bin',
    description: '高い日本語精度。容量・処理時間とも大きめ',
    sizeBytes: 1_533_763_059,
    recommended: false,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin',
  },
];

function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB';
  }
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) {
    return `${(bytes / gib).toFixed(2)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / mib))} MB`;
}

function RefreshIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d="M13 8A5 5 0 1 1 11.4 4.3" />
      <path d="M11.6 2V4.7H8.9" />
    </svg>
  );
}

function WhisperSetupPanel() {
  const [status, setStatus] = useState<WhisperStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedModelId, setSelectedModelId] = useState<string>('small');
  const [downloads, setDownloads] = useState<Record<string, WhisperDownloadProgress>>({});
  const [cancellingIds, setCancellingIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'info'; message: string } | null>(
    null,
  );
  const [tauriUnavailable, setTauriUnavailable] = useState(false);
  const catalogRef = useRef<ReadonlyArray<WhisperModelSpec>>(FALLBACK_WHISPER_CATALOG);

  const catalog = status?.catalog.length ? status.catalog : FALLBACK_WHISPER_CATALOG;

  useEffect(() => {
    catalogRef.current = catalog;
  }, [catalog]);

  const refreshStatus = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    try {
      const next = await invoke<WhisperStatus>('check_whisper_status');
      setStatus(next);
      setTauriUnavailable(false);
      setDownloads((prev) => {
        const merged: Record<string, WhisperDownloadProgress> = {};
        for (const item of next.activeDownloads) {
          merged[item.modelId] = item;
        }
        // Keep active entries already received from events in case status raced.
        for (const [key, val] of Object.entries(prev)) {
          if ((val.status === 'starting' || val.status === 'downloading') && !merged[key]) {
            merged[key] = val;
          }
        }
        return merged;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('__TAURI_INTERNALS__') || message.includes('undefined')) {
        setTauriUnavailable(true);
      } else {
        setFeedback({
          kind: 'error',
          message: `状態の確認に失敗しました: ${message}`,
        });
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshStatus(false);
  }, [refreshStatus]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    try {
      listen<WhisperDownloadProgress>(WHISPER_PROGRESS_EVENT, (event) => {
        if (disposed) return;
        const payload = event.payload;
        if (!payload?.modelId) return;

        if (payload.status === 'starting' || payload.status === 'downloading') {
          setDownloads((prev) => ({
            ...prev,
            [payload.modelId]: payload,
          }));
          return;
        }

        setDownloads((prev) => {
          const next = { ...prev };
          delete next[payload.modelId];
          return next;
        });
        setCancellingIds((prev) => {
          if (!prev[payload.modelId]) return prev;
          const next = { ...prev };
          delete next[payload.modelId];
          return next;
        });

        const label =
          catalogRef.current.find((item) => item.id === payload.modelId)?.label ??
          payload.fileName;

        if (payload.status === 'completed') {
          setFeedback(null);
          showToast(`${label}（${payload.fileName}）をダウンロードしました`, 'info');
          void refreshStatus(true);
        } else if (payload.status === 'cancelled') {
          setFeedback({
            kind: 'info',
            message: payload.message ?? 'ダウンロードをキャンセルしました',
          });
        } else if (payload.status === 'error') {
          setFeedback({
            kind: 'error',
            message: payload.message ?? 'モデルのダウンロードに失敗しました',
          });
        }
      })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {
          setTauriUnavailable(true);
        });
    } catch {
      setTauriUnavailable(true);
    }

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, [refreshStatus]);

  const downloadedMap = useMemo(() => {
    const map = new Map<string, DownloadedWhisperModel>();
    if (status) {
      for (const model of status.downloadedModels) {
        map.set(model.id, model);
        map.set(model.fileName, model);
      }
    }
    return map;
  }, [status]);

  const selectedModel =
    catalog.find((item) => item.id === selectedModelId) ??
    catalog.find((item) => item.recommended) ??
    catalog[0];

  const selectedDownloaded = selectedModel
    ? downloadedMap.get(selectedModel.id) ?? downloadedMap.get(selectedModel.fileName)
    : undefined;
  const selectedProgress = selectedModel ? downloads[selectedModel.id] : undefined;
  const isSelectedDownloading = Boolean(selectedProgress);
  const isSelectedCancelling = Boolean(selectedModel && cancellingIds[selectedModel.id]);

  const handleDownload = async (model: WhisperModelSpec) => {
    setFeedback(null);
    setConfirmDeleteId(null);
    setDownloads((prev) => ({
      ...prev,
      [model.id]: {
        modelId: model.id,
        fileName: model.fileName,
        status: 'starting',
        downloadedBytes: 0,
        totalBytes: model.sizeBytes,
        progress: 0,
        message: null,
      },
    }));

    try {
      await invoke<DownloadedWhisperModel>('download_whisper_model', {
        modelId: model.id,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDownloads((prev) => {
        if (!prev[model.id]) return prev;
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
      setCancellingIds((prev) => {
        if (!prev[model.id]) return prev;
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
      if (message.includes('キャンセル')) {
        setFeedback({ kind: 'info', message });
      } else {
        setFeedback({ kind: 'error', message });
      }
    }
  };

  const handleCancel = async (modelId: string) => {
    setCancellingIds((prev) => ({ ...prev, [modelId]: true }));
    try {
      await invoke<boolean>('cancel_whisper_download', { modelId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setCancellingIds((prev) => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
      setFeedback({
        kind: 'error',
        message: `キャンセルに失敗しました: ${message}`,
      });
    }
  };

  const handleDelete = async (model: WhisperModelSpec) => {
    setFeedback(null);
    setDeletingId(model.id);
    setConfirmDeleteId(null);
    try {
      await invoke<void>('delete_whisper_model', { modelId: model.id });
      showToast(`${model.label}（${model.fileName}）を削除しました`, 'info');
      await refreshStatus(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setFeedback({
        kind: 'error',
        message: `削除に失敗しました: ${message}`,
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      aria-label="ローカル文字起こしセットアップ"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2)',
        paddingTop: 'var(--space-2)',
        borderTop: 'var(--border-subtle)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-1)',
        }}
      >
        <span
          style={{
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
            color: 'var(--color-text-primary)',
          }}
        >
          文字起こし（whisper.cpp）
        </span>
        <button
          type="button"
          className="icon-button"
          id="btn-whisper-refresh"
          title="環境を再確認"
          aria-label="whisper.cpp 環境を再確認"
          disabled={loading}
          onClick={() => void refreshStatus(false)}
          style={{ width: '20px', height: '20px' }}
        >
          <RefreshIcon size={11} />
        </button>
      </div>

      {/* Binary status / subtle installation guide */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '3px',
          padding: '6px 8px',
          border: 'var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          backgroundColor: 'var(--color-bg)',
        }}
      >
        {loading && !status ? (
          <span
            style={{
              fontSize: '10px',
              color: 'var(--color-text-secondary)',
            }}
          >
            検出中...
          </span>
        ) : tauriUnavailable ? (
          <span
            style={{
              fontSize: '10px',
              color: 'var(--color-text-muted)',
              lineHeight: 1.45,
            }}
          >
            デスクトップアプリ実行時に whisper-cli を検出し、モデルを管理できます。
          </span>
        ) : status?.available ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                aria-hidden="true"
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: 'var(--color-text-primary)',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 500,
                  color: 'var(--color-text-primary)',
                }}
              >
                {status.binaryName ?? 'whisper-cli'} 検出済み
              </span>
            </div>
            {status.path && (
              <span
                title={status.path}
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  color: 'var(--color-text-muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {status.path}
              </span>
            )}
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                aria-hidden="true"
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  border: '1px solid var(--color-text-muted)',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 500,
                  color: 'var(--color-text-secondary)',
                }}
              >
                whisper-cli 未導入
              </span>
            </div>
            <span
              style={{
                fontSize: '10px',
                color: 'var(--color-text-muted)',
                lineHeight: 1.45,
              }}
            >
              文字起こし実行時は{' '}
              <code
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  color: 'var(--color-text-secondary)',
                }}
              >
                brew install whisper-cpp
              </code>{' '}
              または whisper.cpp の{' '}
              <code
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  color: 'var(--color-text-secondary)',
                }}
              >
                whisper-cli
              </code>{' '}
              を PATH に配置してください。
            </span>
          </>
        )}
      </div>

      {/* Model catalog cards */}
      <div
        role="radiogroup"
        aria-label="日本語対応 Whisper モデル"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '5px',
        }}
      >
        <span
          style={{
            fontSize: '10px',
            color: 'var(--color-text-secondary)',
          }}
        >
          日本語対応モデル
        </span>

        {catalog.map((model) => {
          const isSelected = selectedModel?.id === model.id;
          const downloaded = downloadedMap.get(model.id) ?? downloadedMap.get(model.fileName);
          const progress = downloads[model.id];
          const pct = progress ? Math.round(Math.min(100, Math.max(0, progress.progress))) : 0;

          return (
            <button
              key={model.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              id={`btn-whisper-model-${model.id}`}
              onClick={() => {
                setSelectedModelId(model.id);
                setConfirmDeleteId(null);
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                width: '100%',
                padding: '7px 8px',
                textAlign: 'left',
                border: isSelected
                  ? '1px solid var(--color-text-primary)'
                  : 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                backgroundColor: isSelected
                  ? 'var(--color-surface-active)'
                  : 'var(--color-panel-elevated)',
                cursor: 'pointer',
                transition: 'background-color 120ms ease, border-color 120ms ease',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  width: '100%',
                }}
              >
                <span
                  style={{
                    fontSize: 'var(--text-xs)',
                    fontWeight: 600,
                    color: 'var(--color-text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {model.label}
                </span>
                {progress ? (
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: '9px',
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--color-text-primary)',
                      flexShrink: 0,
                    }}
                  >
                    {pct}%
                  </span>
                ) : downloaded ? (
                  <span
                    style={{
                      padding: '1px 4px',
                      border: '1px solid var(--color-text-secondary)',
                      borderRadius: 'var(--radius-xs)',
                      fontSize: '9px',
                      color: 'var(--color-text-primary)',
                      flexShrink: 0,
                    }}
                  >
                    導入済み
                  </span>
                ) : model.recommended ? (
                  <span
                    style={{
                      padding: '1px 4px',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-xs)',
                      fontSize: '9px',
                      color: 'var(--color-text-secondary)',
                      flexShrink: 0,
                    }}
                  >
                    推奨
                  </span>
                ) : null}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  width: '100%',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {model.fileName}
                </span>
                <span style={{ flexShrink: 0 }}>
                  {formatModelBytes(downloaded ? downloaded.sizeBytes : model.sizeBytes)}
                </span>
              </div>

              <span
                style={{
                  fontSize: '10px',
                  color: 'var(--color-text-muted)',
                  lineHeight: 1.35,
                }}
              >
                {model.description}
              </span>

              {progress && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                    width: '100%',
                    marginTop: '2px',
                  }}
                >
                  <div
                    role="progressbar"
                    aria-label={`${model.label} ダウンロード進捗`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                    style={{
                      width: '100%',
                      height: '4px',
                      borderRadius: '2px',
                      backgroundColor: 'var(--color-border)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: '100%',
                        backgroundColor: 'var(--color-text-primary)',
                        transition: 'width 120ms linear',
                      }}
                    />
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '9px',
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    <span>
                      {progress.status === 'starting' ? '接続中...' : `ダウンロード中 ${pct}%`}
                    </span>
                    <span>
                      {formatModelBytes(progress.downloadedBytes)} /{' '}
                      {formatModelBytes(progress.totalBytes ?? model.sizeBytes)}
                    </span>
                  </div>
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Selected model actions */}
      {selectedModel && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {isSelectedDownloading ? (
            <button
              type="button"
              className="ghost-button"
              id="btn-whisper-cancel"
              disabled={isSelectedCancelling}
              onClick={() => void handleCancel(selectedModel.id)}
              style={{
                width: '100%',
                justifyContent: 'center',
                marginTop: 0,
                borderRadius: 'var(--radius-md)',
              }}
            >
              {isSelectedCancelling ? 'キャンセル中...' : 'ダウンロードをキャンセル'}
            </button>
          ) : selectedDownloaded ? (
            confirmDeleteId === selectedModel.id ? (
              <div style={{ display: 'flex', gap: '4px' }}>
                <button
                  type="button"
                  className="ghost-button"
                  id="btn-whisper-delete-confirm"
                  disabled={deletingId === selectedModel.id}
                  onClick={() => void handleDelete(selectedModel)}
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    marginTop: 0,
                    borderRadius: 'var(--radius-md)',
                    borderColor: 'var(--color-text-primary)',
                  }}
                >
                  {deletingId === selectedModel.id ? '削除中...' : '削除を実行'}
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setConfirmDeleteId(null)}
                  disabled={deletingId === selectedModel.id}
                  style={{
                    marginTop: 0,
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  やめる
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="ghost-button"
                id="btn-whisper-delete"
                disabled={tauriUnavailable || deletingId !== null}
                onClick={() => setConfirmDeleteId(selectedModel.id)}
                style={{
                  width: '100%',
                  justifyContent: 'center',
                  marginTop: 0,
                  borderRadius: 'var(--radius-md)',
                }}
              >
                {selectedModel.label}を削除
              </button>
            )
          ) : (
            <button
              type="button"
              className="mediabin-import-cta"
              id="btn-whisper-download"
              disabled={tauriUnavailable || loading}
              onClick={() => void handleDownload(selectedModel)}
              style={{ height: '30px', fontSize: 'var(--text-xs)' }}
            >
              <span>
                ダウンロード（{formatModelBytes(selectedModel.sizeBytes)}）
              </span>
            </button>
          )}
        </div>
      )}

      {/* Error or cancellation notice */}
      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '6px',
            padding: '6px 8px',
            border:
              feedback.kind === 'error'
                ? '1px solid var(--color-text-secondary)'
                : 'var(--border-subtle)',
            borderRadius: 'var(--radius-sm)',
            backgroundColor: 'var(--color-bg)',
            color:
              feedback.kind === 'error'
                ? 'var(--color-text-primary)'
                : 'var(--color-text-secondary)',
            fontSize: '10px',
            lineHeight: 1.4,
          }}
        >
          <span style={{ wordBreak: 'break-word' }}>{feedback.message}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="通知を閉じる"
            onClick={() => setFeedback(null)}
            style={{ width: '16px', height: '16px', flexShrink: 0, fontSize: '11px', lineHeight: 1 }}
          >
            ×
          </button>
        </div>
      )}

      {/* Model directory path */}
      {status?.modelsDir && (
        <span
          title={status.modelsDir}
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '9px',
            color: 'var(--color-text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          保存先: {status.modelsDir}
        </span>
      )}
    </section>
  );
}

export interface MediaBinProps {
  onStartMediaDrag?: (asset: MediaAsset, e: ReactPointerEvent<HTMLElement>) => void;
}

export function MediaBin({ onStartMediaDrag }: MediaBinProps = {}) {
  const { assets, selectedAssetId, importing, toasts, thumbnails, waveforms } =
    useMediaStore();
  const [activeTab, setActiveTab] = useState<RailTab>('media');
  const [isDragOver, setIsDragOver] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('added');

  const visibleAssets = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const filtered = query
      ? assets.filter((asset) => asset.name.toLowerCase().includes(query))
      : assets;

    if (sortMode === 'added') {
      return filtered;
    }

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortMode) {
        case 'name-asc':
          return a.name.localeCompare(b.name, 'ja', { numeric: true });
        case 'name-desc':
          return b.name.localeCompare(a.name, 'ja', { numeric: true });
        case 'duration-desc':
          return b.durationMs - a.durationMs || a.name.localeCompare(b.name, 'ja', { numeric: true });
        case 'kind':
          return (
            KIND_SORT_ORDER[a.kind] - KIND_SORT_ORDER[b.kind] ||
            a.name.localeCompare(b.name, 'ja', { numeric: true })
          );
      }
    });
    return sorted;
  }, [assets, searchQuery, sortMode]);

  const audioAssets = useMemo(
    () => assets.filter((asset) => asset.kind === 'audio'),
    [assets],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    try {
      const webview = getCurrentWebview();
      webview
        .onDragDropEvent((event) => {
          if (disposed) return;
          const { type } = event.payload;
          if (type === 'enter' || type === 'over') {
            setIsDragOver(true);
          } else if (type === 'leave') {
            setIsDragOver(false);
          } else if (type === 'drop') {
            setIsDragOver(false);
            void importMediaPaths(event.payload.paths);
          }
        })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {
          // Ignore when running outside the Tauri webview runtime.
        });
    } catch {
      // Ignore when running in a plain browser without Tauri internals.
    }

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  const handleImportClick = useCallback(async (audioOnly = false) => {
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        title: audioOnly ? '音声ファイルをインポート' : 'メディアファイルをインポート',
        filters: audioOnly
          ? [{ name: '音声', extensions: AUDIO_EXTENSIONS }]
          : [
              {
                name: 'メディア (動画・画像・音声)',
                extensions: [
                  ...VIDEO_EXTENSIONS,
                  ...IMAGE_EXTENSIONS,
                  ...AUDIO_EXTENSIONS,
                ],
              },
              { name: '動画', extensions: VIDEO_EXTENSIONS },
              { name: '画像', extensions: IMAGE_EXTENSIONS },
              { name: '音声', extensions: AUDIO_EXTENSIONS },
            ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;
      await importMediaPaths(paths);
    } catch (err) {
      const detail =
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : String(err);
      showToast(`ファイル選択ダイアログを開けませんでした: ${detail}`, 'error');
    }
  }, []);

  const countLabel =
    searchQuery.trim() && visibleAssets.length !== assets.length
      ? `${visibleAssets.length}/${assets.length}`
      : `${assets.length}`;

  const activeRailLabel =
    RAIL_ITEMS.find((item) => item.id === activeTab)?.label ?? '素材';

  const renderAssetList = (items: MediaAsset[]) => {
    if (viewMode === 'grid') {
      return (
        <ul
          role="listbox"
          aria-label="Imported media assets"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: 'var(--space-2)',
            listStyle: 'none',
            margin: 0,
            padding: 0,
          }}
        >
          {items.map((asset) => {
            const selected = asset.id === selectedAssetId;
            return (
              <li
                key={asset.id}
                role="option"
                className="mediabin-card"
                aria-selected={selected}
                title={formatAssetTooltip(asset)}
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  if ((e.target as HTMLElement | null)?.closest('button')) return;
                  onStartMediaDrag?.(asset, e);
                }}
                onClick={() => selectAsset(asset.id)}
                onDoubleClick={() => addMediaAssetToTimeline(asset)}
              >
                <AssetThumbnail
                  asset={asset}
                  thumbnailPath={thumbnails[asset.id]}
                  waveform={waveforms[asset.id]}
                  selected={selected}
                  variant="grid"
                />
                <span
                  style={{
                    fontSize: 'var(--text-xs)',
                    fontWeight: 500,
                    color: 'var(--color-text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {asset.name}
                </span>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '2px',
                    minWidth: 0,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '9px',
                      fontVariantNumeric: 'tabular-nums',
                      color: 'var(--color-text-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: '5px',
                        height: '5px',
                        borderRadius: '1px',
                        backgroundColor: kindAccentColor(asset.kind),
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {asset.width !== null && asset.height !== null
                        ? `${asset.width}×${asset.height}`
                        : asset.kind === 'audio'
                          ? asset.audioCodec
                            ? asset.audioCodec.toUpperCase()
                            : 'AUDIO'
                          : 'IMG'}
                    </span>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                    <button
                      type="button"
                      className="icon-button"
                      title="タイムラインに追加"
                      aria-label={`Add ${asset.name} to timeline`}
                      onClick={(e) => {
                        e.stopPropagation();
                        addMediaAssetToTimeline(asset);
                      }}
                      style={{ width: '18px', height: '18px' }}
                    >
                      <PlusIcon size={11} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title="素材から削除"
                      aria-label={`Remove ${asset.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeAsset(asset.id);
                      }}
                      style={{
                        width: '18px',
                        height: '18px',
                        fontSize: '12px',
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      );
    }

    return (
      <ul
        role="listbox"
        aria-label="Imported media assets"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
          listStyle: 'none',
          margin: 0,
          padding: 0,
        }}
      >
        {items.map((asset) => {
          const selected = asset.id === selectedAssetId;
          return (
            <li
              key={asset.id}
              role="option"
              aria-selected={selected}
              title={formatAssetTooltip(asset)}
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement | null)?.closest('button')) return;
                onStartMediaDrag?.(asset, e);
              }}
              onClick={() => selectAsset(asset.id)}
              onDoubleClick={() => addMediaAssetToTimeline(asset)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                padding: '5px 6px',
                border: selected
                  ? '1px solid var(--color-text-primary)'
                  : 'var(--border-subtle)',
                borderLeft: `3px solid ${kindAccentColor(asset.kind)}`,
                borderRadius: 'var(--radius-md)',
                backgroundColor: selected
                  ? 'var(--color-surface-active)'
                  : 'var(--color-panel-elevated)',
                cursor: 'pointer',
                minWidth: 0,
                transition: 'background-color 120ms ease, border-color 120ms ease',
              }}
            >
              <AssetThumbnail
                asset={asset}
                thumbnailPath={thumbnails[asset.id]}
                waveform={waveforms[asset.id]}
                selected={selected}
                variant="list"
              />

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px',
                  minWidth: 0,
                  flex: 1,
                }}
              >
                <span
                  style={{
                    fontSize: 'var(--text-xs)',
                    fontWeight: 500,
                    color: 'var(--color-text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {asset.name}
                </span>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '10px',
                    fontVariantNumeric: 'tabular-nums',
                    color: 'var(--color-text-secondary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formatAssetMeta(asset)}
                </span>
              </div>

              <button
                type="button"
                className="icon-button"
                title="タイムラインに追加"
                aria-label={`Add ${asset.name} to timeline`}
                onClick={(e) => {
                  e.stopPropagation();
                  addMediaAssetToTimeline(asset);
                }}
                style={{ width: '20px', height: '20px', flexShrink: 0 }}
              >
                <PlusIcon size={12} />
              </button>

              <button
                type="button"
                className="icon-button"
                title="素材から削除"
                aria-label={`Remove ${asset.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeAsset(asset.id);
                }}
                style={{
                  width: '20px',
                  height: '20px',
                  flexShrink: 0,
                  fontSize: '13px',
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <aside
      className="panel panel-left mediabin-shell"
      aria-label="Media Bin"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <nav className="mediabin-rail" role="tablist" aria-label="素材カテゴリ" aria-orientation="vertical">
        {RAIL_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`tab-rail-${item.id}`}
              className="mediabin-rail-btn"
              aria-selected={isActive}
              aria-controls="mediabin-tabpanel"
              title={item.label}
              onClick={() => setActiveTab(item.id)}
            >
              {item.renderIcon()}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="mediabin-content" id="mediabin-tabpanel" role="tabpanel" aria-labelledby={`tab-rail-${activeTab}`}>
        <div className="panel-header">
          <span className="panel-title">{activeRailLabel}</span>
          {activeTab === 'media' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
              {assets.length > 0 && (
                <span className="panel-meta" style={{ marginRight: '4px' }}>
                  {countLabel}
                </span>
              )}
              <button
                type="button"
                className="icon-button"
                id="btn-media-view-grid"
                title="グリッド表示"
                aria-label="Grid view"
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
              >
                <GridIcon size={12} />
              </button>
              <button
                type="button"
                className="icon-button"
                id="btn-media-view-list"
                title="リスト表示"
                aria-label="List view"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
              >
                <ListIcon size={12} />
              </button>
            </div>
          )}
          {activeTab === 'audio' && audioAssets.length > 0 && (
            <span className="panel-meta">{audioAssets.length}</span>
          )}
        </div>

        {activeTab === 'media' && (
          <>
            <div className="mediabin-toolbar">
              <button
                type="button"
                className="mediabin-import-cta"
                id="btn-media-import"
                title="ファイルを追加 (ドラッグ＆ドロップ対応)"
                onClick={() => void handleImportClick(false)}
                disabled={importing}
              >
                <PlusIcon size={14} />
                <span>{importing ? '読み込み中...' : 'インポート'}</span>
              </button>

              <div className="mediabin-search-row">
                <div className="mediabin-search-wrap">
                  <span className="mediabin-search-icon" aria-hidden="true">
                    <SearchIcon size={12} />
                  </span>
                  <input
                    type="search"
                    id="input-media-search"
                    className="mediabin-search-input"
                    aria-label="素材を名前で検索"
                    placeholder="素材を検索..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                <select
                  id="select-media-sort"
                  className="mediabin-sort-select"
                  aria-label="素材の並び替え"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                >
                  <option value="added">追加順</option>
                  <option value="name-asc">名前 ↑</option>
                  <option value="name-desc">名前 ↓</option>
                  <option value="duration-desc">長さ ↓</option>
                  <option value="kind">種別</option>
                </select>
              </div>
            </div>

            <div
              className="panel-body"
              style={{
                outline: isDragOver ? '1px dashed var(--color-text-secondary)' : 'none',
                outlineOffset: '-6px',
                backgroundColor: isDragOver
                  ? 'var(--color-panel-elevated)'
                  : 'transparent',
                transition: 'background-color 120ms ease',
              }}
            >
              {assets.length === 0 ? (
                <div
                  className="mediabin-empty"
                  style={{
                    borderRadius: 'var(--radius-md)',
                    borderColor: isDragOver
                      ? 'var(--color-text-secondary)'
                      : undefined,
                  }}
                >
                  <FilmIcon size={20} className="mediabin-empty-icon" />
                  <p className="empty-heading">
                    {importing
                      ? '読み込み中...'
                      : isDragOver
                        ? 'ここにドロップして追加'
                        : '素材がありません'}
                  </p>
                  <p className="empty-hint">
                    動画・画像・音声をドラッグ＆ドロップして追加
                  </p>
                  <button
                    type="button"
                    className="ghost-button"
                    id="btn-media-dropzone-import"
                    onClick={() => void handleImportClick(false)}
                    disabled={importing}
                    style={{ borderRadius: 'var(--radius-sm)' }}
                  >
                    <UploadIcon size={13} />
                    <span>インポート</span>
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {importing && (
                    <div
                      style={{
                        padding: 'var(--space-1) var(--space-2)',
                        marginBottom: 'var(--space-1)',
                        border: 'var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--color-bg)',
                        color: 'var(--color-text-secondary)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 'var(--text-xs)',
                      }}
                    >
                      読み込み中...
                    </div>
                  )}
                  {visibleAssets.length === 0 ? (
                    <div
                      style={{
                        padding: 'var(--space-4) var(--space-2)',
                        textAlign: 'center',
                        color: 'var(--color-text-secondary)',
                        fontSize: 'var(--text-xs)',
                      }}
                    >
                      一致する素材がありません
                    </div>
                  ) : (
                    renderAssetList(visibleAssets)
                  )}
                  {isDragOver && (
                    <div
                      style={{
                        marginTop: 'var(--space-2)',
                        padding: 'var(--space-2)',
                        border: '1px dashed var(--color-text-secondary)',
                        borderRadius: 'var(--radius-sm)',
                        textAlign: 'center',
                        fontSize: 'var(--text-xs)',
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      ドロップして追加
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'text' && (
          <div className="panel-body" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="mediabin-import-cta"
              id="btn-rail-add-text"
              onClick={() => addTextClip()}
            >
              <PlusIcon size={14} />
              <span>テキストを追加</span>
            </button>
            <div className="mediabin-section-placeholder">
              <TextRailIcon size={18} />
              <p className="empty-heading">テキスト / テロップ</p>
              <p className="empty-hint">
                再生ヘッド位置のテキストトラックにクリップを配置し、右のインスペクタで編集します。
              </p>
              <button
                type="button"
                className="ghost-button"
                onClick={() => addTrack('text')}
                style={{ borderRadius: 'var(--radius-sm)' }}
              >
                <PlusIcon size={12} />
                <span>テキストトラック追加</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="panel-body" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="mediabin-import-cta"
              id="btn-rail-audio-import"
              onClick={() => void handleImportClick(true)}
              disabled={importing}
            >
              <PlusIcon size={14} />
              <span>音声をインポート</span>
            </button>
            {audioAssets.length > 0 ? (
              renderAssetList(audioAssets)
            ) : (
              <div className="mediabin-section-placeholder">
                <AudioRailIcon size={18} />
                <p className="empty-heading">音声素材がありません</p>
                <p className="empty-hint">
                  音声ファイルをドロップするか、音声トラックを追加して配置してください。
                </p>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => addTrack('audio')}
                  style={{ borderRadius: 'var(--radius-sm)' }}
                >
                  <PlusIcon size={12} />
                  <span>音声トラック追加</span>
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'caption' && (
          <div className="panel-body" style={{ gap: 'var(--space-2)' }}>
            <button
              type="button"
              className="mediabin-import-cta"
              id="btn-rail-add-caption"
              onClick={() => addTextClip()}
            >
              <PlusIcon size={14} />
              <span>テキストで字幕を追加</span>
            </button>
            <WhisperSetupPanel />
          </div>
        )}

        {activeTab === 'scene3d' && (
          <div className="panel-body" style={{ gap: 'var(--space-2)' }}>
            <div className="mediabin-section-placeholder">
              <Scene3DRailIcon size={18} />
              <p className="empty-heading">3Dシーン（準備中）</p>
              <p className="empty-hint">
                3Dアセットのライブラリと編集機能は今後対応予定です。
              </p>
              <button
                type="button"
                className="ghost-button"
                id="btn-rail-add-3d-track"
                onClick={() => addTrack('scene3d')}
                style={{ borderRadius: 'var(--radius-sm)' }}
              >
                <PlusIcon size={12} />
                <span>3Dトラック追加</span>
              </button>
            </div>
          </div>
        )}
      </div>

            {toasts.length > 0 && (
        <div
          aria-live="polite"
          style={{
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
            maxWidth: '360px',
          }}
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              role={toast.variant === 'error' ? 'alert' : 'status'}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 'var(--space-2)',
                padding: 'var(--space-2) var(--space-3)',
                border:
                  toast.variant === 'error'
                    ? '1px solid var(--color-text-secondary)'
                    : 'var(--border-default)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-panel-elevated)',
                color:
                  toast.variant === 'error'
                    ? 'var(--color-text-primary)'
                    : 'var(--color-text-secondary)',
                fontSize: 'var(--text-xs)',
                lineHeight: 1.4,
              }}
            >
              <span style={{ wordBreak: 'break-word' }}>{toast.message}</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Close notification"
                onClick={() => dismissToast(toast.id)}
                style={{
                  width: '18px',
                  height: '18px',
                  flexShrink: 0,
                  fontSize: '12px',
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
