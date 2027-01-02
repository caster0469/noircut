import { useSyncExternalStore } from 'react';
import type {
  Clip,
  MediaAsset,
  TextStyle,
  Track,
  TrackKind,
  Transform,
} from '../types/project';
import { getMediaState, showToast } from './mediaStore';

export type TimelineTool = 'select' | 'split';

export interface TimelineStoreState {
  tracks: Track[];
  selectedTrackId: string | null;
  selectedClipId: string | null;
  playheadMs: number;
  zoom: number;
  snapEnabled: boolean;
  tool: TimelineTool;
  canUndo: boolean;
  canRedo: boolean;
  hasClipboardClip: boolean;
}

interface HistorySnapshot {
  tracks: Track[];
  selectedTrackId: string | null;
  selectedClipId: string | null;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;
export const MIN_CLIP_DURATION_MS = 100;
export const DEFAULT_IMAGE_DURATION_MS = 5000;
export const DEFAULT_TEXT_DURATION_MS = 3000;
export const DEFAULT_TIMELINE_DURATION_MS = 30000;
export const DEFAULT_FPS = 30;
export const MIN_PLAYBACK_RATE = 0.25;
export const MAX_PLAYBACK_RATE = 4;
export const DEFAULT_PLAYBACK_RATE = 1;
export const DEFAULT_VOLUME = 1;
export const DEFAULT_PAN = 0;
export const DEFAULT_FADE_IN_SEC = 0;
export const DEFAULT_FADE_OUT_SEC = 0;
export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  opacity: 1,
};
export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontSize: 48,
  color: '#FFFFFF',
  outlineEnabled: true,
  outlineColor: '#000000',
  outlineWidth: 3,
  shadowEnabled: true,
  backgroundEnabled: false,
  backgroundColor: '#000000',
};
const MAX_HISTORY = 100;

const TRACK_PREFIX: Record<TrackKind, string> = {
  video: 'V',
  text: 'T',
  audio: 'A',
  bgm: 'A',
  scene3d: '3D',
};

const INITIAL_TRACKS: Track[] = [
  {
    id: 'v2',
    name: 'V2',
    kind: 'video',
    order: 0,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  },
  {
    id: 'v1',
    name: 'V1',
    kind: 'video',
    order: 1,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  },
  {
    id: 't1',
    name: 'T1',
    kind: 'text',
    order: 2,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  },
  {
    id: 'a1',
    name: 'A1',
    kind: 'audio',
    order: 3,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  },
  {
    id: 'a2',
    name: 'A2',
    kind: 'bgm',
    order: 4,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  },
];

let nextTrackSeq = 1;
let nextClipSeq = 1;

let past: HistorySnapshot[] = [];
let future: HistorySnapshot[] = [];
let batchStartSnapshot: HistorySnapshot | null = null;
let clipboardClip: Clip | null = null;

let state: TimelineStoreState = {
  tracks: INITIAL_TRACKS,
  selectedTrackId: null,
  selectedClipId: null,
  playheadMs: 0,
  zoom: 1,
  snapEnabled: true,
  tool: 'select',
  canUndo: false,
  canRedo: false,
  hasClipboardClip: false,
};

const listeners = new Set<() => void>();

function cloneClip(clip: Clip): Clip {
  return {
    ...clip,
    ...(clip.transform ? { transform: { ...clip.transform } } : {}),
    ...(clip.textStyle ? { textStyle: { ...clip.textStyle } } : {}),
    ...(clip.transcriptTokens
      ? { transcriptTokens: clip.transcriptTokens.map((t) => ({ ...t })) }
      : {}),
    ...(clip.scene3dObjects
      ? {
          scene3dObjects: clip.scene3dObjects.map((obj) => ({
            ...obj,
            position: [...obj.position] as [number, number, number],
            rotation: [...obj.rotation] as [number, number, number],
            scale: [...obj.scale] as [number, number, number],
          })),
        }
      : {}),
  };
}

function transformEqual(a?: Transform, b?: Transform): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.scaleX === b.scaleX &&
    a.scaleY === b.scaleY &&
    a.rotation === b.rotation &&
    a.opacity === b.opacity
  );
}

function textStyleEqual(a?: TextStyle, b?: TextStyle): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.fontSize === b.fontSize &&
    a.color === b.color &&
    a.outlineEnabled === b.outlineEnabled &&
    a.outlineColor === b.outlineColor &&
    a.outlineWidth === b.outlineWidth &&
    a.shadowEnabled === b.shadowEnabled &&
    a.backgroundEnabled === b.backgroundEnabled &&
    a.backgroundColor === b.backgroundColor
  );
}

function cloneTracks(tracks: Track[]): Track[] {
  return tracks.map((track) => ({
    ...track,
    clips: track.clips.map(cloneClip),
  }));
}

function captureSnapshot(source: TimelineStoreState = state): HistorySnapshot {
  return {
    tracks: cloneTracks(source.tracks),
    selectedTrackId: source.selectedTrackId,
    selectedClipId: source.selectedClipId,
  };
}

function tracksEqual(a: Track[], b: Track[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ta = a[i];
    const tb = b[i];
    if (
      ta.id !== tb.id ||
      ta.name !== tb.name ||
      ta.kind !== tb.kind ||
      ta.order !== tb.order ||
      ta.muted !== tb.muted ||
      ta.locked !== tb.locked ||
      ta.hidden !== tb.hidden ||
      ta.clips.length !== tb.clips.length
    ) {
      return false;
    }
    for (let j = 0; j < ta.clips.length; j++) {
      const ca = ta.clips[j];
      const cb = tb.clips[j];
      if (
        ca.id !== cb.id ||
        ca.trackId !== cb.trackId ||
        ca.kind !== cb.kind ||
        ca.name !== cb.name ||
        ca.startMs !== cb.startMs ||
        ca.durationMs !== cb.durationMs ||
        ca.sourcePath !== cb.sourcePath ||
        ca.sourceInMs !== cb.sourceInMs ||
        ca.sourceDurationMs !== cb.sourceDurationMs ||
        ca.muted !== cb.muted ||
        ca.volume !== cb.volume ||
        ca.pan !== cb.pan ||
        ca.fadeInSec !== cb.fadeInSec ||
        ca.fadeOutSec !== cb.fadeOutSec ||
        ca.playbackRate !== cb.playbackRate ||
        ca.textContent !== cb.textContent ||
        !transformEqual(ca.transform, cb.transform) ||
        !textStyleEqual(ca.textStyle, cb.textStyle)
      ) {
        return false;
      }
    }
  }
  return true;
}

