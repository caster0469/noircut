import { useEffect, useMemo, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { FilmIcon, PlusIcon, UploadIcon } from './Icons';
import {
  dismissToast,
  importMediaPaths,
  removeAsset,
  selectAsset,
  showToast,
  useMediaStore,
} from '../store/mediaStore';
import { addMediaAssetToTimeline } from '../store/timelineStore';
import type { MediaAsset, MediaKind } from '../types/project';

type ViewMode = 'grid' | 'list';
type SortMode = 'added' | 'name-asc' | 'name-desc' | 'duration-desc' | 'kind';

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
  lines.push('ダブルクリックまたは＋ボタンでタイムラインに追加');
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

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        width: variant === 'grid' ? '100%' : '48px',
        height: variant === 'grid' ? undefined : '28px',
        aspectRatio: variant === 'grid' ? '16 / 9' : undefined,
        backgroundColor: 'var(--color-bg)',
        border: 'var(--border-subtle)',
        overflow: 'hidden',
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
    </div>
  );
}

export function MediaBin() {
  const { assets, selectedAssetId, importing, toasts, thumbnails, waveforms } =
    useMediaStore();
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

  const handleImportClick = () => {
    showToast(
      'ファイルをドラッグ＆ドロップで追加してください（dialogプラグイン未導入）',
      'info',
    );
  };

  const countLabel =
    searchQuery.trim() && visibleAssets.length !== assets.length
      ? `${visibleAssets.length}/${assets.length}`
      : `${assets.length}`;

  return (
    <aside
      className="panel panel-left"
      aria-label="Media Bin"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <div className="panel-header">
        <span className="panel-title">Media Bin</span>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
          }}
        >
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
          <button
            type="button"
            className="icon-button"
            id="btn-media-import"
            title="Import media (drag & drop)"
            aria-label="Import media"
            onClick={handleImportClick}
            disabled={importing}
          >
            <PlusIcon size={14} />
          </button>
        </div>
      </div>

      {assets.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
            padding: 'var(--space-2) var(--space-3)',
            borderBottom: 'var(--border-subtle)',
            backgroundColor: 'var(--color-panel)',
            flexShrink: 0,
          }}
        >
          <input
            type="search"
            id="input-media-search"
            aria-label="素材を名前で検索"
            placeholder="名前で検索..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              height: '24px',
              padding: '0 6px',
              border: 'var(--border-default)',
              borderRadius: 'var(--radius-xs)',
              backgroundColor: 'var(--color-bg)',
              color: 'var(--color-text-primary)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--text-xs)',
              outline: 'none',
            }}
          />
          <select
            id="select-media-sort"
            aria-label="素材の並び替え"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
            style={{
              height: '24px',
              maxWidth: '88px',
              padding: '0 4px',
              border: 'var(--border-default)',
              borderRadius: 'var(--radius-xs)',
              backgroundColor: 'var(--color-bg)',
              color: 'var(--color-text-secondary)',
              fontFamily: 'var(--font-sans)',
              fontSize: '10px',
              cursor: 'pointer',
              outline: 'none',
              flexShrink: 0,
            }}
          >
            <option value="added">追加順</option>
            <option value="name-asc">名前 ↑</option>
            <option value="name-desc">名前 ↓</option>
            <option value="duration-desc">長さ ↓</option>
            <option value="kind">種別</option>
          </select>
        </div>
      )}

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
              borderColor: isDragOver
                ? 'var(--color-text-secondary)'
                : undefined,
            }}
          >
            <FilmIcon size={20} className="mediabin-empty-icon" />
            <p className="empty-heading">
              {importing ? 'Importing...' : isDragOver ? 'Drop media files' : 'No media assets'}
            </p>
            <p className="empty-hint">
              動画・画像・音声をドラッグ＆ドロップして追加
            </p>
            <button
              type="button"
              className="ghost-button"
              id="btn-media-dropzone-import"
              onClick={handleImportClick}
              disabled={importing}
            >
              <UploadIcon size={13} />
              <span>Import</span>
            </button>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '2px',
            }}
          >
            {importing && (
              <div
                style={{
                  padding: 'var(--space-1) var(--space-2)',
                  marginBottom: 'var(--space-1)',
                  border: 'var(--border-subtle)',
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
            ) : viewMode === 'grid' ? (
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
                {visibleAssets.map((asset) => {
                  const selected = asset.id === selectedAssetId;
                  return (
                    <li
                      key={asset.id}
                      role="option"
                      aria-selected={selected}
                      title={formatAssetTooltip(asset)}
                      onClick={() => selectAsset(asset.id)}
                      onDoubleClick={() => addMediaAssetToTimeline(asset)}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        padding: '4px',
                        border: selected
                          ? '1px solid var(--color-text-primary)'
                          : 'var(--border-subtle)',
                        borderTop: `2px solid ${kindAccentColor(asset.kind)}`,
                        borderRadius: 'var(--radius-xs)',
                        backgroundColor: selected
                          ? 'var(--color-surface-active)'
                          : 'var(--color-panel-elevated)',
                        cursor: 'pointer',
                        minWidth: 0,
                        transition: 'background-color 120ms ease',
                      }}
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
                          {formatAssetMeta(asset)}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                          <button
                            type="button"
                            className="icon-button"
                            title="Add to Timeline"
                            aria-label={`Add ${asset.name} to timeline`}
                            onClick={(e) => {
                              e.stopPropagation();
                              addMediaAssetToTimeline(asset);
                            }}
                            style={{
                              width: '18px',
                              height: '18px',
                            }}
                          >
                            <PlusIcon size={11} />
                          </button>
                          <button
                            type="button"
                            className="icon-button"
                            title="Remove from Media Bin"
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
            ) : (
              <ul
                role="listbox"
                aria-label="Imported media assets"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                  borderTop: 'var(--border-subtle)',
                }}
              >
                {visibleAssets.map((asset) => {
                  const selected = asset.id === selectedAssetId;
                  return (
                    <li
                      key={asset.id}
                      role="option"
                      aria-selected={selected}
                      title={formatAssetTooltip(asset)}
                      onClick={() => selectAsset(asset.id)}
                      onDoubleClick={() => addMediaAssetToTimeline(asset)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        padding: '6px var(--space-2)',
                        borderBottom: 'var(--border-subtle)',
                        borderLeft: `2px solid ${kindAccentColor(asset.kind)}`,
                        backgroundColor: selected
                          ? 'var(--color-surface-active)'
                          : 'transparent',
                        cursor: 'pointer',
                        minWidth: 0,
                        transition: 'background-color 120ms ease',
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
                        title="Add to Timeline"
                        aria-label={`Add ${asset.name} to timeline`}
                        onClick={(e) => {
                          e.stopPropagation();
                          addMediaAssetToTimeline(asset);
                        }}
                        style={{
                          width: '20px',
                          height: '20px',
                          flexShrink: 0,
                        }}
                      >
                        <PlusIcon size={12} />
                      </button>

                      <button
                        type="button"
                        className="icon-button"
                        title="Remove from Media Bin"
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
            )}
            {isDragOver && (
              <div
                style={{
                  marginTop: 'var(--space-2)',
                  padding: 'var(--space-2)',
                  border: '1px dashed var(--color-text-secondary)',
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
