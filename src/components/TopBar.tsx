import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ExportIcon, LogoMark } from './Icons';

interface BinaryStatus {
  available: boolean;
  path: string | null;
  version: string | null;
}

interface FfmpegStatus {
  ffmpeg: BinaryStatus;
  ffprobe: BinaryStatus;
}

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

export function TopBar({ projectName }: TopBarProps) {
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);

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

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand-mark">
          <LogoMark size={16} />
        </span>
        <span className="brand-name">NoirCut</span>
      </div>

      <div className="topbar-center" aria-label="Active project">
        <span className="project-name">{projectName}</span>
        <span className="project-ext">.noircut.json</span>
      </div>

      <div className="topbar-right">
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
        <button type="button" className="export-button" id="btn-export">
          <ExportIcon size={13} />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}