function pushHistory(snapshot: HistorySnapshot): void {
  past.push(snapshot);
  if (past.length > MAX_HISTORY) {
    past = past.slice(past.length - MAX_HISTORY);
  }
  future = [];
}

function recordHistoryIfUnbatched(): void {
  if (batchStartSnapshot !== null) return;
  pushHistory(captureSnapshot());
}

function clampPlayheadToTracks(ms: number, tracks: Track[]): number {
  if (!Number.isFinite(ms)) return 0;
  const totalMs = getTotalClipDurationMs(tracks);
  return Math.min(totalMs, Math.max(0, Math.round(ms)));
}

function emit(next: TimelineStoreState): void {
  state = {
    ...next,
    playheadMs: clampPlayheadToTracks(next.playheadMs, next.tracks),
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    hasClipboardClip: clipboardClip !== null,
  };
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): TimelineStoreState {
  return state;
}

function createId(prefix: string, seq: number): string {
  return `${prefix}-${seq}-${Date.now().toString(36)}`;
}

function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.startMs - b.startMs);
}

function reindexTracks(tracks: Track[]): Track[] {
  return tracks.map((track, idx) =>
    track.order === idx ? track : { ...track, order: idx },
  );
}

function nextTrackName(tracks: Track[], kind: TrackKind): string {
  const prefix = TRACK_PREFIX[kind];
  const pattern = new RegExp(`^${prefix}(\\d+)$`);
  let maxNum = 0;
  for (const track of tracks) {
    const match = pattern.exec(track.name);
    if (match) {
      const num = Number.parseInt(match[1], 10);
      if (Number.isFinite(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }
  return `${prefix}${maxNum + 1}`;
}

function findTrackInsertIndex(tracks: Track[], kind: TrackKind): number {
  if (kind === 'scene3d') {
    const lastScene = findLastIndex(tracks, (t) => t.kind === 'scene3d');
    return lastScene >= 0 ? lastScene + 1 : 0;
  }

  if (kind === 'video') {
    const firstVideo = tracks.findIndex((t) => t.kind === 'video');
    if (firstVideo >= 0) return firstVideo;
    const firstLower = tracks.findIndex(
      (t) => t.kind === 'text' || t.kind === 'audio' || t.kind === 'bgm',
    );
    return firstLower >= 0 ? firstLower : tracks.length;
  }

  if (kind === 'text') {
    const lastText = findLastIndex(tracks, (t) => t.kind === 'text');
    if (lastText >= 0) return lastText + 1;
    const firstAudio = tracks.findIndex(
      (t) => t.kind === 'audio' || t.kind === 'bgm',
    );
    return firstAudio >= 0 ? firstAudio : tracks.length;
  }

  if (kind === 'audio') {
    const lastAudio = findLastIndex(tracks, (t) => t.kind === 'audio');
    if (lastAudio >= 0) return lastAudio + 1;
    const firstBgm = tracks.findIndex((t) => t.kind === 'bgm');
    return firstBgm >= 0 ? firstBgm : tracks.length;
  }

  return tracks.length;
}

function findLastIndex<T>(
  items: T[],
  predicate: (item: T) => boolean,
): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (predicate(items[i])) return i;
  }
  return -1;
}

function mediaKindToTrackKind(kind: MediaAsset['kind']): TrackKind {
  switch (kind) {
    case 'video':
    case 'image':
      return 'video';
    case 'audio':
      return 'audio';
  }
}

export function isTrackCompatibleWithMedia(
  trackKind: TrackKind,
  mediaKind: MediaAsset['kind'],
): boolean {
  if (mediaKind === 'audio') {
    return trackKind === 'audio' || trackKind === 'bgm';
  }
  return trackKind === 'video';
}

const IMAGE_EXTENSIONS = new Set([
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

function isImageClip(clip: Clip): boolean {
  if (!clip.sourcePath) return false;
  const key = normalizeClipPathKey(clip.sourcePath);
  const asset = getMediaState().assets.find(
    (item) => normalizeClipPathKey(item.path) === key,
  );
  if (asset) return asset.kind === 'image';
  const dot = key.lastIndexOf('.');
  const ext = dot >= 0 ? key.slice(dot + 1).toLowerCase() : '';
  return IMAGE_EXTENSIONS.has(ext);
}

function hasOverlap(
  clips: Clip[],
  startMs: number,
  durationMs: number,
): boolean {
  const endMs = startMs + durationMs;
  return clips.some(
    (clip) => startMs < clip.startMs + clip.durationMs && endMs > clip.startMs,
  );
}

function findClipLocation(
  tracks: Track[],
  clipId: string,
): { track: Track; trackIndex: number; clip: Clip; clipIndex: number } | null {
  for (let ti = 0; ti < tracks.length; ti++) {
    const track = tracks[ti];
    const ci = track.clips.findIndex((c) => c.id === clipId);
    if (ci >= 0) {
      return { track, trackIndex: ti, clip: track.clips[ci], clipIndex: ci };
    }
  }
  return null;
}

export function getTimelineState(): TimelineStoreState {
  return state;
}

export function getTimelineContentEndMs(tracks: Track[]): number {
  let maxEnd = DEFAULT_TIMELINE_DURATION_MS;
  for (const track of tracks) {
    for (const clip of track.clips) {
      const end = clip.startMs + clip.durationMs;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

export function getTotalClipDurationMs(tracks: Track[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      const end = clip.startMs + clip.durationMs;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

export function stepPlayheadFrames(
  direction: -1 | 1,
  fps: number = DEFAULT_FPS,
): void {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS;
  const curMs = state.playheadMs;
  const frameIndex = Math.round((curMs / 1000) * safeFps);
  const nextFrame = Math.max(0, frameIndex + direction);
  const nextMs = Math.round((nextFrame * 1000) / safeFps);
  setPlayheadMs(nextMs);
}

export function beginHistoryBatch(): void {
  if (batchStartSnapshot === null) {
    batchStartSnapshot = captureSnapshot();
  }
}

export function commitHistoryBatch(): void {
  if (batchStartSnapshot === null) return;
  const snapshot = batchStartSnapshot;
  batchStartSnapshot = null;

  if (!tracksEqual(snapshot.tracks, state.tracks)) {
    pushHistory(snapshot);
    emit({ ...state });
  }
}

export function cancelHistoryBatch(): void {
  batchStartSnapshot = null;
}

export function undo(): boolean {
  if (batchStartSnapshot !== null) {
    const restored = batchStartSnapshot;
    batchStartSnapshot = null;
    emit({
      ...state,
      tracks: restored.tracks,
      selectedTrackId: restored.selectedTrackId,
      selectedClipId: restored.selectedClipId,
    });
    return true;
  }

  if (past.length === 0) return false;
  const prev = past.pop()!;
  future.push(captureSnapshot());
  if (future.length > MAX_HISTORY) {
    future = future.slice(future.length - MAX_HISTORY);
  }
  emit({
    ...state,
    tracks: prev.tracks,
    selectedTrackId: prev.selectedTrackId,
    selectedClipId: prev.selectedClipId,
  });
  return true;
}

export function redo(): boolean {
  if (batchStartSnapshot !== null) {
    batchStartSnapshot = null;
  }

  if (future.length === 0) return false;
  const next = future.pop()!;
  past.push(captureSnapshot());
  if (past.length > MAX_HISTORY) {
    past = past.slice(past.length - MAX_HISTORY);
  }
  emit({
    ...state,
    tracks: next.tracks,
    selectedTrackId: next.selectedTrackId,
    selectedClipId: next.selectedClipId,
  });
  return true;
}

function addTrackInternal(
  kind: TrackKind,
  recordHistory: boolean,
  nameOverride?: string,
): Track {
  if (recordHistory) {
    recordHistoryIfUnbatched();
  }

  const newTrack: Track = {
    id: createId(kind, nextTrackSeq++),
    name: nameOverride ?? nextTrackName(state.tracks, kind),
    kind,
    order: 0,
    muted: false,
    locked: false,
    hidden: false,
    clips: [],
  };

  const insertIndex = findTrackInsertIndex(state.tracks, kind);
  const nextTracks = [...state.tracks];
  nextTracks.splice(insertIndex, 0, newTrack);

  emit({
    ...state,
    tracks: reindexTracks(nextTracks),
    selectedTrackId: newTrack.id,
  });

  return newTrack;
}

export function addTrack(kind: TrackKind): Track {
  return addTrackInternal(kind, true);
}

export function removeTrack(trackId: string): boolean {
  const target = state.tracks.find((track) => track.id === trackId);
  if (!target) return false;
  if (target.locked) {
    showToast(`${target.name} はロックされているため削除できません`, 'info');
    return false;
  }

  recordHistoryIfUnbatched();

  const removedSelectedClip =
    state.selectedClipId !== null &&
    target.clips.some((clip) => clip.id === state.selectedClipId);

  const nextTracks = reindexTracks(
    state.tracks.filter((track) => track.id !== trackId),
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId:
      state.selectedTrackId === trackId ? null : state.selectedTrackId,
    selectedClipId: removedSelectedClip ? null : state.selectedClipId,
  });

  return true;
}

export function toggleTrackHidden(trackId: string): void {
  const idx = state.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
  recordHistoryIfUnbatched();
  const nextTracks = [...state.tracks];
  nextTracks[idx] = { ...nextTracks[idx], hidden: !nextTracks[idx].hidden };
  emit({ ...state, tracks: nextTracks });
}

export function toggleTrackMuted(trackId: string): void {
  const idx = state.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
  recordHistoryIfUnbatched();
  const nextTracks = [...state.tracks];
  nextTracks[idx] = { ...nextTracks[idx], muted: !nextTracks[idx].muted };
  emit({ ...state, tracks: nextTracks });
}

export function toggleTrackLocked(trackId: string): void {
  const idx = state.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
  recordHistoryIfUnbatched();
  const nextTracks = [...state.tracks];
  nextTracks[idx] = { ...nextTracks[idx], locked: !nextTracks[idx].locked };
  emit({ ...state, tracks: nextTracks });
}

export function selectTrack(trackId: string | null): void {
  if (state.selectedTrackId === trackId) return;
  emit({ ...state, selectedTrackId: trackId });
}

export function selectClip(clipId: string | null): void {
  if (clipId === null) {
    if (state.selectedClipId === null) return;
    emit({ ...state, selectedClipId: null });
    return;
  }

  const location = findClipLocation(state.tracks, clipId);
  if (!location) return;
  if (
    state.selectedClipId === clipId &&
    state.selectedTrackId === location.track.id
  ) {
    return;
  }
  emit({
    ...state,
    selectedClipId: clipId,
    selectedTrackId: location.track.id,
  });
}

export function setPlayheadMs(ms: number): void {
  if (!Number.isFinite(ms)) return;
  const clamped = clampPlayheadToTracks(ms, state.tracks);
  if (state.playheadMs === clamped) return;
  emit({ ...state, playheadMs: clamped });
}

export function setTool(tool: TimelineTool): void {
  if (state.tool === tool) return;
  emit({ ...state, tool });
}

export function toggleSnap(): void {
  emit({ ...state, snapEnabled: !state.snapEnabled });
}

export function setZoom(zoom: number): void {
  if (!Number.isFinite(zoom)) return;
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  const rounded = Math.round(clamped * 100) / 100;
  if (state.zoom === rounded) return;
  emit({ ...state, zoom: rounded });
}

export function zoomIn(): void {
  const next = ZOOM_STEPS.find((step) => step > state.zoom + 0.001);
  setZoom(next ?? MAX_ZOOM);
}

export function zoomOut(): void {
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < state.zoom - 0.001) {
      setZoom(ZOOM_STEPS[i]);
      return;
    }
  }
  setZoom(MIN_ZOOM);
}

export function addMediaAssetToTimeline(
  asset: MediaAsset,
  options?: { trackId?: string; startMs?: number },
): Clip | null {
  const targetKind = mediaKindToTrackKind(asset.kind);
  let targetTrack: Track | undefined;

  if (options?.trackId) {
    const candidate = state.tracks.find((t) => t.id === options.trackId);
    if (candidate && isTrackCompatibleWithMedia(candidate.kind, asset.kind)) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack && state.selectedTrackId) {
    const candidate = state.tracks.find((t) => t.id === state.selectedTrackId);
    if (candidate && isTrackCompatibleWithMedia(candidate.kind, asset.kind)) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack) {
    targetTrack = state.tracks.find((t) =>
      isTrackCompatibleWithMedia(t.kind, asset.kind),
    );
  }

  const preAddSnapshot = captureSnapshot();

  if (!targetTrack) {
    targetTrack = addTrackInternal(targetKind, false);
  }

  if (targetTrack.locked) {
    showToast(`${targetTrack.name} はロックされているため配置できません`, 'info');
    return null;
  }

  if (batchStartSnapshot === null) {
    pushHistory(preAddSnapshot);
  }

  const rawDuration =
    asset.kind === 'image' || !Number.isFinite(asset.durationMs) || asset.durationMs <= 0
      ? DEFAULT_IMAGE_DURATION_MS
      : Math.round(asset.durationMs);
  const durationMs = Math.max(MIN_CLIP_DURATION_MS, rawDuration);

  let startMs: number;
  if (options?.startMs !== undefined && Number.isFinite(options.startMs)) {
    startMs = Math.max(0, Math.round(options.startMs));
  } else if (!hasOverlap(targetTrack.clips, state.playheadMs, durationMs)) {
    startMs = state.playheadMs;
  } else {
    startMs = targetTrack.clips.reduce(
      (maxEnd, clip) => Math.max(maxEnd, clip.startMs + clip.durationMs),
      0,
    );
  }

  const clip: Clip = {
    id: createId('clip', nextClipSeq++),
    trackId: targetTrack.id,
    kind: targetTrack.kind,
    name: asset.name,
    startMs,
    durationMs,
    sourcePath: asset.path,
    sourceInMs: 0,
    ...(asset.kind !== 'image' ? { sourceDurationMs: durationMs } : {}),
    ...(targetTrack.kind === 'video'
      ? {
          transform: { ...DEFAULT_TRANSFORM },
          playbackRate: DEFAULT_PLAYBACK_RATE,
        }
      : {}),
    ...(targetTrack.kind === 'audio' ||
    targetTrack.kind === 'bgm' ||
    (targetTrack.kind === 'video' && asset.kind === 'video' && asset.hasAudio)
      ? {
          volume: DEFAULT_VOLUME,
          pan: DEFAULT_PAN,
          fadeInSec: DEFAULT_FADE_IN_SEC,
          fadeOutSec: DEFAULT_FADE_OUT_SEC,
        }
      : {}),
  };

  const nextTracks = state.tracks.map((track) =>
    track.id === targetTrack!.id
      ? { ...track, clips: sortClips([...track.clips, clip]) }
      : track,
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: targetTrack.id,
    selectedClipId: clip.id,
  });

  return clip;
}

export function moveClip(
  clipId: string,
  targetTrackId: string,
  startMs: number,
): boolean {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return false;
  if (location.track.locked) return false;

  const targetTrackIndex = state.tracks.findIndex(
    (track) => track.id === targetTrackId,
  );
  if (targetTrackIndex < 0) return false;
  const targetTrack = state.tracks[targetTrackIndex];
  if (targetTrack.locked) return false;
  if (targetTrack.kind !== location.track.kind) return false;

  const nextStartMs = Math.max(0, Math.round(startMs));
  if (
    targetTrack.id === location.track.id &&
    location.clip.startMs === nextStartMs
  ) {
    return false;
  }

  recordHistoryIfUnbatched();

  const updatedClip: Clip = {
    ...location.clip,
    trackId: targetTrack.id,
    startMs: nextStartMs,
  };

  const nextTracks = state.tracks.map((track) => {
    if (track.id === location.track.id && track.id === targetTrack.id) {
      return {
        ...track,
        clips: sortClips(
          track.clips.map((c) => (c.id === clipId ? updatedClip : c)),
        ),
      };
    }
    if (track.id === location.track.id) {
      return {
        ...track,
        clips: track.clips.filter((c) => c.id !== clipId),
      };
    }
    if (track.id === targetTrack.id) {
      return {
        ...track,
        clips: sortClips([...track.clips, updatedClip]),
      };
    }
    return track;
  });

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: targetTrack.id,
    selectedClipId: updatedClip.id,
  });

  return true;
}

export function trimClip(
  clipId: string,
  edge: 'left' | 'right',
  newEdgeMs: number,
): boolean {
  if (!Number.isFinite(newEdgeMs)) return false;
  const location = findClipLocation(state.tracks, clipId);
  if (!location || location.track.locked) return false;

  const { clip, track } = location;
  const clipEnd = clip.startMs + clip.durationMs;
  const rate = getSafePlaybackRate(clip.playbackRate);
  const isImage = isImageClip(clip);
  let updatedClip: Clip;

  if (edge === 'right') {
    const nextDuration = Math.max(
      MIN_CLIP_DURATION_MS,
      Math.round(newEdgeMs) - clip.startMs,
    );
    if (nextDuration === clip.durationMs) return false;
    if (isImage) {
      const { sourceDurationMs: _ignoredSourceDur, ...clipBase } = clip;
      updatedClip = {
        ...clipBase,
        durationMs: nextDuration,
      };
    } else {
      updatedClip = {
        ...clip,
        durationMs: nextDuration,
        ...(clip.sourcePath !== undefined
          ? { sourceDurationMs: Math.max(1, Math.round(nextDuration * rate)) }
          : {}),
      };
    }
  } else {
    let desiredStart = Math.round(
      Math.max(0, Math.min(newEdgeMs, clipEnd - MIN_CLIP_DURATION_MS)),
    );
    let delta = desiredStart - clip.startMs;

    if (!isImage && clip.sourcePath !== undefined && clip.sourceInMs !== undefined) {
      const minDelta = -Math.floor(clip.sourceInMs / rate);
      if (delta < minDelta) {
        delta = minDelta;
        desiredStart = clip.startMs + delta;
      }
    }

    if (desiredStart === clip.startMs) return false;
    const nextDuration = clipEnd - desiredStart;
    if (isImage) {
      const { sourceDurationMs: _ignoredSourceDur, ...clipBase } = clip;
      updatedClip = {
        ...clipBase,
        startMs: desiredStart,
        durationMs: nextDuration,
        ...(clip.sourceInMs !== undefined ? { sourceInMs: 0 } : {}),
      };
    } else {
      const deltaSource = Math.round(delta * rate);
      const prevSourceDurationMs = getClipSourceDurationMs(clip);
      updatedClip = {
        ...clip,
        startMs: desiredStart,
        durationMs: nextDuration,
        ...(clip.sourceInMs !== undefined
          ? { sourceInMs: Math.max(0, clip.sourceInMs + deltaSource) }
          : {}),
        ...(clip.sourcePath !== undefined
          ? {
              sourceDurationMs: Math.max(1, prevSourceDurationMs - deltaSource),
            }
          : {}),
      };
    }
  }

  recordHistoryIfUnbatched();

  const nextTracks = state.tracks.map((t) =>
    t.id === track.id
      ? {
          ...t,
          clips: sortClips(
            t.clips.map((c) => (c.id === clipId ? updatedClip : c)),
          ),
        }
      : t,
  );

  emit({ ...state, tracks: nextTracks });
  return true;
}

export function splitClipAtPlayhead(
  clipId?: string | null,
  atMs?: number,
): boolean {
  const targetClipId = clipId ?? state.selectedClipId;
  if (!targetClipId) return false;

  const location = findClipLocation(state.tracks, targetClipId);
  if (!location) return false;
  if (location.track.locked) {
    showToast(`${location.track.name} はロックされているため分割できません`, 'info');
    return false;
  }

  const { clip, track } = location;
  const splitMs = Math.round(atMs ?? state.playheadMs);
  const clipEnd = clip.startMs + clip.durationMs;

  if (splitMs <= clip.startMs + 10 || splitMs >= clipEnd - 10) {
    return false;
  }

  recordHistoryIfUnbatched();

  const rate = getSafePlaybackRate(clip.playbackRate);
  const leftDuration = splitMs - clip.startMs;
  const rightDuration = clipEnd - splitMs;
  const leftSourceDuration = Math.max(1, Math.round(leftDuration * rate));
  const totalSourceDuration = getClipSourceDurationMs(clip);
  const rightSourceDuration = Math.max(
    1,
    totalSourceDuration - leftSourceDuration,
  );

  const leftClip: Clip = {
    ...clip,
    durationMs: leftDuration,
    ...(clip.sourcePath !== undefined
      ? { sourceDurationMs: leftSourceDuration }
      : {}),
  };

  const rightClip: Clip = {
    ...clip,
    id: createId('clip', nextClipSeq++),
    startMs: splitMs,
    durationMs: rightDuration,
    sourceInMs: (clip.sourceInMs ?? 0) + leftSourceDuration,
    ...(clip.sourcePath !== undefined
      ? { sourceDurationMs: rightSourceDuration }
      : {}),
  };

  const nextTracks = state.tracks.map((t) => {
    if (t.id !== track.id) return t;
    const replaced = t.clips.flatMap((c) =>
      c.id === clip.id ? [leftClip, rightClip] : [c],
    );
    return { ...t, clips: sortClips(replaced) };
  });

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: track.id,
    selectedClipId: rightClip.id,
  });

  return true;
}

