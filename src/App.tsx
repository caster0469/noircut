import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { Timeline } from './components/Timeline';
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
  const radialMenuRef = useRef<RadialMenuState | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressedUntilTabUpRef = useRef(false);

  const closeRadialMenu = useCallback(() => {
    radialMenuRef.current = null;
    setRadialMenu(null);
  }, []);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      pointerPosRef.current = { x: e.clientX, y: e.clientY };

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

    const handleKeyDown = (e: KeyboardEvent) => {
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
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleDismiss();
      }
    };

    window.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('blur', handleDismiss);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleDismiss);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [closeRadialMenu]);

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
        <MediaBin />
        <PreviewMonitor />
        <Inspector />
      </main>

      <Timeline radialOpen={radialMenu !== null} />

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
