import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { showToast, useMediaStore } from '../store/mediaStore';
import {
  DEFAULT_FADE_IN_SEC,
  DEFAULT_FADE_OUT_SEC,
  DEFAULT_PAN,
  DEFAULT_PLAYBACK_RATE,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TRANSFORM,
  DEFAULT_VOLUME,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  beginHistoryBatch,
  commitHistoryBatch,
  computeSilenceCutPreview,
  cutSilenceIntervals,
  getTimelineState,
  setPlayheadMs,
  updateClip,
  useTimelineStore,
  type SilenceInterval,
} from '../store/timelineStore';
import type { Clip, MediaAsset, TextStyle, Track, Transform } from '../types/project';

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

function isImagePath(filePath?: string): boolean {
  if (!filePath) return false;
  const normalized = normalizePathKey(filePath);
  const dot = normalized.lastIndexOf('.');
  const ext = dot >= 0 ? normalized.slice(dot + 1).toLowerCase() : '';
  return IMAGE_EXTS.has(ext);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function gainToDb(gain: number): number {
  if (!Number.isFinite(gain) || gain <= 0.001) return -60;
  return clamp(roundTo(20 * Math.log10(gain), 1), -60, 12);
}

function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= -60) return 0;
  return clamp(Math.pow(10, db / 20), 0, 4);
}

function formatPanTag(panPct: number): string {
  if (Math.abs(panPct) < 1) return 'C';
  return panPct < 0 ? `L${Math.round(Math.abs(panPct))}` : `R${Math.round(panPct)}`;
}

function formatDurationSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

function findSelectedClip(
  tracks: Track[],
  selectedClipId: string | null,
): { track: Track; clip: Clip } | null {
  if (!selectedClipId) return null;
  for (const track of tracks) {
    const clip = track.clips.find((c) => c.id === selectedClipId);
    if (clip) return { track, clip };
  }
  return null;
}

function ensurePlayheadInsideClip(clipId: string, fallbackClip: Clip): void {
  const { tracks, playheadMs } = getTimelineState();
  const target = findSelectedClip(tracks, clipId)?.clip ?? fallbackClip;
  const clipStart = target.startMs;
  const clipEnd = target.startMs + target.durationMs;
  if (playheadMs < clipStart || playheadMs >= clipEnd) {
    setPlayheadMs(clipStart);
  }
}

function getClipKindLabel(clip: Clip, asset?: MediaAsset): string {
  if (clip.kind === 'video') {
    const isImg = asset ? asset.kind === 'image' : isImagePath(clip.sourcePath);
    return isImg ? 'IMAGE' : 'VIDEO';
  }
  if (clip.kind === 'text') return 'TEXT';
  if (clip.kind === 'bgm') return 'BGM';
  if (clip.kind === 'audio') return 'AUDIO';
  return '3D';
}

type InspectorTab = 'video' | 'audio' | 'speed' | 'effects';

const INSPECTOR_TABS: ReadonlyArray<{ id: InspectorTab; label: string }> = [
  { id: 'video', label: '映像' },
  { id: 'audio', label: '音声' },
  { id: 'speed', label: '速度' },
  { id: 'effects', label: 'エフェクト' },
];

const SPEED_PRESETS = [0.5, 1, 1.5, 2] as const;

const DEFAULT_SILENCE_THRESHOLD_DB = -30;
const DEFAULT_SILENCE_MIN_DURATION_SEC = 0.5;
const DEFAULT_SILENCE_MARGIN_SEC = 0.08;

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width={11}
      height={11}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      style={{
        flexShrink: 0,
        color: 'var(--color-text-secondary)',
        transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: 'transform 120ms ease',
      }}
    >
      <path d="M6 3.5L10.5 8L6 12.5" />
    </svg>
  );
}

function ResetArrowIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.2 6.8A5.2 5.2 0 1 1 4.5 11.4" />
      <path d="M3 3.2V6.8H6.6" />
    </svg>
  );
}

const rowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
};

const rowTopStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
};

const labelStyle: CSSProperties = {
  fontSize: 'var(--text-xs)',
  color: 'var(--color-text-secondary)',
  whiteSpace: 'nowrap',
};

const numericWrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '3px',
  flexShrink: 0,
};

const numberInputStyle: CSSProperties = {
  width: '58px',
  height: '22px',
  padding: '0 5px',
  border: 'var(--border-default)',
  borderRadius: 'var(--radius-sm)',
  backgroundColor: 'var(--color-bg)',
  color: 'var(--color-text-primary)',
  fontFamily: 'var(--font-mono)',
  fontSize: '11px',
  fontVariantNumeric: 'tabular-nums',
  textAlign: 'right',
};

const unitStyle: CSSProperties = {
  minWidth: '16px',
  fontFamily: 'var(--font-mono)',
  fontSize: '10px',
  color: 'var(--color-text-muted)',
};

const colorInputStyle: CSSProperties = {
  width: '26px',
  height: '20px',
  padding: 0,
  border: 'var(--border-default)',
  borderRadius: 'var(--radius-sm)',
  backgroundColor: 'var(--color-bg)',
  cursor: 'pointer',
  flexShrink: 0,
};

const hexTextStyle: CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: '10px',
  color: 'var(--color-text-muted)',
  textTransform: 'uppercase',
};