export function deleteClip(clipId: string): boolean {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return false;
  if (location.track.locked) {
    showToast(`${location.track.name} はロックされているため削除できません`, 'info');
    return false;
  }

  recordHistoryIfUnbatched();

  const nextTracks = state.tracks.map((t) =>
    t.id === location.track.id
      ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) }
      : t,
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedClipId:
      state.selectedClipId === clipId ? null : state.selectedClipId,
  });

  return true;
}

export function deleteSelectedClip(): boolean {
  if (!state.selectedClipId) return false;
  return deleteClip(state.selectedClipId);
}

export function rippleDeleteClip(clipId: string): boolean {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return false;
  if (location.track.locked) {
    showToast(`${location.track.name} はロックされているため削除できません`, 'info');
    return false;
  }

  recordHistoryIfUnbatched();

  const { clip: target, track } = location;
  const targetEnd = target.startMs + target.durationMs;
  const shiftMs = target.durationMs;

  const nextTracks = state.tracks.map((t) => {
    if (t.id !== track.id) return t;
    const remaining = t.clips
      .filter((c) => c.id !== clipId)
      .map((c) =>
        c.startMs >= targetEnd
          ? { ...c, startMs: Math.max(0, c.startMs - shiftMs) }
          : c,
      );
    return { ...t, clips: sortClips(remaining) };
  });

  emit({
    ...state,
    tracks: nextTracks,
    selectedClipId:
      state.selectedClipId === clipId ? null : state.selectedClipId,
  });

  return true;
}

