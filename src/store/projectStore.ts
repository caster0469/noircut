import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type {
  Clip,
  MediaAsset,
  MediaKind,
  Project,
  Track,
  TrackKind,
} from '../types/project';
import {
  getMediaState,
  resetMediaStore,
  setAssets,
  showToast,
  subscribeMediaStore,
} from './mediaStore';
import {
  DEFAULT_FADE_IN_SEC,
  DEFAULT_FADE_OUT_SEC,
  DEFAULT_PAN,
  DEFAULT_PLAYBACK_RATE,
  DEFAULT_VOLUME,
  getTimelineState,
  getTotalClipDurationMs,
  resetTimeline,
  restoreTimeline,
  subscribeTimelineStore,
} from './timelineStore';

export const PROJECT_VERSION = '1.0';
export const PROJECT_EXTENSION = '.noircut.json';
export const DEFAULT_PROJECT_NAME = 'Untitled Project';
export const AUTOSAVE_INTERVAL_MS = 30_000;

export interface ProjectFileData extends Project {
  assets?: MediaAsset[];
}

interface LoadedProjectResponse {
  path: string;
  project: unknown;
}

export interface ProjectStoreState {
  projectId: string;
  projectName: string;
  projectPath: string | null;
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  createdAt: string;
  updatedAt: string;
  isDirty: boolean;
  isSaving: boolean;
  isLoading: boolean;
  lastSavedAt: string | null;
}

const VALID_TRACK_KINDS = new Set<TrackKind>([
  'video',
  'text',
  'audio',
  'bgm',
  'scene3d',
]);
const VALID_MEDIA_KINDS = new Set<MediaKind>(['video', 'image', 'audio']);