function InspectorSection({
  title,
  onReset,
  disabled,
  defaultOpen = true,
  resetTitle = 'デフォルト値に戻す',
  children,
}: {
  title: string;
  onReset?: () => void;
  disabled?: boolean;
  defaultOpen?: boolean;
  resetTitle?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="inspector-card">
      <div className={`inspector-card-header${open ? ' is-open' : ''}`}>
        <button
          type="button"
          className="inspector-card-toggle"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <ChevronIcon open={open} />
          <span>{title}</span>
        </button>
        {onReset && (
          <button
            type="button"
            className="inspector-reset-btn"
            disabled={disabled}
            title={resetTitle}
            aria-label={`${title}をリセット`}
            onClick={() => {
              commitHistoryBatch();
              onReset();
            }}
          >
            <ResetArrowIcon size={12} />
          </button>
        )}
      </div>
      {open && <div className="inspector-card-body">{children}</div>}
    </section>
  );
}

function formatSliderValue(value: number, minDecimals = 0): string {
  const normalized = value === 0 ? 0 : value;
  if (!Number.isFinite(normalized)) return '0';
  if (minDecimals <= 0) return String(normalized);
  const text = String(normalized);
  const dot = text.indexOf('.');
  const currentDecimals = dot >= 0 ? text.length - dot - 1 : 0;
  return currentDecimals < minDecimals ? normalized.toFixed(minDecimals) : text;
}

interface SliderNumberFieldProps {
  id: string;
  label: string;
  value: number;
  defaultValue?: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  minDecimals?: number;
  unit?: string;
  extraLabel?: string;
  disabled?: boolean;
  recordHistory?: boolean;
  onChange: (value: number) => void;
}

function SliderNumberField({
  id,
  label,
  value,
  defaultValue,
  min,
  max,
  step,
  decimals = 0,
  minDecimals = 0,
  unit = '',
  extraLabel,
  disabled = false,
  recordHistory = true,
  onChange,
}: SliderNumberFieldProps) {
  const fallback =
    defaultValue !== undefined && Number.isFinite(defaultValue)
      ? clamp(roundTo(defaultValue, decimals), min, max)
      : min;
  const rawSafe = Number.isFinite(value)
    ? clamp(roundTo(value, decimals), min, max)
    : fallback;
  const safeValue = rawSafe === 0 ? 0 : rawSafe;
  const formattedValue = formatSliderValue(safeValue, minDecimals);
  const [draft, setDraft] = useState(() => formattedValue);
  const editingRef = useRef(false);
  const batchingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(formattedValue);
    }
  }, [formattedValue]);

  const startBatch = () => {
    if (!recordHistory || disabled || batchingRef.current) return;
    batchingRef.current = true;
    beginHistoryBatch();
  };

  const endBatch = () => {
    if (!batchingRef.current) return;
    batchingRef.current = false;
    commitHistoryBatch();
  };

  useEffect(() => {
    return () => {
      if (batchingRef.current) {
        batchingRef.current = false;
        commitHistoryBatch();
      }
    };
  }, []);

  const commitDraft = () => {
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed)) {
      const clamped = clamp(roundTo(parsed, decimals), min, max);
      setDraft(formatSliderValue(clamped, minDecimals));
      onChange(clamped === 0 ? 0 : clamped);
    } else {
      setDraft(formattedValue);
    }
  };

  return (
    <div style={rowStyle}>
      <div style={rowTopStyle}>
        <label htmlFor={`${id}-num`} style={labelStyle}>
          {label}
          {extraLabel && (
            <span
              style={{
                marginLeft: '6px',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                color: 'var(--color-text-muted)',
              }}
            >
              {extraLabel}
            </span>
          )}
        </label>
        <div style={numericWrapStyle}>
          <input
            id={`${id}-num`}
            type="number"
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={draft}
            onFocus={() => {
              editingRef.current = true;
              startBatch();
            }}
            onChange={(e) => {
              const raw = e.target.value;
              setDraft(raw);
              const parsed = Number.parseFloat(raw);
              if (Number.isFinite(parsed)) {
                onChange(clamp(roundTo(parsed, decimals), min, max));
              }
            }}
            onBlur={() => {
              editingRef.current = false;
              commitDraft();
              endBatch();
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setDraft(formattedValue);
                e.currentTarget.blur();
              }
            }}
            style={{
              ...numberInputStyle,
              opacity: disabled ? 0.45 : 1,
            }}
          />
          {unit && <span style={unitStyle}>{unit}</span>}
        </div>
      </div>
      <input
        id={`${id}-range`}
        type="range"
        className="noir-slider"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={safeValue}
        onPointerDown={startBatch}
        onPointerUp={endBatch}
        onPointerCancel={endBatch}
        onLostPointerCapture={endBatch}
        onKeyDown={startBatch}
        onKeyUp={endBatch}
        onBlur={endBatch}
        onChange={(e) => {
          const next = clamp(roundTo(Number.parseFloat(e.target.value), decimals), min, max);
          if (Number.isFinite(next)) {
            onChange(next);
          }
        }}
        style={
          {
            '--slider-pct': `${max > min ? clamp(((safeValue - min) / (max - min)) * 100, 0, 100) : 0}%`,
          } as CSSProperties
        }
      />
    </div>
  );
}