export function rippleDeleteSelectedClip(): boolean {
  if (!state.selectedClipId) return false;
  return rippleDeleteClip(state.selectedClipId);
}

export interface SilenceInterval {
  start: number;
  end: number;
}

export interface TimelineRange {
  startMs: number;
  endMs: number;
}

export interface SilenceCutPreview {
  ranges: TimelineRange[];
  count: number;
  totalCutMs: number;
}

export interface SilenceCutResult {
  cutCount: number;
  removedMs: number;
}

function normalizeClipPathKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/');
}

function getSafePlaybackRate(rate?: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return DEFAULT_PLAYBACK_RATE;
  }
  return Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, rate));
}

function getClipSourceDurationMs(clip: Clip): number {
  if (
    typeof clip.sourceDurationMs === 'number' &&
    Number.isFinite(clip.sourceDurationMs) &&
    clip.sourceDurationMs > 0
  ) {
    return Math.round(clip.sourceDurationMs);
  }
  const rate = getSafePlaybackRate(clip.playbackRate);
  return Math.max(1, Math.round(clip.durationMs * rate));
}

export function computeSilenceCutPreview(
  clip: Clip,
  intervals: SilenceInterval[],
  marginSec: number,
): SilenceCutPreview {
  if (!clip || clip.durationMs <= 0 || intervals.length === 0) {
    return { ranges: [], count: 0, totalCutMs: 0 };
  }

  const rate = getSafePlaybackRate(clip.playbackRate);
  const sourceInMs = Math.max(0, clip.sourceInMs ?? 0);
  const clipStartMs = clip.startMs;
  const clipEndMs = clip.startMs + clip.durationMs;
  const safeMarginMs = Math.max(
    0,
    Number.isFinite(marginSec) ? Math.round(marginSec * 1000) : 0,
  );

  const raw: TimelineRange[] = [];
  for (const interval of intervals) {
    if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end)) {
      continue;
    }
    if (interval.end <= interval.start) continue;

    const paddedSrcStartMs = interval.start * 1000 + safeMarginMs;
    const paddedSrcEndMs = interval.end * 1000 - safeMarginMs;
    if (paddedSrcEndMs <= paddedSrcStartMs) continue;

    const tlStart = Math.round(
      clipStartMs + (paddedSrcStartMs - sourceInMs) / rate,
    );
    const tlEnd = Math.round(
      clipStartMs + (paddedSrcEndMs - sourceInMs) / rate,
    );
    const clampedStart = Math.max(clipStartMs, tlStart);
    const clampedEnd = Math.min(clipEndMs, tlEnd);
    if (clampedEnd - clampedStart >= 10) {
      raw.push({ startMs: clampedStart, endMs: clampedEnd });
    }
  }

  if (raw.length === 0) {
    return { ranges: [], count: 0, totalCutMs: 0 };
  }

  raw.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: TimelineRange[] = [{ ...raw[0] }];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    const next = raw[i];
    if (next.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, next.endMs);
    } else {
      merged.push({ ...next });
    }
  }

  const totalCutMs = merged.reduce((sum, r) => sum + (r.endMs - r.startMs), 0);
  return {
    ranges: merged,
    count: merged.length,
    totalCutMs,
  };
}

