import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { Clip, MediaAsset, Track, TrackKind } from '../types/project';
import { getMediaState, useMediaStore } from '../store/mediaStore';
import {
  DEFAULT_IMAGE_DURATION_MS,
  MIN_CLIP_DURATION_MS,
  addMediaAssetToTimeline,
  addTextClip,
  addTrack,
  beginHistoryBatch,
  commitHistoryBatch,
  copyClip,
  copySelectedClip,
  deleteClip,
  deleteSelectedClip,
  duplicateClip,
  duplicateSelectedClip,
  getTimelineContentEndMs,
  getTimelineState,
  isTrackCompatibleWithMedia,
  moveClip,
  pasteClip,
  redo,
  removeTrack,
  rippleDeleteClip,
  rippleDeleteSelectedClip,
  selectClip,
  selectTrack,
  setPlayheadMs,
  setTool,
  setZoom,
  splitClipAtPlayhead,
  stepPlayheadFrames,
  toggleSnap,
  toggleTrackHidden,
  toggleTrackLocked,
  toggleTrackMuted,
  trimClip,
  undo,
  useTimelineStore,
  zoomIn,
  zoomOut,
} from '../store/timelineStore';
import {
  CursorIcon,
  EyeIcon,
  LockIcon,
  MagnetIcon,
  MinusIcon,
  PlusIcon,
  SplitIcon,
  VolumeIcon,
} from './Icons';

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

function TrashIcon({ size = 13 }: { size?: number }) {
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
      <path d="M3 4.5H13" />
      <path d="M6 4.5V2.8H10V4.5" />
      <path d="M4.5 4.5L5.2 13H10.8L11.5 4.5" />
      <path d="M7 7.2V10.6" />
      <path d="M9 7.2V10.6" />
    </svg>
  );
}

function DuplicateIcon({ size = 13 }: { size?: number }) {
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
      <rect x="5.5" y="5.5" width="8" height="8" />
      <path d="M10.5 5.5V2.5H2.5V10.5H5.5" />
    </svg>
  );
}

function CopyIcon({ size = 13 }: { size?: number }) {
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
      <rect x="3.5" y="3.5" width="9" height="10" />
      <path d="M6 3.5V2.2H10V3.5" />
      <path d="M6 7H10" />
      <path d="M6 9.8H9" />
    </svg>
  );
}

function EyeOffIcon({ size = 11 }: { size?: number }) {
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
      <path d="M1.8 8C3.3 5.2 5.5 3.8 8 3.8C10.5 3.8 12.7 5.2 14.2 8C12.7 10.8 10.5 12.2 8 12.2C5.5 12.2 3.3 10.8 1.8 8Z" />
      <path d="M2.5 2.5L13.5 13.5" />
    </svg>
  );
}

function VolumeMutedIcon({ size = 11 }: { size?: number }) {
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
      <path d="M2.5 6H5.5L8.5 3.5V12.5L5.5 10H2.5V6Z" />
      <path d="M11 6L14 10" />
      <path d="M14 6L11 10" />
    </svg>
  );
}

function RippleDeleteIcon({ size = 13 }: { size?: number }) {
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
      <path d="M3 3V13" />
      <path d="M13 8H6" />
      <path d="M8.5 5L5.5 8L8.5 11" />
      <path d="M11 3.5L13.5 6" />
      <path d="M13.5 3.5L11 6" />
    </svg>
  );
}

