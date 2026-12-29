import { useSyncExternalStore } from 'react';
import type { Clip, MediaAsset, Track, TrackKind } from '../types/project';
import { showToast } from './mediaStore';

export type TimelineTool = 'select' | 'split';

export interface TimelineStoreState {
  tracks: Track[];
  selectedTrackId: string | null;
  selectedClipId: string | null;
  playheadMs: number;
  zoom: number;
  snapEnabled: boolean;
  tool: TimelineTool;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;
export const MIN_CLIP_DURATION_MS = 100;
export const DEFAULT_IMAGE_DURATION_MS = 5000;
export const DEFAULT_TIMELINE_DURATION_MS = 30000;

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

let state: TimelineStoreState = {
  tracks: INITIAL_TRACKS,
  selectedTrackId: null,
  selectedClipId: null,
  playheadMs: 0,
  zoom: 1,
  snapEnabled: true,
  tool: 'select',
};

const listeners = new Set<() => void>();

function emit(next: TimelineStoreState): void {
  state = next;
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

export function addTrack(kind: TrackKind): Track {
  const newTrack: Track = {
    id: createId(kind, nextTrackSeq++),
    name: nextTrackName(state.tracks, kind),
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

export function removeTrack(trackId: string): boolean {
  const target = state.tracks.find((track) => track.id === trackId);
  if (!target) return false;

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
  const nextTracks = [...state.tracks];
  nextTracks[idx] = { ...nextTracks[idx], hidden: !nextTracks[idx].hidden };
  emit({ ...state, tracks: nextTracks });
}

export function toggleTrackLocked(trackId: string): void {
  const idx = state.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return;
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
  const clamped = Math.max(0, Math.round(ms));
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
    if (candidate && candidate.kind === targetKind) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack && state.selectedTrackId) {
    const candidate = state.tracks.find((t) => t.id === state.selectedTrackId);
    if (candidate && candidate.kind === targetKind) {
      targetTrack = candidate;
    }
  }

  if (!targetTrack) {
    targetTrack = state.tracks.find((t) => t.kind === targetKind);
  }

  if (!targetTrack) {
    targetTrack = addTrack(targetKind);
  }

  if (targetTrack.locked) {
    showToast(`${targetTrack.name} はロックされているため配置できません`, 'info');
    return null;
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
  let updatedClip: Clip;

  if (edge === 'right') {
    const nextDuration = Math.max(
      MIN_CLIP_DURATION_MS,
      Math.round(newEdgeMs) - clip.startMs,
    );
    if (nextDuration === clip.durationMs) return false;
    updatedClip = { ...clip, durationMs: nextDuration };
  } else {
    let desiredStart = Math.round(
      Math.max(0, Math.min(newEdgeMs, clipEnd - MIN_CLIP_DURATION_MS)),
    );
    let delta = desiredStart - clip.startMs;

    if (clip.sourcePath !== undefined && clip.sourceInMs !== undefined) {
      const minDelta = -clip.sourceInMs;
      if (delta < minDelta) {
        delta = minDelta;
        desiredStart = clip.startMs + delta;
      }
    }

    if (desiredStart === clip.startMs) return false;
    updatedClip = {
      ...clip,
      startMs: desiredStart,
      durationMs: clipEnd - desiredStart,
      sourceInMs:
        clip.sourceInMs !== undefined ? clip.sourceInMs + delta : undefined,
    };
  }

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

  const leftDuration = splitMs - clip.startMs;
  const rightDuration = clipEnd - splitMs;

  const leftClip: Clip = {
    ...clip,
    durationMs: leftDuration,
  };

  const rightClip: Clip = {
    ...clip,
    id: createId('clip', nextClipSeq++),
    startMs: splitMs,
    durationMs: rightDuration,
    sourceInMs: (clip.sourceInMs ?? 0) + leftDuration,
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

export function useTimelineStore(): TimelineStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