function mapTimeThroughCuts(ms: number, cutRanges: TimelineRange[]): number {
  let shift = 0;
  for (const range of cutRanges) {
    if (ms >= range.endMs) {
      shift += range.endMs - range.startMs;
    } else if (ms > range.startMs) {
      shift += ms - range.startMs;
      break;
    } else {
      break;
    }
  }
  return Math.max(0, ms - shift);
}

function isLinkedClipForSilenceCut(
  track: Track,
  candidate: Clip,
  target: Clip,
): boolean {
  const targetStart = target.startMs;
  const targetEnd = target.startMs + target.durationMs;
  const candStart = candidate.startMs;
  const candEnd = candidate.startMs + candidate.durationMs;
  const overlaps = candStart < targetEnd && candEnd > targetStart;
  if (!overlaps) return false;

  if (
    candidate.sourcePath &&
    target.sourcePath &&
    normalizeClipPathKey(candidate.sourcePath) ===
      normalizeClipPathKey(target.sourcePath)
  ) {
    return true;
  }

  const sameTimeRange =
    Math.abs(candStart - targetStart) <= 50 &&
    Math.abs(candEnd - targetEnd) <= 50;
  if (sameTimeRange) {
    return true;
  }

  return track.kind === 'video' || track.kind === 'audio';
}