function TextIcon({ size = 13 }: { size?: number }) {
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

interface ClipContextMenuState {
  clipId: string;
  clipName: string;
  trackName: string;
  locked: boolean;
  clientX: number;
  clientY: number;
  splitMs: number;
  canSplit: boolean;
  splitAtPlayhead: boolean;
}

interface ToolbarButtonProps {
  id: string;
  label: string;
  title: string;
  icon: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}

function ToolbarButton({
  id,
  label,
  title,
  icon,
  onClick,
  active = false,
  disabled = false,
}: ToolbarButtonProps) {
  const defaultBg = active ? 'var(--color-surface-active)' : 'transparent';
  return (
    <button
      type="button"
      id={id}
      disabled={disabled}
      aria-pressed={active || undefined}
      title={title}
      aria-label={label}
      onClick={onClick}
      onMouseEnter={(e) => {
        if (!disabled && !active) {
          e.currentTarget.style.backgroundColor = 'var(--color-surface-hover)';
          e.currentTarget.style.color = 'var(--color-text-primary)';
        }
      }}
      onMouseLeave={(e) => {
        if (!disabled) {
          e.currentTarget.style.backgroundColor = defaultBg;
          e.currentTarget.style.color = active
            ? 'var(--color-text-primary)'
            : 'var(--color-text-secondary)';
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        height: '24px',
        padding: '0 7px',
        border: active ? 'var(--border-default)' : '1px solid transparent',
        borderRadius: 'var(--radius-xs)',
        backgroundColor: defaultBg,
        color: disabled
          ? 'var(--color-text-muted)'
          : active
            ? 'var(--color-text-primary)'
            : 'var(--color-text-secondary)',
        fontSize: 'var(--text-xs)',
        fontWeight: active ? 600 : 500,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        opacity: disabled ? 0.38 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        transition: 'background-color 120ms ease, color 120ms ease',
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el &&
      (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable),
  );
}

function isImeComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

const BASE_PX_PER_SECOND = 60;
const DEFAULT_TRACK_ROW_HEIGHT = 40;
const DEFAULT_RULER_HEIGHT = 26;
const CLIP_VERTICAL_PADDING = 4;
const TRIM_HANDLE_PX = 6;
const SNAP_THRESHOLD_PX = 8;
const TIMELINE_TAIL_PADDING_PX = 220;
const ADD_MENU_GAP_PX = 4;
const VIEWPORT_MARGIN_PX = 8;
const ADD_MENU_MIN_WIDTH_PX = 120;
const ADD_MENU_ESTIMATED_HEIGHT_PX = 120;

const TRACK_COLOR_VAR: Record<TrackKind, string> = {
  video: '--color-track-video',
  text: '--color-track-text',
  audio: '--color-track-audio',
  bgm: '--color-track-bgm',
  scene3d: '--color-track-3d',
};

const ADD_TRACK_OPTIONS: ReadonlyArray<{
  kind: TrackKind;
  label: string;
}> = [
  { kind: 'video', label: 'Video' },
  { kind: 'text', label: 'Text' },
  { kind: 'audio', label: 'Audio' },
  { kind: 'scene3d', label: '3D' },
];

const RULER_STEPS: ReadonlyArray<{
  majorSec: number;
  minorDivisions: number;
}> = [
  { majorSec: 0.5, minorDivisions: 5 },
  { majorSec: 1, minorDivisions: 4 },
  { majorSec: 2, minorDivisions: 4 },
  { majorSec: 5, minorDivisions: 5 },
  { majorSec: 10, minorDivisions: 5 },
  { majorSec: 15, minorDivisions: 3 },
  { majorSec: 30, minorDivisions: 6 },
  { majorSec: 60, minorDivisions: 6 },
];

interface Palette {
  bg: string;
  panel: string;
  surfaceHover: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  clipSelected: string;
  playhead: string;
  snapGuide: string;
  rulerTick: string;
  fontSans: string;
  fontMono: string;
  trackColors: Record<TrackKind, string>;
  trackRowHeight: number;
  rulerHeight: number;
}

type DragSession =
  | { mode: 'scrub'; pointerId?: number }
  | {
      mode: 'move';
      clipId: string;
      sourceTrackKind: TrackKind;
      currentTrackId: string;
      grabOffsetMs: number;
      durationMs: number;
      pointerId?: number;
    }
  | {
      mode: 'trim-left' | 'trim-right';
      clipId: string;
      pointerId?: number;
    };

export interface MediaDragState {
  asset: MediaAsset;
  clientX: number;
  clientY: number;
}

interface MediaDropPreview {
  trackId: string | null;
  trackIndex: number | null;
  startMs: number;
  durationMs: number;
  label: string;
  locked: boolean;
  createsTrack: boolean;
}

function readPalette(): Palette {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;
  const readPx = (name: string, fallback: number) => {
    const parsed = Number.parseFloat(styles.getPropertyValue(name));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  return {
    bg: read('--color-bg', '#0A0A0A'),
    panel: read('--color-panel', '#121212'),
    surfaceHover: read('--color-surface-hover', '#1E1E1E'),
    border: read('--color-border', '#262626'),
    textPrimary: read('--color-text-primary', '#F5F5F5'),
    textSecondary: read('--color-text-secondary', '#8A8A8A'),
    textMuted: read('--color-text-muted', '#5C5C5C'),
    clipSelected: read('--color-clip-selected', '#FFFFFF'),
    playhead: read('--color-playhead', '#F5F5F5'),
    snapGuide: read('--color-snap-guide', '#A3A3A3'),
    rulerTick: read('--color-ruler-tick', '#3A3A3A'),
    fontSans: read('--font-sans', 'sans-serif'),
    fontMono: read('--font-mono', 'monospace'),
    trackColors: {
      video: read('--color-track-video', '#2D4A6B'),
      text: read('--color-track-text', '#6B5228'),
      audio: read('--color-track-audio', '#245447'),
      bgm: read('--color-track-bgm', '#463766'),
      scene3d: read('--color-track-3d', '#3E4C59'),
    },
    trackRowHeight: readPx('--track-row-height', DEFAULT_TRACK_ROW_HEIGHT),
    rulerHeight: readPx('--ruler-height', DEFAULT_RULER_HEIGHT),
  };
}

function formatRulerLabel(seconds: number, majorSec: number): string {
  const safe = Math.max(0, seconds);
  const pad = (n: number) => String(n).padStart(2, '0');

  if (majorSec < 1) {
    const totalTenths = Math.round(safe * 10);
    const tenths = totalTenths % 10;
    const wholeSec = Math.floor(totalTenths / 10);
    const minutes = Math.floor(wholeSec / 60);
    const secs = wholeSec % 60;
    return `${pad(minutes)}:${pad(secs)}.${tenths}`;
  }

  const wholeSec = Math.round(safe);
  const hours = Math.floor(wholeSec / 3600);
  const minutes = Math.floor((wholeSec % 3600) / 60);
  const secs = wholeSec % 60;
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${pad(minutes)}:${pad(secs)}`;
}

function formatClipDuration(ms: number): string {
  const totalSec = ms / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function chooseRulerStep(pxPerSec: number): {
  majorSec: number;
  minorDivisions: number;
} {
  for (const step of RULER_STEPS) {
    if (step.majorSec * pxPerSec >= 72) {
      return step;
    }
  }
  return RULER_STEPS[RULER_STEPS.length - 1];
}

function collectSnapTargets(
  tracks: Track[],
  playheadMs: number,
  excludeClipId: string,
): number[] {
  const targets: number[] = [0, playheadMs];
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeClipId) continue;
      targets.push(clip.startMs, clip.startMs + clip.durationMs);
    }
  }
  return targets;
}

function snapEdge(
  rawMs: number,
  targets: number[],
  thresholdMs: number,
): { snappedMs: number; guideMs: number | null } {
  let bestTarget: number | null = null;
  let bestDiff = thresholdMs + 1;

  for (const target of targets) {
    const diff = Math.abs(target - rawMs);
    if (diff <= thresholdMs && diff < bestDiff) {
      bestDiff = diff;
      bestTarget = target;
    }
  }

  if (bestTarget === null) {
    return { snappedMs: Math.max(0, rawMs), guideMs: null };
  }
  return { snappedMs: Math.max(0, bestTarget), guideMs: bestTarget };
}

function snapMoveStart(
  rawStartMs: number,
  durationMs: number,
  targets: number[],
  thresholdMs: number,
): { snappedStartMs: number; guideMs: number | null } {
  const rawEndMs = rawStartMs + durationMs;
  let bestStart = rawStartMs;
  let bestTarget: number | null = null;
  let bestDiff = thresholdMs + 1;

  for (const target of targets) {
    const startDiff = Math.abs(target - rawStartMs);
    if (startDiff <= thresholdMs && startDiff < bestDiff) {
      bestDiff = startDiff;
      bestStart = target;
      bestTarget = target;
    }

    const endDiff = Math.abs(target - rawEndMs);
    const candidateStart = target - durationMs;
    if (
      candidateStart >= 0 &&
      endDiff <= thresholdMs &&
      endDiff < bestDiff
    ) {
      bestDiff = endDiff;
      bestStart = candidateStart;
      bestTarget = target;
    }
  }

  return {
    snappedStartMs: Math.max(0, bestStart),
    guideMs: bestTarget,
  };
}

function fitCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): CanvasRenderingContext2D | null {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(cssWidth));
  const h = Math.max(1, Math.round(cssHeight));
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function hitTestTrackCanvas(
  tracks: Track[],
  clientX: number,
  clientY: number,
  rect: DOMRect,
  scrollLeft: number,
  scrollTop: number,
  pxPerSec: number,
  rowHeight: number,
): {
  timeMs: number;
  track: Track | null;
  clip: Clip | null;
  zone: 'left' | 'right' | 'body' | 'empty';
} {
  const canvasX = clientX - rect.left;
  const canvasY = clientY - rect.top;
  const timeMs = Math.max(0, ((canvasX + scrollLeft) / pxPerSec) * 1000);
  const trackIndex = Math.floor((canvasY + scrollTop) / rowHeight);

  if (trackIndex < 0 || trackIndex >= tracks.length) {
    return { timeMs, track: null, clip: null, zone: 'empty' };
  }

  const track = tracks[trackIndex];
  const rowTop = trackIndex * rowHeight - scrollTop;
  const clipTop = rowTop + CLIP_VERTICAL_PADDING;
  const clipBottom = rowTop + rowHeight - CLIP_VERTICAL_PADDING;

  if (canvasY >= clipTop && canvasY <= clipBottom) {
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const clip = track.clips[i];
      const clipX = (clip.startMs / 1000) * pxPerSec - scrollLeft;
      const clipW = Math.max(4, (clip.durationMs / 1000) * pxPerSec);
      if (canvasX >= clipX && canvasX <= clipX + clipW) {
        const handleWidth = Math.min(TRIM_HANDLE_PX, clipW / 3);
        if (canvasX - clipX <= handleWidth) {
          return { timeMs, track, clip, zone: 'left' };
        }
        if (clipX + clipW - canvasX <= handleWidth) {
          return { timeMs, track, clip, zone: 'right' };
        }
        return { timeMs, track, clip, zone: 'body' };
      }
    }
  }

  return { timeMs, track, clip: null, zone: 'empty' };
}

function drawRuler(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  scrollLeft: number,
  pxPerSec: number,
  playheadMs: number,
  palette: Palette,
): void {
  const ctx = fitCanvas(canvas, width, height);
  if (!ctx) return;

  ctx.fillStyle = palette.panel;
  ctx.fillRect(0, 0, width, height);

  const { majorSec, minorDivisions } = chooseRulerStep(pxPerSec);
  const minorSec = majorSec / minorDivisions;
  const startSec = Math.max(0, scrollLeft / pxPerSec);
  const endSec = (scrollLeft + width) / pxPerSec + majorSec;
  const firstMinorIdx = Math.floor(startSec / minorSec);
  const lastMinorIdx = Math.ceil(endSec / minorSec);

  ctx.font = `10px ${palette.fontMono}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  for (let idx = firstMinorIdx; idx <= lastMinorIdx; idx++) {
    if (idx < 0) continue;
    const sec = idx * minorSec;
    const x = Math.floor(sec * pxPerSec - scrollLeft) + 0.5;
    if (x < -1 || x > width + 1) continue;

    const isMajor = idx % minorDivisions === 0;
    ctx.strokeStyle = isMajor ? palette.textMuted : palette.rulerTick;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, isMajor ? height - 11 : height - 6);
    ctx.lineTo(x, height - 1);
    ctx.stroke();

    if (isMajor) {
      ctx.fillStyle = palette.textSecondary;
      ctx.fillText(formatRulerLabel(sec, majorSec), x + 4, 4);
    }
  }

  // Bottom border line
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, height - 0.5);
  ctx.lineTo(width, height - 0.5);
  ctx.stroke();

  // Playhead cap on ruler
  const playheadX = Math.floor((playheadMs / 1000) * pxPerSec - scrollLeft) + 0.5;
  if (playheadX >= -6 && playheadX <= width + 6) {
    ctx.fillStyle = palette.playhead;
    ctx.beginPath();
    ctx.moveTo(playheadX - 5, 0);
    ctx.lineTo(playheadX + 5, 0);
    ctx.lineTo(playheadX + 5, 6);
    ctx.lineTo(playheadX, 12);
    ctx.lineTo(playheadX - 5, 6);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = palette.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(playheadX, 11);
    ctx.lineTo(playheadX, height);
    ctx.stroke();
  }
}

type ThumbnailCacheEntry = HTMLImageElement | 'loading' | 'error';

interface TimelineMediaContext {
  assetByPath: Map<string, MediaAsset>;
  thumbnails: Record<string, string>;
  waveforms: Record<string, number[]>;
  thumbnailImages: Map<string, ThumbnailCacheEntry>;
  onRequestThumbnail: (thumbnailPath: string) => void;
}

function normalizePathKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/');
}

function toAssetSrc(filePath: string): string {
  try {
    return convertFileSrc(filePath);
  } catch {
    return filePath;
  }
}

function drawClipThumbnails(
  ctx: CanvasRenderingContext2D,
  clipX: number,
  clipY: number,
  clipW: number,
  clipH: number,
  viewportW: number,
  img: HTMLImageElement,
): void {
  const innerX = clipX + 1;
  const innerY = clipY + 1;
  const innerW = clipW - 2;
  const innerH = clipH - 2;
  if (innerW <= 2 || innerH <= 2) return;

  const aspect =
    img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 16 / 9;
  const tileW = Math.max(18, Math.min(120, Math.round(innerH * aspect)));
  const visLeft = Math.max(innerX, 0);
  const visRight = Math.min(innerX + innerW, viewportW);
  if (visRight <= visLeft) return;

  const firstTileIdx = Math.max(0, Math.floor((visLeft - innerX) / tileW));
  const lastTileIdx = Math.ceil((visRight - innerX) / tileW);

  ctx.save();
  ctx.beginPath();
  ctx.rect(innerX, innerY, innerW, innerH);
  ctx.clip();

  for (let i = firstTileIdx; i < lastTileIdx; i++) {
    const tx = innerX + i * tileW;
    if (tx >= innerX + innerW) break;
    ctx.drawImage(img, tx, innerY, tileW, innerH);
  }

  // Subtle dark veil so the flat clip label remains crisp and readable.
  ctx.fillStyle = 'rgba(10, 10, 10, 0.45)';
  ctx.fillRect(innerX, innerY, innerW, innerH);
  ctx.restore();
}

function drawClipWaveform(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  asset: MediaAsset,
  peaks: number[],
  clipX: number,
  clipY: number,
  clipW: number,
  clipH: number,
  viewportW: number,
): void {
  if (peaks.length === 0 || clipW < 8) return;
  const innerX = clipX + 1;
  const innerY = clipY + 1;
  const innerW = clipW - 2;
  const innerH = clipH - 2;
  if (innerW <= 2 || innerH <= 4) return;

  const visStartX = Math.max(innerX, 0);
  const visEndX = Math.min(innerX + innerW, viewportW);
  if (visEndX <= visStartX) return;

  const sourceDurationMs = asset.durationMs > 0 ? asset.durationMs : clip.durationMs;
  const sourceInMs = Math.max(0, clip.sourceInMs ?? 0);
  const startRatio = Math.max(0, Math.min(1, sourceInMs / sourceDurationMs));
  const endRatio = Math.max(
    startRatio,
    Math.min(1, (sourceInMs + clip.durationMs) / sourceDurationMs),
  );
  if (endRatio <= startRatio) return;

  const midY = innerY + innerH / 2;
  const maxAmp = innerH * 0.36;
  const stepPx = 2;
  const firstStep = Math.floor((visStartX - innerX) / stepPx) * stepPx;

  ctx.save();
  ctx.beginPath();
  ctx.rect(innerX, innerY, innerW, innerH);
  ctx.clip();

  ctx.strokeStyle = 'rgba(245, 245, 245, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let localX = firstStep; localX < innerW; localX += stepPx) {
    const x = innerX + localX;
    if (x > visEndX) break;
    const t0 = startRatio + (localX / innerW) * (endRatio - startRatio);
    const t1 = startRatio + ((localX + stepPx) / innerW) * (endRatio - startRatio);
    const idx0 = Math.max(0, Math.min(peaks.length - 1, Math.floor(t0 * peaks.length)));
    const idx1 = Math.max(idx0 + 1, Math.min(peaks.length, Math.ceil(t1 * peaks.length)));
    let maxPeak = 0;
    for (let i = idx0; i < idx1; i++) {
      const value = peaks[i];
      if (Number.isFinite(value) && value > maxPeak) {
        maxPeak = value;
      }
    }
    const amp = Math.max(0.5, Math.min(1, maxPeak) * maxAmp);
    const alignedX = Math.floor(x) + 0.5;
    ctx.moveTo(alignedX, midY - amp);
    ctx.lineTo(alignedX, midY + amp);
  }
  ctx.stroke();
  ctx.restore();
}

function drawTracks(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  scrollLeft: number,
  scrollTop: number,
  pxPerSec: number,
  tracks: Track[],
  selectedTrackId: string | null,
  selectedClipId: string | null,
  playheadMs: number,
  snapGuideMs: number | null,
  palette: Palette,
  media: TimelineMediaContext,
  mediaDropPreview: MediaDropPreview | null = null,
): void {
  const ctx = fitCanvas(canvas, width, height);
  if (!ctx) return;

  const rowHeight = palette.trackRowHeight;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);

  // Faint vertical grid lines aligned to major ruler ticks
  const { majorSec } = chooseRulerStep(pxPerSec);
  const startSec = Math.max(0, scrollLeft / pxPerSec);
  const endSec = (scrollLeft + width) / pxPerSec + majorSec;
  const firstGridIdx = Math.floor(startSec / majorSec);
  const lastGridIdx = Math.ceil(endSec / majorSec);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let idx = firstGridIdx; idx <= lastGridIdx; idx++) {
    if (idx <= 0) continue;
    const gx = Math.floor(idx * majorSec * pxPerSec - scrollLeft) + 0.5;
    if (gx >= 0 && gx <= width) {
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
    }
  }
  ctx.stroke();

  // Track lanes and clips
  for (let ti = 0; ti < tracks.length; ti++) {
    const track = tracks[ti];
    const rowTop = ti * rowHeight - scrollTop;
    if (rowTop + rowHeight < 0 || rowTop > height) continue;

    if (track.id === selectedTrackId) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
      ctx.fillRect(0, rowTop, width, rowHeight);
    }

    if (track.hidden) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
      ctx.fillRect(0, rowTop, width, rowHeight);
    } else if (track.locked) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, rowTop, width, rowHeight);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
      ctx.lineWidth = 1;
      const step = 12;
      for (let x = -rowHeight; x < width + rowHeight; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, rowTop + rowHeight);
        ctx.lineTo(x + rowHeight, rowTop);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Track lane divider
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rowTop + rowHeight - 0.5);
    ctx.lineTo(width, rowTop + rowHeight - 0.5);
    ctx.stroke();

    const baseColor = palette.trackColors[track.kind];
    const clipY = rowTop + CLIP_VERTICAL_PADDING;
    const clipH = Math.max(8, rowHeight - CLIP_VERTICAL_PADDING * 2);

    for (const clip of track.clips) {
      const clipX = (clip.startMs / 1000) * pxPerSec - scrollLeft;
      const clipW = Math.max(4, (clip.durationMs / 1000) * pxPerSec);
      if (clipX + clipW < 0 || clipX > width) continue;

      const isSelected = clip.id === selectedClipId;
      const alpha = track.hidden
        ? 0.28
        : track.muted
          ? 0.55
          : track.locked
            ? 0.68
            : 1;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Block body (flat fallback maintained before thumbnails/waveforms load)
      ctx.fillStyle = baseColor;
      ctx.fillRect(clipX, clipY, clipW, clipH);

      const sourceAsset = clip.sourcePath
        ? media.assetByPath.get(normalizePathKey(clip.sourcePath))
        : undefined;

      if (track.kind === 'video' && sourceAsset) {
        const thumbPath = media.thumbnails[sourceAsset.id];
        if (thumbPath) {
          const cached = media.thumbnailImages.get(thumbPath);
          if (cached instanceof HTMLImageElement) {
            drawClipThumbnails(ctx, clipX, clipY, clipW, clipH, width, cached);
          } else if (cached === undefined) {
            media.onRequestThumbnail(thumbPath);
          }
        }
      } else if (
        (track.kind === 'audio' || track.kind === 'bgm') &&
        sourceAsset
      ) {
        const peaks = media.waveforms[sourceAsset.id];
        if (peaks && peaks.length > 0) {
          drawClipWaveform(
            ctx,
            clip,
            sourceAsset,
            peaks,
            clipX,
            clipY,
            clipW,
            clipH,
            width,
          );
        }
      }

      // Subtle inner top highlight for flat depth
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.fillRect(clipX, clipY, clipW, 1);

      // Clip border: 1px crisp white border when selected, dashed when hidden
      if (isSelected) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.clipSelected;
        ctx.lineWidth = 1;
        ctx.strokeRect(
          Math.floor(clipX) + 0.5,
          Math.floor(clipY) + 0.5,
          Math.max(1, Math.round(clipW) - 1),
          Math.max(1, Math.round(clipH) - 1),
        );
      } else {
        if (track.hidden) {
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = 'rgba(245, 245, 245, 0.45)';
        } else {
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
        }
        ctx.lineWidth = 1;
        ctx.strokeRect(
          Math.floor(clipX) + 0.5,
          Math.floor(clipY) + 0.5,
          Math.max(1, Math.round(clipW) - 1),
          Math.max(1, Math.round(clipH) - 1),
        );
        ctx.setLineDash([]);
      }

      // Trim edge ticks when selected and wide enough
      if (isSelected && clipW >= 18) {
        ctx.fillStyle = palette.clipSelected;
        ctx.fillRect(clipX + 2, clipY + clipH / 2 - 5, 1, 10);
        ctx.fillRect(clipX + clipW - 3, clipY + clipH / 2 - 5, 1, 10);
      }

      // Clip name label + optional state badges / duration
      if (clipW >= 24) {
        ctx.beginPath();
        ctx.rect(clipX + 6, clipY, Math.max(0, clipW - 12), clipH);
        ctx.clip();

        ctx.fillStyle = palette.textPrimary;
        ctx.font = `500 11px ${palette.fontSans}`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        const labelText = clip.name;
        ctx.fillText(labelText, clipX + 6, clipY + clipH / 2);

        const labelEndX = clipX + 6 + ctx.measureText(labelText).width;
        let rightEdge = clipX + clipW - 6;

        const drawBadge = (badgeText: string) => {
          if (clipW < 44) return;
          ctx.font = `600 9px ${palette.fontMono}`;
          const badgeW = 13;
          const badgeH = 13;
          const badgeX = rightEdge - badgeW;
          const badgeY = clipY + (clipH - badgeH) / 2;
          if (badgeX > labelEndX + 4) {
            ctx.fillStyle = 'rgba(10, 10, 10, 0.8)';
            ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
            ctx.strokeStyle = 'rgba(245, 245, 245, 0.55)';
            ctx.lineWidth = 1;
            ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1);
            ctx.fillStyle = palette.textPrimary;
            ctx.textAlign = 'center';
            ctx.fillText(badgeText, badgeX + badgeW / 2, clipY + clipH / 2 + 0.5);
            ctx.textAlign = 'left';
            rightEdge = badgeX - 4;
          }
        };

        if (track.locked) {
          drawBadge('L');
        }
        if (track.muted) {
          drawBadge('M');
        }

        if (clipW >= 110) {
          const durationText = formatClipDuration(clip.durationMs);
          ctx.font = `10px ${palette.fontMono}`;
          const durWidth = ctx.measureText(durationText).width;
          const durX = rightEdge - durWidth;
          if (durX > labelEndX + 10) {
            ctx.fillStyle = 'rgba(245, 245, 245, 0.65)';
            ctx.fillText(durationText, durX, clipY + clipH / 2);
          }
        }
      }

      ctx.restore();
    }
  }

  // Subtle monochrome drop highlight when dragging media from Media Bin
  if (mediaDropPreview) {
    const gx = (mediaDropPreview.startMs / 1000) * pxPerSec - scrollLeft;
    const gw = Math.max(4, (mediaDropPreview.durationMs / 1000) * pxPerSec);
    const hasTrackRow =
      mediaDropPreview.trackIndex !== null &&
      mediaDropPreview.trackIndex >= 0 &&
      mediaDropPreview.trackIndex < tracks.length;
    const rowTop = hasTrackRow
      ? mediaDropPreview.trackIndex! * rowHeight - scrollTop
      : Math.max(0, Math.min(tracks.length * rowHeight - scrollTop, height - rowHeight));

    if (rowTop + rowHeight >= 0 && rowTop <= height) {
      ctx.save();
      ctx.fillStyle = mediaDropPreview.locked
        ? 'rgba(255, 255, 255, 0.025)'
        : 'rgba(255, 255, 255, 0.06)';
      ctx.fillRect(0, rowTop, width, rowHeight);

      if (!mediaDropPreview.locked) {
        ctx.strokeStyle = 'rgba(245, 245, 245, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.floor(rowTop) + 0.5);
        ctx.lineTo(width, Math.floor(rowTop) + 0.5);
        ctx.moveTo(0, Math.floor(rowTop + rowHeight) - 0.5);
        ctx.lineTo(width, Math.floor(rowTop + rowHeight) - 0.5);
        ctx.stroke();
      }

      const gy = rowTop + CLIP_VERTICAL_PADDING;
      const gh = Math.max(8, rowHeight - CLIP_VERTICAL_PADDING * 2);
      ctx.fillStyle = mediaDropPreview.locked
        ? 'rgba(255, 255, 255, 0.03)'
        : 'rgba(245, 245, 245, 0.12)';
      ctx.fillRect(gx, gy, gw, gh);

      ctx.strokeStyle = mediaDropPreview.locked
        ? 'rgba(245, 245, 245, 0.35)'
        : 'rgba(245, 245, 245, 0.72)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        Math.floor(gx) + 0.5,
        Math.floor(gy) + 0.5,
        Math.max(1, Math.round(gw) - 1),
        Math.max(1, Math.round(gh) - 1),
      );
      ctx.setLineDash([]);

      if (gw >= 28) {
        ctx.beginPath();
        ctx.rect(gx + 6, gy, Math.max(0, gw - 12), gh);
        ctx.clip();
        ctx.fillStyle = mediaDropPreview.locked
          ? 'rgba(245, 245, 245, 0.45)'
          : 'rgba(245, 245, 245, 0.85)';
        ctx.font = `500 11px ${palette.fontSans}`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(
          mediaDropPreview.createsTrack
            ? `+ ${mediaDropPreview.label}`
            : mediaDropPreview.label,
          gx + 6,
          gy + gh / 2,
        );
      }
      ctx.restore();
    }

    const tx = Math.floor(gx) + 0.5;
    if (tx >= -1 && tx <= width + 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(245, 245, 245, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, height);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Snap guide line during move/trim
  if (snapGuideMs !== null) {
    const sx = Math.floor((snapGuideMs / 1000) * pxPerSec - scrollLeft) + 0.5;
    if (sx >= -1 && sx <= width + 1) {
      ctx.save();
      ctx.strokeStyle = palette.snapGuide;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Playhead line
  const playheadX = Math.floor((playheadMs / 1000) * pxPerSec - scrollLeft) + 0.5;
  if (playheadX >= -1 && playheadX <= width + 1) {
    ctx.strokeStyle = palette.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(playheadX, 0);
    ctx.lineTo(playheadX, height);
    ctx.stroke();
  }
}

export interface TimelineProps {
  radialOpen?: boolean;
  mediaDrag?: MediaDragState | null;
  onRegisterMediaDrop?: (
    handler:
      | ((asset: MediaAsset, clientX: number, clientY: number) => boolean)
      | null,
  ) => void;
}

export function Timeline({
  radialOpen = false,
  mediaDrag = null,
  onRegisterMediaDrop,
}: TimelineProps = {}) {
  const {
    tracks,
    selectedTrackId,
    selectedClipId,
    playheadMs,
    zoom,
    snapEnabled,
    tool,
    canUndo,
    canRedo,
  } = useTimelineStore();
  const {
    assets: mediaAssets,
    thumbnails: mediaThumbnails,
    waveforms: mediaWaveforms,
  } = useMediaStore();

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addMenuPos, setAddMenuPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<ClipContextMenuState | null>(
    null,
  );
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [cursorStyle, setCursorStyle] = useState<string>('default');

  const addMenuRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuPopupRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackHeadersScrollRef = useRef<HTMLDivElement>(null);
  const rulerWrapRef = useRef<HTMLDivElement>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement>(null);
  const tracksCanvasRef = useRef<HTMLCanvasElement>(null);

  const paletteRef = useRef<Palette | null>(null);
  const scrollPosRef = useRef({ left: 0, top: 0 });
  const dragRef = useRef<DragSession | null>(null);
  const snapGuideMsRef = useRef<number | null>(null);
  const mediaDropPreviewRef = useRef<MediaDropPreview | null>(null);
  const bodyDragStyleRef = useRef<{
    cursor: string;
    userSelect: string;
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const thumbnailImagesRef = useRef<Map<string, ThumbnailCacheEntry>>(new Map());
  const requestThumbnailRef = useRef<(thumbnailPath: string) => void>(() => {});

  const applyBodyDragStyle = useCallback((cursor: string) => {
    if (!bodyDragStyleRef.current) {
      bodyDragStyleRef.current = {
        cursor: document.body.style.cursor,
        userSelect: document.body.style.userSelect,
      };
    }
    document.body.style.cursor = cursor;
    document.body.style.userSelect = 'none';
  }, []);

  const restoreBodyDragStyle = useCallback(() => {
    const saved = bodyDragStyleRef.current;
    if (!saved) return;
    bodyDragStyleRef.current = null;
    document.body.style.cursor = saved.cursor;
    document.body.style.userSelect = saved.userSelect;
  }, []);

  const releaseCanvasPointerCapture = useCallback((pointerId?: number) => {
    if (pointerId === undefined) return;
    const canvas = tracksCanvasRef.current;
    if (!canvas) return;
    try {
      if (canvas.hasPointerCapture?.(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore if pointer capture is unavailable or already released.
    }
  }, []);

  const resolveMediaDrop = useCallback(
    (
      asset: MediaAsset,
      clientX: number,
      clientY: number,
    ): MediaDropPreview | null => {
      const tracksCanvas = tracksCanvasRef.current;
      if (!tracksCanvas) return null;

      const rect = tracksCanvas.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }

      const current = getTimelineState();
      const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
      const currentRowHeight =
        paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;
      const { left, top } = scrollPosRef.current;

      const canvasX = clientX - rect.left;
      const canvasY = clientY - rect.top;
      const rawTimeMs = Math.max(
        0,
        ((canvasX + left) / currentPxPerSec) * 1000,
      );

      let startMs = rawTimeMs;
      if (current.snapEnabled) {
        const thresholdMs = (SNAP_THRESHOLD_PX / currentPxPerSec) * 1000;
        const targets = collectSnapTargets(
          current.tracks,
          current.playheadMs,
          '',
        );
        startMs = snapEdge(rawTimeMs, targets, thresholdMs).snappedMs;
      }
      startMs = Math.max(0, Math.round(startMs));

      const trackIndex = Math.floor((canvasY + top) / currentRowHeight);
      let targetTrack: Track | undefined;

      if (trackIndex >= 0 && trackIndex < current.tracks.length) {
        const hovered = current.tracks[trackIndex];
        if (isTrackCompatibleWithMedia(hovered.kind, asset.kind)) {
          targetTrack = hovered;
        }
      }

      if (!targetTrack && current.selectedTrackId) {
        const selected = current.tracks.find(
          (t) => t.id === current.selectedTrackId,
        );
        if (selected && isTrackCompatibleWithMedia(selected.kind, asset.kind)) {
          targetTrack = selected;
        }
      }

      if (!targetTrack) {
        targetTrack = current.tracks.find((t) =>
          isTrackCompatibleWithMedia(t.kind, asset.kind),
        );
      }

      const resolvedTrackIndex = targetTrack
        ? current.tracks.findIndex((t) => t.id === targetTrack!.id)
        : null;
      const rawDuration =
        asset.kind === 'image' ||
        !Number.isFinite(asset.durationMs) ||
        asset.durationMs <= 0
          ? DEFAULT_IMAGE_DURATION_MS
          : Math.round(asset.durationMs);
      const durationMs = Math.max(MIN_CLIP_DURATION_MS, rawDuration);

      return {
        trackId: targetTrack?.id ?? null,
        trackIndex: resolvedTrackIndex,
        startMs,
        durationMs,
        label: asset.name,
        locked: targetTrack?.locked ?? false,
        createsTrack: targetTrack === undefined,
      };
    },
    [],
  );

  const selectedClipTrack = useMemo(() => {
    if (!selectedClipId) return null;
    return tracks.find((t) => t.clips.some((c) => c.id === selectedClipId)) ?? null;
  }, [tracks, selectedClipId]);
  const canEditSelectedClip =
    selectedClipId !== null && !selectedClipTrack?.locked;

  const pxPerSec = BASE_PX_PER_SECOND * zoom;
  const totalClipCount = useMemo(
    () => tracks.reduce((sum, track) => sum + track.clips.length, 0),
    [tracks],
  );
  const contentEndMs = useMemo(() => getTimelineContentEndMs(tracks), [tracks]);
  const contentWidth = Math.max(
    viewport.width,
    Math.ceil((contentEndMs / 1000) * pxPerSec) + TIMELINE_TAIL_PADDING_PX,
  );
  const rowHeight = paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;
  const contentHeight = Math.max(viewport.height, tracks.length * rowHeight);

  const renderCanvases = useCallback(() => {
    const palette = paletteRef.current ?? readPalette();
    paletteRef.current = palette;

    const current = getTimelineState();
    const mediaState = getMediaState();
    const assetByPath = new Map<string, MediaAsset>();
    for (const asset of mediaState.assets) {
      assetByPath.set(normalizePathKey(asset.path), asset);
    }

    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const { left, top } = scrollPosRef.current;

    const rulerWrap = rulerWrapRef.current;
    const rulerCanvas = rulerCanvasRef.current;
    if (rulerWrap && rulerCanvas) {
      drawRuler(
        rulerCanvas,
        rulerWrap.clientWidth,
        rulerWrap.clientHeight || palette.rulerHeight,
        left,
        currentPxPerSec,
        current.playheadMs,
        palette,
      );
    }

    const scrollEl = scrollRef.current;
    const tracksCanvas = tracksCanvasRef.current;
    if (scrollEl && tracksCanvas) {
      drawTracks(
        tracksCanvas,
        scrollEl.clientWidth,
        scrollEl.clientHeight,
        left,
        top,
        currentPxPerSec,
        current.tracks,
        current.selectedTrackId,
        current.selectedClipId,
        current.playheadMs,
        snapGuideMsRef.current,
        palette,
        {
          assetByPath,
          thumbnails: mediaState.thumbnails,
          waveforms: mediaState.waveforms,
          thumbnailImages: thumbnailImagesRef.current,
          onRequestThumbnail: (thumbnailPath) =>
            requestThumbnailRef.current(thumbnailPath),
        },
        mediaDropPreviewRef.current,
      );
    }
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      renderCanvases();
    });
  }, [renderCanvases]);

  useEffect(() => {
    requestThumbnailRef.current = (thumbnailPath: string) => {
      const cache = thumbnailImagesRef.current;
      if (cache.has(thumbnailPath)) return;
      cache.set(thumbnailPath, 'loading');
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (cache.get(thumbnailPath) !== 'loading') return;
        cache.set(thumbnailPath, img);
        scheduleDraw();
      };
      img.onerror = () => {
        if (cache.get(thumbnailPath) !== 'loading') return;
        cache.set(thumbnailPath, 'error');
      };
      img.src = toAssetSrc(thumbnailPath);
    };
  }, [scheduleDraw]);

  useEffect(() => {
    if (mediaAssets.length === 0) {
      thumbnailImagesRef.current.clear();
    }
  }, [mediaAssets.length]);

  // Initial palette read and redraw on store/viewport changes
  useEffect(() => {
    paletteRef.current = readPalette();
    renderCanvases();
  }, [
    tracks,
    selectedTrackId,
    selectedClipId,
    playheadMs,
    zoom,
    snapEnabled,
    viewport.width,
    viewport.height,
    mediaAssets,
    mediaThumbnails,
    mediaWaveforms,
    renderCanvases,
  ]);

  // Observe viewport size changes for HiDPI crisp canvas sizing
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    const updateSize = () => {
      setViewport({
        width: scrollEl.clientWidth,
        height: scrollEl.clientHeight,
      });
      scheduleDraw();
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(scrollEl);
    if (rulerWrapRef.current) {
      observer.observe(rulerWrapRef.current);
    }
    return () => observer.disconnect();
  }, [scheduleDraw]);

  // Cleanup pending animation frame and any active body drag style
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      restoreBodyDragStyle();
    };
  }, [restoreBodyDragStyle]);

  // Keep media drop highlight synced while dragging from Media Bin
  useEffect(() => {
    const nextPreview = mediaDrag
      ? resolveMediaDrop(mediaDrag.asset, mediaDrag.clientX, mediaDrag.clientY)
      : null;
    mediaDropPreviewRef.current = nextPreview;
    scheduleDraw();
  }, [
    mediaDrag,
    tracks,
    selectedTrackId,
    playheadMs,
    zoom,
    snapEnabled,
    viewport.width,
    viewport.height,
    resolveMediaDrop,
    scheduleDraw,
  ]);

  // Register imperative drop handler so App pointerup places clips without races
  useEffect(() => {
    if (!onRegisterMediaDrop) return;
    const handleMediaDrop = (
      asset: MediaAsset,
      clientX: number,
      clientY: number,
    ): boolean => {
      const resolved = resolveMediaDrop(asset, clientX, clientY);
      mediaDropPreviewRef.current = null;
      if (!resolved) {
        scheduleDraw();
        return false;
      }
      const placed = addMediaAssetToTimeline(asset, {
        ...(resolved.trackId ? { trackId: resolved.trackId } : {}),
        startMs: resolved.startMs,
      });
      scheduleDraw();
      return placed !== null;
    };
    onRegisterMediaDrop(handleMediaDrop);
    return () => {
      onRegisterMediaDrop(null);
    };
  }, [onRegisterMediaDrop, resolveMediaDrop, scheduleDraw]);

  const updateAddMenuPosition = useCallback(() => {
    const buttonEl = addButtonRef.current;
    if (!buttonEl) return;

    const btnRect = buttonEl.getBoundingClientRect();
    const popupRect = addMenuPopupRef.current?.getBoundingClientRect();
    const menuW = popupRect?.width ?? ADD_MENU_MIN_WIDTH_PX;
    const menuH = popupRect?.height ?? ADD_MENU_ESTIMATED_HEIGHT_PX;

    const maxLeft = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerWidth - menuW - VIEWPORT_MARGIN_PX,
    );
    const left = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(btnRect.left, maxLeft),
    );

    const spaceBelow = window.innerHeight - btnRect.bottom - VIEWPORT_MARGIN_PX;
    const spaceAbove = btnRect.top - VIEWPORT_MARGIN_PX;
    const openAbove =
      spaceBelow < menuH + ADD_MENU_GAP_PX && spaceAbove > spaceBelow;
    const rawTop = openAbove
      ? btnRect.top - menuH - ADD_MENU_GAP_PX
      : btnRect.bottom + ADD_MENU_GAP_PX;
    const maxTop = Math.max(
      VIEWPORT_MARGIN_PX,
      window.innerHeight - menuH - VIEWPORT_MARGIN_PX,
    );
    const top = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(rawTop, maxTop),
    );

    setAddMenuPos((prev) =>
      prev && prev.top === top && prev.left === left ? prev : { top, left },
    );
  }, []);

  useLayoutEffect(() => {
    if (!addMenuOpen) return;
    updateAddMenuPosition();
  }, [addMenuOpen, updateAddMenuPosition]);

  // Close add-track dropdown on outside click, Escape, or blur, and keep it anchored
  useEffect(() => {
    if (!addMenuOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        addMenuRef.current?.contains(target) ||
        addMenuPopupRef.current?.contains(target)
      ) {
        return;
      }
      setAddMenuOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setAddMenuOpen(false);
      addButtonRef.current?.focus();
    };

    const handleViewportChange = () => {
      updateAddMenuPosition();
    };

    const handleBlur = () => {
      setAddMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [addMenuOpen, updateAddMenuPosition]);

  // Close clip context menu on outside click, resize, or blur
  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu(null);
      }
    };
    const handleDismiss = () => setContextMenu(null);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [contextMenu]);

  // Keep canvas cursor in sync when tool changes externally (e.g. radial tool wheel)
  useEffect(() => {
    if (dragRef.current) return;
    setCursorStyle(tool === 'split' ? 'crosshair' : 'default');
  }, [tool]);

  // Dismiss menus and settle any active drag when the radial tool wheel opens
  useEffect(() => {
    if (!radialOpen) return;
    setAddMenuOpen(false);
    setContextMenu(null);
    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      snapGuideMsRef.current = null;
      releaseCanvasPointerCapture(drag.pointerId);
      restoreBodyDragStyle();
      if (
        drag.mode === 'move' ||
        drag.mode === 'trim-left' ||
        drag.mode === 'trim-right'
      ) {
        commitHistoryBatch();
      }
      setCursorStyle(getTimelineState().tool === 'split' ? 'crosshair' : 'default');
      scheduleDraw();
    }
  }, [radialOpen, releaseCanvasPointerCapture, restoreBodyDragStyle, scheduleDraw]);

  // Global editing shortcuts (disabled while typing in inputs or dialogs are open)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (isImeComposing(e)) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      if (document.querySelector('[role="dialog"]')) return;

      const keyLower = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (keyLower === 'z' && !e.shiftKey) {
          e.preventDefault();
          const active = dragRef.current;
          dragRef.current = null;
          snapGuideMsRef.current = null;
          releaseCanvasPointerCapture(active?.pointerId);
          restoreBodyDragStyle();
          setContextMenu(null);
          setCursorStyle(
            getTimelineState().tool === 'split' ? 'crosshair' : 'default',
          );
          undo();
          return;
        }
        if ((keyLower === 'z' && e.shiftKey) || (keyLower === 'y' && !e.shiftKey)) {
          e.preventDefault();
          const active = dragRef.current;
          dragRef.current = null;
          snapGuideMsRef.current = null;
          releaseCanvasPointerCapture(active?.pointerId);
          restoreBodyDragStyle();
          setContextMenu(null);
          setCursorStyle(
            getTimelineState().tool === 'split' ? 'crosshair' : 'default',
          );
          redo();
          return;
        }
        if (keyLower === 'c' && !e.shiftKey) {
          const hasTextSelection = Boolean(window.getSelection()?.toString());
          if (!hasTextSelection && getTimelineState().selectedClipId) {
            e.preventDefault();
            setContextMenu(null);
            copySelectedClip();
          }
          return;
        }
        if (keyLower === 'v' && !e.shiftKey) {
          if (getTimelineState().hasClipboardClip) {
            e.preventDefault();
            setContextMenu(null);
            pasteClip();
          }
          return;
        }
        if (keyLower === 'd' && !e.shiftKey) {
          e.preventDefault();
          setContextMenu(null);
          duplicateSelectedClip();
          return;
        }
        return;
      }

      if (e.altKey) return;

      if (e.key === 'Escape') {
        setAddMenuOpen(false);
        setContextMenu(null);
        if (getTimelineState().tool === 'split') {
          setTool('select');
        }
        selectClip(null);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (getTimelineState().selectedClipId) {
          e.preventDefault();
          setContextMenu(null);
          if (e.shiftKey) {
            rippleDeleteSelectedClip();
          } else {
            deleteSelectedClip();
          }
        }
        return;
      }

      if (keyLower === 's' && !e.shiftKey) {
        if (getTimelineState().selectedClipId) {
          e.preventDefault();
          setContextMenu(null);
          splitClipAtPlayhead();
        }
        return;
      }

      if (e.key === 'ArrowLeft' && !e.shiftKey) {
        e.preventDefault();
        stepPlayheadFrames(-1);
        return;
      }

      if (e.key === 'ArrowRight' && !e.shiftKey) {
        e.preventDefault();
        stepPlayheadFrames(1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [releaseCanvasPointerCapture, restoreBodyDragStyle]);

  // Window pointermove/pointerup for smooth drag/trim/scrub
  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
      if (e.cancelable) {
        e.preventDefault();
      }

      const tracksCanvas = tracksCanvasRef.current;
      if (!tracksCanvas) return;

      const rect = tracksCanvas.getBoundingClientRect();
      const current = getTimelineState();
      const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
      const currentRowHeight =
        paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;
      const { left, top } = scrollPosRef.current;

      const canvasX = e.clientX - rect.left;
      const canvasY = e.clientY - rect.top;
      const timeMs = Math.max(0, ((canvasX + left) / currentPxPerSec) * 1000);

      if (drag.mode === 'scrub') {
        snapGuideMsRef.current = null;
        setPlayheadMs(timeMs);
        scheduleDraw();
        return;
      }

      const thresholdMs = (SNAP_THRESHOLD_PX / currentPxPerSec) * 1000;

      if (drag.mode === 'move') {
        const rawStartMs = Math.max(0, timeMs - drag.grabOffsetMs);
        let finalStartMs = rawStartMs;
        let guideMs: number | null = null;

        if (current.snapEnabled) {
          const targets = collectSnapTargets(
            current.tracks,
            current.playheadMs,
            drag.clipId,
          );
          const snapped = snapMoveStart(
            rawStartMs,
            drag.durationMs,
            targets,
            thresholdMs,
          );
          finalStartMs = snapped.snappedStartMs;
          guideMs = snapped.guideMs;
        }

        const trackIndex = Math.floor((canvasY + top) / currentRowHeight);
        let targetTrackId = drag.currentTrackId;
        if (trackIndex >= 0 && trackIndex < current.tracks.length) {
          const hovered = current.tracks[trackIndex];
          if (hovered.kind === drag.sourceTrackKind && !hovered.locked) {
            targetTrackId = hovered.id;
          }
        }

        drag.currentTrackId = targetTrackId;
        snapGuideMsRef.current = guideMs;
        moveClip(drag.clipId, targetTrackId, finalStartMs);
        scheduleDraw();
        return;
      }

      // Trim left or right
      setCursorStyle('ew-resize');
      let finalEdgeMs = timeMs;
      let guideMs: number | null = null;

      if (current.snapEnabled) {
        const targets = collectSnapTargets(
          current.tracks,
          current.playheadMs,
          drag.clipId,
        );
        const snapped = snapEdge(timeMs, targets, thresholdMs);
        finalEdgeMs = snapped.snappedMs;
        guideMs = snapped.guideMs;
      }

      snapGuideMsRef.current = guideMs;
      trimClip(
        drag.clipId,
        drag.mode === 'trim-left' ? 'left' : 'right',
        finalEdgeMs,
      );
      scheduleDraw();
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
      const mode = drag.mode;
      const pointerId = drag.pointerId;
      dragRef.current = null;
      snapGuideMsRef.current = null;
      releaseCanvasPointerCapture(pointerId);
      restoreBodyDragStyle();
      if (mode === 'move' || mode === 'trim-left' || mode === 'trim-right') {
        commitHistoryBatch();
      }
      setCursorStyle(getTimelineState().tool === 'split' ? 'crosshair' : 'default');
      scheduleDraw();
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerUp);
    };
  }, [releaseCanvasPointerCapture, restoreBodyDragStyle, scheduleDraw]);

  const handleScroll = () => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    scrollPosRef.current = {
      left: scrollEl.scrollLeft,
      top: scrollEl.scrollTop,
    };
    if (trackHeadersScrollRef.current) {
      trackHeadersScrollRef.current.scrollTop = scrollEl.scrollTop;
    }
    if (mediaDrag) {
      mediaDropPreviewRef.current = resolveMediaDrop(
        mediaDrag.asset,
        mediaDrag.clientX,
        mediaDrag.clientY,
      );
    }
    setContextMenu(null);
    scheduleDraw();
  };

  const handleHeaderWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    scrollEl.scrollTop += e.deltaY;
  };

  const handleCanvasWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(getTimelineState().zoom * factor);
    }
  };

  const handleRulerPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rulerCanvas = rulerCanvasRef.current;
    if (!rulerCanvas) return;
    setContextMenu(null);
    const rect = rulerCanvas.getBoundingClientRect();
    const current = getTimelineState();
    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const timeMs = Math.max(
      0,
      ((e.clientX - rect.left + scrollPosRef.current.left) / currentPxPerSec) *
        1000,
    );
    setPlayheadMs(timeMs);
    dragRef.current = { mode: 'scrub', pointerId: e.pointerId };
    applyBodyDragStyle('ew-resize');
    scheduleDraw();
  };

  const handleTracksPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current) return;
    const canvas = tracksCanvasRef.current;
    if (!canvas) return;
    const current = getTimelineState();
    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const currentRowHeight =
      paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;
    const hit = hitTestTrackCanvas(
      current.tracks,
      e.clientX,
      e.clientY,
      canvas.getBoundingClientRect(),
      scrollPosRef.current.left,
      scrollPosRef.current.top,
      currentPxPerSec,
      currentRowHeight,
    );

    if (current.tool === 'split') {
      setCursorStyle(
        hit.clip && hit.track
          ? hit.track.locked
            ? 'not-allowed'
            : 'crosshair'
          : 'default',
      );
      return;
    }

    if (!hit.clip || !hit.track) {
      setCursorStyle('default');
      return;
    }

    if (hit.track.locked) {
      setCursorStyle('not-allowed');
      return;
    }

    if (hit.zone === 'left' || hit.zone === 'right') {
      setCursorStyle('ew-resize');
    } else {
      setCursorStyle('grab');
    }
  };

  const handleTracksPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const canvas = tracksCanvasRef.current;
    if (!canvas) return;

    setContextMenu(null);
    setAddMenuOpen(false);

    const current = getTimelineState();
    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const currentRowHeight =
      paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;

    const hit = hitTestTrackCanvas(
      current.tracks,
      e.clientX,
      e.clientY,
      canvas.getBoundingClientRect(),
      scrollPosRef.current.left,
      scrollPosRef.current.top,
      currentPxPerSec,
      currentRowHeight,
    );

    if (current.tool === 'split') {
      if (hit.clip && hit.track) {
        selectClip(hit.clip.id);
        setPlayheadMs(hit.timeMs);
        splitClipAtPlayhead(hit.clip.id, hit.timeMs);
      } else {
        setPlayheadMs(hit.timeMs);
        if (hit.track) {
          selectTrack(hit.track.id);
        }
      }
      return;
    }

    if (hit.clip && hit.track) {
      selectClip(hit.clip.id);
      if (hit.track.locked) return;

      beginHistoryBatch();
      try {
        canvas.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable.
      }

      if (hit.zone === 'left') {
        dragRef.current = {
          mode: 'trim-left',
          clipId: hit.clip.id,
          pointerId: e.pointerId,
        };
        setCursorStyle('ew-resize');
        applyBodyDragStyle('ew-resize');
      } else if (hit.zone === 'right') {
        dragRef.current = {
          mode: 'trim-right',
          clipId: hit.clip.id,
          pointerId: e.pointerId,
        };
        setCursorStyle('ew-resize');
        applyBodyDragStyle('ew-resize');
      } else {
        dragRef.current = {
          mode: 'move',
          clipId: hit.clip.id,
          sourceTrackKind: hit.track.kind,
          currentTrackId: hit.track.id,
          grabOffsetMs: hit.timeMs - hit.clip.startMs,
          durationMs: hit.clip.durationMs,
          pointerId: e.pointerId,
        };
        setCursorStyle('grabbing');
        applyBodyDragStyle('grabbing');
      }
      return;
    }

    selectClip(null);
    if (hit.track) {
      selectTrack(hit.track.id);
    }
    setPlayheadMs(hit.timeMs);
    dragRef.current = { mode: 'scrub', pointerId: e.pointerId };
    applyBodyDragStyle('ew-resize');
  };

  const handleTracksContextMenu = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = tracksCanvasRef.current;
    if (!canvas) return;

    setAddMenuOpen(false);

    const current = getTimelineState();
    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const currentRowHeight =
      paletteRef.current?.trackRowHeight ?? DEFAULT_TRACK_ROW_HEIGHT;

    const hit = hitTestTrackCanvas(
      current.tracks,
      e.clientX,
      e.clientY,
      canvas.getBoundingClientRect(),
      scrollPosRef.current.left,
      scrollPosRef.current.top,
      currentPxPerSec,
      currentRowHeight,
    );

    if (!hit.clip || !hit.track) {
      setContextMenu(null);
      return;
    }

    selectClip(hit.clip.id);

    const clipEnd = hit.clip.startMs + hit.clip.durationMs;
    const playheadInside =
      current.playheadMs > hit.clip.startMs + 10 &&
      current.playheadMs < clipEnd - 10;
    const splitMs = playheadInside ? current.playheadMs : hit.timeMs;
    const canSplit =
      !hit.track.locked &&
      splitMs > hit.clip.startMs + 10 &&
      splitMs < clipEnd - 10;

    setContextMenu({
      clipId: hit.clip.id,
      clipName: hit.clip.name,
      trackName: hit.track.name,
      locked: hit.track.locked,
      clientX: e.clientX,
      clientY: e.clientY,
      splitMs,
      canSplit,
      splitAtPlayhead: playheadInside,
    });
  };

  const handleSplitButtonClick = () => {
    const current = getTimelineState();
    if (current.selectedClipId && splitClipAtPlayhead()) {
      if (current.tool !== 'select') {
        setTool('select');
      }
      return;
    }
    setTool(current.tool === 'split' ? 'select' : 'split');
  };

  const handleToggleAddMenu = () => {
    if (addMenuOpen) {
      setAddMenuOpen(false);
      setAddMenuPos(null);
      return;
    }
    setContextMenu(null);
    setAddMenuOpen(true);
  };

  const handleAddTrack = (kind: TrackKind) => {
    addTrack(kind);
    setAddMenuOpen(false);
    setAddMenuPos(null);
  };

  const handleContextAction = (action: () => void) => {
    setContextMenu(null);
    action();
  };

  const menuWidth = 196;
  const menuHeight = 196;
  const contextMenuLeft = contextMenu
    ? Math.max(8, Math.min(contextMenu.clientX, window.innerWidth - menuWidth - 8))
    : 0;
  const contextMenuTop = contextMenu
    ? Math.max(8, Math.min(contextMenu.clientY, window.innerHeight - menuHeight - 8))
    : 0;

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="timeline-toolbar" style={{ gap: 'var(--space-2)' }}>
        <div
          className="toolbar-group"
          aria-label="Timeline operations"
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            overflowX: 'auto',
            overflowY: 'hidden',
            gap: '2px',
          }}
        >
          <ToolbarButton
            id="btn-timeline-undo"
            label="元に戻す"
            title={
              canUndo
                ? '元に戻す (Ctrl+Z)'
                : '元に戻せる操作はありません (Ctrl+Z)'
            }
            icon={<UndoIcon size={13} />}
            disabled={!canUndo}
            onClick={() => {
              dragRef.current = null;
              snapGuideMsRef.current = null;
              setContextMenu(null);
              undo();
            }}
          />
          <ToolbarButton
            id="btn-timeline-redo"
            label="やり直し"
            title={
              canRedo
                ? 'やり直し (Ctrl+Shift+Z / Ctrl+Y)'
                : 'やり直せる操作はありません (Ctrl+Shift+Z / Ctrl+Y)'
            }
            icon={<RedoIcon size={13} />}
            disabled={!canRedo}
            onClick={() => {
              dragRef.current = null;
              snapGuideMsRef.current = null;
              setContextMenu(null);
              redo();
            }}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <ToolbarButton
            id="btn-tool-select"
            label="選択"
            title="選択・移動・トリムツール"
            icon={<CursorIcon size={13} />}
            active={tool === 'select'}
            onClick={() => setTool('select')}
          />
          <ToolbarButton
            id="btn-tool-split"
            label="分割"
            title={
              tool === 'split'
                ? '分割モード中: クリップをクリックして分割（もう一度押して終了）'
                : '選択クリップを再生ヘッドで分割 (S)／クリック分割モード切替'
            }
            icon={<SplitIcon size={13} />}
            active={tool === 'split'}
            onClick={handleSplitButtonClick}
          />
          <ToolbarButton
            id="btn-tool-duplicate"
            label="複製"
            title={
              canEditSelectedClip
                ? '選択クリップを複製 (Ctrl+D)'
                : selectedClipTrack?.locked
                  ? `${selectedClipTrack.name} はロック中のため複製できません`
                  : '複製するクリップを選択してください'
            }
            icon={<DuplicateIcon size={13} />}
            disabled={!canEditSelectedClip}
            onClick={() => {
              duplicateSelectedClip();
            }}
          />
          <ToolbarButton
            id="btn-tool-delete"
            label="削除"
            title={
              canEditSelectedClip
                ? '選択クリップを削除 (Delete / Backspace)'
                : selectedClipTrack?.locked
                  ? `${selectedClipTrack.name} はロック中のため削除できません`
                  : '削除するクリップを選択してください'
            }
            icon={<TrashIcon size={13} />}
            disabled={!canEditSelectedClip}
            onClick={() => {
              deleteSelectedClip();
            }}
          />
          <ToolbarButton
            id="btn-tool-ripple-delete"
            label="詰めて削除"
            title={
              canEditSelectedClip
                ? '選択クリップを削除して後ろを詰める (Shift+Delete)'
                : selectedClipTrack?.locked
                  ? `${selectedClipTrack.name} はロック中のため削除できません`
                  : '詰めて削除するクリップを選択してください'
            }
            icon={<RippleDeleteIcon size={13} />}
            disabled={!canEditSelectedClip}
            onClick={() => {
              rippleDeleteSelectedClip();
            }}
          />
          <span className="toolbar-divider" aria-hidden="true" />
          <ToolbarButton
            id="btn-add-text"
            label="テキスト追加"
            title="再生ヘッド位置の T1 にテキストを追加"
            icon={<TextIcon size={13} />}
            onClick={() => {
              addTextClip();
            }}
          />
        </div>

        <div
          className="toolbar-group"
          aria-label="Snap and radial tool"
          style={{ flexShrink: 0, gap: '6px' }}
        >
          <span className="toolbar-divider" aria-hidden="true" style={{ margin: 0 }} />
          <ToolbarButton
            id="btn-tool-snap"
            label="スナップ"
            title={
              snapEnabled
                ? 'スナップ ON（クリックでOFF）'
                : 'スナップ OFF（クリックでON）'
            }
            icon={<MagnetIcon size={13} />}
            active={snapEnabled}
            onClick={toggleSnap}
          />
          <span
            className="timeline-tab-hint"
            title="Tab長押しでラジアルツールメニューを表示"
          >
            Tab: ツール
          </span>
        </div>

        <div
          className="toolbar-group"
          aria-label="Timeline zoom"
          style={{ flexShrink: 0 }}
        >
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-button"
            id="btn-zoom-out"
            title="縮小"
            aria-label="Zoom out"
            onClick={zoomOut}
          >
            <MinusIcon size={13} />
          </button>
          <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="icon-button"
            id="btn-zoom-in"
            title="拡大"
            aria-label="Zoom in"
            onClick={zoomIn}
          >
            <PlusIcon size={13} />
          </button>
        </div>
      </div>

      <div className="timeline-body">
        <div
          className="track-headers"
          aria-label="Track headers"
          style={{ minHeight: 0, overflow: 'hidden' }}
        >
          <div className="track-ruler-corner">
            <span>TRACK</span>
            <span>{tracks.length}</span>
          </div>

          <div
            ref={trackHeadersScrollRef}
            className="track-headers-list"
            onWheel={handleHeaderWheel}
          >
            {tracks.map((track) => {
              const color = `var(${TRACK_COLOR_VAR[track.kind]})`;
              const isSelected = track.id === selectedTrackId;
              return (
                <div
                  className="track-header-row"
                  key={track.id}
                  onClick={() => selectTrack(track.id)}
                  style={{
                    backgroundColor: isSelected
                      ? 'var(--color-surface-active)'
                      : track.locked
                        ? 'rgba(255, 255, 255, 0.02)'
                        : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <span
                    className="track-color-bar"
                    style={{
                      backgroundColor: color,
                      opacity: track.hidden ? 0.35 : track.locked ? 0.6 : 1,
                    }}
                    aria-hidden="true"
                  />
                  <div
                    className="track-header-content"
                    style={{ padding: '0 4px 0 8px', gap: '4px' }}
                  >
                    <div
                      className="track-id-group"
                      style={{ gap: '4px', minWidth: 0 }}
                    >
                      <span
                        className="track-id"
                        style={{
                          opacity: track.hidden ? 0.42 : track.muted ? 0.65 : 1,
                          textDecoration: track.hidden
                            ? 'line-through'
                            : 'none',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {track.name}
                      </span>
                    </div>
                    <div
                      className="track-actions"
                      style={{ gap: '1px', flexShrink: 0 }}
                    >
                      <button
                        type="button"
                        className="track-action-button"
                        title={
                          track.hidden
                            ? `${track.name} を表示`
                            : `${track.name} を非表示`
                        }
                        aria-label={`Toggle ${track.name} visibility`}
                        aria-pressed={track.hidden}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrackHidden(track.id);
                        }}
                        style={{
                          boxSizing: 'border-box',
                          width: '17px',
                          height: '17px',
                          color: track.hidden
                            ? 'var(--color-text-primary)'
                            : undefined,
                          backgroundColor: track.hidden
                            ? 'var(--color-surface-active)'
                            : undefined,
                          border: track.hidden
                            ? '1px solid var(--color-text-secondary)'
                            : '1px solid transparent',
                        }}
                      >
                        {track.hidden ? (
                          <EyeOffIcon size={11} />
                        ) : (
                          <EyeIcon size={11} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="track-action-button"
                        title={
                          track.muted
                            ? `${track.name} のミュート解除`
                            : `${track.name} をミュート`
                        }
                        aria-label={`Mute ${track.name}`}
                        aria-pressed={track.muted}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrackMuted(track.id);
                        }}
                        style={{
                          boxSizing: 'border-box',
                          width: '17px',
                          height: '17px',
                          color: track.muted
                            ? 'var(--color-text-primary)'
                            : undefined,
                          backgroundColor: track.muted
                            ? 'var(--color-surface-active)'
                            : undefined,
                          border: track.muted
                            ? '1px solid var(--color-text-secondary)'
                            : '1px solid transparent',
                        }}
                      >
                        {track.muted ? (
                          <VolumeMutedIcon size={11} />
                        ) : (
                          <VolumeIcon size={11} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="track-action-button"
                        title={
                          track.locked
                            ? `${track.name} のロック解除（現在: 編集無効）`
                            : `${track.name} をロック（編集を無効化）`
                        }
                        aria-label={`Lock ${track.name}`}
                        aria-pressed={track.locked}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrackLocked(track.id);
                        }}
                        style={{
                          boxSizing: 'border-box',
                          width: '17px',
                          height: '17px',
                          color: track.locked
                            ? 'var(--color-action-fg)'
                            : undefined,
                          backgroundColor: track.locked
                            ? 'var(--color-action-bg)'
                            : undefined,
                          border: track.locked
                            ? '1px solid var(--color-action-bg)'
                            : '1px solid transparent',
                        }}
                      >
                        <LockIcon size={11} />
                      </button>
                      <button
                        type="button"
                        className="track-action-button"
                        title={
                          track.locked
                            ? `${track.name} はロック中のため削除できません`
                            : `${track.name} を削除`
                        }
                        aria-label={`Delete ${track.name}`}
                        disabled={track.locked}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeTrack(track.id);
                        }}
                        style={{
                          boxSizing: 'border-box',
                          width: '17px',
                          height: '17px',
                          fontSize: '12px',
                          lineHeight: 1,
                          opacity: track.locked ? 0.25 : 1,
                          cursor: track.locked ? 'not-allowed' : 'pointer',
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div ref={addMenuRef} className="track-add-footer">
            <button
              ref={addButtonRef}
              type="button"
              id="btn-track-add"
              className="track-add-footer-btn"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={handleToggleAddMenu}
            >
              <PlusIcon size={12} />
              <span>トラック追加</span>
            </button>

            {addMenuOpen &&
              createPortal(
                <div
                  ref={addMenuPopupRef}
                  role="menu"
                  aria-label="トラック種別を選択"
                  style={{
                    position: 'fixed',
                    top: `${addMenuPos?.top ?? 0}px`,
                    left: `${addMenuPos?.left ?? 0}px`,
                    zIndex: 1000,
                    minWidth: `${ADD_MENU_MIN_WIDTH_PX}px`,
                    padding: '2px',
                    border: '1px solid var(--color-border, #262626)',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--color-panel, #121212)',
                    color: 'var(--color-text-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    visibility: addMenuPos ? 'visible' : 'hidden',
                  }}
                >
                  {ADD_TRACK_OPTIONS.map((option) => (
                    <button
                      key={option.kind}
                      type="button"
                      role="menuitem"
                      onClick={() => handleAddTrack(option.kind)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        width: '100%',
                        padding: '6px var(--space-2)',
                        fontSize: 'var(--text-xs)',
                        color: 'var(--color-text-primary)',
                        textAlign: 'left',
                        borderRadius: 'var(--radius-xs)',
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.backgroundColor =
                          'var(--color-surface-hover)';
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.backgroundColor = 'transparent';
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '1px',
                          backgroundColor: `var(${TRACK_COLOR_VAR[option.kind]})`,
                          flexShrink: 0,
                        }}
                      />
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>,
                document.body,
              )}
          </div>
        </div>

        <div className="timeline-canvas-pane">
          <div
            ref={rulerWrapRef}
            className="timeline-ruler"
            style={{ padding: 0, display: 'block', position: 'relative' }}
          >
            <canvas
              ref={rulerCanvasRef}
              aria-label="Timeline ruler"
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              onPointerDown={handleRulerPointerDown}
              style={{
                display: 'block',
                width: '100%',
                height: '100%',
                cursor: 'ew-resize',
                userSelect: 'none',
                touchAction: 'none',
              }}
            />
          </div>

          <div
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              ref={scrollRef}
              className="timeline-canvas-wrap"
              onScroll={handleScroll}
              onWheel={handleCanvasWheel}
              style={{ overflow: 'auto', position: 'relative' }}
            >
              <div
                style={{
                  width: `${contentWidth}px`,
                  height: `${contentHeight}px`,
                  position: 'relative',
                }}
              >
                <canvas
                  ref={tracksCanvasRef}
                  className="timeline-canvas"
                  id="timeline-canvas"
                  aria-label="Timeline canvas"
                  draggable={false}
                  onDragStart={(e) => e.preventDefault()}
                  onPointerMove={handleTracksPointerMove}
                  onPointerDown={handleTracksPointerDown}
                  onContextMenu={handleTracksContextMenu}
                  onPointerLeave={() => {
                    if (!dragRef.current) setCursorStyle('default');
                  }}
                  style={{
                    position: 'sticky',
                    top: 0,
                    left: 0,
                    display: 'block',
                    width: `${viewport.width}px`,
                    height: `${viewport.height}px`,
                    cursor: cursorStyle,
                    userSelect: 'none',
                    touchAction: 'none',
                  }}
                />
              </div>
            </div>

            {(tracks.length === 0 || totalClipCount === 0) && (
              <div
                className="timeline-canvas-placeholder-label"
                aria-hidden="true"
                style={{
                  opacity: 0.72,
                  alignItems: tracks.length === 0 ? 'center' : 'flex-end',
                  paddingBottom: tracks.length === 0 ? 0 : '10px',
                }}
              >
                {tracks.length === 0
                  ? '「＋ トラック追加」でトラックを作成'
                  : 'Media Binからドラッグ、ダブルクリック、または＋ボタンで配置'}
              </div>
            )}
          </div>
        </div>
      </div>

      {contextMenu && (
        <div
          ref={contextMenuRef}
          id="clip-context-menu"
          role="menu"
          aria-label="クリップ操作メニュー"
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'fixed',
            top: `${contextMenuTop}px`,
            left: `${contextMenuLeft}px`,
            zIndex: 1000,
            width: `${menuWidth}px`,
            padding: '4px',
            border: 'var(--border-default)',
            borderRadius: 'var(--radius-xs)',
            backgroundColor: 'var(--color-panel-elevated)',
            color: 'var(--color-text-primary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '1px',
            userSelect: 'none',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '6px',
              padding: '4px 8px 6px',
              marginBottom: '2px',
              borderBottom: 'var(--border-subtle)',
              fontSize: '10px',
              fontFamily: 'var(--font-mono)',
              color: 'var(--color-text-secondary)',
            }}
          >
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={contextMenu.clipName}
            >
              {contextMenu.clipName}
            </span>
            {contextMenu.locked && (
              <span
                style={{
                  flexShrink: 0,
                  padding: '0 4px',
                  border: 'var(--border-default)',
                  color: 'var(--color-text-primary)',
                  fontSize: '9px',
                  lineHeight: '14px',
                }}
              >
                LOCK
              </span>
            )}
          </div>

          {(
            [
              {
                id: 'ctx-clip-split',
                label: '分割',
                shortcut: 'S',
                icon: <SplitIcon size={13} />,
                disabled: !contextMenu.canSplit,
                title: contextMenu.locked
                  ? `${contextMenu.trackName} はロック中のため分割できません`
                  : !contextMenu.canSplit
                    ? 'クリップの端に近いため分割できません'
                    : contextMenu.splitAtPlayhead
                      ? '再生ヘッド位置で分割 (S)'
                      : '右クリック位置で分割',
                onClick: () =>
                  handleContextAction(() => {
                    splitClipAtPlayhead(
                      contextMenu.clipId,
                      contextMenu.splitMs,
                    );
                  }),
              },
              {
                id: 'ctx-clip-copy',
                label: 'コピー',
                shortcut: 'Ctrl+C',
                icon: <CopyIcon size={13} />,
                disabled: false,
                title: 'クリップをコピー (Ctrl+C)',
                onClick: () =>
                  handleContextAction(() => {
                    copyClip(contextMenu.clipId);
                  }),
              },
              {
                id: 'ctx-clip-duplicate',
                label: '複製',
                shortcut: 'Ctrl+D',
                icon: <DuplicateIcon size={13} />,
                disabled: contextMenu.locked,
                title: contextMenu.locked
                  ? `${contextMenu.trackName} はロック中のため複製できません`
                  : '同じトラックにクリップを複製 (Ctrl+D)',
                onClick: () =>
                  handleContextAction(() => {
                    duplicateClip(contextMenu.clipId);
                  }),
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              id={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.title}
              onClick={item.onClick}
              onMouseEnter={(e) => {
                if (!item.disabled) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                width: '100%',
                height: '28px',
                padding: '0 8px',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'transparent',
                color: item.disabled
                  ? 'var(--color-text-muted)'
                  : 'var(--color-text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                textAlign: 'left',
                opacity: item.disabled ? 0.45 : 1,
                cursor: item.disabled ? 'not-allowed' : 'pointer',
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              <span
                style={{
                  marginLeft: 'auto',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  color: 'var(--color-text-muted)',
                }}
              >
                {item.shortcut}
              </span>
            </button>
          ))}

          <div
            aria-hidden="true"
            style={{
              height: '1px',
              margin: '3px 4px',
              backgroundColor: 'var(--color-border)',
            }}
          />

          {(
            [
              {
                id: 'ctx-clip-delete',
                label: '削除',
                shortcut: 'Del',
                icon: <TrashIcon size={13} />,
                disabled: contextMenu.locked,
                title: contextMenu.locked
                  ? `${contextMenu.trackName} はロック中のため削除できません`
                  : 'クリップを削除 (Delete / Backspace)',
                onClick: () =>
                  handleContextAction(() => {
                    deleteClip(contextMenu.clipId);
                  }),
              },
              {
                id: 'ctx-clip-ripple-delete',
                label: '詰めて削除',
                shortcut: 'Shift+Del',
                icon: <RippleDeleteIcon size={13} />,
                disabled: contextMenu.locked,
                title: contextMenu.locked
                  ? `${contextMenu.trackName} はロック中のため削除できません`
                  : '削除して後ろのクリップを詰める (Shift+Delete)',
                onClick: () =>
                  handleContextAction(() => {
                    rippleDeleteClip(contextMenu.clipId);
                  }),
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              id={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.title}
              onClick={item.onClick}
              onMouseEnter={(e) => {
                if (!item.disabled) {
                  e.currentTarget.style.backgroundColor =
                    'var(--color-surface-hover)';
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                width: '100%',
                height: '28px',
                padding: '0 8px',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'transparent',
                color: item.disabled
                  ? 'var(--color-text-muted)'
                  : 'var(--color-text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
                textAlign: 'left',
                opacity: item.disabled ? 0.45 : 1,
                cursor: item.disabled ? 'not-allowed' : 'pointer',
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              <span
                style={{
                  marginLeft: 'auto',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  color: 'var(--color-text-muted)',
                }}
              >
                {item.shortcut}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
