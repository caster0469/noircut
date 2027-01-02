import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useMediaStore } from '../store/mediaStore';
import {
  DEFAULT_TEXT_STYLE,
  DEFAULT_TRANSFORM,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  beginHistoryBatch,
  commitHistoryBatch,
  getTimelineState,
  selectClip,
  setPlayheadMs,
  updateClip,
  useTimelineStore,
} from '../store/timelineStore';
import type {
  Clip,
  MediaAsset,
  MediaKind,
  TextStyle,
  Track,
  Transform,
} from '../types/project';
import { PlayIcon, SkipBackIcon, SkipForwardIcon, VolumeIcon } from './Icons';

interface PreviewMonitorProps {
  resolutionLabel?: string;
  currentTimecode?: string;
  totalTimecode?: string;
  width?: number;
  height?: number;
  fps?: number;
}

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

function normalizePathKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/');
}

function inferVisualKind(filePath: string, asset?: MediaAsset): MediaKind {
  if (asset && (asset.kind === 'image' || asset.kind === 'video')) {
    return asset.kind;
  }
  const normalized = normalizePathKey(filePath);
  const dot = normalized.lastIndexOf('.');
  const ext = dot >= 0 ? normalized.slice(dot + 1).toLowerCase() : '';
  return IMAGE_EXTS.has(ext) ? 'image' : 'video';
}

function toPreviewSrc(filePath: string): string {
  try {
    return convertFileSrc(filePath);
  } catch {
    return filePath;
  }
}

function formatTimecode(ms: number, fps: number): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const clamped = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const framesPerSec = Math.max(1, Math.round(safeFps));
  const totalFrames = Math.floor((clamped / 1000) * safeFps + 1e-6);
  const frames = totalFrames % framesPerSec;
  const totalSeconds = Math.floor(totalFrames / framesPerSec);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

function computeTotalDurationMs(tracks: Track[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      const end = clip.startMs + clip.durationMs;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

function formatAspectRatio(width: number, height: number): string {
  const w = Math.max(1, Math.round(Number.isFinite(width) && width > 0 ? width : 16));
  const h = Math.max(1, Math.round(Number.isFinite(height) && height > 0 ? height : 9));
  let a = w;
  let b = h;
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  const rw = w / a;
  const rh = h / a;
  return rw <= 32 && rh <= 32 ? `${rw}:${rh}` : '16:9';
}

interface ActiveVisual {
  track: Track;
  clip: Clip;
  sourcePath: string;
  mediaKind: 'video' | 'image';
  src: string;
}

interface MediaLoadError {
  sourcePath: string;
  src: string;
  reason: string;
}

function describeVideoError(error: MediaError | null): string {
  if (!error) return 'video load failed';
  const labels: Record<number, string> = {
    1: 'MEDIA_ERR_ABORTED',
    2: 'MEDIA_ERR_NETWORK',
    3: 'MEDIA_ERR_DECODE',
    4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
  };
  const label = labels[error.code] ?? `code ${error.code}`;
  return error.message ? `${label}: ${error.message}` : label;
}

function findActiveVisual(
  tracks: Track[],
  playheadMs: number,
  assetByPath: Map<string, MediaAsset>,
): ActiveVisual | null {
  const ordered = [...tracks]
    .filter((t) => t.kind === 'video' && !t.hidden)
    .sort((a, b) => a.order - b.order);

  for (const track of ordered) {
    for (const clip of track.clips) {
      if (!clip.sourcePath) continue;
      if (playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs) {
        const asset = assetByPath.get(normalizePathKey(clip.sourcePath));
        const mediaKind = inferVisualKind(clip.sourcePath, asset) === 'image' ? 'image' : 'video';
        return {
          track,
          clip,
          sourcePath: clip.sourcePath,
          mediaKind,
          src: toPreviewSrc(clip.sourcePath),
        };
      }
    }
  }

  return null;
}

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

function clampPlaybackRate(rate?: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return 1;
  return Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, rate));
}

function computeTargetSourceSec(
  clip: Clip,
  playheadMs: number,
  playbackRate: number,
  maxDurationSec?: number,
): number {
  const sourceStartMs = clip.sourceInMs ?? 0;
  const elapsedMs = Math.max(0, playheadMs - clip.startMs);
  const targetSec = Math.max(0, (elapsedMs * playbackRate + sourceStartMs) / 1000);
  if (
    typeof maxDurationSec === 'number' &&
    Number.isFinite(maxDurationSec) &&
    maxDurationSec > 0
  ) {
    return Math.min(targetSec, maxDurationSec);
  }
  return targetSec;
}

function applyVideoPlaybackRate(video: HTMLVideoElement, rate: number): void {
  const safeRate = clampPlaybackRate(rate);
  if (Math.abs(video.defaultPlaybackRate - safeRate) > 0.001) {
    video.defaultPlaybackRate = safeRate;
  }
  if (Math.abs(video.playbackRate - safeRate) > 0.001) {
    video.playbackRate = safeRate;
  }
}

function computeFadeGain(clip: Clip, playheadMs: number): number {
  const elapsedSec = Math.max(0, (playheadMs - clip.startMs) / 1000);
  const remainingSec = Math.max(
    0,
    (clip.startMs + clip.durationMs - playheadMs) / 1000,
  );
  let gain = 1;
  const fadeIn = clip.fadeInSec ?? 0;
  const fadeOut = clip.fadeOutSec ?? 0;
  if (fadeIn > 0 && elapsedSec < fadeIn) {
    gain = Math.min(gain, elapsedSec / fadeIn);
  }
  if (fadeOut > 0 && remainingSec < fadeOut) {
    gain = Math.min(gain, remainingSec / fadeOut);
  }
  return Math.max(0, Math.min(1, gain));
}

