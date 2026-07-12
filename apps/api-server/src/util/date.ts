/** Current UTC date as YYYY-MM-DD (the daily-challenge / shop rotation key). */
export function todayUtc(now = new Date()): string {
  return now.toISOString().split('T')[0];
}

/** ISO week key (YYYY-Www) for weekly leaderboard resets. */
export function isoWeekKey(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
