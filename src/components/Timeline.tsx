import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type { Clip, Track, TrackKind } from '../types/project';
import { showToast } from '../store/mediaStore';
import {
  addTrack,
  beginHistoryBatch,
  commitHistoryBatch,
  DEFAULT_FPS,
  deleteSelectedClip,
  getTimelineContentEndMs,
  getTimelineState,
  getTotalClipDurationMs,
  moveClip,
  redo,
  removeTrack,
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

function RippleDeleteIcon({ size = 14 }: { size?: number }) {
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

function isPreviewPlaying(): boolean {
  const btn = document.getElementById('btn-transport-play');
  return btn?.getAttribute('aria-pressed') === 'true';
}

function pausePreviewIfPlaying(): void {
  const btn = document.getElementById('btn-transport-play');
  if (btn && btn.getAttribute('aria-pressed') === 'true') {
    btn.click();
  }
}

const BASE_PX_PER_SECOND = 60;
const DEFAULT_TRACK_ROW_HEIGHT = 40;
const DEFAULT_RULER_HEIGHT = 26;
const CLIP_VERTICAL_PADDING = 4;
const TRIM_HANDLE_PX = 6;
const SNAP_THRESHOLD_PX = 8;
const TIMELINE_TAIL_PADDING_PX = 220;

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
  | { mode: 'scrub' }
  | {
      mode: 'move';
      clipId: string;
      sourceTrackKind: TrackKind;
      currentTrackId: string;
      grabOffsetMs: number;
      durationMs: number;
    }
  | {
      mode: 'trim-left' | 'trim-right';
      clipId: string;
    };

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

      // Block body
      ctx.fillStyle = baseColor;
      ctx.fillRect(clipX, clipY, clipW, clipH);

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
          ctx.strokeStyle = 'rgba(245, 245, 245, 0.35)';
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

      // Clip name label + optional muted badge / duration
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

        if (track.muted && clipW >= 44) {
          ctx.font = `600 9px ${palette.fontMono}`;
          const badgeText = 'M';
          const badgeW = 13;
          const badgeH = 13;
          const badgeX = rightEdge - badgeW;
          const badgeY = clipY + (clipH - badgeH) / 2;
          if (badgeX > labelEndX + 4) {
            ctx.fillStyle = 'rgba(10, 10, 10, 0.72)';
            ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
            ctx.strokeStyle = 'rgba(245, 245, 245, 0.5)';
            ctx.lineWidth = 1;
            ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1);
            ctx.fillStyle = palette.textPrimary;
            ctx.textAlign = 'center';
            ctx.fillText(badgeText, badgeX + badgeW / 2, clipY + clipH / 2 + 0.5);
            ctx.textAlign = 'left';
            rightEdge = badgeX - 6;
          }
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

export function Timeline() {
  const {
    tracks,
    selectedTrackId,
    selectedClipId,
    playheadMs,
    zoom,
    snapEnabled,
    tool,
  } = useTimelineStore();

  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [cursorStyle, setCursorStyle] = useState<string>('default');
  const [shuttleRate, setShuttleRate] = useState(0);

  const addMenuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackHeadersScrollRef = useRef<HTMLDivElement>(null);
  const rulerWrapRef = useRef<HTMLDivElement>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement>(null);
  const tracksCanvasRef = useRef<HTMLCanvasElement>(null);

  const paletteRef = useRef<Palette | null>(null);
  const scrollPosRef = useRef({ left: 0, top: 0 });
  const dragRef = useRef<DragSession | null>(null);
  const snapGuideMsRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const shuttleRateRef = useRef(0);
  const shuttleLastTickRef = useRef<number | null>(null);

  const selectedClipTrack = useMemo(() => {
    if (!selectedClipId) return null;
    return tracks.find((t) => t.clips.some((c) => c.id === selectedClipId)) ?? null;
  }, [tracks, selectedClipId]);
  const canRippleDelete = selectedClipId !== null && !selectedClipTrack?.locked;

  const updateShuttleRate = useCallback((nextRate: number) => {
    shuttleRateRef.current = nextRate;
    setShuttleRate(nextRate);
  }, []);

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

  // Cleanup pending animation frame
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // J/L shuttle playback clock synced to timelineStore.playheadMs
  useEffect(() => {
    if (shuttleRate === 0) {
      shuttleLastTickRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      if (isPreviewPlaying()) {
        updateShuttleRate(0);
        return;
      }

      if (shuttleLastTickRef.current === null) {
        shuttleLastTickRef.current = now;
      } else {
        const dt = Math.min(now - shuttleLastTickRef.current, 250);
        shuttleLastTickRef.current = now;
        const current = getTimelineState();
        const limit = getTotalClipDurationMs(current.tracks);
        if (limit <= 0) {
          updateShuttleRate(0);
          return;
        }
        const rate = shuttleRateRef.current;
        const nextMs = current.playheadMs + dt * rate;
        if (rate < 0 && nextMs <= 0) {
          setPlayheadMs(0);
          updateShuttleRate(0);
          return;
        }
        if (rate > 0 && nextMs >= limit) {
          setPlayheadMs(limit);
          updateShuttleRate(0);
          return;
        }
        setPlayheadMs(nextMs);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [shuttleRate, updateShuttleRate]);

  // Close add-track dropdown on outside click
  useEffect(() => {
    if (!addMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        addMenuRef.current &&
        !addMenuRef.current.contains(e.target as Node)
      ) {
        setAddMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [addMenuOpen]);

  // Capture-phase Space guard: stop J/L shuttle before PreviewMonitor toggles normal play
  useEffect(() => {
    const handleSpaceCapture = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;

      if (shuttleRateRef.current !== 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        updateShuttleRate(0);
      }
    };

    window.addEventListener('keydown', handleSpaceCapture, { capture: true });
    return () =>
      window.removeEventListener('keydown', handleSpaceCapture, {
        capture: true,
      });
  }, [updateShuttleRate]);

  // Global keyboard shortcuts (Undo/Redo, S, Delete/Ripple Delete, J/K/L, ArrowLeft/Right, Escape)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;

      const keyLower = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (keyLower === 'z' && !e.shiftKey) {
          e.preventDefault();
          dragRef.current = null;
          snapGuideMsRef.current = null;
          setCursorStyle(getTimelineState().tool === 'split' ? 'crosshair' : 'default');
          undo();
          return;
        }
        if ((keyLower === 'z' && e.shiftKey) || (keyLower === 'y' && !e.shiftKey)) {
          e.preventDefault();
          dragRef.current = null;
          snapGuideMsRef.current = null;
          setCursorStyle(getTimelineState().tool === 'split' ? 'crosshair' : 'default');
          redo();
          return;
        }
        return;
      }

      if (e.altKey) return;

      if (e.key === 'Escape') {
        setAddMenuOpen(false);
        if (getTimelineState().tool === 'split') {
          setTool('select');
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (getTimelineState().selectedClipId) {
          e.preventDefault();
          if (e.shiftKey) {
            rippleDeleteSelectedClip();
          } else {
            deleteSelectedClip();
          }
        }
        return;
      }

      if (e.shiftKey) return;

      if (keyLower === 's') {
        e.preventDefault();
        const current = getTimelineState();
        const targetTrack = current.selectedClipId
          ? current.tracks.find((t) =>
              t.clips.some((c) => c.id === current.selectedClipId),
            )
          : undefined;
        if (targetTrack?.locked) {
          splitClipAtPlayhead();
          return;
        }
        const didSplit = splitClipAtPlayhead();
        if (!didSplit) {
          showToast('分割するには再生ヘッド上のクリップを選択してください', 'info');
        }
        return;
      }

      if (keyLower === 'k') {
        e.preventDefault();
        updateShuttleRate(0);
        pausePreviewIfPlaying();
        return;
      }

      if (keyLower === 'j') {
        e.preventDefault();
        const current = getTimelineState();
        const limit = getTotalClipDurationMs(current.tracks);
        if (limit <= 0) return;
        pausePreviewIfPlaying();
        if (current.playheadMs <= 0) {
          setPlayheadMs(limit);
        }
        const prev = shuttleRateRef.current;
        const next = prev >= 0 ? -1 : prev === -1 ? -2 : -4;
        shuttleLastTickRef.current = null;
        updateShuttleRate(next);
        return;
      }

      if (keyLower === 'l') {
        e.preventDefault();
        const current = getTimelineState();
        const limit = getTotalClipDurationMs(current.tracks);
        if (limit <= 0) return;
        const wasPreviewPlaying = isPreviewPlaying();
        pausePreviewIfPlaying();
        if (current.playheadMs >= limit) {
          setPlayheadMs(0);
        }
        const prev = shuttleRateRef.current;
        const next =
          prev === 0 && wasPreviewPlaying
            ? 2
            : prev <= 0
              ? 1
              : prev === 1
                ? 2
                : 4;
        shuttleLastTickRef.current = null;
        updateShuttleRate(next);
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const targetEl = e.target as HTMLElement | null;
        if (targetEl?.id === 'preview-seek-bar') return;
        e.preventDefault();
        updateShuttleRate(0);
        pausePreviewIfPlaying();
        stepPlayheadFrames(e.key === 'ArrowLeft' ? -1 : 1, DEFAULT_FPS);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [updateShuttleRate]);

  // Window pointermove/pointerup for smooth drag/trim/scrub
  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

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

    const handleWindowPointerUp = () => {
      if (!dragRef.current) return;
      const mode = dragRef.current.mode;
      dragRef.current = null;
      snapGuideMsRef.current = null;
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
  }, [scheduleDraw]);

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
    const rulerCanvas = rulerCanvasRef.current;
    if (!rulerCanvas) return;
    const rect = rulerCanvas.getBoundingClientRect();
    const current = getTimelineState();
    const currentPxPerSec = BASE_PX_PER_SECOND * current.zoom;
    const timeMs = Math.max(
      0,
      ((e.clientX - rect.left + scrollPosRef.current.left) / currentPxPerSec) *
        1000,
    );
    updateShuttleRate(0);
    setPlayheadMs(timeMs);
    dragRef.current = { mode: 'scrub' };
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
      if (hit.clip && hit.track) {
        selectClip(hit.clip.id);
        setPlayheadMs(hit.timeMs);
        splitClipAtPlayhead(hit.clip.id, hit.timeMs);
      } else {
        updateShuttleRate(0);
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

      if (hit.zone === 'left') {
        dragRef.current = { mode: 'trim-left', clipId: hit.clip.id };
        setCursorStyle('ew-resize');
      } else if (hit.zone === 'right') {
        dragRef.current = { mode: 'trim-right', clipId: hit.clip.id };
        setCursorStyle('ew-resize');
      } else {
        dragRef.current = {
          mode: 'move',
          clipId: hit.clip.id,
          sourceTrackKind: hit.track.kind,
          currentTrackId: hit.track.id,
          grabOffsetMs: hit.timeMs - hit.clip.startMs,
          durationMs: hit.clip.durationMs,
        };
        setCursorStyle('grabbing');
      }
      return;
    }

    selectClip(null);
    if (hit.track) {
      selectTrack(hit.track.id);
    }
    updateShuttleRate(0);
    setPlayheadMs(hit.timeMs);
    dragRef.current = { mode: 'scrub' };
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

  const handleAddTrack = (kind: TrackKind) => {
    addTrack(kind);
    setAddMenuOpen(false);
  };

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="timeline-toolbar">
        <div className="toolbar-group" aria-label="Timeline tools">
          <button
            type="button"
            className="icon-button"
            id="btn-tool-select"
            aria-pressed={tool === 'select'}
            title="選択ツール"
            aria-label="Select tool"
            onClick={() => setTool('select')}
          >
            <CursorIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-tool-split"
            aria-pressed={tool === 'split'}
            title="再生ヘッド位置で分割 (S)"
            aria-label="Split at playhead"
            onClick={handleSplitButtonClick}
          >
            <SplitIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-tool-ripple-delete"
            disabled={!canRippleDelete}
            title="リップル削除 (Shift+Delete)"
            aria-label="Ripple delete selected clip"
            onClick={() => {
              rippleDeleteSelectedClip();
            }}
            style={{
              opacity: canRippleDelete ? 1 : 0.35,
              cursor: canRippleDelete ? 'pointer' : 'default',
            }}
          >
            <RippleDeleteIcon size={14} />
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-button"
            id="btn-tool-snap"
            aria-pressed={snapEnabled}
            title={snapEnabled ? 'スナップ ON' : 'スナップ OFF'}
            aria-label="Toggle snapping"
            onClick={toggleSnap}
          >
            <MagnetIcon size={14} />
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <div ref={addMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              id="btn-track-add"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((open) => !open)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                height: '24px',
                padding: '0 var(--space-2)',
                border: 'var(--border-default)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: addMenuOpen
                  ? 'var(--color-surface-active)'
                  : 'var(--color-bg)',
                color: 'var(--color-text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 500,
              }}
            >
              <span>＋ トラック追加</span>
            </button>

            {addMenuOpen && (
              <div
                role="menu"
                aria-label="トラック種別を選択"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 4px)',
                  left: 0,
                  zIndex: 50,
                  minWidth: '120px',
                  padding: '2px',
                  border: 'var(--border-default)',
                  borderRadius: 'var(--radius-xs)',
                  backgroundColor: 'var(--color-panel-elevated)',
                  display: 'flex',
                  flexDirection: 'column',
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
              </div>
            )}
          </div>
          {shuttleRate !== 0 && (
            <span
              role="status"
              aria-live="polite"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                height: '20px',
                marginLeft: 'var(--space-2)',
                padding: '0 6px',
                border: 'var(--border-subtle)',
                borderRadius: 'var(--radius-xs)',
                backgroundColor: 'var(--color-bg)',
                color: 'var(--color-text-primary)',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {shuttleRate < 0 ? `◀ ${Math.abs(shuttleRate)}×` : `▶ ${shuttleRate}×`}
            </span>
          )}
        </div>

        <div className="toolbar-group" aria-label="Timeline zoom">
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
            onWheel={handleHeaderWheel}
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
            }}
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
                      : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <span
                    className="track-color-bar"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  <div
                    className="track-header-content"
                    style={{ padding: '0 3px 0 5px', gap: '3px' }}
                  >
                    <div
                      className="track-id-group"
                      style={{ gap: '4px', minWidth: 0 }}
                    >
                      <span
                        className="track-kind-dot"
                        style={{ backgroundColor: color }}
                        aria-hidden="true"
                      />
                      <span
                        className="track-id"
                        style={{
                          opacity: track.hidden ? 0.45 : track.muted ? 0.65 : 1,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {track.name}
                      </span>
                    </div>
                    <div className="track-actions" style={{ gap: '1px', flexShrink: 0 }}>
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
                          width: '17px',
                          height: '17px',
                          color: track.hidden
                            ? 'var(--color-text-primary)'
                            : undefined,
                          backgroundColor: track.hidden
                            ? 'var(--color-surface-hover)'
                            : undefined,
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
                          width: '17px',
                          height: '17px',
                          color: track.muted
                            ? 'var(--color-text-primary)'
                            : undefined,
                          backgroundColor: track.muted
                            ? 'var(--color-surface-hover)'
                            : undefined,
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
                            ? `${track.name} のロック解除`
                            : `${track.name} をロック`
                        }
                        aria-label={`Lock ${track.name}`}
                        aria-pressed={track.locked}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTrackLocked(track.id);
                        }}
                        style={{
                          width: '17px',
                          height: '17px',
                          color: track.locked
                            ? 'var(--color-text-primary)'
                            : undefined,
                          backgroundColor: track.locked
                            ? 'var(--color-surface-hover)'
                            : undefined,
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
                          width: '17px',
                          height: '17px',
                          fontSize: '12px',
                          lineHeight: 1,
                          opacity: track.locked ? 0.3 : 1,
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
              onPointerDown={handleRulerPointerDown}
              style={{
                display: 'block',
                width: '100%',
                height: '100%',
                cursor: 'ew-resize',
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
                  onPointerMove={handleTracksPointerMove}
                  onPointerDown={handleTracksPointerDown}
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
                  : 'Media Binからダブルクリックまたは＋ボタンで配置'}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