function subtractAndRippleClip(
  clip: Clip,
  cutRanges: TimelineRange[],
): Clip[] {
  const clipStart = clip.startMs;
  const clipEnd = clip.startMs + clip.durationMs;

  if (clipEnd <= cutRanges[0].startMs) {
    return [clip];
  }

  const lastCut = cutRanges[cutRanges.length - 1];
  if (clipStart >= lastCut.endMs) {
    const nextStart = mapTimeThroughCuts(clipStart, cutRanges);
    return nextStart === clipStart ? [clip] : [{ ...clip, startMs: nextStart }];
  }

  const kept: TimelineRange[] = [];
  let cursor = clipStart;
  for (const cut of cutRanges) {
    if (cut.endMs <= cursor) continue;
    if (cut.startMs >= clipEnd) break;
    if (cut.startMs > cursor) {
      kept.push({ startMs: cursor, endMs: Math.min(cut.startMs, clipEnd) });
    }
    cursor = Math.max(cursor, cut.endMs);
    if (cursor >= clipEnd) break;
  }
  if (cursor < clipEnd) {
    kept.push({ startMs: cursor, endMs: clipEnd });
  }

  const significant = kept.filter((seg) => seg.endMs - seg.startMs >= 10);
  if (significant.length === 0) {
    return [];
  }

  const rate = getSafePlaybackRate(clip.playbackRate);
  const wasSplit =
    significant.length > 1 ||
    significant[0].startMs !== clipStart ||
    significant[0].endMs !== clipEnd;

  return significant.map((seg, idx) => {
    const nextStartMs = mapTimeThroughCuts(seg.startMs, cutRanges);
    const nextDurationMs = seg.endMs - seg.startMs;
    if (!wasSplit) {
      return nextStartMs === clipStart
        ? clip
        : { ...clip, startMs: nextStartMs };
    }

    const base = cloneClip(clip);
    const deltaFromStart = seg.startMs - clipStart;
    return {
      ...base,
      id: idx === 0 ? clip.id : createId('clip', nextClipSeq++),
      startMs: nextStartMs,
      durationMs: nextDurationMs,
      ...(clip.sourcePath !== undefined
        ? { sourceDurationMs: Math.max(1, Math.round(nextDurationMs * rate)) }
        : {}),
      ...(clip.sourceInMs !== undefined
        ? { sourceInMs: clip.sourceInMs + Math.round(deltaFromStart * rate) }
        : {}),
      ...(clip.fadeInSec !== undefined
        ? { fadeInSec: seg.startMs === clipStart ? clip.fadeInSec : 0 }
        : {}),
      ...(clip.fadeOutSec !== undefined
        ? { fadeOutSec: seg.endMs === clipEnd ? clip.fadeOutSec : 0 }
        : {}),
    };
  });
}

