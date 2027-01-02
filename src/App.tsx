import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Inspector } from './components/Inspector';
import { MediaBin } from './components/MediaBin';
import { PreviewMonitor } from './components/PreviewMonitor';
import {
  RadialToolMenu,
  clampRadialCenter,
  getRadialActiveSlot,
  getRadialToolIcon,
  type RadialToolActionId,
  type RadialToolItem,
} from './components/RadialToolMenu';
import { Timeline, type MediaDragState } from './components/Timeline';
import { TopBar } from './components/TopBar';
import {
  duplicateSelectedClip,
  getTimelineState,
  rippleDeleteSelectedClip,
  setTool,
  splitClipAtPlayhead,
  toggleSnap,
  undo,
  useTimelineStore,
} from './store/timelineStore';
import type { MediaAsset } from './types/project';

const MEDIA_DRAG_THRESHOLD_PX = 5;

interface PendingMediaDrag {
  asset: MediaAsset;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
}

type MediaDropHandler = (
  asset: MediaAsset,
  clientX: number,
  clientY: number,
) => boolean;

interface RadialMenuState {
  centerX: number;
  centerY: number;
  activeId: RadialToolActionId | null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el &&
      (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable),
  );
}

function isImeComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

function findSelectedClipLocation(
  tracks: ReturnType<typeof useTimelineStore>['tracks'],
  selectedClipId: string | null,
) {
  if (!selectedClipId) return null;
  for (const track of tracks) {
    const clip = track.clips.find((c) => c.id === selectedClipId);
    if (clip) {
      return { track, clip };
    }
  }
  return null;
}

function executeRadialAction(actionId: RadialToolActionId): void {
  const current = getTimelineState();

  switch (actionId) {
    case 'select':
      setTool('select');
      break;
    case 'split': {
      const loc = findSelectedClipLocation(
        current.tracks,
        current.selectedClipId,
      );
      if (!loc || loc.track.locked) return;
      if (splitClipAtPlayhead() && getTimelineState().tool !== 'select') {
        setTool('select');
      }
      break;
    }
    case 'duplicate':
      duplicateSelectedClip();
      break;
    case 'ripple-delete':
      rippleDeleteSelectedClip();
      break;
    case 'snap':
      toggleSnap();
      break;
    case 'undo':
      if (current.canUndo) {
        undo();
      }
      break;
  }
}

