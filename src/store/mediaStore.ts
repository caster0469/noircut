import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { MediaAsset } from '../types/project';

export interface ToastNotice {
  id: number;
  message: string;
  variant: 'error' | 'info';
}

export interface MediaStoreState {
  assets: MediaAsset[];
  selectedAssetId: string | null;
  importing: boolean;
  toasts: ToastNotice[];
}

const TOAST_TTL_MS = 4500;
const MAX_TOASTS = 3;

let state: MediaStoreState = {
  assets: [],
  selectedAssetId: null,
  importing: false,
  toasts: [],
};

let nextToastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function emit(next: MediaStoreState) {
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

function getSnapshot(): MediaStoreState {
  return state;
}

function normalizePathKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/');
}

function basenameOf(filePath: string): string {
  const normalized = normalizePathKey(filePath);
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function dismissToast(id: number): void {
  const timer = toastTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  const filtered = state.toasts.filter((item) => item.id !== id);
  if (filtered.length !== state.toasts.length) {
    emit({ ...state, toasts: filtered });
  }
}

export function showToast(
  message: string,
  variant: ToastNotice['variant'] = 'info',
): void {
  const id = nextToastId++;
  const nextToasts = [...state.toasts, { id, message, variant }];
  const evicted =
    nextToasts.length > MAX_TOASTS
      ? nextToasts.slice(0, nextToasts.length - MAX_TOASTS)
      : [];
  for (const old of evicted) {
    const timer = toastTimers.get(old.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.delete(old.id);
    }
  }
  const trimmed =
    nextToasts.length > MAX_TOASTS
      ? nextToasts.slice(nextToasts.length - MAX_TOASTS)
      : nextToasts;

  emit({ ...state, toasts: trimmed });

  const timer = setTimeout(() => {
    toastTimers.delete(id);
    dismissToast(id);
  }, TOAST_TTL_MS);
  toastTimers.set(id, timer);
}

export function selectAsset(id: string | null): void {
  if (state.selectedAssetId === id) return;
  emit({ ...state, selectedAssetId: id });
}

export function removeAsset(id: string): void {
  const assets = state.assets.filter((asset) => asset.id !== id);
  if (assets.length === state.assets.length) return;
  const selectedAssetId =
    state.selectedAssetId === id ? null : state.selectedAssetId;
  emit({ ...state, assets, selectedAssetId });
}

export function addAsset(asset: MediaAsset): boolean {
  const key = normalizePathKey(asset.path);
  if (state.assets.some((existing) => normalizePathKey(existing.path) === key)) {
    return false;
  }
  emit({
    ...state,
    assets: [...state.assets, asset],
    selectedAssetId: state.selectedAssetId ?? asset.id,
  });
  return true;
}

export async function importMediaPaths(paths: string[]): Promise<void> {
  const existingKeys = new Set(
    state.assets.map((asset) => normalizePathKey(asset.path)),
  );
  const queue: string[] = [];

  for (const rawPath of paths) {
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    const key = normalizePathKey(trimmed);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    queue.push(trimmed);
  }

  if (queue.length === 0) return;

  emit({ ...state, importing: true });

  const errors: string[] = [];
  try {
    for (const filePath of queue) {
      try {
        const asset = await invoke<MediaAsset>('probe_media', {
          path: filePath,
        });
        addAsset(asset);
      } catch (err) {
        const detail =
          typeof err === 'string'
            ? err
            : err instanceof Error
              ? err.message
              : '読み込みに失敗しました';
        errors.push(`${basenameOf(filePath)}: ${detail}`);
      }
    }
  } finally {
    emit({ ...state, importing: false });
  }

  if (errors.length === 1) {
    showToast(errors[0], 'error');
  } else if (errors.length > 1) {
    showToast(
      `${errors.length}件のファイルを読み込めませんでした（${errors[0]}）`,
      'error',
    );
  }
}

export function getMediaState(): MediaStoreState {
  return state;
}

export function subscribeMediaStore(listener: () => void): () => void {
  return subscribe(listener);
}

export function setAssets(assets: MediaAsset[]): void {
  const nextAssets = assets.map((asset) => ({ ...asset }));
  emit({
    ...state,
    assets: nextAssets,
    selectedAssetId: nextAssets.length > 0 ? nextAssets[0].id : null,
    importing: false,
  });
}

export function resetMediaStore(): void {
  emit({
    ...state,
    assets: [],
    selectedAssetId: null,
    importing: false,
  });
}

export function useMediaStore(): MediaStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
