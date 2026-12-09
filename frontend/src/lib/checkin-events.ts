/**
 * Navigation helpers for /checkin so clicking "Guest Check-in" in the sidebar
 * or mobile bottom tab bar from ANY route (or while already on /checkin)
 * always lands on the clean Walk-in + Arrivals screen.
 */
export const CHECKIN_RESET_EVENT = "dmh:checkin-reset";

const CHECKIN_SESSION_PREFIX = "dmh.checkin.selectedBookingId:";

export function clearCheckinSessionHandoff(): void {
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(CHECKIN_SESSION_PREFIX)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      window.sessionStorage.removeItem(k);
    }
  } catch {
    // Ignore storage restriction errors in Safari Private mode
  }
}

export function dispatchCheckinReset(): void {
  if (typeof window === "undefined") return;
  clearCheckinSessionHandoff();
  window.dispatchEvent(new CustomEvent(CHECKIN_RESET_EVENT));
}