interface CompactNumberFieldProps {
  id: string;
  label: string;
  value: number;
  defaultValue?: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  unit?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}

function CompactNumberField({
  id,
  label,
  value,
  defaultValue,
  min,
  max,
  step,
  decimals = 0,
  unit = '',
  disabled = false,
  onChange,
}: CompactNumberFieldProps) {
  const fallback =
    defaultValue !== undefined && Number.isFinite(defaultValue)
      ? clamp(roundTo(defaultValue, decimals), min, max)
      : 0;
  const rawSafe = Number.isFinite(value)
    ? clamp(roundTo(value, decimals), min, max)
    : fallback;
  const safeValue = rawSafe === 0 ? 0 : rawSafe;
  const formattedValue = formatSliderValue(safeValue, 0);
  const [draft, setDraft] = useState(() => formattedValue);
  const editingRef = useRef(false);
  const batchingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(formattedValue);
    }
  }, [formattedValue]);

  const startBatch = () => {
    if (disabled || batchingRef.current) return;
    batchingRef.current = true;
    beginHistoryBatch();
  };

  const endBatch = () => {
    if (!batchingRef.current) return;
    batchingRef.current = false;
    commitHistoryBatch();
  };

  useEffect(() => {
    return () => {
      if (batchingRef.current) {
        batchingRef.current = false;
        commitHistoryBatch();
      }
    };
  }, []);

  const commitDraft = () => {
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed)) {
      const clamped = clamp(roundTo(parsed, decimals), min, max);
      setDraft(formatSliderValue(clamped, 0));
      onChange(clamped === 0 ? 0 : clamped);
    } else {
      setDraft(formattedValue);
    }
  };

  return (
    <label
      htmlFor={`${id}-num`}
      className="inspector-compact-field"
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <span className="inspector-compact-label">{label}</span>
      <input
        id={`${id}-num`}
        type="number"
        className="inspector-compact-input"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={draft}
        onFocus={() => {
          editingRef.current = true;
          startBatch();
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          const parsed = Number.parseFloat(raw);
          if (Number.isFinite(parsed)) {
            onChange(clamp(roundTo(parsed, decimals), min, max));
          }
        }}
        onBlur={() => {
          editingRef.current = false;
          commitDraft();
          endBatch();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') {
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setDraft(formattedValue);
            e.currentTarget.blur();
          }
        }}
      />
      {unit && <span className="inspector-compact-unit">{unit}</span>}
    </label>
  );
}

interface ToggleRowProps {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  color?: string;
  onToggle: (checked: boolean) => void;
  onColorChange?: (color: string) => void;
}