export function App() {
  const { tracks, selectedClipId, playheadMs, snapEnabled, tool, canUndo } =
    useTimelineStore();

  const [radialMenu, setRadialMenu] = useState<RadialMenuState | null>(null);
  const [mediaDrag, setMediaDrag] = useState<MediaDragState | null>(null);
  const radialMenuRef = useRef<RadialMenuState | null>(null);
  const pendingMediaDragRef = useRef<PendingMediaDrag | null>(null);
  const timelineDropRef = useRef<MediaDropHandler | null>(null);
  const mediaBodyStyleRef = useRef<{
    cursor: string;
    userSelect: string;
  } | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressedUntilTabUpRef = useRef(false);

  const closeRadialMenu = useCallback(() => {
    radialMenuRef.current = null;
    setRadialMenu(null);
  }, []);

  const restoreMediaBodyStyle = useCallback(() => {
    const saved = mediaBodyStyleRef.current;
    if (!saved) return;
    mediaBodyStyleRef.current = null;
    document.body.style.cursor = saved.cursor;
    document.body.style.userSelect = saved.userSelect;
  }, []);

  const cancelMediaDrag = useCallback(() => {
    if (!pendingMediaDragRef.current) return;
    pendingMediaDragRef.current = null;
    restoreMediaBodyStyle();
    setMediaDrag(null);
  }, [restoreMediaBodyStyle]);

  const handleStartMediaDrag = useCallback(
    (asset: MediaAsset, e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      pendingMediaDragRef.current = {
        asset,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    },
    [],
  );

  const handleRegisterMediaDrop = useCallback(
    (handler: MediaDropHandler | null) => {
      timelineDropRef.current = handler;
    },
    [],
  );

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      pointerPosRef.current = { x: e.clientX, y: e.clientY };

      const pending = pendingMediaDragRef.current;
      if (pending && e.pointerId === pending.pointerId) {
        if (!pending.active) {
          const dx = e.clientX - pending.startX;
          const dy = e.clientY - pending.startY;
          if (Math.hypot(dx, dy) >= MEDIA_DRAG_THRESHOLD_PX) {
            pending.active = true;
            window.getSelection()?.removeAllRanges();
            if (!mediaBodyStyleRef.current) {
              mediaBodyStyleRef.current = {
                cursor: document.body.style.cursor,
                userSelect: document.body.style.userSelect,
              };
            }
            document.body.style.cursor = 'grabbing';
            document.body.style.userSelect = 'none';
            setMediaDrag({
              asset: pending.asset,
              clientX: e.clientX,
              clientY: e.clientY,
            });
          }
        } else {
          if (e.cancelable) {
            e.preventDefault();
          }
          setMediaDrag({
            asset: pending.asset,
            clientX: e.clientX,
            clientY: e.clientY,
          });
        }
      }

      const current = radialMenuRef.current;
      if (!current) return;

      const nextActive = getRadialActiveSlot(
        e.clientX,
        e.clientY,
        current.centerX,
        current.centerY,
      );
      if (nextActive !== current.activeId) {
        const updated: RadialMenuState = { ...current, activeId: nextActive };
        radialMenuRef.current = updated;
        setRadialMenu(updated);
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      const pending = pendingMediaDragRef.current;
      if (!pending || e.pointerId !== pending.pointerId) return;
      const wasActive = pending.active;
      const asset = pending.asset;
      pendingMediaDragRef.current = null;
      if (wasActive) {
        restoreMediaBodyStyle();
        if (e.type === 'pointerup') {
          timelineDropRef.current?.(asset, e.clientX, e.clientY);
        }
        setMediaDrag(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;

      if (e.key === 'Escape' && pendingMediaDragRef.current?.active) {
        e.preventDefault();
        e.stopPropagation();
        cancelMediaDrag();
        return;
      }

      if (e.key === 'Escape' && radialMenuRef.current) {
        e.preventDefault();
        e.stopPropagation();
        suppressedUntilTabUpRef.current = true;
        closeRadialMenu();
        return;
      }

      if (e.key !== 'Tab') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        isEditableTarget(e.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;

      e.preventDefault();

      if (
        suppressedUntilTabUpRef.current ||
        e.repeat ||
        radialMenuRef.current
      ) {
        return;
      }

      const raw = pointerPosRef.current ?? {
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      };
      const clamped = clampRadialCenter(
        raw.x,
        raw.y,
        window.innerWidth,
        window.innerHeight,
      );
      const next: RadialMenuState = {
        centerX: clamped.x,
        centerY: clamped.y,
        activeId: null,
      };
      radialMenuRef.current = next;
      setRadialMenu(next);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key !== 'Tab') return;
      suppressedUntilTabUpRef.current = false;

      const current = radialMenuRef.current;
      if (!current) return;

      closeRadialMenu();
      if (current.activeId !== null) {
        executeRadialAction(current.activeId);
      }
    };

    const handleResize = () => {
      const current = radialMenuRef.current;
      if (!current) return;
      const clamped = clampRadialCenter(
        current.centerX,
        current.centerY,
        window.innerWidth,
        window.innerHeight,
      );
      if (
        clamped.x !== current.centerX ||
        clamped.y !== current.centerY
      ) {
        const updated: RadialMenuState = {
          ...current,
          centerX: clamped.x,
          centerY: clamped.y,
        };
        radialMenuRef.current = updated;
        setRadialMenu(updated);
      }
    };

    const handleDismiss = () => {
      suppressedUntilTabUpRef.current = false;
      if (radialMenuRef.current) {
        closeRadialMenu();
      }
      cancelMediaDrag();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleDismiss();
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('blur', handleDismiss);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleDismiss);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      restoreMediaBodyStyle();
    };
  }, [cancelMediaDrag, closeRadialMenu, restoreMediaBodyStyle]);

  const radialItems = useMemo<ReadonlyArray<RadialToolItem>>(() => {
    const location = findSelectedClipLocation(tracks, selectedClipId);
    const hasSelectedClip = location !== null;
    const isLocked = location?.track.locked ?? false;
    const canEditSelected = hasSelectedClip && !isLocked;
    const canSplitSelected =
      canEditSelected &&
      playheadMs > location.clip.startMs + 10 &&
      playheadMs < location.clip.startMs + location.clip.durationMs - 10;

    const clipDisabledReason = isLocked ? 'Locked' : 'No clip';
    const splitDisabledReason = !hasSelectedClip
      ? 'No clip'
      : isLocked
        ? 'Locked'
        : 'Playhead out';

    return [
      {
        id: 'select',
        label: 'Select',
        disabled: false,
        isCurrent: tool === 'select',
        icon: getRadialToolIcon('select'),
      },
      {
        id: 'split',
        label: 'Split',
        disabled: !canSplitSelected,
        disabledReason: splitDisabledReason,
        icon: getRadialToolIcon('split'),
      },
      {
        id: 'duplicate',
        label: 'Duplicate',
        disabled: !canEditSelected,
        disabledReason: clipDisabledReason,
        icon: getRadialToolIcon('duplicate'),
      },
      {
        id: 'ripple-delete',
        label: 'Ripple Del',
        disabled: !canEditSelected,
        disabledReason: clipDisabledReason,
        icon: getRadialToolIcon('ripple-delete'),
      },
      {
        id: 'snap',
        label: 'Snap',
        disabled: false,
        badge: snapEnabled ? 'ON' : 'OFF',
        isCurrent: snapEnabled,
        icon: getRadialToolIcon('snap'),
      },
      {
        id: 'undo',
        label: 'Undo',
        disabled: !canUndo,
        disabledReason: 'No history',
        icon: getRadialToolIcon('undo'),
      },
    ];
  }, [tracks, selectedClipId, playheadMs, snapEnabled, tool, canUndo]);

  return (
    <div className="app-shell">
      <TopBar projectName="Untitled Project" />

      <main className="workspace-upper">
        <MediaBin onStartMediaDrag={handleStartMediaDrag} />
        <PreviewMonitor />
        <Inspector />
      </main>

      <Timeline
        radialOpen={radialMenu !== null}
        mediaDrag={mediaDrag}
        onRegisterMediaDrop={handleRegisterMediaDrop}
      />

      {mediaDrag &&
        createPortal(
          <div
            aria-hidden="true"
            style={{
              position: 'fixed',
              left: `${Math.max(8, Math.min(mediaDrag.clientX + 12, window.innerWidth - 228))}px`,
              top: `${Math.max(8, Math.min(mediaDrag.clientY + 12, window.innerHeight - 32))}px`,
              zIndex: 1100,
              pointerEvents: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              maxWidth: '220px',
              height: '24px',
              padding: '0 8px',
              border: '1px solid var(--color-text-primary)',
              borderRadius: 'var(--radius-xs)',
              backgroundColor: 'var(--color-panel-elevated)',
              color: 'var(--color-text-primary)',
              fontSize: 'var(--text-xs)',
              fontWeight: 500,
              fontFamily: 'var(--font-sans)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              userSelect: 'none',
            }}
          >
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '9px',
                color: 'var(--color-text-secondary)',
                flexShrink: 0,
              }}
            >
              {mediaDrag.asset.kind === 'video'
                ? 'VID'
                : mediaDrag.asset.kind === 'image'
                  ? 'IMG'
                  : 'AUD'}
            </span>
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {mediaDrag.asset.name}
            </span>
          </div>,
          document.body,
        )}

      {radialMenu &&
        createPortal(
          <RadialToolMenu
            centerX={radialMenu.centerX}
            centerY={radialMenu.centerY}
            activeId={radialMenu.activeId}
            items={radialItems}
          />,
          document.body,
        )}
    </div>
  );
}

export default App;