function createProjectId(): string {
  return `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function createInitialState(name: string = DEFAULT_PROJECT_NAME): ProjectStoreState {
  const timestamp = nowIso();
  return {
    projectId: createProjectId(),
    projectName: name,
    projectPath: null,
    width: 1920,
    height: 1080,
    fps: 30,
    sampleRate: 48000,
    createdAt: timestamp,
    updatedAt: timestamp,
    isDirty: false,
    isSaving: false,
    isLoading: false,
    lastSavedAt: null,
  };
}

let state: ProjectStoreState = createInitialState();
let changeRevision = 0;
let suppressDirtyTracking = false;
let lastTrackedTracks: Track[] = getTimelineState().tracks;
let lastTrackedAssets: MediaAsset[] = getMediaState().assets;

const listeners = new Set<() => void>();

function emit(next: ProjectStoreState): void {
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

function getSnapshot(): ProjectStoreState {
  return state;
}

function syncTrackedRefs(): void {
  lastTrackedTracks = getTimelineState().tracks;
  lastTrackedAssets = getMediaState().assets;
}

function handleTrackedChange(): void {
  if (suppressDirtyTracking) {
    syncTrackedRefs();
    return;
  }

  const nextTracks = getTimelineState().tracks;
  const nextAssets = getMediaState().assets;
  const tracksChanged = nextTracks !== lastTrackedTracks;
  const assetsChanged = nextAssets !== lastTrackedAssets;

  if (!tracksChanged && !assetsChanged) return;

  lastTrackedTracks = nextTracks;
  lastTrackedAssets = nextAssets;
  changeRevision += 1;

  if (!state.isDirty) {
    emit({ ...state, isDirty: true });
  }
}

subscribeTimelineStore(handleTrackedChange);
subscribeMediaStore(handleTrackedChange);

function basenameOf(filePath: string): string {
  const normalized = filePath.trim().replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function projectNameFromPath(filePath: string): string {
  const base = basenameOf(filePath);
  const lower = base.toLowerCase();
  if (lower.endsWith(PROJECT_EXTENSION)) {
    const stripped = base.slice(0, -PROJECT_EXTENSION.length).trim();
    return stripped || DEFAULT_PROJECT_NAME;
  }
  if (lower.endsWith('.json')) {
    const stripped = base.slice(0, -5).trim();
    return stripped || DEFAULT_PROJECT_NAME;
  }
  return base.trim() || DEFAULT_PROJECT_NAME;
}

function defaultProjectFilename(projectName: string): string {
  const sanitized = projectName
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-');
  const base = sanitized || 'untitled';
  return base.toLowerCase().endsWith(PROJECT_EXTENSION)
    ? base
    : `${base}${PROJECT_EXTENSION}`;
}

function extractErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return '不明なエラーが発生しました';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseProjectFileData(raw: unknown): ProjectFileData {
  if (!isRecord(raw)) {
    throw new Error('プロジェクトファイルが破損しています（JSONオブジェクトではありません）');
  }

  const version = raw.version;
  if (typeof version !== 'string' || !version.trim()) {
    throw new Error('プロジェクトバージョンが見つかりません');
  }
  if (version !== PROJECT_VERSION) {
    throw new Error(
      `プロジェクトバージョンが一致しません: ${version}（対応: ${PROJECT_VERSION}）`,
    );
  }

  if (!Array.isArray(raw.tracks)) {
    throw new Error('プロジェクト形式が不正です（tracks が配列ではありません）');
  }

  const tracks: Track[] = raw.tracks.map((item, tIdx) => {
    if (!isRecord(item)) {
      throw new Error(`プロジェクト形式が不正です（tracks[${tIdx}]）`);
    }
    if (typeof item.id !== 'string' || typeof item.name !== 'string') {
      throw new Error(`プロジェクト形式が不正です（tracks[${tIdx}] の id/name）`);
    }
    if (
      typeof item.kind !== 'string' ||
      !VALID_TRACK_KINDS.has(item.kind as TrackKind)
    ) {
      throw new Error(
        `プロジェクト形式が不正です（tracks[${tIdx}] の kind: ${String(item.kind)}）`,
      );
    }
    if (!Array.isArray(item.clips)) {
      throw new Error(`プロジェクト形式が不正です（tracks[${tIdx}].clips）`);
    }

    const trackId = item.id;
    const trackName = item.name;
    const trackKind = item.kind as TrackKind;

    const clips: Clip[] = item.clips.map((rawClip, cIdx) => {
      if (!isRecord(rawClip)) {
        throw new Error(
          `プロジェクト形式が不正です（tracks[${tIdx}].clips[${cIdx}]）`,
        );
      }
      if (
        typeof rawClip.id !== 'string' ||
        typeof rawClip.name !== 'string' ||
        typeof rawClip.startMs !== 'number' ||
        !Number.isFinite(rawClip.startMs) ||
        typeof rawClip.durationMs !== 'number' ||
        !Number.isFinite(rawClip.durationMs)
      ) {
        throw new Error(
          `プロジェクト形式が不正です（tracks[${tIdx}].clips[${cIdx}] の必須項目）`,
        );
      }
      const clipKind: TrackKind =
        typeof rawClip.kind === 'string' &&
        VALID_TRACK_KINDS.has(rawClip.kind as TrackKind)
          ? (rawClip.kind as TrackKind)
          : trackKind;

      const supportsAudio =
        clipKind === 'audio' || clipKind === 'bgm' || clipKind === 'video';
      const normalizedPlaybackRate =
        typeof rawClip.playbackRate === 'number' &&
        Number.isFinite(rawClip.playbackRate) &&
        rawClip.playbackRate > 0
          ? rawClip.playbackRate
          : clipKind === 'video'
            ? DEFAULT_PLAYBACK_RATE
            : undefined;
      const normalizedVolume =
        typeof rawClip.volume === 'number' &&
        Number.isFinite(rawClip.volume) &&
        rawClip.volume >= 0
          ? rawClip.volume
          : supportsAudio
            ? DEFAULT_VOLUME
            : undefined;
      const normalizedPan =
        typeof rawClip.pan === 'number' && Number.isFinite(rawClip.pan)
          ? rawClip.pan
          : supportsAudio
            ? DEFAULT_PAN
            : undefined;
      const normalizedFadeInSec =
        typeof rawClip.fadeInSec === 'number' &&
        Number.isFinite(rawClip.fadeInSec) &&
        rawClip.fadeInSec >= 0
          ? rawClip.fadeInSec
          : supportsAudio
            ? DEFAULT_FADE_IN_SEC
            : undefined;
      const normalizedFadeOutSec =
        typeof rawClip.fadeOutSec === 'number' &&
        Number.isFinite(rawClip.fadeOutSec) &&
        rawClip.fadeOutSec >= 0
          ? rawClip.fadeOutSec
          : supportsAudio
            ? DEFAULT_FADE_OUT_SEC
            : undefined;

      const normalizedSourceDurationMs =
        typeof rawClip.sourceDurationMs === 'number' &&
        Number.isFinite(rawClip.sourceDurationMs) &&
        rawClip.sourceDurationMs > 0
          ? Math.max(1, Math.round(rawClip.sourceDurationMs))
          : undefined;

      const { sourceDurationMs: _rawSourceDurationMs, ...clipRest } =
        rawClip as unknown as Clip;

      return {
        ...clipRest,
        trackId: typeof rawClip.trackId === 'string' ? rawClip.trackId : trackId,
        kind: clipKind,
        startMs: Math.max(0, Math.round(rawClip.startMs)),
        durationMs: Math.max(1, Math.round(rawClip.durationMs)),
        ...(normalizedSourceDurationMs !== undefined
          ? { sourceDurationMs: normalizedSourceDurationMs }
          : {}),
        ...(normalizedPlaybackRate !== undefined
          ? { playbackRate: normalizedPlaybackRate }
          : {}),
        ...(normalizedVolume !== undefined ? { volume: normalizedVolume } : {}),
        ...(normalizedPan !== undefined ? { pan: normalizedPan } : {}),
        ...(normalizedFadeInSec !== undefined
          ? { fadeInSec: normalizedFadeInSec }
          : {}),
        ...(normalizedFadeOutSec !== undefined
          ? { fadeOutSec: normalizedFadeOutSec }
          : {}),
      };
    });

    return {
      id: trackId,
      name: trackName,
      kind: trackKind,
      order: asFiniteNumber(item.order, tIdx),
      muted: Boolean(item.muted),
      locked: Boolean(item.locked),
      hidden: Boolean(item.hidden),
      clips,
    };
  });

  let assets: MediaAsset[] | undefined;
  if (raw.assets !== undefined) {
    if (!Array.isArray(raw.assets)) {
      throw new Error('プロジェクト形式が不正です（assets が配列ではありません）');
    }
    assets = raw.assets.map((item, aIdx) => {
      if (
        !isRecord(item) ||
        typeof item.id !== 'string' ||
        typeof item.path !== 'string' ||
        typeof item.name !== 'string' ||
        typeof item.kind !== 'string' ||
        !VALID_MEDIA_KINDS.has(item.kind as MediaKind)
      ) {
        throw new Error(`プロジェクト形式が不正です（assets[${aIdx}]）`);
      }
      return {
        ...(item as unknown as MediaAsset),
        durationMs: asFiniteNumber(item.durationMs, 0),
        hasAudio: Boolean(item.hasAudio),
      };
    });
  }

  const timestamp = nowIso();
  return {
    version,
    id:
      typeof raw.id === 'string' && raw.id.trim() ? raw.id : createProjectId(),
    name:
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : DEFAULT_PROJECT_NAME,
    width: asFiniteNumber(raw.width, 1920),
    height: asFiniteNumber(raw.height, 1080),
    fps: asFiniteNumber(raw.fps, 30),
    sampleRate: asFiniteNumber(raw.sampleRate, 48000),
    durationMs: asFiniteNumber(raw.durationMs, getTotalClipDurationMs(tracks)),
    tracks,
    assets,
    createdAt:
      typeof raw.createdAt === 'string' && raw.createdAt.trim()
        ? raw.createdAt
        : timestamp,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt
        : timestamp,
  };
}

export function getProjectState(): ProjectStoreState {
  return state;
}

export function buildProjectPayload(options?: {
  nameOverride?: string;
  updatedAt?: string;
}): ProjectFileData {
  const tracks = getTimelineState().tracks;
  const assets = getMediaState().assets;
  const updatedAt = options?.updatedAt ?? nowIso();

  return {
    version: PROJECT_VERSION,
    id: state.projectId,
    name: options?.nameOverride ?? state.projectName,
    width: state.width,
    height: state.height,
    fps: state.fps,
    sampleRate: state.sampleRate,
    durationMs: getTotalClipDurationMs(tracks),
    tracks,
    assets,
    createdAt: state.createdAt,
    updatedAt,
  };
}

export function markDirty(): void {
  changeRevision += 1;
  if (!state.isDirty) {
    emit({ ...state, isDirty: true });
  }
}

export function initNewProject(options?: { name?: string }): void {
  suppressDirtyTracking = true;
  try {
    resetMediaStore();
    resetTimeline();
    syncTrackedRefs();
  } finally {
    suppressDirtyTracking = false;
  }
  changeRevision = 0;
  emit(createInitialState(options?.name ?? DEFAULT_PROJECT_NAME));
}

export function restoreProject(filePath: string, data: ProjectFileData): void {
  suppressDirtyTracking = true;
  try {
    setAssets(data.assets ?? []);
    restoreTimeline(data.tracks, { playheadMs: 0 });
    syncTrackedRefs();
  } finally {
    suppressDirtyTracking = false;
  }
  changeRevision = 0;

  const derivedName = projectNameFromPath(filePath);
  emit({
    projectId: data.id,
    projectName: data.name || derivedName,
    projectPath: filePath,
    width: data.width,
    height: data.height,
    fps: data.fps,
    sampleRate: data.sampleRate,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    isDirty: false,
    isSaving: false,
    isLoading: false,
    lastSavedAt: data.updatedAt,
  });
}

async function saveProjectToPath(
  targetPath: string,
  options?: { isAutoSave?: boolean },
): Promise<boolean> {
  if (state.isSaving || state.isLoading) return false;

  const isAutoSave = Boolean(options?.isAutoSave);
  const isSamePath = state.projectPath === targetPath;
  const savingRevision = changeRevision;
  const savedAt = nowIso();
  const nextName =
    isAutoSave || isSamePath
      ? state.projectName
      : projectNameFromPath(targetPath);
  const payload = buildProjectPayload({
    nameOverride: nextName,
    updatedAt: savedAt,
  });

  emit({ ...state, isSaving: true });
  try {
    const savedPath = await invoke<string>('save_project', {
      path: targetPath,
      project: payload,
    });
    const stillClean = changeRevision === savingRevision;
    emit({
      ...state,
      projectPath: savedPath,
      projectName: isAutoSave || isSamePath ? nextName : projectNameFromPath(savedPath),
      updatedAt: savedAt,
      lastSavedAt: savedAt,
      isDirty: !stillClean,
      isSaving: false,
    });
    if (!isAutoSave) {
      showToast(`保存しました: ${basenameOf(savedPath)}`, 'info');
    }
    return true;
  } catch (err) {
    emit({ ...state, isSaving: false });
    const msg = extractErrorText(err);
    showToast(
      isAutoSave ? `自動保存に失敗しました: ${msg}` : `保存に失敗しました: ${msg}`,
      'error',
    );
    return false;
  }
}

export async function saveProjectAs(): Promise<boolean> {
  if (state.isSaving || state.isLoading) return false;
  try {
    const defaultName = state.projectPath
      ? basenameOf(state.projectPath)
      : defaultProjectFilename(state.projectName);
    const picked = await invoke<string | null>('pick_project_save_path', {
      defaultName,
    });
    if (!picked) return false;
    return await saveProjectToPath(picked, { isAutoSave: false });
  } catch (err) {
    showToast(`保存ダイアログを開けませんでした: ${extractErrorText(err)}`, 'error');
    return false;
  }
}

export async function saveProject(): Promise<boolean> {
  if (state.isSaving || state.isLoading) return false;
  if (state.projectPath) {
    return await saveProjectToPath(state.projectPath, { isAutoSave: false });
  }
  return await saveProjectAs();
}

export async function runAutoSaveIfNeeded(): Promise<boolean> {
  if (!state.isDirty || !state.projectPath || state.isSaving || state.isLoading) {
    return false;
  }
  return await saveProjectToPath(state.projectPath, { isAutoSave: true });
}

export async function openProject(): Promise<boolean> {
  if (state.isSaving || state.isLoading) return false;

  if (state.isDirty) {
    const confirmed = window.confirm(
      '未保存の変更があります。破棄して別のプロジェクトを開きますか？',
    );
    if (!confirmed) return false;
  }

  let picked: string | null = null;
  try {
    picked = await invoke<string | null>('pick_project_open_path');
  } catch (err) {
    showToast(
      `ファイルダイアログを開けませんでした: ${extractErrorText(err)}`,
      'error',
    );
    return false;
  }
  if (!picked) return false;

  emit({ ...state, isLoading: true });
  try {
    const loaded = await invoke<LoadedProjectResponse>('load_project', {
      path: picked,
    });
    const parsed = parseProjectFileData(loaded.project);
    restoreProject(loaded.path, parsed);
    showToast(`読み込みました: ${basenameOf(loaded.path)}`, 'info');
    return true;
  } catch (err) {
    emit({ ...state, isLoading: false });
    showToast(
      `読み込みに失敗しました: ${extractErrorText(err)}`,
      'error',
    );
    return false;
  }
}

export function useProjectStore(): ProjectStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