function findActiveTextClips(tracks: Track[], playheadMs: number): Clip[] {
  const ordered = [...tracks]
    .filter((t) => t.kind === 'text' && !t.hidden)
    .sort((a, b) => b.order - a.order);

  const active: Clip[] = [];
  for (const track of ordered) {
    for (const clip of track.clips) {
      if (playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs) {
        active.push(clip);
      }
    }
  }
  return active;
}

function buildVisualTransform(
  transform: Transform | undefined,
  projectWidth: number,
  projectHeight: number,
): { transform?: string; opacity?: number } {
  const t: Transform = { ...DEFAULT_TRANSFORM, ...(transform ?? {}) };
  const x = Number.isFinite(t.x) ? t.x : 0;
  const y = Number.isFinite(t.y) ? t.y : 0;
  const rotation = Number.isFinite(t.rotation) ? t.rotation : 0;
  const scaleX = Number.isFinite(t.scaleX) ? t.scaleX : 1;
  const scaleY = Number.isFinite(t.scaleY) ? t.scaleY : 1;
  const opacity = clampUnit(t.opacity);

  const isIdentity =
    Math.abs(x) < 1e-4 &&
    Math.abs(y) < 1e-4 &&
    Math.abs(rotation) < 1e-4 &&
    Math.abs(scaleX - 1) < 1e-4 &&
    Math.abs(scaleY - 1) < 1e-4;

  const safeW = projectWidth > 0 ? projectWidth : 1920;
  const safeH = projectHeight > 0 ? projectHeight : 1080;
  const txPct = (x / safeW) * 100;
  const tyPct = (y / safeH) * 100;

  return {
    transform: isIdentity
      ? undefined
      : `translate(${txPct}%, ${tyPct}%) rotate(${rotation}deg) scale(${scaleX}, ${scaleY})`,
    opacity: opacity < 1 - 1e-4 ? opacity : undefined,
  };
}

const SNAP_THRESHOLD_SCREEN_PX = 7;
const SAFE_MARGIN_RATIO = 0.1;

interface SnapGuides {
  x: number | null;
  y: number | null;
}

interface OverlayBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotation: number;
}

interface DragState {
  clipId: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startTransform: Transform;
  frameW: number;
  frameH: number;
  baseCenterX: number;
  baseCenterY: number;
  halfW: number;
  halfH: number;
  otherCenters: Array<{ x: number; y: number }>;
}

interface SnapCandidate {
  target: number;
  anchorOffset: number;
  priority: number;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function computeContainedSize(
  canvasW: number,
  canvasH: number,
  naturalW?: number | null,
  naturalH?: number | null,
): { w: number; h: number } {
  if (
    typeof naturalW === 'number' &&
    typeof naturalH === 'number' &&
    Number.isFinite(naturalW) &&
    Number.isFinite(naturalH) &&
    naturalW > 0 &&
    naturalH > 0
  ) {
    const mediaAspect = naturalW / naturalH;
    const canvasAspect = canvasW / canvasH;
    if (mediaAspect >= canvasAspect) {
      return { w: canvasW, h: canvasW / mediaAspect };
    }
    return { w: canvasH * mediaAspect, h: canvasH };
  }
  return { w: canvasW, h: canvasH };
}

function snapAxis(
  rawTransform: number,
  baseCenter: number,
  halfExtent: number,
  canvasSize: number,
  thresholdCanvas: number,
  otherCenters: number[],
): { value: number; guide: number | null } {
  const maxOffset = canvasSize / 2;
  const rawCenter = baseCenter + rawTransform;
  const candidates: SnapCandidate[] = [
    { target: canvasSize * 0.5, anchorOffset: 0, priority: 0 },
    ...otherCenters.map((c) => ({ target: c, anchorOffset: 0, priority: 1 })),
    { target: canvasSize * SAFE_MARGIN_RATIO, anchorOffset: -halfExtent, priority: 2 },
    { target: canvasSize * (1 - SAFE_MARGIN_RATIO), anchorOffset: halfExtent, priority: 2 },
    { target: 0, anchorOffset: -halfExtent, priority: 3 },
    { target: canvasSize, anchorOffset: halfExtent, priority: 3 },
  ];

  let best: SnapCandidate | null = null;
  let bestDist = thresholdCanvas + 1e-6;

  for (const candidate of candidates) {
    const anchorPos = rawCenter + candidate.anchorOffset;
    const dist = Math.abs(anchorPos - candidate.target);
    if (dist > thresholdCanvas) continue;
    if (
      best === null ||
      dist < bestDist - 1e-3 ||
      (Math.abs(dist - bestDist) <= 1e-3 && candidate.priority < best.priority)
    ) {
      best = candidate;
      bestDist = dist;
    }
  }

  if (best) {
    const snapped = clampValue(
      Math.round(best.target - baseCenter - best.anchorOffset),
      -maxOffset,
      maxOffset,
    );
    const actualAnchor = baseCenter + snapped + best.anchorOffset;
    if (Math.abs(actualAnchor - best.target) <= 1.5) {
      return { value: snapped, guide: best.target };
    }
  }

  return {
    value: clampValue(Math.round(rawTransform), -maxOffset, maxOffset),
    guide: null,
  };
}

function getFrameInnerRect(el: HTMLDivElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const rect = el.getBoundingClientRect();
  return {
    left: rect.left + el.clientLeft,
    top: rect.top + el.clientTop,
    width: el.clientWidth > 0 ? el.clientWidth : rect.width,
    height: el.clientHeight > 0 ? el.clientHeight : rect.height,
  };
}

function PauseIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="3.5" y="3" width="3" height="10" />
      <rect x="9.5" y="3" width="3" height="10" />
    </svg>
  );
}

function StepBackFrameIcon({ size = 13 }: { size?: number }) {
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
      <path d="M5 3.5V12.5" />
      <path d="M11.5 4L7 8L11.5 12" />
    </svg>
  );
}

