import { useEffect, useState } from 'react';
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

export function MediaBin() {
  const { assets, selectedAssetId, importing, toasts } = useMediaStore();
  const [isDragOver, setIsDragOver] = useState(false);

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
            gap: 'var(--space-2)',
          }}
        >
          {assets.length > 0 && (
            <span className="panel-meta">{assets.length}</span>
          )}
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
              {assets.map((asset) => {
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
                      padding: 'var(--space-2)',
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
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        color: selected
                          ? 'var(--color-text-primary)'
                          : 'var(--color-text-secondary)',
                      }}
                    >
                      <MediaKindIcon kind={asset.kind} />
                    </span>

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
