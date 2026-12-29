import type { ReactNode } from 'react';
import { CursorIcon, MagnetIcon, SplitIcon } from './Icons';

export type RadialToolActionId =
  | 'select'
  | 'split'
  | 'duplicate'
  | 'ripple-delete'
  | 'snap'
  | 'undo';

export interface RadialToolItem {
  id: RadialToolActionId;
  label: string;
  disabled: boolean;
  disabledReason?: string;
  badge?: string;
  isCurrent?: boolean;
  icon: ReactNode;
}

export interface RadialToolMenuProps {
  centerX: number;
  centerY: number;
  activeId: RadialToolActionId | null;
  items: ReadonlyArray<RadialToolItem>;
}

export const RADIAL_MENU_SIZE = 320;
export const RADIAL_OUTER_RADIUS = 136;
export const RADIAL_INNER_RADIUS = 62;
export const RADIAL_HUB_RADIUS = 56;
export const RADIAL_DEADZONE_RADIUS = 56;
export const RADIAL_VIEWPORT_MARGIN = 12;

const RADIAL_CENTER = RADIAL_MENU_SIZE / 2;
const SLOT_COUNT = 6;
const SLOT_SWEEP_DEG = 360 / SLOT_COUNT;
// Slot 0 (Select) is centered at top (-90°), so it starts at -120°.
const FIRST_SLOT_START_DEG = -90 - SLOT_SWEEP_DEG / 2;
const SLOT_CONTENT_RADIUS = (RADIAL_INNER_RADIUS + RADIAL_OUTER_RADIUS) / 2;

export const RADIAL_SLOT_ORDER: ReadonlyArray<RadialToolActionId> = [
  'select',
  'split',
  'duplicate',
  'ripple-delete',
  'snap',
  'undo',
];

function DuplicateWheelIcon({ size = 18 }: { size?: number }) {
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
      <rect x="5.5" y="5.5" width="8" height="8" />
      <path d="M10.5 5.5V2.5H2.5V10.5H5.5" />
    </svg>
  );
}

function RippleDeleteWheelIcon({ size = 18 }: { size?: number }) {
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
      <path d="M3 3V13" />
      <path d="M13 8H6" />
      <path d="M8.5 5L5.5 8L8.5 11" />
      <path d="M11 3.5L13.5 6" />
      <path d="M13.5 3.5L11 6" />
    </svg>
  );
}

function UndoWheelIcon({ size = 18 }: { size?: number }) {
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
      <path d="M5.5 4L2.5 7L5.5 10" />
      <path d="M3 7H10C11.9 7 13.5 8.6 13.5 10.5C13.5 12 12.6 13 11 13" />
    </svg>
  );
}

export function getRadialToolIcon(
  id: RadialToolActionId,
  size = 18,
): ReactNode {
  switch (id) {
    case 'select':
      return <CursorIcon size={size} />;
    case 'split':
      return <SplitIcon size={size} />;
    case 'duplicate':
      return <DuplicateWheelIcon size={size} />;
    case 'ripple-delete':
      return <RippleDeleteWheelIcon size={size} />;
    case 'snap':
      return <MagnetIcon size={size} />;
    case 'undo':
      return <UndoWheelIcon size={size} />;
  }
}

export function clampRadialCenter(
  rawX: number,
  rawY: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  const half = RADIAL_MENU_SIZE / 2;
  const minX = Math.min(viewportWidth / 2, half + RADIAL_VIEWPORT_MARGIN);
  const maxX = Math.max(
    viewportWidth / 2,
    viewportWidth - half - RADIAL_VIEWPORT_MARGIN,
  );
  const minY = Math.min(viewportHeight / 2, half + RADIAL_VIEWPORT_MARGIN);
  const maxY = Math.max(
    viewportHeight / 2,
    viewportHeight - half - RADIAL_VIEWPORT_MARGIN,
  );

  return {
    x: Math.max(minX, Math.min(rawX, maxX)),
    y: Math.max(minY, Math.min(rawY, maxY)),
  };
}

