import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useMediaStore } from '../store/mediaStore';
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
  updateClip,
  useTimelineStore,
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

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  paddingTop: '10px',
  paddingBottom: '12px',
  borderBottom: 'var(--border-subtle)',
};

const sectionHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
};

const sectionTitleStyle: CSSProperties = {
  fontSize: 'var(--text-xs)',
  fontWeight: 600,
  letterSpacing: '0.04em',
  color: 'var(--color-text-secondary)',
};

const resetButtonStyle: CSSProperties = {
  height: '20px',
  padding: '0 6px',
  border: 'var(--border-default)',
  borderRadius: 'var(--radius-xs)',
  backgroundColor: 'var(--color-bg)',
  color: 'var(--color-text-secondary)',
  fontSize: '10px',
  fontWeight: 500,
};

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
  width: '62px',
  height: '22px',
  padding: '0 5px',
  border: 'var(--border-default)',
  borderRadius: 'var(--radius-xs)',
  backgroundColor: 'var(--color-bg)',
  color: 'var(--color-text-primary)',
  fontFamily: 'var(--font-mono)',
  fontSize: '11px',
  fontVariantNumeric: 'tabular-nums',
  textAlign: 'right',
};

const unitStyle: CSSProperties = {
  minWidth: '18px',
  fontFamily: 'var(--font-mono)',
  fontSize: '10px',
  color: 'var(--color-text-muted)',
};

const sliderStyle: CSSProperties = {
  width: '100%',
  height: '16px',
  margin: 0,
  accentColor: 'var(--color-text-primary)',
  cursor: 'pointer',
};

const colorInputStyle: CSSProperties = {
  width: '26px',
  height: '20px',
  padding: 0,
  border: 'var(--border-default)',
  borderRadius: 'var(--radius-xs)',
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
  resetTitle = 'デフォルト値に戻す',
  children,
}: {
  title: string;
  onReset?: () => void;
  disabled?: boolean;
  resetTitle?: string;
  children: ReactNode;
}) {
  return (
    <section style={sectionStyle}>
      <div style={sectionHeaderStyle}>
        <span style={sectionTitleStyle}>{title}</span>
        {onReset && (
          <button
            type="button"
            disabled={disabled}
            title={resetTitle}
            onClick={() => {
              commitHistoryBatch();
              onReset();
            }}
            style={{
              ...resetButtonStyle,
              opacity: disabled ? 0.4 : 1,
              cursor: disabled ? 'not-allowed' : 'pointer',
            }}
          >
            リセット
          </button>
        )}
      </div>
      {children}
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
        style={{
          ...sliderStyle,
          opacity: disabled ? 0.4 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      />
    </div>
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
  const textBatchRef = useRef(false);
  const textColorBatchRef = useRef(false);

  const assetByPath = useMemo(() => {
    const map = new Map<string, MediaAsset>();
    for (const asset of assets) {
      map.set(normalizePathKey(asset.path), asset);
    }
    return map;
  }, [assets]);

  // Ensure any open inspector batch commits when selection changes or component unmounts.
  useEffect(() => {
    return () => {
      textBatchRef.current = false;
      textColorBatchRef.current = false;
      commitHistoryBatch();
    };
  }, [selectedClipId]);

  const selection = useMemo(
    () => findSelectedClip(tracks, selectedClipId),
    [tracks, selectedClipId],
  );

  if (!selection) {
    return (
      <aside className="panel panel-right" aria-label="Inspector">
        <div className="panel-header">
          <span className="panel-title">Inspector</span>
        </div>

        <div className="panel-body">
          <div className="inspector-empty">
            <div className="inspector-placeholder-box">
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

  const kindLabel = getClipKindLabel(clip, asset);

  return (
    <aside className="panel panel-right" aria-label="Inspector">
      <div className="panel-header">
        <span className="panel-title">Inspector</span>
        <span className="panel-meta">
          {track.name} · {kindLabel}
        </span>
      </div>

      <div className="panel-body" style={{ gap: '2px' }}>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            paddingBottom: '10px',
            borderBottom: 'var(--border-default)',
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
                value={clip.textContent ?? ''}
                placeholder="テロップを入力"
                onFocus={() => {
                  if (!disabled && !textBatchRef.current) {
                    textBatchRef.current = true;
                    beginHistoryBatch();
                  }
                }}
                onChange={(e) => {
                  updateClip(clip.id, { textContent: e.target.value });
                }}
                onBlur={() => {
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
                  borderRadius: 'var(--radius-xs)',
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
            onReset={() => updateClip(clip.id, { transform: { ...DEFAULT_TRANSFORM } })}
          >
            <SliderNumberField
              id="inspector-transform-x"
              label="位置 X"
              value={transform.x}
              min={-960}
              max={960}
              step={1}
              unit="px"
              disabled={disabled}
              onChange={(x) => patchTransform({ x })}
            />
            <SliderNumberField
              id="inspector-transform-y"
              label="位置 Y"
              value={transform.y}
              min={-540}
              max={540}
              step={1}
              unit="px"
              disabled={disabled}
              onChange={(y) => patchTransform({ y })}
            />
            <SliderNumberField
              id="inspector-transform-scale"
              label="スケール"
              value={scalePct}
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
            <SliderNumberField
              id="inspector-transform-rotation"
              label="回転"
              value={transform.rotation}
              min={-180}
              max={180}
              step={1}
              unit="°"
              disabled={disabled}
              onChange={(rotation) => patchTransform({ rotation })}
            />
            <SliderNumberField
              id="inspector-transform-opacity"
              label="不透明度"
              value={opacityPct}
              min={0}
              max={100}
              step={1}
              unit="%"
              disabled={disabled}
              onChange={(pct) => patchTransform({ opacity: roundTo(pct / 100, 2) })}
            />
          </InspectorSection>
        )}

        {isVisualClip && (
          <InspectorSection
            title="再生速度"
            disabled={disabled}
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
          </InspectorSection>
        )}

        {showAudioSection && (
          <InspectorSection
            title="音声"
            disabled={disabled}
            onReset={() =>
              updateClip(clip.id, {
                volume: DEFAULT_VOLUME,
                pan: DEFAULT_PAN,
                fadeInSec: DEFAULT_FADE_IN_SEC,
                fadeOutSec: DEFAULT_FADE_OUT_SEC,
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
              unit="%"
              extraLabel={formatPanTag(panPct)}
              disabled={disabled}
              onChange={(pct) => updateClip(clip.id, { pan: roundTo(pct / 100, 2) })}
            />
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
        )}

        {clip.kind === 'scene3d' && (
          <div style={{ paddingTop: '12px' }}>
            <p className="empty-hint">
              3Dシーンクリップのプロパティ編集は未対応です
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