function StepForwardFrameIcon({ size = 13 }: { size?: number }) {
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
      <path d="M11 3.5V12.5" />
      <path d="M4.5 4L9 8L4.5 12" />
    </svg>
  );
}

function VolumeMutedIcon({ size = 14 }: { size?: number }) {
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

export function PreviewMonitor({
  resolutionLabel,
  currentTimecode,
  totalTimecode,
  width = 1920,
  height = 1080,
  fps = 30,
}: PreviewMonitorProps) {
  const { tracks, playheadMs, selectedClipId } = useTimelineStore();
  const { assets } = useMediaStore();

  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [mediaError, setMediaError] = useState<MediaLoadError | null>(null);
  const [mediaNaturalSize, setMediaNaturalSize] = useState<{
    sourcePath: string;
    width: number;
    height: number;
  } | null>(null);
  const [draggingClipId, setDraggingClipId] = useState<string | null>(null);
  const [snapGuides, setSnapGuides] = useState<SnapGuides>({ x: null, y: null });
  const [selectedTextBox, setSelectedTextBox] = useState<OverlayBox | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const draggingSeekRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);
  const prevBodyCursorRef = useRef<string | null>(null);
  const textElRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastTickRef = useRef<number | null>(null);
  const totalDurationRef = useRef(0);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({
    w: 640,
    h: 360,
  });

  const canvasW = Number.isFinite(width) && width > 0 ? width : 1920;
  const canvasH = Number.isFinite(height) && height > 0 ? height : 1080;

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const update = () => {
      const inner = getFrameInnerRect(el);
      if (inner.width > 0 && inner.height > 0) {
        setFrameSize({ w: inner.width, h: inner.height });
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const assetByPath = useMemo(() => {
    const map = new Map<string, MediaAsset>();
    for (const asset of assets) {
      map.set(normalizePathKey(asset.path), asset);
    }
    return map;
  }, [assets]);

  const trackById = useMemo(() => {
    const map = new Map<string, Track>();
    for (const track of tracks) {
      map.set(track.id, track);
    }
    return map;
  }, [tracks]);

  const totalDurationMs = useMemo(() => computeTotalDurationMs(tracks), [tracks]);
  totalDurationRef.current = totalDurationMs;

  const activeVisual = useMemo(
    () => findActiveVisual(tracks, playheadMs, assetByPath),
    [tracks, playheadMs, assetByPath],
  );

  const activeTextClips = useMemo(
    () => findActiveTextClips(tracks, playheadMs),
    [tracks, playheadMs],
  );

  const activeVisualContainedSize = useMemo(() => {
    if (!activeVisual) return { w: canvasW, h: canvasH };
    if (
      mediaNaturalSize &&
      mediaNaturalSize.sourcePath === activeVisual.sourcePath &&
      mediaNaturalSize.width > 0 &&
      mediaNaturalSize.height > 0
    ) {
      return computeContainedSize(
        canvasW,
        canvasH,
        mediaNaturalSize.width,
        mediaNaturalSize.height,
      );
    }
    const asset = assetByPath.get(normalizePathKey(activeVisual.sourcePath));
    return computeContainedSize(canvasW, canvasH, asset?.width, asset?.height);
  }, [activeVisual, mediaNaturalSize, assetByPath, canvasW, canvasH]);

  const activePlaybackRate = useMemo(
    () => clampPlaybackRate(activeVisual?.clip.playbackRate),
    [activeVisual?.clip.playbackRate],
  );

  const targetSourceSec = useMemo(() => {
    if (!activeVisual || activeVisual.mediaKind !== 'video') return 0;
    return computeTargetSourceSec(
      activeVisual.clip,
      playheadMs,
      activePlaybackRate,
    );
  }, [activeVisual, playheadMs, activePlaybackRate]);

  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const computedResolutionLabel = resolutionLabel ?? `${width} × ${height} · ${safeFps}fps`;
  const clampedPlayheadMs =
    totalDurationMs > 0
      ? Math.min(totalDurationMs, Math.max(0, playheadMs))
      : 0;
  const displayedCurrentTc =
    currentTimecode ?? formatTimecode(clampedPlayheadMs, safeFps);
  const displayedTotalTc =
    totalTimecode ?? formatTimecode(totalDurationMs, safeFps);
  const progressPct =
    totalDurationMs > 0 ? (clampedPlayheadMs / totalDurationMs) * 100 : 0;

  // Reset media error notice whenever active source changes.
  useEffect(() => {
    setMediaError(null);
  }, [activeVisual?.sourcePath, activeVisual?.src]);

  // Stop playback if timeline becomes empty.
  useEffect(() => {
    if (isPlaying && totalDurationMs <= 0) {
      setIsPlaying(false);
    }
  }, [isPlaying, totalDurationMs]);

  // Playback clock driven by requestAnimationFrame and synced to timelineStore.playheadMs.
  useEffect(() => {
    if (!isPlaying) {
      lastTickRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      if (lastTickRef.current === null) {
        lastTickRef.current = now;
      } else {
        const dt = Math.min(now - lastTickRef.current, 250);
        lastTickRef.current = now;
        const limit = totalDurationRef.current;
        if (limit <= 0) {
          setIsPlaying(false);
          return;
        }
        const nextMs = getTimelineState().playheadMs + dt;
        if (nextMs >= limit) {
          setPlayheadMs(limit);
          setIsPlaying(false);
          return;
        }
        setPlayheadMs(nextMs);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  // Keep <video> element playback state, volume, playbackRate, and currentTime synced.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeVisual || activeVisual.mediaKind !== 'video') {
      return;
    }

    const clipMuted = Boolean(activeVisual.track.muted || activeVisual.clip.muted);
    video.muted = muted || clipMuted;
    const rawVol = activeVisual.clip.volume ?? 1;
    const fadeGain = computeFadeGain(activeVisual.clip, playheadMs);
    const effectiveVol = Number.isFinite(rawVol) ? rawVol * fadeGain : fadeGain;
    video.volume = Math.min(1, Math.max(0, effectiveVol));
    applyVideoPlaybackRate(video, activePlaybackRate);

    const seekTargetSec = computeTargetSourceSec(
      activeVisual.clip,
      playheadMs,
      activePlaybackRate,
      video.duration,
    );
    const drift = Math.abs(video.currentTime - seekTargetSec);
    if (video.readyState >= 1) {
      if (isPlaying) {
        if (drift > 0.18 * Math.max(1, activePlaybackRate)) {
          try {
            video.currentTime = seekTargetSec;
          } catch {
            // Ignore seek failure while decoder buffers.
          }
        }
      } else if (drift > 0.015) {
        try {
          video.currentTime = seekTargetSec;
        } catch {
          // Ignore seek failure while decoder buffers.
        }
      }
    }

    if (isPlaying) {
      if (video.paused) {
        video
          .play()
          .then(() => {
            applyVideoPlaybackRate(video, activePlaybackRate);
          })
          .catch(() => {
            // Ignore autoplay/media-load rejections; rAF clock keeps advancing.
          });
      }
    } else if (!video.paused) {
      video.pause();
    }
  }, [activeVisual, activePlaybackRate, isPlaying, muted, playheadMs, targetSourceSec]);

  const handleVideoLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (activeVisual && video.videoWidth > 0 && video.videoHeight > 0) {
      setMediaNaturalSize((prev) =>
        prev &&
        prev.sourcePath === activeVisual.sourcePath &&
        prev.width === video.videoWidth &&
        prev.height === video.videoHeight
          ? prev
          : {
              sourcePath: activeVisual.sourcePath,
              width: video.videoWidth,
              height: video.videoHeight,
            },
      );
    }
    applyVideoPlaybackRate(video, activePlaybackRate);
    const seekTargetSec = activeVisual
      ? computeTargetSourceSec(
          activeVisual.clip,
          playheadMs,
          activePlaybackRate,
          video.duration,
        )
      : targetSourceSec;
    if (Math.abs(video.currentTime - seekTargetSec) > 0.015) {
      try {
        video.currentTime = seekTargetSec;
      } catch {
        // Ignore if seeking is not yet permitted.
      }
    }
    if (isPlaying) {
      video
        .play()
        .then(() => {
          applyVideoPlaybackRate(video, activePlaybackRate);
        })
        .catch(() => {
          // Ignore playback rejection.
        });
    }
  }, [activePlaybackRate, activeVisual, isPlaying, playheadMs, targetSourceSec]);

  const togglePlay = useCallback(() => {
    if (totalDurationRef.current <= 0) return;
    setIsPlaying((prev) => {
      if (prev) return false;
      const cur = getTimelineState().playheadMs;
      if (cur >= totalDurationRef.current) {
        setPlayheadMs(0);
      }
      return true;
    });
  }, []);

  const handleGoToStart = useCallback(() => {
    setIsPlaying(false);
    setPlayheadMs(0);
  }, []);

  const handleGoToEnd = useCallback(() => {
    setIsPlaying(false);
    setPlayheadMs(totalDurationRef.current);
  }, []);

  const handleStepFrame = useCallback(
    (direction: -1 | 1) => {
      setIsPlaying(false);
      const curMs = getTimelineState().playheadMs;
      const frameIndex = Math.round((curMs / 1000) * safeFps);
      const nextFrame = Math.max(0, frameIndex + direction);
      const nextMs = Math.round((nextFrame * 1000) / safeFps);
      const limit = totalDurationRef.current;
      setPlayheadMs(limit > 0 ? Math.min(limit, nextMs) : 0);
    },
    [safeFps],
  );

  // Global Space shortcut for Play / Pause.
  useEffect(() => {
    const isEditable = (el: HTMLElement | null) =>
      Boolean(
        el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'SELECT' ||
            el.isContentEditable),
      );

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (
        isEditable(e.target as HTMLElement | null) ||
        isEditable(document.activeElement as HTMLElement | null)
      ) {
        return;
      }

      if (document.querySelector('[role="dialog"]')) {
        return;
      }

      e.preventDefault();
      togglePlay();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay]);

  const seekFromClientX = useCallback((clientX: number) => {
    const bar = seekBarRef.current;
    const limit = totalDurationRef.current;
    if (!bar || limit <= 0) return;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setPlayheadMs(ratio * limit);
  }, []);

  const handleSeekPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (totalDurationMs <= 0) return;
    e.preventDefault();
    draggingSeekRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handleSeekPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSeekRef.current) return;
    seekFromClientX(e.clientX);
  };

  const handleSeekPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingSeekRef.current) return;
    draggingSeekRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleSeekKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      handleStepFrame(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      handleStepFrame(1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      handleGoToStart();
    } else if (e.key === 'End') {
      e.preventDefault();
      handleGoToEnd();
    }
  };

  const handleImageError = useCallback((visual: ActiveVisual) => {
    const reason =
      visual.src === visual.sourcePath
        ? 'image load failed (raw path fallback)'
        : 'image load failed';
    console.error('[PreviewMonitor] Failed to load preview media:', {
      kind: visual.mediaKind,
      sourcePath: visual.sourcePath,
      src: visual.src,
      reason,
    });
    setMediaError({ sourcePath: visual.sourcePath, src: visual.src, reason });
  }, []);

  const handleVideoError = useCallback(
    (visual: ActiveVisual, error: MediaError | null) => {
      const reason = describeVideoError(error);
      console.error('[PreviewMonitor] Failed to load preview media:', {
        kind: visual.mediaKind,
        sourcePath: visual.sourcePath,
        src: visual.src,
        reason,
      });
      setMediaError({ sourcePath: visual.sourcePath, src: visual.src, reason });
    },
    [],
  );

  const hasLoadError =
    activeVisual !== null &&
    mediaError !== null &&
    mediaError.sourcePath === activeVisual.sourcePath &&
    mediaError.src === activeVisual.src;

  const activeVisualTransform = activeVisual
    ? buildVisualTransform(activeVisual.clip.transform, canvasW, canvasH)
    : null;
  const frameScale = canvasH > 0 ? frameSize.h / canvasH : 1 / 3;

  const selectedVisibleTextClip = useMemo(
    () =>
      selectedClipId
        ? activeTextClips.find(
            (c) => c.id === selectedClipId && Boolean(c.textContent),
          ) ?? null
        : null,
    [activeTextClips, selectedClipId],
  );

  const selectedVisibleVisual =
    activeVisual && !hasLoadError && activeVisual.clip.id === selectedClipId
      ? activeVisual
      : null;

  const finishDrag = useCallback(() => {
    const activeDrag = dragRef.current;
    if (!activeDrag) return;
    dragRef.current = null;
    if (prevBodyCursorRef.current !== null) {
      document.body.style.cursor = prevBodyCursorRef.current;
      prevBodyCursorRef.current = null;
    }
    setDraggingClipId(null);
    setSnapGuides({ x: null, y: null });
    commitHistoryBatch();
  }, []);

  // End active drag gracefully if the dragged clip disappears from view.
  useEffect(() => {
    if (!draggingClipId) return;
    const visualMatches =
      activeVisual !== null && !hasLoadError && activeVisual.clip.id === draggingClipId;
    const textMatches = activeTextClips.some(
      (c) => c.id === draggingClipId && Boolean(c.textContent),
    );
    if (!visualMatches && !textMatches) {
      finishDrag();
    }
  }, [activeVisual, activeTextClips, draggingClipId, finishDrag, hasLoadError]);

  // Attach window-level pointer listeners while dragging so fast moves keep tracking.
  useEffect(() => {
    if (!draggingClipId) return;

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      if (drag.frameW <= 0 || drag.frameH <= 0) return;

      const scaleX = drag.frameW / canvasW;
      const scaleY = drag.frameH / canvasH;
      const dxCanvas = (e.clientX - drag.startClientX) / scaleX;
      const dyCanvas = (e.clientY - drag.startClientY) / scaleY;
      const rawX = drag.startTransform.x + dxCanvas;
      const rawY = drag.startTransform.y + dyCanvas;

      const thresholdX = SNAP_THRESHOLD_SCREEN_PX / scaleX;
      const thresholdY = SNAP_THRESHOLD_SCREEN_PX / scaleY;

      const snapX = snapAxis(
        rawX,
        drag.baseCenterX,
        drag.halfW,
        canvasW,
        thresholdX,
        drag.otherCenters.map((p) => p.x),
      );
      const snapY = snapAxis(
        rawY,
        drag.baseCenterY,
        drag.halfH,
        canvasH,
        thresholdY,
        drag.otherCenters.map((p) => p.y),
      );

      setSnapGuides((prev) =>
        prev.x === snapX.guide && prev.y === snapY.guide
          ? prev
          : { x: snapX.guide, y: snapY.guide },
      );

      updateClip(drag.clipId, {
        transform: {
          ...drag.startTransform,
          x: snapX.value,
          y: snapY.value,
        },
      });
    };

    const handlePointerEnd = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      finishDrag();
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, [canvasH, canvasW, draggingClipId, finishDrag]);

  // Safety cleanup on unmount so history batch and body cursor are never leaked.
  useEffect(() => {
    return () => {
      if (dragRef.current) {
        dragRef.current = null;
        commitHistoryBatch();
      }
      if (prevBodyCursorRef.current !== null) {
        document.body.style.cursor = prevBodyCursorRef.current;
        prevBodyCursorRef.current = null;
      }
    };
  }, []);

  // Measure selected text clip bounding box for a crisp 1px white selection frame.
  useLayoutEffect(() => {
    if (!selectedVisibleTextClip) {
      setSelectedTextBox((prev) => (prev === null ? prev : null));
      return;
    }
    const frameEl = frameRef.current;
    const textEl = textElRefs.current.get(selectedVisibleTextClip.id);
    if (!frameEl || !textEl) {
      setSelectedTextBox((prev) => (prev === null ? prev : null));
      return;
    }
    const inner = getFrameInnerRect(frameEl);
    const rect = textEl.getBoundingClientRect();
    if (inner.width <= 0 || inner.height <= 0 || rect.width <= 0 || rect.height <= 0) {
      setSelectedTextBox((prev) => (prev === null ? prev : null));
      return;
    }
    const t: Transform = {
      ...DEFAULT_TRANSFORM,
      ...(selectedVisibleTextClip.transform ?? {}),
    };
    const nextBox: OverlayBox = {
      centerX: rect.left + rect.width / 2 - inner.left,
      centerY: rect.top + rect.height / 2 - inner.top,
      width: (textEl.offsetWidth || rect.width) * Math.abs(t.scaleX),
      height: (textEl.offsetHeight || rect.height) * Math.abs(t.scaleY),
      rotation: Number.isFinite(t.rotation) ? t.rotation : 0,
    };
    setSelectedTextBox((prev) => {
      if (
        prev &&
        Math.abs(prev.centerX - nextBox.centerX) < 0.25 &&
        Math.abs(prev.centerY - nextBox.centerY) < 0.25 &&
        Math.abs(prev.width - nextBox.width) < 0.25 &&
        Math.abs(prev.height - nextBox.height) < 0.25 &&
        Math.abs(prev.rotation - nextBox.rotation) < 0.1
      ) {
        return prev;
      }
      return nextBox;
    });
  }, [
    selectedVisibleTextClip,
    selectedVisibleTextClip?.textContent,
    selectedVisibleTextClip?.textStyle,
    selectedVisibleTextClip?.transform,
    frameSize.w,
    frameSize.h,
    canvasW,
    canvasH,
  ]);

  const handleClipPointerDown = useCallback(
    (
      e: ReactPointerEvent<HTMLElement>,
      clip: Clip,
      locked: boolean,
      kind: 'visual' | 'text',
    ) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();

      selectClip(clip.id);
      if (locked) return;

      const frameEl = frameRef.current;
      if (!frameEl) return;
      const inner = getFrameInnerRect(frameEl);
      if (inner.width <= 0 || inner.height <= 0) return;

      const scaleX = inner.width / canvasW;
      const scaleY = inner.height / canvasH;
      const startTransform: Transform = {
        ...DEFAULT_TRANSFORM,
        ...(clip.transform ?? {}),
      };

      let baseCenterX = canvasW / 2;
      let baseCenterY = canvasH / 2;
      let halfW = canvasW / 2;
      let halfH = canvasH / 2;

      if (kind === 'visual') {
        const rawHalfW = (activeVisualContainedSize.w * Math.abs(startTransform.scaleX)) / 2;
        const rawHalfH = (activeVisualContainedSize.h * Math.abs(startTransform.scaleY)) / 2;
        const rad = (startTransform.rotation * Math.PI) / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        halfW = rawHalfW * cos + rawHalfH * sin;
        halfH = rawHalfW * sin + rawHalfH * cos;
      } else {
        const textEl = textElRefs.current.get(clip.id);
        if (!textEl) return;
        const rect = textEl.getBoundingClientRect();
        const centerCanvasX = (rect.left + rect.width / 2 - inner.left) / scaleX;
        const centerCanvasY = (rect.top + rect.height / 2 - inner.top) / scaleY;
        baseCenterX = centerCanvasX - startTransform.x;
        baseCenterY = centerCanvasY - startTransform.y;
        halfW = rect.width / 2 / scaleX;
        halfH = rect.height / 2 / scaleY;
      }

      const otherCenters: Array<{ x: number; y: number }> = [];
      if (activeVisual && !hasLoadError && activeVisual.clip.id !== clip.id) {
        const vt: Transform = {
          ...DEFAULT_TRANSFORM,
          ...(activeVisual.clip.transform ?? {}),
        };
        otherCenters.push({
          x: canvasW / 2 + vt.x,
          y: canvasH / 2 + vt.y,
        });
      }
      for (const tc of activeTextClips) {
        if (tc.id === clip.id || !tc.textContent) continue;
        const otherEl = textElRefs.current.get(tc.id);
        if (!otherEl) continue;
        const otherRect = otherEl.getBoundingClientRect();
        if (otherRect.width <= 0 || otherRect.height <= 0) continue;
        otherCenters.push({
          x: (otherRect.left + otherRect.width / 2 - inner.left) / scaleX,
          y: (otherRect.top + otherRect.height / 2 - inner.top) / scaleY,
        });
      }

      if (dragRef.current) {
        finishDrag();
      }
      beginHistoryBatch();
      dragRef.current = {
        clipId: clip.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startTransform,
        frameW: inner.width,
        frameH: inner.height,
        baseCenterX,
        baseCenterY,
        halfW,
        halfH,
        otherCenters,
      };
      if (prevBodyCursorRef.current === null) {
        prevBodyCursorRef.current = document.body.style.cursor;
      }
      document.body.style.cursor = 'grabbing';
      setDraggingClipId(clip.id);
      setSnapGuides({ x: null, y: null });
    },
    [
      activeTextClips,
      activeVisual,
      activeVisualContainedSize,
      canvasH,
      canvasW,
      finishDrag,
      hasLoadError,
    ],
  );

  const selectedVisualBox = useMemo<OverlayBox | null>(() => {
    if (!selectedVisibleVisual || frameSize.w <= 0 || frameSize.h <= 0) return null;
    const t: Transform = {
      ...DEFAULT_TRANSFORM,
      ...(selectedVisibleVisual.clip.transform ?? {}),
    };
    const scaleX = frameSize.w / canvasW;
    const scaleY = frameSize.h / canvasH;
    return {
      centerX: (canvasW / 2 + t.x) * scaleX,
      centerY: (canvasH / 2 + t.y) * scaleY,
      width: activeVisualContainedSize.w * Math.abs(t.scaleX) * scaleX,
      height: activeVisualContainedSize.h * Math.abs(t.scaleY) * scaleY,
      rotation: Number.isFinite(t.rotation) ? t.rotation : 0,
    };
  }, [activeVisualContainedSize, canvasH, canvasW, frameSize.h, frameSize.w, selectedVisibleVisual]);

  const activeSelectionBox = selectedVisibleTextClip ? selectedTextBox : selectedVisualBox;
  const visualContentWidthPct = (activeVisualContainedSize.w / canvasW) * 100;
  const visualContentHeightPct = (activeVisualContainedSize.h / canvasH) * 100;

  return (
    <section className="panel preview-panel" aria-label="Preview Monitor">
      <div className="panel-header">
        <span className="panel-title">Preview</span>
        <span className="panel-meta">{computedResolutionLabel}</span>
      </div>

      <div className="preview-stage">
        <div
          ref={frameRef}
          className="preview-frame"
          id="preview-monitor-frame"
          onPointerDown={(e) => {
            if (e.button === 0 && e.target === e.currentTarget) {
              selectClip(null);
            }
          }}
          style={{
            overflow: 'hidden',
            cursor: draggingClipId ? 'grabbing' : undefined,
          }}
        >
          {activeVisual && !hasLoadError ? (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                transformOrigin: activeVisualTransform?.transform ? 'center center' : undefined,
                transform: activeVisualTransform?.transform,
                opacity: activeVisualTransform?.opacity,
              }}
            >
              <div
                onPointerDown={(e) =>
                  handleClipPointerDown(e, activeVisual.clip, activeVisual.track.locked, 'visual')
                }
                style={{
                  width: `${visualContentWidthPct}%`,
                  height: `${visualContentHeightPct}%`,
                  pointerEvents: 'auto',
                  userSelect: 'none',
                  cursor:
                    draggingClipId === activeVisual.clip.id
                      ? 'grabbing'
                      : activeVisual.track.locked
                        ? 'default'
                        : 'grab',
                }}
              >
                {activeVisual.mediaKind === 'image' ? (
                  <img
                    key={activeVisual.sourcePath}
                    src={activeVisual.src}
                    alt={activeVisual.clip.name}
                    draggable={false}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setMediaNaturalSize((prev) =>
                          prev &&
                          prev.sourcePath === activeVisual.sourcePath &&
                          prev.width === img.naturalWidth &&
                          prev.height === img.naturalHeight
                            ? prev
                            : {
                                sourcePath: activeVisual.sourcePath,
                                width: img.naturalWidth,
                                height: img.naturalHeight,
                              },
                        );
                      }
                    }}
                    onError={() => handleImageError(activeVisual)}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'contain',
                      display: 'block',
                      filter: 'none',
                      userSelect: 'none',
                      pointerEvents: 'none',
                    }}
                  />
                ) : (
                  <video
                    key={activeVisual.sourcePath}
                    ref={videoRef}
                    src={activeVisual.src}
                    playsInline
                    preload="auto"
                    draggable={false}
                    muted={muted || activeVisual.track.muted || Boolean(activeVisual.clip.muted)}
                    onLoadedMetadata={handleVideoLoadedMetadata}
                    onCanPlay={(e) => applyVideoPlaybackRate(e.currentTarget, activePlaybackRate)}
                    onPlay={(e) => applyVideoPlaybackRate(e.currentTarget, activePlaybackRate)}
                    onError={(e) => handleVideoError(activeVisual, e.currentTarget.error)}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'contain',
                      display: 'block',
                      filter: 'none',
                      backgroundColor: '#000000',
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </div>
            </div>
          ) : hasLoadError && activeVisual && mediaError ? (
            <div className="preview-empty">
              <span className="empty-heading">Preview Unavailable</span>
              <span
                className="preview-empty-ratio"
                style={{
                  maxWidth: '280px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={activeVisual.sourcePath}
              >
                {activeVisual.clip.name}
              </span>
              <span
                style={{
                  maxWidth: 'min(90%, 420px)',
                  fontSize: '10px',
                  lineHeight: 1.35,
                  color: 'var(--color-text-muted)',
                  opacity: 0.8,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'center',
                }}
                title={`${mediaError.reason}\n${mediaError.src}`}
              >
                {mediaError.reason} · {mediaError.src}
              </span>
            </div>
          ) : (
            <div className="preview-empty">
              <span className="empty-heading">No Signal</span>
              <span className="preview-empty-ratio">16 : 9</span>
            </div>
          )}

          {activeTextClips.map((textClip) => {
            const text = textClip.textContent ?? '';
            if (!text) return null;
            const style: TextStyle = {
              ...DEFAULT_TEXT_STYLE,
              ...(textClip.textStyle ?? {}),
            };
            const t: Transform = {
              ...DEFAULT_TRANSFORM,
              ...(textClip.transform ?? {}),
            };
            const fontSizePx = Math.max(8, style.fontSize * frameScale);
            const outlinePx = style.outlineEnabled
              ? Math.max(0.5, style.outlineWidth * frameScale * 2)
              : 0;
            const shadowBlur = Math.max(2, 6 * frameScale);
            const shadowOffsetY = Math.max(1, 2 * frameScale);
            const txPct = (t.x / canvasW) * 100;
            const tyPct = (t.y / canvasH) * 100;
            const trackLocked = Boolean(trackById.get(textClip.trackId)?.locked);
            const isDraggingThis = draggingClipId === textClip.id;

            return (
              <div
                key={textClip.id}
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'center',
                  paddingBottom: '9%',
                  pointerEvents: 'none',
                  userSelect: 'none',
                  overflow: 'hidden',
                }}
              >
                <div
                  ref={(node) => {
                    if (node) {
                      textElRefs.current.set(textClip.id, node);
                    } else {
                      textElRefs.current.delete(textClip.id);
                    }
                  }}
                  onPointerDown={(e) =>
                    handleClipPointerDown(e, textClip, trackLocked, 'text')
                  }
                  style={{
                    maxWidth: '90%',
                    padding: style.backgroundEnabled ? '0.18em 0.45em' : '0',
                    borderRadius: style.backgroundEnabled ? '0.12em' : '0',
                    backgroundColor: style.backgroundEnabled
                      ? style.backgroundColor
                      : 'transparent',
                    color: style.color,
                    fontFamily: 'var(--font-sans)',
                    fontSize: `${fontSizePx}px`,
                    fontWeight: 700,
                    lineHeight: 1.3,
                    textAlign: 'center',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    WebkitTextStroke: style.outlineEnabled
                      ? `${outlinePx}px ${style.outlineColor}`
                      : undefined,
                    paintOrder: style.outlineEnabled ? 'stroke fill' : undefined,
                    textShadow: style.shadowEnabled
                      ? `0 ${shadowOffsetY}px ${shadowBlur}px rgba(0, 0, 0, 0.85)`
                      : 'none',
                    opacity: clampUnit(t.opacity),
                    pointerEvents: 'auto',
                    cursor: isDraggingThis
                      ? 'grabbing'
                      : trackLocked
                        ? 'default'
                        : 'grab',
                    transformOrigin: 'center center',
                    transform: `translate(${txPct * (frameSize.w > 0 ? frameSize.w / 100 : 1)}px, ${tyPct * (frameSize.h > 0 ? frameSize.h / 100 : 1)}px) rotate(${t.rotation}deg) scale(${t.scaleX}, ${t.scaleY})`,
                  }}
                >
                  {text}
                </div>
              </div>
            );
          })}

          {activeSelectionBox && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: `${activeSelectionBox.centerX}px`,
                top: `${activeSelectionBox.centerY}px`,
                width: `${activeSelectionBox.width}px`,
                height: `${activeSelectionBox.height}px`,
                transform: `translate(-50%, -50%) rotate(${activeSelectionBox.rotation}deg)`,
                border: '1px solid rgba(245, 245, 245, 0.72)',
                boxSizing: 'border-box',
                pointerEvents: 'none',
                zIndex: 15,
              }}
            />
          )}

          {draggingClipId && snapGuides.x !== null && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                ...(snapGuides.x <= 0
                  ? { left: 0 }
                  : snapGuides.x >= canvasW
                    ? { right: 0 }
                    : {
                        left: `${(snapGuides.x / canvasW) * 100}%`,
                        transform: 'translateX(-0.5px)',
                      }),
                width: '1px',
                backgroundColor: 'rgba(245, 245, 245, 0.75)',
                pointerEvents: 'none',
                zIndex: 20,
              }}
            />
          )}

          {draggingClipId && snapGuides.y !== null && (
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                ...(snapGuides.y <= 0
                  ? { top: 0 }
                  : snapGuides.y >= canvasH
                    ? { bottom: 0 }
                    : {
                        top: `${(snapGuides.y / canvasH) * 100}%`,
                        transform: 'translateY(-0.5px)',
                      }),
                height: '1px',
                backgroundColor: 'rgba(245, 245, 245, 0.75)',
                pointerEvents: 'none',
                zIndex: 20,
              }}
            />
          )}
        </div>
      </div>

      {/* Monochrome seek bar synced with timeline playhead */}
      <div
        ref={seekBarRef}
        id="preview-seek-bar"
        className="preview-seek"
        role="slider"
        tabIndex={0}
        aria-label="Preview seek bar"
        aria-valuemin={0}
        aria-valuemax={totalDurationMs}
        aria-valuenow={clampedPlayheadMs}
        aria-valuetext={displayedCurrentTc}
        onPointerDown={handleSeekPointerDown}
        onPointerMove={handleSeekPointerMove}
        onPointerUp={handleSeekPointerUp}
        onPointerCancel={handleSeekPointerUp}
        onKeyDown={handleSeekKeyDown}
        style={{
          cursor: totalDurationMs > 0 ? 'pointer' : 'default',
        }}
      >
        <div className="preview-seek-track">
          <div
            className="preview-seek-fill"
            style={{ width: `${progressPct}%` }}
          />
          <div
            className="preview-seek-thumb"
            style={{
              left: `${progressPct}%`,
              backgroundColor:
                totalDurationMs > 0
                  ? 'var(--color-text-primary)'
                  : 'var(--color-text-muted)',
            }}
          />
        </div>
      </div>

      <div className="preview-controls">
        <div className="timecode-group" aria-label="Timecode">
          <span className="timecode-current" id="timecode-current">
            {displayedCurrentTc}
          </span>
          <span className="timecode-sep">/</span>
          <span className="timecode-total" id="timecode-total">
            {displayedTotalTc}
          </span>
        </div>

        <div className="transport-buttons" aria-label="Playback controls">
          <button
            type="button"
            className="icon-button"
            id="btn-transport-start"
            title="先頭へ"
            aria-label="Go to start"
            onClick={handleGoToStart}
          >
            <SkipBackIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-transport-prev-frame"
            title="1フレーム戻す"
            aria-label="Previous frame"
            onClick={() => handleStepFrame(-1)}
          >
            <StepBackFrameIcon size={13} />
          </button>
          <button
            type="button"
            className="transport-play"
            id="btn-transport-play"
            title="再生 / 一時停止 (Space)"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            aria-pressed={isPlaying}
            onClick={togglePlay}
            disabled={totalDurationMs <= 0}
            style={{
              opacity: totalDurationMs <= 0 ? 0.45 : 1,
              cursor: totalDurationMs <= 0 ? 'default' : 'pointer',
            }}
          >
            {isPlaying ? <PauseIcon size={12} /> : <PlayIcon size={13} />}
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-transport-next-frame"
            title="1フレーム進める"
            aria-label="Next frame"
            onClick={() => handleStepFrame(1)}
          >
            <StepForwardFrameIcon size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-transport-end"
            title="末尾へ"
            aria-label="Go to end"
            onClick={handleGoToEnd}
          >
            <SkipForwardIcon size={14} />
          </button>
        </div>

        <div className="preview-controls-right">
          <span
            className="preview-ratio-badge"
            id="preview-ratio-fit-badge"
            title="表示比率 / フィット表示 (object-contain)"
          >
            <span>{formatAspectRatio(width, height)}</span>
            <span className="preview-ratio-sep" aria-hidden="true">
              |
            </span>
            <span>Fit</span>
          </span>
          <button
            type="button"
            className="icon-button"
            id="btn-preview-mute"
            title={muted ? 'ミュート解除' : 'ミュート'}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            aria-pressed={muted}
            onClick={() => setMuted((prev) => !prev)}
          >
            {muted ? <VolumeMutedIcon size={14} /> : <VolumeIcon size={14} />}
          </button>
        </div>
      </div>
    </section>
  );
}