export function cutSilenceIntervals(
  clipId: string,
  intervals: SilenceInterval[],
  marginSec: number,
): SilenceCutResult | null {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return null;
  if (location.track.locked) {
    showToast(
      `${location.track.name} はロックされているため無音カットできません`,
      'info',
    );
    return null;
  }

  const { clip: targetClip, track: targetTrack } = location;
  const preview = computeSilenceCutPreview(targetClip, intervals, marginSec);
  if (preview.count === 0 || preview.totalCutMs <= 0) {
    return null;
  }

  recordHistoryIfUnbatched();

  const cutRanges = preview.ranges;
  let targetClipSurvives = false;

  const nextTracks = state.tracks.map((track) => {
    if (track.id !== targetTrack.id) {
      if (track.locked || track.kind === 'bgm') return track;
      const hasLinked = track.clips.some((c) =>
        isLinkedClipForSilenceCut(track, c, targetClip),
      );
      if (!hasLinked) return track;
    }

    const nextClips: Clip[] = [];
    for (const c of track.clips) {
      const pieces = subtractAndRippleClip(c, cutRanges);
      for (const piece of pieces) {
        if (piece.id === targetClip.id) {
          targetClipSurvives = true;
        }
        nextClips.push(piece);
      }
    }

    return {
      ...track,
      clips: sortClips(nextClips),
    };
  });

  emit({
    ...state,
    tracks: nextTracks,
    selectedClipId: targetClipSurvives
      ? targetClip.id
      : state.selectedClipId === targetClip.id
        ? null
        : state.selectedClipId,
  });

  return {
    cutCount: preview.count,
    removedMs: preview.totalCutMs,
  };
}

export function copyClip(clipId: string): boolean {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return false;

  clipboardClip = cloneClip(location.clip);
  emit({ ...state });
  showToast(`${location.clip.name} をコピーしました`, 'info');
  return true;
}

export function copySelectedClip(): boolean {
  if (!state.selectedClipId) return false;
  return copyClip(state.selectedClipId);
}

export function pasteClip(): Clip | null {
  if (!clipboardClip) return null;

  const clipToPaste = clipboardClip;
  let targetTrack: Track | undefined;

  if (state.selectedTrackId) {
    const candidate = state.tracks.find((t) => t.id === state.selectedTrackId);
    if (candidate && candidate.kind === clipToPaste.kind) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack) {
    const candidate = state.tracks.find((t) => t.id === clipToPaste.trackId);
    if (candidate && candidate.kind === clipToPaste.kind) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack) {
    targetTrack = state.tracks.find((t) => t.kind === clipToPaste.kind);
  }

  const preAddSnapshot = captureSnapshot();

  if (!targetTrack) {
    targetTrack = addTrackInternal(clipToPaste.kind, false);
  }

  if (targetTrack.locked) {
    showToast(`${targetTrack.name} はロックされているためペーストできません`, 'info');
    return null;
  }

  if (batchStartSnapshot === null) {
    pushHistory(preAddSnapshot);
  }

  const startMs = !hasOverlap(
    targetTrack.clips,
    state.playheadMs,
    clipToPaste.durationMs,
  )
    ? state.playheadMs
    : targetTrack.clips.reduce(
        (maxEnd, c) => Math.max(maxEnd, c.startMs + c.durationMs),
        0,
      );

  const pasted: Clip = {
    ...cloneClip(clipToPaste),
    id: createId('clip', nextClipSeq++),
    trackId: targetTrack.id,
    startMs,
  };

  const nextTracks = state.tracks.map((t) =>
    t.id === targetTrack!.id
      ? { ...t, clips: sortClips([...t.clips, pasted]) }
      : t,
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: targetTrack.id,
    selectedClipId: pasted.id,
  });

  return pasted;
}

export function duplicateClip(clipId: string): Clip | null {
  const location = findClipLocation(state.tracks, clipId);
  if (!location) return null;
  if (location.track.locked) {
    showToast(`${location.track.name} はロックされているため複製できません`, 'info');
    return null;
  }

  recordHistoryIfUnbatched();

  const { clip, track } = location;
  const preferredStartMs = clip.startMs + clip.durationMs;
  const startMs = !hasOverlap(track.clips, preferredStartMs, clip.durationMs)
    ? preferredStartMs
    : track.clips.reduce(
        (maxEnd, c) => Math.max(maxEnd, c.startMs + c.durationMs),
        0,
      );

  const duplicated: Clip = {
    ...cloneClip(clip),
    id: createId('clip', nextClipSeq++),
    startMs,
  };

  const nextTracks = state.tracks.map((t) =>
    t.id === track.id
      ? { ...t, clips: sortClips([...t.clips, duplicated]) }
      : t,
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: track.id,
    selectedClipId: duplicated.id,
  });

  return duplicated;
}

export function duplicateSelectedClip(): Clip | null {
  if (!state.selectedClipId) return null;
  return duplicateClip(state.selectedClipId);
}

function deriveTextClipName(textContent: string): string {
  const firstLine = textContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return 'テキスト';
  return firstLine.length > 24 ? `${firstLine.slice(0, 24)}…` : firstLine;
}