export function getRadialActiveSlot(
  pointerX: number,
  pointerY: number,
  centerX: number,
  centerY: number,
): RadialToolActionId | null {
  const dx = pointerX - centerX;
  const dy = pointerY - centerY;
  if (Math.hypot(dx, dy) < RADIAL_DEADZONE_RADIUS) {
    return null;
  }

  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const normalized = (((deg - FIRST_SLOT_START_DEG) % 360) + 360) % 360;
  const index = Math.floor(normalized / SLOT_SWEEP_DEG);
  return RADIAL_SLOT_ORDER[index] ?? null;
}

function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function buildWedgePath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number,
): string {
  const outerStart = polarToCartesian(cx, cy, outerRadius, startDeg);
  const outerEnd = polarToCartesian(cx, cy, outerRadius, endDeg);
  const innerEnd = polarToCartesian(cx, cy, innerRadius, endDeg);
  const innerStart = polarToCartesian(cx, cy, innerRadius, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

export function RadialToolMenu({
  centerX,
  centerY,
  activeId,
  items,
}: RadialToolMenuProps) {
  const activeIndex =
    activeId === null ? -1 : items.findIndex((item) => item.id === activeId);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : null;
  const activeMidDeg =
    activeIndex >= 0
      ? FIRST_SLOT_START_DEG + (activeIndex + 0.5) * SLOT_SWEEP_DEG
      : null;

  // Paint inactive wedges first and the active wedge last so its 1.5px white
  // border sits cleanly on top of neighboring #2A2A2A dividers.
  const orderedEntries = items.map((item, index) => ({ item, index }));
  if (activeIndex >= 0) {
    const [activeEntry] = orderedEntries.splice(activeIndex, 1);
    orderedEntries.push(activeEntry);
  }

  return (
    <div
      id="radial-tool-menu"
      role="menu"
      aria-label="ラジアルツールメニュー"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2000,
        backgroundColor: 'rgba(0, 0, 0, 0.4)',
        userSelect: 'none',
        cursor: 'default',
      }}
    >
      <div
        style={{
          position: 'fixed',
          left: `${centerX - RADIAL_CENTER}px`,
          top: `${centerY - RADIAL_CENTER}px`,
          width: `${RADIAL_MENU_SIZE}px`,
          height: `${RADIAL_MENU_SIZE}px`,
          pointerEvents: 'none',
        }}
      >
        <svg
          width={RADIAL_MENU_SIZE}
          height={RADIAL_MENU_SIZE}
          viewBox={`0 0 ${RADIAL_MENU_SIZE} ${RADIAL_MENU_SIZE}`}
          aria-hidden="true"
          style={{ display: 'block', overflow: 'visible' }}
        >
          {/* Outer subtle frame ring */}
          <circle
            cx={RADIAL_CENTER}
            cy={RADIAL_CENTER}
            r={RADIAL_OUTER_RADIUS + 4}
            fill="none"
            stroke="#2A2A2A"
            strokeWidth={1}
          />

          {/* 6-way flat monochrome segmented ring */}
          {orderedEntries.map(({ item, index }) => {
            const startDeg = FIRST_SLOT_START_DEG + index * SLOT_SWEEP_DEG;
            const endDeg = startDeg + SLOT_SWEEP_DEG;
            const isActive = item.id === activeId;
            const path = buildWedgePath(
              RADIAL_CENTER,
              RADIAL_CENTER,
              RADIAL_INNER_RADIUS,
              RADIAL_OUTER_RADIUS,
              startDeg,
              endDeg,
            );

            return (
              <path
                key={item.id}
                d={path}
                fill={isActive ? '#262626' : '#121212'}
                stroke={isActive ? '#F5F5F5' : '#2A2A2A'}
                strokeWidth={isActive ? 1.5 : 1}
                strokeLinejoin="miter"
              />
            );
          })}

          {/* Central hub circle */}
          <circle
            cx={RADIAL_CENTER}
            cy={RADIAL_CENTER}
            r={RADIAL_HUB_RADIUS}
            fill="#121212"
            stroke={activeItem && !activeItem.disabled ? '#F5F5F5' : '#2A2A2A'}
            strokeWidth={1}
          />

          {/* Directional indicator tick on hub perimeter */}
          {activeMidDeg !== null && activeItem && !activeItem.disabled && (() => {
            const p1 = polarToCartesian(
              RADIAL_CENTER,
              RADIAL_CENTER,
              RADIAL_HUB_RADIUS + 1,
              activeMidDeg,
            );
            const p2 = polarToCartesian(
              RADIAL_CENTER,
              RADIAL_CENTER,
              RADIAL_INNER_RADIUS - 1,
              activeMidDeg,
            );
            return (
              <line
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke="#F5F5F5"
                strokeWidth={1.5}
              />
            );
          })()}
        </svg>

        {/* Slot icons & labels positioned at each wedge centroid */}
        {items.map((item, index) => {
          const midDeg =
            FIRST_SLOT_START_DEG + (index + 0.5) * SLOT_SWEEP_DEG;
          const pos = polarToCartesian(
            RADIAL_CENTER,
            RADIAL_CENTER,
            SLOT_CONTENT_RADIUS,
            midDeg,
          );
          const isActive = item.id === activeId;
          const fgColor = item.disabled
            ? '#5C5C5C'
            : isActive
              ? '#F5F5F5'
              : '#BDBDBD';

          return (
            <div
              key={item.id}
              role="menuitem"
              aria-disabled={item.disabled || undefined}
              data-active={isActive ? 'true' : 'false'}
              style={{
                position: 'absolute',
                left: `${pos.x}px`,
                top: `${pos.y}px`,
                transform: 'translate(-50%, -50%)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '3px',
                color: fgColor,
                textAlign: 'center',
                width: '72px',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {item.icon}
                {item.isCurrent && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      top: '-2px',
                      right: '-6px',
                      width: '4px',
                      height: '4px',
                      borderRadius: '50%',
                      backgroundColor: '#F5F5F5',
                    }}
                  />
                )}
              </div>
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: isActive ? 600 : 500,
                  letterSpacing: '0.02em',
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                }}
              >
                {item.label}
              </span>
              {item.badge && (
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '8px',
                    letterSpacing: '0.06em',
                    color: isActive ? '#E5E5E5' : '#8A8A8A',
                    lineHeight: 1,
                  }}
                >
                  {item.badge}
                </span>
              )}
            </div>
          );
        })}

        {/* Central hub content */}
        <div
          style={{
            position: 'absolute',
            left: `${RADIAL_CENTER}px`,
            top: `${RADIAL_CENTER}px`,
            width: `${RADIAL_HUB_RADIUS * 2 - 12}px`,
            height: `${RADIAL_HUB_RADIUS * 2 - 12}px`,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '3px',
            textAlign: 'center',
            color: activeItem && !activeItem.disabled ? '#F5F5F5' : '#8A8A8A',
          }}
        >
          {activeItem ? (
            <>
              <div style={{ display: 'inline-flex', alignItems: 'center' }}>
                {getRadialToolIcon(activeItem.id, 20)}
              </div>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  lineHeight: 1.1,
                  letterSpacing: '0.02em',
                  whiteSpace: 'nowrap',
                  color: activeItem.disabled ? '#7A7A7A' : '#F5F5F5',
                }}
              >
                {activeItem.label}
              </span>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  lineHeight: 1.1,
                  color: activeItem.disabled ? '#5C5C5C' : '#8A8A8A',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeItem.disabled
                  ? (activeItem.disabledReason ?? 'Unavailable')
                  : 'Release Tab'}
              </span>
            </>
          ) : (
            <>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  color: '#A3A3A3',
                  textTransform: 'uppercase',
                }}
              >
                Tools
              </span>
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  color: '#5C5C5C',
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                }}
              >
                Esc to cancel
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
