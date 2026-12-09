import { useEffect, useRef, useState, type FocusEvent } from 'react';

/** How long a success overlay stays up untouched (Beny, 9 Dec 2026:
 *  ~6s closed before he could read it — 15s gives time to read and
 *  tap Close; any interaction pauses the countdown). */
export const SUCCESS_AUTO_DISMISS_MS = 15_000;

/**
 * Auto-dismiss timer for success overlays. Returns handlers to spread
 * onto the overlay element: hovering, touching, or focusing inside it
 * pauses the countdown (touch keeps it paused — the user is reading /
 * reaching for Close), mouse-leave / focus-out resumes it.
 */
export function useSuccessAutoDismiss(active: unknown, dismiss: () => void) {
  const [paused, setPaused] = useState(false);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  // A fresh success starts unpaused.
  useEffect(() => {
    setPaused(false);
  }, [active]);

  useEffect(() => {
    if (!active || paused) return;
    const t = window.setTimeout(() => dismissRef.current(), SUCCESS_AUTO_DISMISS_MS);
    return () => window.clearTimeout(t);
  }, [active, paused]);

  return {
    onMouseEnter: () => setPaused(true),
    onMouseLeave: () => setPaused(false),
    onTouchStart: () => setPaused(true),
    onFocus: () => setPaused(true),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
    },
  };
}
