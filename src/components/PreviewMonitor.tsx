import { PlayIcon, SkipBackIcon, SkipForwardIcon, VolumeIcon } from './Icons';

interface PreviewMonitorProps {
  resolutionLabel?: string;
  currentTimecode?: string;
  totalTimecode?: string;
}

export function PreviewMonitor({
  resolutionLabel = '1920 × 1080 · 30fps',
  currentTimecode = '00:00:00:00',
  totalTimecode = '00:00:00:00',
}: PreviewMonitorProps) {
  return (
    <section className="panel preview-panel" aria-label="Preview Monitor">
      <div className="panel-header">
        <span className="panel-title">Preview</span>
        <span className="panel-meta">{resolutionLabel}</span>
      </div>

      <div className="preview-stage">
        <div className="preview-frame" id="preview-monitor-frame">
          <div className="preview-empty">
            <span className="empty-heading">No Signal</span>
            <span className="preview-empty-ratio">16 : 9</span>
          </div>
        </div>
      </div>

      <div className="preview-controls">
        <div className="timecode-group" aria-label="Timecode">
          <span className="timecode-current" id="timecode-current">
            {currentTimecode}
          </span>
          <span className="timecode-sep">/</span>
          <span className="timecode-total" id="timecode-total">
            {totalTimecode}
          </span>
        </div>

        <div className="transport-buttons" aria-label="Playback controls">
          <button
            type="button"
            className="icon-button"
            id="btn-transport-start"
            title="Go to start"
            aria-label="Go to start"
          >
            <SkipBackIcon size={14} />
          </button>
          <button
            type="button"
            className="transport-play"
            id="btn-transport-play"
            title="Play / Pause"
            aria-label="Play"
          >
            <PlayIcon size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-transport-end"
            title="Go to end"
            aria-label="Go to end"
          >
            <SkipForwardIcon size={14} />
          </button>
        </div>

        <div className="preview-controls-right">
          <button
            type="button"
            className="icon-button"
            id="btn-preview-mute"
            title="Audio"
            aria-label="Audio"
          >
            <VolumeIcon size={14} />
          </button>
        </div>
      </div>
    </section>
  );
}