function ToggleRow({
  id,
  label,
  checked,
  disabled = false,
  color,
  onToggle,
  onColorChange,
}: ToggleRowProps) {
  const batchingRef = useRef(false);

  useEffect(() => {
    return () => {
      if (batchingRef.current) {
        batchingRef.current = false;
        commitHistoryBatch();
      }
    };
  }, []);

  return (
    <div style={rowTopStyle}>
      <label
        htmlFor={id}
        style={{
          ...labelStyle,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      >
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => {
            commitHistoryBatch();
            onToggle(e.target.checked);
          }}
          style={{ accentColor: 'var(--color-text-primary)', cursor: disabled ? 'not-allowed' : 'pointer' }}
        />
        <span>{label}</span>
      </label>

      {onColorChange && color !== undefined && (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
          <span style={hexTextStyle}>{color}</span>
          <input
            aria-label={`${label}の色`}
            type="color"
            disabled={disabled || !checked}
            value={color}
            onFocus={() => {
              if (!batchingRef.current) {
                batchingRef.current = true;
                beginHistoryBatch();
              }
            }}
            onChange={(e) => onColorChange(e.target.value)}
            onBlur={() => {
              if (batchingRef.current) {
                batchingRef.current = false;
                commitHistoryBatch();
              }
            }}
            style={{
              ...colorInputStyle,
              opacity: disabled || !checked ? 0.35 : 1,
              cursor: disabled || !checked ? 'not-allowed' : 'pointer',
            }}
          />
        </div>
      )}
    </div>
  );
}

export function Inspector() {
  const { tracks, selectedClipId } = useTimelineStore();
  const { assets } = useMediaStore();
  const [activeTab, setActiveTab] = useState<InspectorTab>('video');
  const textBatchRef = useRef(false);
  const textColorBatchRef = useRef(false);
  const isComposingRef = useRef(false);
  const [silenceThresholdDb, setSilenceThresholdDb] = useState(
    DEFAULT_SILENCE_THRESHOLD_DB,
  );
  const [silenceMinDurationSec, setSilenceMinDurationSec] = useState(
    DEFAULT_SILENCE_MIN_DURATION_SEC,
  );
  const [silenceMarginSec, setSilenceMarginSec] = useState(
    DEFAULT_SILENCE_MARGIN_SEC,
  );
  const [detectedSilences, setDetectedSilences] = useState<SilenceInterval[]>([]);
  const [hasDetectedSilence, setHasDetectedSilence] = useState(false);
  const [detectingSilence, setDetectingSilence] = useState(false);
  const [silenceError, setSilenceError] = useState<string | null>(null);
  const detectReqIdRef = useRef(0);

  const assetByPath = useMemo(() => {
    const map = new Map<string, MediaAsset>();
    for (const asset of assets) {
      map.set(normalizePathKey(asset.path), asset);
    }
    return map;
  }, [assets]);

  const selection = useMemo(
    () => findSelectedClip(tracks, selectedClipId),
    [tracks, selectedClipId],
  );
  const selectedSourcePath = selection?.clip.sourcePath;
  const [draftText, setDraftText] = useState(
    () => selection?.clip.textContent ?? '',
  );

  // Ensure any open inspector batch commits when selection changes or component unmounts.
  useEffect(() => {
    return () => {
      textBatchRef.current = false;
      textColorBatchRef.current = false;
      commitHistoryBatch();
    };
  }, [selectedClipId]);

  // Only re-initialize draftText when the selected clip ID changes so IME composition is never overwritten by store sync.
  useEffect(() => {
    isComposingRef.current = false;
    setDraftText(selection?.clip.textContent ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClipId]);

  // Clear previous silence detection results whenever selected clip or source changes.
  useEffect(() => {
    detectReqIdRef.current += 1;
    setDetectingSilence(false);
    setDetectedSilences([]);
    setHasDetectedSilence(false);
    setSilenceError(null);
  }, [selectedClipId, selectedSourcePath]);

  const silencePreview = useMemo(() => {
    if (!selection || !hasDetectedSilence || detectedSilences.length === 0) {
      return { ranges: [], count: 0, totalCutMs: 0 };
    }
    return computeSilenceCutPreview(
      selection.clip,
      detectedSilences,
      silenceMarginSec,
    );
  }, [selection, hasDetectedSilence, detectedSilences, silenceMarginSec]);

  useEffect(() => {
    if (!selection) return;
    const { clip } = selection;
    if (clip.kind === 'audio' || clip.kind === 'bgm') {
      setActiveTab('audio');
    } else {
      setActiveTab('video');
    }
    // Only reset default tab when the selected clip ID changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClipId]);

  const renderTabs = (disabledAll: boolean) => (
    <div className="inspector-tabs" role="tablist" aria-label="インスペクタカテゴリ">
      {INSPECTOR_TABS.map((tab) => {
        const selected = !disabledAll && activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-inspector-${tab.id}`}
            className="inspector-tab"
            aria-selected={selected}
            disabled={disabledAll}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );

  if (!selection) {
    return (
      <aside className="panel panel-right" aria-label="Inspector">
        <div className="panel-header">
          <span className="panel-title">Inspector</span>
        </div>

        {renderTabs(true)}

        <div className="panel-body">
          <div className="inspector-empty">
            <div className="inspector-placeholder-box" style={{ borderRadius: 'var(--radius-md)' }}>
              <p className="empty-heading">No selection</p>
              <p className="empty-hint">
                クリップを選択するとプロパティを表示
              </p>
            </div>
          </div>
        </div>
      </aside>
    );
  }

  const { track, clip } = selection;
  const disabled = track.locked;
  const asset = clip.sourcePath
    ? assetByPath.get(normalizePathKey(clip.sourcePath))
    : undefined;
  const isVisualClip = clip.kind === 'video';
  const isImageClip =
    isVisualClip && (asset ? asset.kind === 'image' : isImagePath(clip.sourcePath));
  const isVideoWithMedia = isVisualClip && !isImageClip;
  const isAudioClip = clip.kind === 'audio' || clip.kind === 'bgm';
  const showAudioSection =
    isAudioClip || (isVideoWithMedia && (asset ? asset.hasAudio : true));
  const isTextClip = clip.kind === 'text';
  const showTransformSection = isVisualClip || isTextClip;

  const transform: Transform = {
    ...DEFAULT_TRANSFORM,
    ...(clip.transform ?? {}),
  };
  const textStyle: TextStyle = {
    ...DEFAULT_TEXT_STYLE,
    ...(clip.textStyle ?? {}),
  };

  const scalePct = roundTo(transform.scaleX * 100, 0);
  const opacityPct = roundTo(transform.opacity * 100, 0);
  const safePlaybackRate =
    typeof clip.playbackRate === 'number' &&
    Number.isFinite(clip.playbackRate) &&
    clip.playbackRate > 0
      ? clip.playbackRate
      : DEFAULT_PLAYBACK_RATE;
  const playbackRate = clamp(
    safePlaybackRate,
    MIN_PLAYBACK_RATE,
    MAX_PLAYBACK_RATE,
  );
  const safeVolume =
    typeof clip.volume === 'number' &&
    Number.isFinite(clip.volume) &&
    clip.volume >= 0
      ? clip.volume
      : DEFAULT_VOLUME;
  const volumeDb = gainToDb(safeVolume);
  const safePan =
    typeof clip.pan === 'number' && Number.isFinite(clip.pan)
      ? clip.pan
      : DEFAULT_PAN;
  const panPct = clamp(roundTo(safePan * 100, 0), -100, 100);
  const maxFadeSec = Math.max(0, roundTo(clip.durationMs / 1000, 1));
  const safeFadeInSec =
    typeof clip.fadeInSec === 'number' &&
    Number.isFinite(clip.fadeInSec) &&
    clip.fadeInSec >= 0
      ? clip.fadeInSec
      : DEFAULT_FADE_IN_SEC;
  const safeFadeOutSec =
    typeof clip.fadeOutSec === 'number' &&
    Number.isFinite(clip.fadeOutSec) &&
    clip.fadeOutSec >= 0
      ? clip.fadeOutSec
      : DEFAULT_FADE_OUT_SEC;
  const fadeInSec = clamp(safeFadeInSec, 0, maxFadeSec);
  const fadeOutSec = clamp(safeFadeOutSec, 0, maxFadeSec);

  const patchTransform = (patch: Partial<Transform>) => {
    updateClip(clip.id, {
      transform: { ...transform, ...patch },
    });
  };

  const patchTextStyle = (patch: Partial<TextStyle>) => {
    updateClip(clip.id, {
      textStyle: { ...textStyle, ...patch },
    });
  };

  const handleDetectSilence = async () => {
    if (disabled || !clip.sourcePath || detectingSilence) return;
    const reqId = ++detectReqIdRef.current;
    setDetectingSilence(true);
    setSilenceError(null);
    setHasDetectedSilence(false);
    setDetectedSilences([]);

    try {
      const result = await invoke<SilenceInterval[]>('detect_silence', {
        path: clip.sourcePath,
        thresholdDb: silenceThresholdDb,
        minDurationSec: silenceMinDurationSec,
      });
      if (detectReqIdRef.current !== reqId) return;
      setDetectedSilences(Array.isArray(result) ? result : []);
      setHasDetectedSilence(true);
    } catch (err) {
      if (detectReqIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : String(err);
      setSilenceError(msg);
    } finally {
      if (detectReqIdRef.current === reqId) {
        setDetectingSilence(false);
      }
    }
  };

  const handleCutSilence = () => {
    if (disabled || !hasDetectedSilence || silencePreview.count === 0) return;
    const result = cutSilenceIntervals(
      clip.id,
      detectedSilences,
      silenceMarginSec,
    );
    if (!result) return;
    detectReqIdRef.current += 1;
    setDetectedSilences([]);
    setHasDetectedSilence(false);
    setSilenceError(null);
    showToast(
      `無音 ${result.cutCount} 件をカットしました（-${(result.removedMs / 1000).toFixed(2)}秒）`,
      'info',
    );
  };

  const kindLabel = getClipKindLabel(clip, asset);

  return (
    <aside className="panel panel-right" aria-label="Inspector">
      <div className="panel-header">
        <span className="panel-title">Inspector</span>
        <span className="panel-meta">
          {track.name} · {kindLabel}
        </span>
      </div>

      {renderTabs(false)}

      <div className="panel-body" style={{ gap: '8px' }}>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
            paddingBottom: '8px',
            borderBottom: 'var(--border-subtle)',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '6px',
            }}
          >
            <span
              style={{
                fontSize: 'var(--text-sm)',
                fontWeight: 600,
                color: 'var(--color-text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={clip.name}
            >
              {clip.name}
            </span>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                color: 'var(--color-text-muted)',
                fontVariantNumeric: 'tabular-nums',
                flexShrink: 0,
              }}
            >
              {formatDurationSec(clip.durationMs)}
            </span>
          </div>
          {disabled && (
            <span
              style={{
                fontSize: '10px',
                color: 'var(--color-text-muted)',
              }}
            >
              トラックがロックされているため編集できません
            </span>
          )}
        </div>

        {activeTab === 'video' && (
          <>
            {isTextClip && (
              <InspectorSection
                title="テキスト"
                disabled={disabled}
                resetTitle="スタイルをリセット"
                onReset={() => updateClip(clip.id, { textStyle: { ...DEFAULT_TEXT_STYLE } })}
              >
                <div style={rowStyle}>
                  <label htmlFor="inspector-text-content" style={labelStyle}>
                    本文
                  </label>
                  <textarea
                    id="inspector-text-content"
                    rows={3}
                    disabled={disabled}
                    value={draftText}
                    placeholder="テロップを入力"
                    onFocus={() => {
                      if (!disabled) {
                        ensurePlayheadInsideClip(clip.id, clip);
                        if (!textBatchRef.current) {
                          textBatchRef.current = true;
                          beginHistoryBatch();
                        }
                      }
                    }}
                    onCompositionStart={() => {
                      isComposingRef.current = true;
                    }}
                    onChange={(e) => {
                      const nextText = e.target.value;
                      setDraftText(nextText);
                      if (!isComposingRef.current) {
                        if (!disabled) {
                          ensurePlayheadInsideClip(clip.id, clip);
                        }
                        updateClip(clip.id, { textContent: nextText });
                      }
                    }}
                    onCompositionEnd={(e) => {
                      isComposingRef.current = false;
                      const nextText = e.currentTarget.value;
                      setDraftText(nextText);
                      if (!disabled) {
                        ensurePlayheadInsideClip(clip.id, clip);
                      }
                      updateClip(clip.id, { textContent: nextText });
                    }}
                    onBlur={() => {
                      isComposingRef.current = false;
                      if (textBatchRef.current) {
                        textBatchRef.current = false;
                        commitHistoryBatch();
                      }
                    }}
                    style={{
                      width: '100%',
                      minHeight: '58px',
                      padding: '6px 8px',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--color-bg)',
                      color: 'var(--color-text-primary)',
                      fontFamily: 'var(--font-sans)',
                      fontSize: 'var(--text-sm)',
                      lineHeight: 1.4,
                      resize: 'vertical',
                      opacity: disabled ? 0.45 : 1,
                    }}
                  />
                </div>

                <SliderNumberField
                  id="inspector-text-size"
                  label="フォントサイズ"
                  value={textStyle.fontSize}
                  min={16}
                  max={160}
                  step={1}
                  unit="px"
                  disabled={disabled}
                  onChange={(fontSize) => patchTextStyle({ fontSize })}
                />

                <div style={rowTopStyle}>
                  <label htmlFor="inspector-text-color" style={labelStyle}>
                    文字色
                  </label>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={hexTextStyle}>{textStyle.color}</span>
                    <input
                      id="inspector-text-color"
                      type="color"
                      disabled={disabled}
                      value={textStyle.color}
                      onFocus={() => {
                        if (!textColorBatchRef.current) {
                          textColorBatchRef.current = true;
                          beginHistoryBatch();
                        }
                      }}
                      onChange={(e) => patchTextStyle({ color: e.target.value })}
                      onBlur={() => {
                        if (textColorBatchRef.current) {
                          textColorBatchRef.current = false;
                          commitHistoryBatch();
                        }
                      }}
                      style={{
                        ...colorInputStyle,
                        opacity: disabled ? 0.35 : 1,
                        cursor: disabled ? 'not-allowed' : 'pointer',
                      }}
                    />
                  </div>
                </div>

                <ToggleRow
                  id="inspector-text-outline"
                  label="縁取り"
                  checked={textStyle.outlineEnabled}
                  disabled={disabled}
                  color={textStyle.outlineColor}
                  onToggle={(outlineEnabled) => patchTextStyle({ outlineEnabled })}
                  onColorChange={(outlineColor) => patchTextStyle({ outlineColor })}
                />

                {textStyle.outlineEnabled && (
                  <SliderNumberField
                    id="inspector-text-outline-width"
                    label="縁取りの太さ"
                    value={textStyle.outlineWidth}
                    min={1}
                    max={12}
                    step={0.5}
                    decimals={1}
                    unit="px"
                    disabled={disabled}
                    onChange={(outlineWidth) => patchTextStyle({ outlineWidth })}
                  />
                )}

                <ToggleRow
                  id="inspector-text-shadow"
                  label="影"
                  checked={textStyle.shadowEnabled}
                  disabled={disabled}
                  onToggle={(shadowEnabled) => patchTextStyle({ shadowEnabled })}
                />

                <ToggleRow
                  id="inspector-text-bg"
                  label="背景（座布団）"
                  checked={textStyle.backgroundEnabled}
                  disabled={disabled}
                  color={textStyle.backgroundColor}
                  onToggle={(backgroundEnabled) => patchTextStyle({ backgroundEnabled })}
                  onColorChange={(backgroundColor) => patchTextStyle({ backgroundColor })}
                />
              </InspectorSection>
            )}

            {showTransformSection && (
              <InspectorSection
                title="変形"
                disabled={disabled}
                resetTitle="変形をリセット"
                onReset={() => updateClip(clip.id, { transform: { ...DEFAULT_TRANSFORM } })}
              >
                <div style={rowStyle}>
                  <span style={labelStyle}>位置</span>
                  <div className="inspector-grid-2">
                    <CompactNumberField
                      id="inspector-transform-x"
                      label="X"
                      value={transform.x}
                      defaultValue={DEFAULT_TRANSFORM.x}
                      min={-960}
                      max={960}
                      step={1}
                      unit="px"
                      disabled={disabled}
                      onChange={(x) => patchTransform({ x })}
                    />
                    <CompactNumberField
                      id="inspector-transform-y"
                      label="Y"
                      value={transform.y}
                      defaultValue={DEFAULT_TRANSFORM.y}
                      min={-540}
                      max={540}
                      step={1}
                      unit="px"
                      disabled={disabled}
                      onChange={(y) => patchTransform({ y })}
                    />
                  </div>
                </div>

                <div style={rowStyle}>
                  <span style={labelStyle}>スケール / 回転</span>
                  <div className="inspector-grid-2">
                    <CompactNumberField
                      id="inspector-transform-scale"
                      label="拡大"
                      value={scalePct}
                      defaultValue={100}
                      min={10}
                      max={300}
                      step={1}
                      unit="%"
                      disabled={disabled}
                      onChange={(pct) => {
                        const s = roundTo(pct / 100, 3);
                        patchTransform({ scaleX: s, scaleY: s });
                      }}
                    />
                    <CompactNumberField
                      id="inspector-transform-rotation"
                      label="角度"
                      value={transform.rotation}
                      defaultValue={DEFAULT_TRANSFORM.rotation}
                      min={-180}
                      max={180}
                      step={1}
                      unit="°"
                      disabled={disabled}
                      onChange={(rotation) => patchTransform({ rotation })}
                    />
                  </div>
                </div>

                <SliderNumberField
                  id="inspector-transform-opacity"
                  label="不透明度"
                  value={opacityPct}
                  defaultValue={100}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  disabled={disabled}
                  onChange={(pct) => patchTransform({ opacity: roundTo(pct / 100, 2) })}
                />
              </InspectorSection>
            )}

            {clip.kind === 'scene3d' && (
              <InspectorSection title="3Dシーン">
                <p className="empty-hint">
                  3Dシーンクリップのプロパティ編集は未対応です
                </p>
              </InspectorSection>
            )}

            {isAudioClip && (
              <div className="inspector-placeholder-box" style={{ borderRadius: 'var(--radius-md)' }}>
                <p className="empty-hint">
                  音声クリップには映像プロパティがありません。「音声」タブで調整できます。
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'audio' && (
          <>
            {showAudioSection ? (
              <>
                <InspectorSection
                  title="音量・パン"
                  disabled={disabled}
                  resetTitle="音量とパンをリセット"
                  onReset={() =>
                    updateClip(clip.id, {
                      volume: DEFAULT_VOLUME,
                      pan: DEFAULT_PAN,
                    })
                  }
                >
                  <SliderNumberField
                    id="inspector-audio-volume"
                    label="音量"
                    value={volumeDb}
                    defaultValue={0}
                    min={-60}
                    max={12}
                    step={0.5}
                    decimals={1}
                    unit="dB"
                    extraLabel={volumeDb <= -60 ? '(-∞)' : undefined}
                    disabled={disabled}
                    onChange={(db) => updateClip(clip.id, { volume: dbToGain(db) })}
                  />
                  <SliderNumberField
                    id="inspector-audio-pan"
                    label="パン"
                    value={panPct}
                    defaultValue={0}
                    min={-100}
                    max={100}
                    step={1}
                    extraLabel={formatPanTag(panPct)}
                    disabled={disabled}
                    onChange={(pct) => updateClip(clip.id, { pan: roundTo(pct / 100, 2) })}
                  />
                </InspectorSection>

                <InspectorSection
                  title="フェード"
                  disabled={disabled}
                  resetTitle="フェードをリセット"
                  onReset={() =>
                    updateClip(clip.id, {
                      fadeInSec: DEFAULT_FADE_IN_SEC,
                      fadeOutSec: DEFAULT_FADE_OUT_SEC,
                    })
                  }
                >
                  <SliderNumberField
                    id="inspector-audio-fade-in"
                    label="フェードイン"
                    value={fadeInSec}
                    defaultValue={DEFAULT_FADE_IN_SEC}
                    min={0}
                    max={maxFadeSec}
                    step={0.1}
                    decimals={1}
                    unit="秒"
                    disabled={disabled || maxFadeSec <= 0}
                    onChange={(sec) => updateClip(clip.id, { fadeInSec: sec })}
                  />
                  <SliderNumberField
                    id="inspector-audio-fade-out"
                    label="フェードアウト"
                    value={fadeOutSec}
                    defaultValue={DEFAULT_FADE_OUT_SEC}
                    min={0}
                    max={maxFadeSec}
                    step={0.1}
                    decimals={1}
                    unit="秒"
                    disabled={disabled || maxFadeSec <= 0}
                    onChange={(sec) => updateClip(clip.id, { fadeOutSec: sec })}
                  />
                </InspectorSection>

                <InspectorSection
                  title="無音カット"
                  disabled={disabled}
                  resetTitle="無音検出の設定をリセット"
                  onReset={() => {
                    detectReqIdRef.current += 1;
                    setDetectingSilence(false);
                    setSilenceThresholdDb(DEFAULT_SILENCE_THRESHOLD_DB);
                    setSilenceMinDurationSec(DEFAULT_SILENCE_MIN_DURATION_SEC);
                    setSilenceMarginSec(DEFAULT_SILENCE_MARGIN_SEC);
                    setDetectedSilences([]);
                    setHasDetectedSilence(false);
                    setSilenceError(null);
                  }}
                >
                  <SliderNumberField
                    id="inspector-silence-threshold"
                    label="しきい値"
                    value={silenceThresholdDb}
                    defaultValue={DEFAULT_SILENCE_THRESHOLD_DB}
                    min={-50}
                    max={-10}
                    step={1}
                    decimals={0}
                    unit="dB"
                    disabled={disabled || detectingSilence}
                    recordHistory={false}
                    onChange={(db) => {
                      setSilenceThresholdDb(db);
                      if (hasDetectedSilence || silenceError) {
                        setDetectedSilences([]);
                        setHasDetectedSilence(false);
                        setSilenceError(null);
                      }
                    }}
                  />
                  <SliderNumberField
                    id="inspector-silence-min-duration"
                    label="最小無音時間"
                    value={silenceMinDurationSec}
                    defaultValue={DEFAULT_SILENCE_MIN_DURATION_SEC}
                    min={0.2}
                    max={2.0}
                    step={0.1}
                    decimals={1}
                    minDecimals={1}
                    unit="秒"
                    disabled={disabled || detectingSilence}
                    recordHistory={false}
                    onChange={(sec) => {
                      setSilenceMinDurationSec(sec);
                      if (hasDetectedSilence || silenceError) {
                        setDetectedSilences([]);
                        setHasDetectedSilence(false);
                        setSilenceError(null);
                      }
                    }}
                  />
                  <SliderNumberField
                    id="inspector-silence-margin"
                    label="前後の余白マージン"
                    value={silenceMarginSec}
                    defaultValue={DEFAULT_SILENCE_MARGIN_SEC}
                    min={0}
                    max={0.3}
                    step={0.01}
                    decimals={2}
                    minDecimals={2}
                    unit="秒"
                    disabled={disabled || detectingSilence}
                    recordHistory={false}
                    onChange={(sec) => setSilenceMarginSec(sec)}
                  />

                  <button
                    type="button"
                    disabled={disabled || !clip.sourcePath || detectingSilence}
                    onClick={() => {
                      void handleDetectSilence();
                    }}
                    style={{
                      width: '100%',
                      height: '28px',
                      border: 'var(--border-default)',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: 'var(--color-surface-active)',
                      color: 'var(--color-text-primary)',
                      fontSize: 'var(--text-xs)',
                      fontWeight: 600,
                      cursor:
                        disabled || !clip.sourcePath || detectingSilence
                          ? 'not-allowed'
                          : 'pointer',
                      opacity:
                        disabled || !clip.sourcePath || detectingSilence
                          ? 0.45
                          : 1,
                    }}
                  >
                    {detectingSilence ? '検出中…' : '無音を検出'}
                  </button>

                  {silenceError && (
                    <div
                      role="alert"
                      style={{
                        padding: '6px 8px',
                        border: 'var(--border-default)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--color-bg)',
                        color: 'var(--color-text-secondary)',
                        fontSize: '10px',
                        lineHeight: 1.45,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {silenceError}
                    </div>
                  )}

                  {hasDetectedSilence && !silenceError && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        padding: '8px',
                        border: 'var(--border-default)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--color-bg)',
                      }}
                    >
                      {silencePreview.count > 0 ? (
                        <>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '6px',
                              fontFamily: 'var(--font-mono)',
                              fontSize: '11px',
                              fontVariantNumeric: 'tabular-nums',
                              color: 'var(--color-text-primary)',
                            }}
                          >
                            <span>検出: {silencePreview.count} 件</span>
                            <span style={{ color: 'var(--color-text-secondary)' }}>
                              短縮: -{(silencePreview.totalCutMs / 1000).toFixed(2)} 秒
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={disabled || detectingSilence}
                            onClick={handleCutSilence}
                            style={{
                              width: '100%',
                              height: '28px',
                              border: 'none',
                              borderRadius: 'var(--radius-sm)',
                              backgroundColor: 'var(--color-action-bg)',
                              color: 'var(--color-action-fg)',
                              fontSize: 'var(--text-xs)',
                              fontWeight: 600,
                              cursor:
                                disabled || detectingSilence
                                  ? 'not-allowed'
                                  : 'pointer',
                              opacity: disabled || detectingSilence ? 0.45 : 1,
                            }}
                          >
                            一括カット（詰める）
                          </button>
                        </>
                      ) : (
                        <span
                          style={{
                            fontSize: '11px',
                            color: 'var(--color-text-secondary)',
                            lineHeight: 1.4,
                          }}
                        >
                          {detectedSilences.length > 0
                            ? 'カット対象の無音区間はありません（余白マージン適用後）'
                            : '無音区間は見つかりませんでした'}
                        </span>
                      )}
                    </div>
                  )}
                </InspectorSection>
              </>
            ) : (
              <div className="inspector-placeholder-box" style={{ borderRadius: 'var(--radius-md)' }}>
                <p className="empty-hint">
                  このクリップには音声プロパティがありません。
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'speed' && (
          <>
            {isVisualClip ? (
              <InspectorSection
                title="再生速度"
                disabled={disabled}
                resetTitle="速度を 1.0x にリセット"
                onReset={() =>
                  updateClip(clip.id, { playbackRate: DEFAULT_PLAYBACK_RATE })
                }
              >
                <SliderNumberField
                  id="inspector-speed"
                  label="速度"
                  value={playbackRate}
                  defaultValue={DEFAULT_PLAYBACK_RATE}
                  min={MIN_PLAYBACK_RATE}
                  max={MAX_PLAYBACK_RATE}
                  step={0.05}
                  decimals={2}
                  minDecimals={1}
                  unit="x"
                  disabled={disabled}
                  onChange={(rate) => updateClip(clip.id, { playbackRate: rate })}
                />
                <div className="inspector-preset-row" role="group" aria-label="速度プリセット">
                  {SPEED_PRESETS.map((preset) => {
                    const isActive = Math.abs(playbackRate - preset) < 0.01;
                    return (
                      <button
                        key={preset}
                        type="button"
                        className={`inspector-preset-btn${isActive ? ' is-active' : ''}`}
                        disabled={disabled}
                        onClick={() => {
                          commitHistoryBatch();
                          updateClip(clip.id, { playbackRate: preset });
                        }}
                      >
                        {preset.toFixed(1)}x
                      </button>
                    );
                  })}
                </div>
              </InspectorSection>
            ) : (
              <div className="inspector-placeholder-box" style={{ borderRadius: 'var(--radius-md)' }}>
                <p className="empty-hint">
                  このクリップの速度調整は現在未対応です。
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'effects' && (
          <InspectorSection title="エフェクト・カラー調整">
            <p className="empty-hint">
              フィルター・色補正・エフェクトは今後のアップデートで追加予定です。
            </p>
          </InspectorSection>
        )}
      </div>
    </aside>
  );
}
