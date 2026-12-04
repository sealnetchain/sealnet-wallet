function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(23, h)) * 60 + Math.max(0, Math.min(59, m));
}

/**
 * Returns true if `now` falls inside [startHHMM, endHHMM).
 * Supports overnight ranges such as 23:00 -> 07:00.
 */
export function isWithinMiningSchedule(
  now: Date,
  startHHMM: string,
  endHHMM: string
): boolean {
  const current = now.getHours() * 60 + now.getMinutes();
  const start = parseMinutes(startHHMM);
  const end = parseMinutes(endHHMM);

  if (start === end) return true;
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight window (e.g., 23:00 -> 07:00)
  return current >= start || current < end;
}

export function formatCountdownRemaining(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${secs}s`;
}
