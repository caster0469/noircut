import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AUTOSAVE_INTERVAL_MS,
  openProject,
  runAutoSaveIfNeeded,
  saveProject,
  saveProjectAs,
  useProjectStore,
} from '../store/projectStore';
import { showToast, useMediaStore } from '../store/mediaStore';
import { redo, undo, useTimelineStore } from '../store/timelineStore';
import type { MediaAsset, MediaKind } from '../types/project';
import { ExportIcon, LogoMark } from './Icons';

function FolderOpenIcon({ size = 13 }: { size?: number }) {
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
      <path d="M2 3.5H6L7.5 5H13.5V7" />
      <path d="M2 12.5V3.5" />
      <path d="M2 12.5L3.6 7H14.5L12.9 12.5H2Z" />
    </svg>
  );
}

function SaveIcon({ size = 13 }: { size?: number }) {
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
      <path d="M3 2.5H11.5L13.5 4.5V13.5H3V2.5Z" />
      <path d="M5.5 2.5V6H10.5V2.5" />
      <path d="M5 13.5V9.5H11V13.5" />
    </svg>
  );
}

function UndoIcon({ size = 13 }: { size?: number }) {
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
      <path d="M5.5 4L2.5 7L5.5 10" />
      <path d="M3 7H10C11.9 7 13.5 8.6 13.5 10.5C13.5 12 12.6 13 11 13" />
    </svg>
  );
}

function RedoIcon({ size = 13 }: { size?: number }) {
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
      <path d="M10.5 4L13.5 7L10.5 10" />
      <path d="M13 7H6C4.1 7 2.5 8.6 2.5 10.5C2.5 12 3.4 13 5 13" />
    </svg>
  );
}

interface BinaryStatus {
  available: boolean;
  path: string | null;
  version: string | null;
}

interface FfmpegStatus {
  ffmpeg: BinaryStatus;
  ffprobe: BinaryStatus;
}

interface ExportTransformPayload {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
}

interface ExportTextStylePayload {
  fontSize: number;
  color: string;
  outlineEnabled: boolean;
  outlineColor: string;
  outlineWidth: number;
  shadowEnabled: boolean;
  backgroundEnabled: boolean;
  backgroundColor: string;
}

interface ExportClipPayload {
  path: string;
  startMs: number;
  durationMs: number;
  sourceInMs: number;
  kind: MediaKind;
  hasAudio: boolean;
  volume: number;
  volumeDb?: number;
  playbackRate: number;
  fadeInSec: number;
  fadeOutSec: number;
  transform?: ExportTransformPayload;
  trackOrder: number;
}

interface ExportTextClipPayload {
  text: string;
  startMs: number;
  durationMs: number;
  trackOrder: number;
  transform?: ExportTransformPayload;
  style?: ExportTextStylePayload;
}

interface ExportResult {
  outputPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
}

type ExportPhase = 'idle' | 'exporting' | 'done' | 'error';

interface ResolutionPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

const RESOLUTION_PRESETS: ReadonlyArray<ResolutionPreset> = [
  { id: '1080p', label: '1920 × 1080', width: 1920, height: 1080 },
  { id: '720p', label: '1280 × 720', width: 1280, height: 720 },
  { id: '4k', label: '3840 × 2160', width: 3840, height: 2160 },
  { id: 'vertical', label: '1080 × 1920', width: 1080, height: 1920 },
];

const FPS_OPTIONS: ReadonlyArray<number> = [24, 30, 60];

const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'tif',
  'tiff',
  'avif',
  'heic',
  'heif',
]);

interface TopBarProps {
  projectName: string;
}

function formatBinaryTooltip(name: string, status: BinaryStatus): string {
  if (!status.available) {
    return `${name}: 未検出`;
  }
  const detail = [status.version, status.path].filter(Boolean).join(' / ');
  return detail ? `${name}: ${detail}` : `${name}: 検出済`;
}

function extractShortVersion(version: string | null): string | null {
  if (!version) return null;
  const match = version.match(/version\s+(\S+)/i);
  return match ? match[1] : null;
}

function normalizePathKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/');
}

function defaultMp4Filename(projectName: string): string {
  const sanitized = projectName
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .toLowerCase();
  const base = sanitized || 'export';
  return base.endsWith('.mp4') ? base : `${base}.mp4`;
}

function inferKindFromPath(filePath: string, asset?: MediaAsset): MediaKind {
  if (asset) return asset.kind;
  const normalized = normalizePathKey(filePath);
  const dot = normalized.lastIndexOf('.');
  const ext = dot >= 0 ? normalized.slice(dot + 1).toLowerCase() : '';
  return IMAGE_EXTS.has(ext) ? 'image' : 'video';
}

function formatDurationShort(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(clamped / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

function extractErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return '不明なエラーが発生しました';
}

function gainToVolumeDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0.001) return -60;
  return Math.min(12, Math.max(-60, Math.round(20 * Math.log10(gain) * 100) / 100));
}

function clampExportPlaybackRate(rate?: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(4, Math.max(0.25, rate));
}

function normalizeFadeSec(sec?: number): number {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return 0;
  return sec;
}

export function TopBar({ projectName }: TopBarProps) {
  const { assets } = useMediaStore();
  const { tracks, canUndo, canRedo } = useTimelineStore();
  const project = useProjectStore();
  const activeProjectName = project.projectName || projectName;
  const projectBusy = project.isSaving || project.isLoading;

  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const [outputPath, setOutputPath] = useState(() =>
    defaultMp4Filename(activeProjectName),
  );
  const [resolutionId, setResolutionId] = useState('1080p');
  const [fps, setFps] = useState(30);
  const [dialogHint, setDialogHint] = useState<string | null>(null);
  const [pickingPath, setPickingPath] = useState(false);
  const [exportPhase, setExportPhase] = useState<ExportPhase>('idle');
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void runAutoSaveIfNeeded();
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleProjectShortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (exportOpen) return;

      const keyLower = e.key.toLowerCase();
      if (keyLower === 's') {
        e.preventDefault();
        if (e.shiftKey) {
          void saveProjectAs();
        } else {
          void saveProject();
        }
        return;
      }
      if (keyLower === 'o' && !e.shiftKey) {
        e.preventDefault();
        void openProject();
      }
    };
    window.addEventListener('keydown', handleProjectShortcut);
    return () => window.removeEventListener('keydown', handleProjectShortcut);
  }, [exportOpen]);

  useEffect(() => {
    let cancelled = false;
    invoke<FfmpegStatus>('check_ffmpeg_status')
      .then((status) => {
        if (!cancelled) {
          setFfmpegStatus(status);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCheckFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && exportPhase !== 'exporting') {
        e.preventDefault();
        setExportOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [exportOpen, exportPhase]);

  const exportPlan = useMemo(() => {
    const assetByPath = new Map<string, MediaAsset>();
    for (const asset of assets) {
      assetByPath.set(normalizePathKey(asset.path), asset);
    }

    const videoClips: ExportClipPayload[] = [];
    const audioClips: ExportClipPayload[] = [];
    const textClips: ExportTextClipPayload[] = [];
    let durationMs = 0;

    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.durationMs <= 0) continue;
        const endMs = clip.startMs + clip.durationMs;

        if (track.kind === 'text') {
          if (track.hidden) continue;
          const text = clip.textContent ?? '';
          if (!text.trim()) continue;
          textClips.push({
            text,
            startMs: Math.round(clip.startMs),
            durationMs: Math.round(clip.durationMs),
            trackOrder: track.order,
            transform: clip.transform ? { ...clip.transform } : undefined,
            style: clip.textStyle ? { ...clip.textStyle } : undefined,
          });
          if (endMs > durationMs) durationMs = endMs;
          continue;
        }

        if (!clip.sourcePath) continue;
        const asset = assetByPath.get(normalizePathKey(clip.sourcePath));
        const playbackRate = clampExportPlaybackRate(clip.playbackRate);
        const rawVolume =
          typeof clip.volume === 'number' && Number.isFinite(clip.volume) && clip.volume >= 0
            ? clip.volume
            : 1;
        const volumeDb = gainToVolumeDb(rawVolume);
        const fadeInSec = normalizeFadeSec(clip.fadeInSec);
        const fadeOutSec = normalizeFadeSec(clip.fadeOutSec);

        if (track.kind === 'video') {
          const mediaKind = inferKindFromPath(clip.sourcePath, asset);
          if (!track.hidden) {
            videoClips.push({
              path: clip.sourcePath,
              startMs: Math.round(clip.startMs),
              durationMs: Math.round(clip.durationMs),
              sourceInMs: Math.max(0, Math.round(clip.sourceInMs ?? 0)),
              kind: mediaKind === 'image' ? 'image' : 'video',
              hasAudio: false,
              volume: 1,
              playbackRate: mediaKind === 'image' ? 1 : playbackRate,
              fadeInSec: 0,
              fadeOutSec: 0,
              transform: clip.transform ? { ...clip.transform } : undefined,
              trackOrder: track.order,
            });
            if (endMs > durationMs) durationMs = endMs;
          }
          if (
            mediaKind === 'video' &&
            !track.muted &&
            !clip.muted &&
            Boolean(asset?.hasAudio)
          ) {
            audioClips.push({
              path: clip.sourcePath,
              startMs: Math.round(clip.startMs),
              durationMs: Math.round(clip.durationMs),
              sourceInMs: Math.max(0, Math.round(clip.sourceInMs ?? 0)),
              kind: 'video',
              hasAudio: true,
              volume: rawVolume,
              volumeDb,
              playbackRate,
              fadeInSec,
              fadeOutSec,
              trackOrder: track.order,
            });
            if (endMs > durationMs) durationMs = endMs;
          }
        } else if (track.kind === 'audio' || track.kind === 'bgm') {
          if (track.muted || clip.muted) continue;
          audioClips.push({
            path: clip.sourcePath,
            startMs: Math.round(clip.startMs),
            durationMs: Math.round(clip.durationMs),
            sourceInMs: Math.max(0, Math.round(clip.sourceInMs ?? 0)),
            kind: 'audio',
            hasAudio: true,
            volume: rawVolume,
            volumeDb,
            playbackRate,
            fadeInSec,
            fadeOutSec,
            trackOrder: track.order,
          });
          if (endMs > durationMs) durationMs = endMs;
        }
      }
    }

    return { videoClips, audioClips, textClips, durationMs };
  }, [assets, tracks]);

  const ffmpegReady = ffmpegStatus !== null && ffmpegStatus.ffmpeg.available;
  const allReady =
    ffmpegStatus !== null &&
    ffmpegStatus.ffmpeg.available &&
    ffmpegStatus.ffprobe.available;

  let statusLabel: string | null = null;
  let statusTitle: string | undefined;

  if (checkFailed) {
    statusLabel = 'FFmpeg未検出';
    statusTitle = 'FFmpegステータスを取得できませんでした';
  } else if (ffmpegStatus !== null) {
    statusTitle = [
      formatBinaryTooltip('ffmpeg', ffmpegStatus.ffmpeg),
      formatBinaryTooltip('ffprobe', ffmpegStatus.ffprobe),
    ].join('\n');

    if (allReady) {
      const shortVersion = extractShortVersion(ffmpegStatus.ffmpeg.version);
      statusLabel = shortVersion ? `FFmpeg ${shortVersion}` : 'FFmpeg OK';
    } else if (!ffmpegStatus.ffmpeg.available) {
      statusLabel = 'FFmpeg未検出';
    } else {
      statusLabel = 'ffprobe未検出';
    }
  }

  const selectedResolution =
    RESOLUTION_PRESETS.find((r) => r.id === resolutionId) ?? RESOLUTION_PRESETS[0];

  const hasExportableClips =
    exportPlan.videoClips.length > 0 ||
    exportPlan.audioClips.length > 0 ||
    exportPlan.textClips.length > 0;

  const canStartExport =
    exportPhase !== 'exporting' &&
    ffmpegReady &&
    hasExportableClips &&
    outputPath.trim().length > 0;

  const handleOpenExport = async () => {
    setDialogHint(null);
    if (exportPhase !== 'exporting') {
      setExportPhase('idle');
      setExportResult(null);
      setExportError(null);
    }
    setExportOpen(true);

    // Attempt native save dialog on open if user hasn't picked a path yet.
    const defaultName = defaultMp4Filename(activeProjectName);
    if (!outputPath.trim() || outputPath === defaultName) {
      setPickingPath(true);
      try {
        const picked = await invoke<string | null>('pick_save_path', {
          defaultName,
        });
        if (picked) {
          setOutputPath(picked);
        }
      } catch {
        // Fallback silently to manual path input inside the modal.
      } finally {
        setPickingPath(false);
      }
    }
  };

  const handleBrowseOutputPath = async () => {
    setDialogHint(null);
    setPickingPath(true);
    try {
      const picked = await invoke<string | null>('pick_save_path', {
        defaultName: defaultMp4Filename(activeProjectName),
      });
      if (picked) {
        setOutputPath(picked);
      }
    } catch (err) {
      setDialogHint(extractErrorText(err));
    } finally {
      setPickingPath(false);
    }
  };

  const handleRunExport = async () => {
    if (!canStartExport) return;
    setExportPhase('exporting');
    setExportResult(null);
    setExportError(null);
    setDialogHint(null);

    try {
      const result = await invoke<ExportResult>('export_mp4', {
        request: {
          outputPath: outputPath.trim(),
          width: selectedResolution.width,
          height: selectedResolution.height,
          refWidth: project.width > 0 ? project.width : 1920,
          refHeight: project.height > 0 ? project.height : 1080,
          fps,
          videoClips: exportPlan.videoClips,
          audioClips: exportPlan.audioClips,
          textClips: exportPlan.textClips,
        },
      });
      setOutputPath(result.outputPath);
      setExportResult(result);
      setExportPhase('done');
      showToast(`MP4書き出し完了: ${result.outputPath}`, 'info');
    } catch (err) {
      const msg = extractErrorText(err);
      setExportError(msg);
      setExportPhase('error');
      const firstLine = msg.split('\n')[0] ?? 'MP4書き出しに失敗しました';
      showToast(firstLine, 'error');
    }
  };

  const topbarExportBadge =
    exportPhase === 'exporting'
      ? '書き出し中...'
      : exportPhase === 'done'
        ? '書き出し完了'
        : exportPhase === 'error'
          ? '書き出しエラー'
          : null;

  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-mark">
            <LogoMark size={16} />
          </span>
          <span className="brand-name">NoirCut</span>
          <span
            className="toolbar-divider"
            aria-hidden="true"
            style={{ marginLeft: 'var(--space-2)' }}
          />
          <div
            role="group"
            aria-label="プロジェクト"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              marginLeft: 'var(--space-1)',
            }}
          >
            <button
              type="button"
              id="btn-project-open"
              disabled={projectBusy}
              title="プロジェクトを開く (Ctrl+O)"
              aria-label="開く"
              onClick={() => {
                void openProject();
              }}
              onMouseEnter={(e) => {
                if (!projectBusy) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--color-bg)';
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                height: '26px',
                padding: '0 7px',
                border: 'var(--border-default)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: projectBusy
                  ? 'var(--color-text-muted)'
                  : 'var(--color-text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                opacity: projectBusy ? 0.5 : 1,
                cursor: projectBusy ? 'not-allowed' : 'pointer',
                transition: 'background-color 120ms ease, color 120ms ease',
              }}
            >
              <FolderOpenIcon size={12} />
              <span>{project.isLoading ? '読込中...' : '開く'}</span>
            </button>
            <button
              type="button"
              id="btn-project-save"
              disabled={projectBusy}
              title={
                project.projectPath
                  ? `保存 (Ctrl+S) — ${project.projectPath}`
                  : '保存 / 名前を付けて保存 (Ctrl+S)'
              }
              aria-label="保存"
              onClick={() => {
                void saveProject();
              }}
              onMouseEnter={(e) => {
                if (!projectBusy) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--color-bg)';
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                height: '26px',
                padding: '0 7px',
                border: project.isDirty
                  ? '1px solid var(--color-text-secondary)'
                  : 'var(--border-default)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: projectBusy
                  ? 'var(--color-text-muted)'
                  : 'var(--color-text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: project.isDirty ? 600 : 500,
                whiteSpace: 'nowrap',
                opacity: projectBusy ? 0.5 : 1,
                cursor: projectBusy ? 'not-allowed' : 'pointer',
                transition: 'background-color 120ms ease, color 120ms ease',
              }}
            >
              <SaveIcon size={12} />
              <span>{project.isSaving ? '保存中...' : '保存'}</span>
            </button>
            <button
              type="button"
              id="btn-project-save-as"
              disabled={projectBusy}
              title="名前を付けて保存 (Ctrl+Shift+S)"
              aria-label="名前を付けて保存"
              onClick={() => {
                void saveProjectAs();
              }}
              onMouseEnter={(e) => {
                if (!projectBusy) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--color-bg)';
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                height: '26px',
                padding: '0 7px',
                border: 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: projectBusy
                  ? 'var(--color-text-muted)'
                  : 'var(--color-text-secondary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                opacity: projectBusy ? 0.5 : 1,
                cursor: projectBusy ? 'not-allowed' : 'pointer',
                transition: 'background-color 120ms ease, color 120ms ease',
              }}
            >
              <span>別名保存</span>
            </button>
          </div>
          <span
            className="toolbar-divider"
            aria-hidden="true"
            style={{ marginLeft: 'var(--space-1)' }}
          />
          <div
            role="group"
            aria-label="編集履歴"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              marginLeft: 'var(--space-1)',
            }}
          >
            <button
              type="button"
              id="btn-history-undo"
              disabled={!canUndo}
              title={
                canUndo
                  ? '元に戻す (Ctrl+Z)'
                  : '元に戻せる操作はありません (Ctrl+Z)'
              }
              aria-label="元に戻す"
              onClick={() => {
                undo();
              }}
              onMouseEnter={(e) => {
                if (canUndo) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--color-bg)';
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                height: '26px',
                padding: '0 8px',
                border: canUndo
                  ? 'var(--border-default)'
                  : 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: canUndo
                  ? 'var(--color-text-primary)'
                  : 'var(--color-text-muted)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                opacity: canUndo ? 1 : 0.45,
                cursor: canUndo ? 'pointer' : 'not-allowed',
                transition: 'background-color 120ms ease, color 120ms ease',
              }}
            >
              <UndoIcon size={13} />
              <span>元に戻す</span>
            </button>
            <button
              type="button"
              id="btn-history-redo"
              disabled={!canRedo}
              title={
                canRedo
                  ? 'やり直し (Ctrl+Shift+Z / Ctrl+Y)'
                  : 'やり直せる操作はありません (Ctrl+Shift+Z / Ctrl+Y)'
              }
              aria-label="やり直し"
              onClick={() => {
                redo();
              }}
              onMouseEnter={(e) => {
                if (canRedo) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--color-bg)';
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                height: '26px',
                padding: '0 8px',
                border: canRedo
                  ? 'var(--border-default)'
                  : 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: canRedo
                  ? 'var(--color-text-primary)'
                  : 'var(--color-text-muted)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                opacity: canRedo ? 1 : 0.45,
                cursor: canRedo ? 'pointer' : 'not-allowed',
                transition: 'background-color 120ms ease, color 120ms ease',
              }}
            >
              <RedoIcon size={13} />
              <span>やり直し</span>
            </button>
          </div>
        </div>

        <div className="topbar-center" aria-label="Active project">
          <span
            className="project-name"
            title={project.projectPath ?? undefined}
          >
            {activeProjectName}
          </span>
          {project.isDirty && (
            <span
              aria-label="未保存の変更があります"
              title="未保存の変更があります"
              style={{
                color: 'var(--color-text-secondary)',
                fontSize: 'var(--text-sm)',
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              •
            </span>
          )}
          <span className="project-ext">.noircut.json</span>
        </div>

        <div className="topbar-right">
          {topbarExportBadge !== null && !exportOpen && (
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              role="status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                height: '24px',
                padding: '0 var(--space-2)',
                border:
                  exportPhase === 'error'
                    ? '1px solid var(--color-text-secondary)'
                    : 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color:
                  exportPhase === 'error' || exportPhase === 'exporting'
                    ? 'var(--color-text-primary)'
                    : 'var(--color-text-secondary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 'var(--text-xs)',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
              }}
            >
              {topbarExportBadge}
            </button>
          )}
          {statusLabel !== null && (
            <span
              role="status"
              title={statusTitle}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                height: '24px',
                maxWidth: '180px',
                padding: '0 var(--space-2)',
                border: 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: allReady
                  ? 'var(--color-text-secondary)'
                  : 'var(--color-text-muted)',
                fontFamily: 'var(--font-mono)',
                fontSize: 'var(--text-xs)',
                whiteSpace: 'nowrap',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: '5px',
                  height: '5px',
                  flexShrink: 0,
                  borderRadius: '1px',
                  backgroundColor: allReady
                    ? 'var(--color-text-secondary)'
                    : 'transparent',
                  border: allReady ? 'none' : '1px solid var(--color-text-muted)',
                }}
              />
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {statusLabel}
              </span>
            </span>
          )}
          <button
            type="button"
            className="export-button"
            id="btn-export"
            onClick={() => void handleOpenExport()}
          >
            <ExportIcon size={13} />
            <span>Export</span>
          </button>
        </div>
      </header>

      {exportOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-modal-title"
          onClick={() => {
            if (exportPhase !== 'exporting') {
              setExportOpen(false);
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'rgba(0, 0, 0, 0.72)',
            padding: 'var(--space-4)',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '460px',
              backgroundColor: 'var(--color-panel)',
              border: 'var(--border-default)',
              borderRadius: 'var(--radius-xs)',
              display: 'flex',
              flexDirection: 'column',
              color: 'var(--color-text-primary)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                height: '38px',
                padding: '0 var(--space-3)',
                borderBottom: 'var(--border-default)',
              }}
            >
              <span
                id="export-modal-title"
                style={{
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-secondary)',
                }}
              >
                Export MP4
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="閉じる"
                disabled={exportPhase === 'exporting'}
                onClick={() => setExportOpen(false)}
                style={{ fontSize: '14px', lineHeight: 1 }}
              >
                ×
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-3)',
                padding: 'var(--space-4)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: 'var(--space-2) var(--space-3)',
                  border: 'var(--border-subtle)',
                  backgroundColor: 'var(--color-bg)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 'var(--text-xs)',
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span>尺 {formatDurationShort(exportPlan.durationMs)}</span>
                <span>
                  V {exportPlan.videoClips.length} / T {exportPlan.textClips.length} / A{' '}
                  {exportPlan.audioClips.length}
                </span>
                <span>H.264 · AAC</span>
              </div>

              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  fontSize: 'var(--text-xs)',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span>出力先パス</span>
                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                  <input
                    id="export-output-path"
                    type="text"
                    value={outputPath}
                    disabled={exportPhase === 'exporting'}
                    onChange={(e) => setOutputPath(e.target.value)}
                    placeholder="output.mp4"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      height: '30px',
                      padding: '0 var(--space-2)',
                      backgroundColor: 'var(--color-bg)',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-xs)',
                      color: 'var(--color-text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 'var(--text-xs)',
                    }}
                  />
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={exportPhase === 'exporting' || pickingPath}
                    onClick={() => void handleBrowseOutputPath()}
                    style={{ marginTop: 0, height: '30px', flexShrink: 0 }}
                  >
                    {pickingPath ? '...' : '選択'}
                  </button>
                </div>
                {dialogHint && (
                  <span style={{ color: 'var(--color-text-muted)', lineHeight: 1.4 }}>
                    {dialogHint}
                  </span>
                )}
              </label>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 'var(--space-3)',
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <span>解像度</span>
                  <select
                    id="export-resolution"
                    value={resolutionId}
                    disabled={exportPhase === 'exporting'}
                    onChange={(e) => setResolutionId(e.target.value)}
                    style={{
                      height: '30px',
                      padding: '0 var(--space-2)',
                      backgroundColor: 'var(--color-bg)',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-xs)',
                      color: 'var(--color-text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 'var(--text-xs)',
                    }}
                  >
                    {RESOLUTION_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <span>フレームレート</span>
                  <select
                    id="export-fps"
                    value={fps}
                    disabled={exportPhase === 'exporting'}
                    onChange={(e) => setFps(Number(e.target.value))}
                    style={{
                      height: '30px',
                      padding: '0 var(--space-2)',
                      backgroundColor: 'var(--color-bg)',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-xs)',
                      color: 'var(--color-text-primary)',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 'var(--text-xs)',
                    }}
                  >
                    {FPS_OPTIONS.map((value) => (
                      <option key={value} value={value}>
                        {value} fps
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {!ffmpegReady && (
                <div
                  role="status"
                  style={{
                    padding: 'var(--space-2) var(--space-3)',
                    border: 'var(--border-subtle)',
                    backgroundColor: 'var(--color-bg)',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-muted)',
                  }}
                >
                  FFmpeg が検出されていないため書き出せません
                </div>
              )}

              {ffmpegReady && !hasExportableClips && (
                <div
                  role="status"
                  style={{
                    padding: 'var(--space-2) var(--space-3)',
                    border: 'var(--border-subtle)',
                    backgroundColor: 'var(--color-bg)',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-muted)',
                  }}
                >
                  タイムラインに書き出し対象のクリップがありません
                </div>
              )}

              {exportPhase === 'exporting' && (
                <div
                  role="status"
                  style={{
                    padding: 'var(--space-2) var(--space-3)',
                    border: 'var(--border-default)',
                    backgroundColor: 'var(--color-bg)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--color-text-primary)',
                  }}
                >
                  書き出し中...
                </div>
              )}

              {exportPhase === 'done' && exportResult && (
                <div
                  role="status"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    padding: 'var(--space-2) var(--space-3)',
                    border: 'var(--border-default)',
                    backgroundColor: 'var(--color-bg)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                    書き出し完了
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      color: 'var(--color-text-secondary)',
                      wordBreak: 'break-all',
                    }}
                  >
                    {exportResult.outputPath}
                  </span>
                </div>
              )}

              {exportPhase === 'error' && exportError && (
                <div
                  role="alert"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    padding: 'var(--space-2) var(--space-3)',
                    border: '1px solid var(--color-text-secondary)',
                    backgroundColor: 'var(--color-bg)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                    書き出しエラー
                  </span>
                  <pre
                    style={{
                      margin: 0,
                      maxHeight: '140px',
                      overflow: 'auto',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '10px',
                      lineHeight: 1.45,
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {exportError}
                  </pre>
                </div>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 'var(--space-2)',
                padding: 'var(--space-3) var(--space-4)',
                borderTop: 'var(--border-default)',
              }}
            >
              <button
                type="button"
                className="ghost-button"
                disabled={exportPhase === 'exporting'}
                onClick={() => setExportOpen(false)}
                style={{ marginTop: 0 }}
              >
                {exportPhase === 'done' ? '閉じる' : 'キャンセル'}
              </button>
              <button
                type="button"
                className="export-button"
                id="btn-export-start"
                disabled={!canStartExport}
                onClick={() => void handleRunExport()}
                style={{
                  opacity: canStartExport ? 1 : 0.45,
                  cursor: canStartExport ? 'pointer' : 'default',
                }}
              >
                {exportPhase === 'exporting' ? '書き出し中...' : 'MP4 書き出し'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
