import type { TrackKind } from '../types/project';
import {
  CursorIcon,
  EyeIcon,
  LockIcon,
  MagnetIcon,
  MinusIcon,
  PlusIcon,
  SplitIcon,
} from './Icons';

interface TrackHeaderItem {
  id: string;
  label: string;
  kind: TrackKind;
}

const TRACK_COLOR_MAP: Record<TrackKind, string> = {
  video: 'var(--color-track-video)',
  text: 'var(--color-track-text)',
  audio: 'var(--color-track-audio)',
  bgm: 'var(--color-track-bgm)',
  scene3d: 'var(--color-track-3d)',
};

const DEFAULT_TRACKS: TrackHeaderItem[] = [
  { id: 'v2', label: 'V2', kind: 'video' },
  { id: 'v1', label: 'V1', kind: 'video' },
  { id: 't1', label: 'T1', kind: 'text' },
  { id: 'a1', label: 'A1', kind: 'audio' },
  { id: 'a2', label: 'A2', kind: 'bgm' },
];

const RULER_MARKS = ['00:00', '00:05', '00:10', '00:15', '00:20', '00:25', '00:30'];

export function Timeline() {
  return (
    <section className="timeline" aria-label="Timeline">
      <div className="timeline-toolbar">
        <div className="toolbar-group" aria-label="Timeline tools">
          <button
            type="button"
            className="icon-button"
            id="btn-tool-select"
            aria-pressed="true"
            title="Select"
            aria-label="Select tool"
          >
            <CursorIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            id="btn-tool-split"
            aria-pressed="false"
            title="Split"
            aria-label="Split tool"
          >
            <SplitIcon size={14} />
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <button
            type="button"
            className="icon-button"
            id="btn-tool-snap"
            aria-pressed="true"
            title="Snap"
            aria-label="Toggle snapping"
          >
            <MagnetIcon size={14} />
          </button>
          <span className="toolbar-divider" aria-hidden="true" />
          <span className="toolbar-label">Timeline</span>
        </div>

        <div className="toolbar-group" aria-label="Timeline zoom">
          <button
            type="button"
            className="icon-button"
            id="btn-zoom-out"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <MinusIcon size={13} />
          </button>
          <span className="zoom-readout">100%</span>
          <button
            type="button"
            className="icon-button"
            id="btn-zoom-in"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <PlusIcon size={13} />
          </button>
        </div>
      </div>

      <div className="timeline-body">
        <div className="track-headers" aria-label="Track headers">
          <div className="track-ruler-corner">
            <span>TRACK</span>
          </div>

          {DEFAULT_TRACKS.map((track) => {
            const color = TRACK_COLOR_MAP[track.kind];
            return (
              <div className="track-header-row" key={track.id}>
                <span
                  className="track-color-bar"
                  style={{ backgroundColor: color }}
                  aria-hidden="true"
                />
                <div className="track-header-content">
                  <div className="track-id-group">
                    <span
                      className="track-kind-dot"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                    <span className="track-id">{track.label}</span>
                  </div>
                  <div className="track-actions">
                    <button
                      type="button"
                      className="track-action-button"
                      title={`Toggle ${track.label} visibility`}
                      aria-label={`Toggle ${track.label} visibility`}
                    >
                      <EyeIcon size={12} />
                    </button>
                    <button
                      type="button"
                      className="track-action-button"
                      title={`Lock ${track.label}`}
                      aria-label={`Lock ${track.label}`}
                    >
                      <LockIcon size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="timeline-canvas-pane">
          <div className="timeline-ruler" aria-hidden="true">
            {RULER_MARKS.map((mark) => (
              <span key={mark}>{mark}</span>
            ))}
          </div>

          <div className="timeline-canvas-wrap">
            <canvas
              className="timeline-canvas"
              id="timeline-canvas"
              aria-label="Timeline canvas placeholder"
            />
            <div className="timeline-lane-guides" aria-hidden="true">
              {DEFAULT_TRACKS.map((track) => (
                <div className="timeline-lane-guide" key={track.id} />
              ))}
            </div>
            <div className="timeline-canvas-placeholder-label" aria-hidden="true">
              Timeline Canvas Placeholder
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