export function addTextClip(options?: {
  text?: string;
  startMs?: number;
  durationMs?: number;
}): Clip | null {
  let targetTrack = state.tracks.find(
    (t) => t.kind === 'text' && t.name === 'T1',
  );

  if (targetTrack?.locked) {
    showToast(`${targetTrack.name} はロックされているためテキストを追加できません`, 'info');
    return null;
  }

  const preAddSnapshot = captureSnapshot();

  if (!targetTrack) {
    targetTrack = addTrackInternal('text', false, 'T1');
  }

  if (batchStartSnapshot === null) {
    pushHistory(preAddSnapshot);
  }

  const textContent = options?.text ?? 'テキスト';
  const startMs =
    options?.startMs !== undefined && Number.isFinite(options.startMs)
      ? Math.max(0, Math.round(options.startMs))
      : state.playheadMs;
  const durationMs =
    options?.durationMs !== undefined && Number.isFinite(options.durationMs)
      ? Math.max(MIN_CLIP_DURATION_MS, Math.round(options.durationMs))
      : DEFAULT_TEXT_DURATION_MS;

  const clip: Clip = {
    id: createId('clip', nextClipSeq++),
    trackId: targetTrack.id,
    kind: 'text',
    name: deriveTextClipName(textContent),
    startMs,
    durationMs,
    textContent,
    transform: { ...DEFAULT_TRANSFORM },
    textStyle: { ...DEFAULT_TEXT_STYLE },
  };

  const nextTracks = state.tracks.map((track) =>
    track.id === targetTrack!.id
      ? { ...track, clips: sortClips([...track.clips, clip]) }
      : track,
  );

  emit({
    ...state,
    tracks: nextTracks,
    selectedTrackId: targetTrack.id,
    selectedClipId: clip.id,
  });

  return clip;
}

export function updateClip(
  clipId: string,
  patch: Partial<Omit<Clip, 'id' | 'trackId' | 'kind'>>,
): boolean {
  const location = findClipLocation(state.tracks, clipId);
  if (!location || location.track.locked) return false;

  const { clip, track } = location;
  const nextTransform =
    patch.transform !== undefined ? { ...patch.transform } : clip.transform;
  const nextTextStyle =
    patch.textStyle !== undefined ? { ...patch.textStyle } : clip.textStyle;
  const nextTextContent =
    patch.textContent !== undefined ? patch.textContent : clip.textContent;
  const nextName =
    patch.name !== undefined
      ? patch.name
      : clip.kind === 'text' && patch.textContent !== undefined
        ? deriveTextClipName(patch.textContent)
        : clip.name;

  const hasPlaybackRatePatch = patch.playbackRate !== undefined;
  const prevRate = getSafePlaybackRate(clip.playbackRate);
  const nextRate = hasPlaybackRatePatch
    ? getSafePlaybackRate(patch.playbackRate)
    : prevRate;

  let nextDurationMs =
    patch.durationMs !== undefined ? patch.durationMs : clip.durationMs;
  let nextSourceDurationMs =
    patch.sourceDurationMs !== undefined
      ? patch.sourceDurationMs
      : clip.sourceDurationMs;

  if (hasPlaybackRatePatch && clip.sourcePath !== undefined) {
    const baseSourceDurationMs = getClipSourceDurationMs(clip);
    nextSourceDurationMs = baseSourceDurationMs;
    if (patch.durationMs === undefined) {
      nextDurationMs = Math.max(
        MIN_CLIP_DURATION_MS,
        Math.round(baseSourceDurationMs / nextRate),
      );
    }
  } else if (
    patch.durationMs !== undefined &&
    patch.sourceDurationMs === undefined &&
    clip.sourcePath !== undefined
  ) {
    nextSourceDurationMs = Math.max(
      1,
      Math.round(patch.durationMs * nextRate),
    );
  }

  const updatedClip: Clip = {
    ...clip,
    ...patch,
    name: nextName,
    durationMs: nextDurationMs,
    ...(hasPlaybackRatePatch ? { playbackRate: nextRate } : {}),
    ...(nextSourceDurationMs !== undefined
      ? { sourceDurationMs: nextSourceDurationMs }
      : {}),
    ...(nextTransform !== undefined ? { transform: nextTransform } : {}),
    ...(nextTextStyle !== undefined ? { textStyle: nextTextStyle } : {}),
    ...(nextTextContent !== undefined ? { textContent: nextTextContent } : {}),
  };

  if (
    updatedClip.name === clip.name &&
    updatedClip.startMs === clip.startMs &&
    updatedClip.durationMs === clip.durationMs &&
    updatedClip.sourceDurationMs === clip.sourceDurationMs &&
    updatedClip.muted === clip.muted &&
    updatedClip.volume === clip.volume &&
    updatedClip.pan === clip.pan &&
    updatedClip.fadeInSec === clip.fadeInSec &&
    updatedClip.fadeOutSec === clip.fadeOutSec &&
    updatedClip.playbackRate === clip.playbackRate &&
    updatedClip.textContent === clip.textContent &&
    transformEqual(updatedClip.transform, clip.transform) &&
    textStyleEqual(updatedClip.textStyle, clip.textStyle)
  ) {
    return false;
  }

  recordHistoryIfUnbatched();

  const nextTracks = state.tracks.map((t) =>
    t.id === track.id
      ? {
          ...t,
          clips: t.clips.map((c) => (c.id === clipId ? updatedClip : c)),
        }
      : t,
  );

  emit({ ...state, tracks: nextTracks });
  return true;
}

export function subscribeTimelineStore(listener: () => void): () => void {
  return subscribe(listener);
}

export function createDefaultTracks(): Track[] {
  return cloneTracks(INITIAL_TRACKS);
}

export function restoreTimeline(
  tracks: Track[],
  options?: { playheadMs?: number },
): void {
  past = [];
  future = [];
  batchStartSnapshot = null;
  const restoredTracks = reindexTracks(cloneTracks(tracks));
  const nextPlayheadMs =
    options?.playheadMs !== undefined && Number.isFinite(options.playheadMs)
      ? clampPlayheadToTracks(options.playheadMs, restoredTracks)
      : 0;

  emit({
    ...state,
    tracks: restoredTracks,
    selectedTrackId: null,
    selectedClipId: null,
    playheadMs: nextPlayheadMs,
  });
}

export function resetTimeline(): void {
  restoreTimeline(INITIAL_TRACKS, { playheadMs: 0 });
}

export function useTimelineStore(): TimelineStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
