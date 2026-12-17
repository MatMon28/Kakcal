import { useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavContext } from '../../context/contexts';
import type { ActiveTab } from '../../types';

export interface DockAction {
  id: string;
  icon: ReactNode;
  label: string;
  title?: string;
  tone: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
}

/** Scroll travel (px) before the bar slides away / comes back. Coming back is deliberately cheaper. */
const HIDE_AFTER_DOWN = 14;
const SHOW_AFTER_UP = 7;
/** Near the top of the page the bar is always visible. */
const ALWAYS_SHOWN_ABOVE = 48;

/**
 * Where a closing dialog should be sucked into: the bar's button `id` when it exists, otherwise the
 * centre of the bar, otherwise `null` (the dialog then leaves through the bottom of the screen).
 */
export interface DockTarget {
  /** The element that gets a small "swallowed" pulse. */
  pulse: HTMLElement;
  /** Centre and size the dialog shrinks to. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export function getDockTarget(id?: string): DockTarget | null {
  const bars = Array.from(document.querySelectorAll<HTMLElement>('[data-dock]'));
  const bar = bars[bars.length - 1];
  if (!bar) return null;
  const button = id
    ? Array.from(bar.querySelectorAll<HTMLElement>('[data-dock-action]')).find((el) => el.dataset.dockAction === id)
    : undefined;
  if (button) {
    const r = button.getBoundingClientRect();
    return { pulse: button, x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
  }
  const r = bar.getBoundingClientRect();
  // The bar scrolls sideways when it is very full: aim for the visible part of it.
  const left = Math.max(r.left, 0);
  const right = Math.min(r.right, window.innerWidth);
  return { pulse: bar, x: (left + right) / 2, y: r.top + r.height / 2, width: 44, height: 44 };
}

/** Hides the dock while the page is scrolled down and brings it back after a small scroll up. */
function useHideOnScroll(enabled: boolean): boolean {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setHidden(false);
      return;
    }
    const scroller = document.scrollingElement ?? document.documentElement;
    const read = () => Math.max(0, window.scrollY || scroller.scrollTop || 0);
    let lastY = read();
    let maxY = 0;
    let travel = 0; // signed distance since the direction last changed
    let state = false;
    let rafId = 0;
    const apply = (next: boolean) => {
      if (next === state) return;
      state = next;
      setHidden(next);
    };
    const updateMaxY = () => {
      maxY = Math.max(0, scroller.scrollHeight - window.innerHeight);
    };
    const initFrame = requestAnimationFrame(updateMaxY);
    const processScroll = () => {
      rafId = 0;
      const y = read();
      const delta = y - lastY;
      lastY = y;
      // Rubber-banding past the ends is not a user scroll.
      if (!delta || y > maxY + 1) return;
      travel = Math.sign(travel) === Math.sign(delta) ? travel + delta : delta;
      if (y < ALWAYS_SHOWN_ABOVE) { apply(false); return; }
      if (travel >= HIDE_AFTER_DOWN) apply(true);
      else if (travel <= -SHOW_AFTER_UP) apply(false);
    };
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(processScroll);
    };
    // A dialog always reveals the bar again: it is where the dialog will go when it closes.
    const reveal = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastY = read();
      travel = 0;
      apply(false);
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateMaxY) : null;
    ro?.observe(document.documentElement);
    window.addEventListener('resize', updateMaxY, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('kc:overlay-open', reveal);
    return () => {
      cancelAnimationFrame(initFrame);
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', updateMaxY);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('kc:overlay-open', reveal);
    };
  }, [enabled]);

  return enabled ? hidden : false;
}

/**
 * `activeOn`: the dock of one page. It is drawn only while that tab is the active one, so a page does not need to know
 * the tab (and a page that is not shown does not re-render when the tab changes; only this small dock does). Without
 * `activeOn` (the tour, the dialogs) the dock is always drawn. Reads NavContext directly: it also works outside the app.
 */
export function ActionDock({ label, actions, activeOn }: {
  label: string;
  actions: DockAction[];
  activeOn?: ActiveTab;
}) {
  const nav = useContext(NavContext);
  const isActive = Boolean(actions.length) && (!activeOn || !nav || nav.activeTab === activeOn);
  const hidden = useHideOnScroll(isActive);
  if (!isActive) return null;

  return createPortal(
    <div
      className="kc-dock-wrap fixed bottom-[max(0.875rem,calc(env(safe-area-inset-bottom)+0.375rem))] sm:bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.375rem))] left-[env(safe-area-inset-left)] right-[env(safe-area-inset-right)] z-30 pointer-events-none flex justify-center px-3"
      data-no-swipe
      data-hidden={hidden ? 'true' : undefined}
    >
      <div
        role="group"
        aria-label={label}
        data-dock
        className="kc-dock anim-dock pointer-events-auto bg-[var(--surface)] border border-[var(--border)] shadow-lg shadow-black/10 rounded-full p-1.5 flex items-center gap-1 sm:gap-1.5 max-w-full overflow-x-auto no-scrollbar"
      >
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            data-dock-action={action.id}
            onClick={action.onClick}
            title={action.title ?? action.label}
            aria-label={action.label}
            aria-pressed={action.pressed}
            disabled={action.disabled}
            tabIndex={hidden ? -1 : undefined}
            className={`kc-dock-btn pressable size-12 min-[390px]:size-[3.25rem] shrink-0 rounded-full flex items-center justify-center [&_svg]:size-[22px] enabled:hover:brightness-95 disabled:opacity-50 ${action.tone}`}
          >
            {action.icon}
          </button>
        ))}
      </div>
    </div>,
    document.body
  );
}
