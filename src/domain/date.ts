export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 设备本地日期键 YYYY-MM-DD（禁止 toISOString） */
export function todayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function monthKey(dateKey: string): string {
  return dateKey.slice(0, 7);
}

/** 本地 0 点时间戳 */
export function dayStartMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

export function isValidDateKey(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function isValidPastOrToday(dateKey: string, today: string): boolean {
  return isValidDateKey(dateKey) && dateKey >= '2000-01-01' && dateKey <= today;
}

export function shiftDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return todayKey(dt);
}

export function formatDateLabel(dateKey: string): string {
  const [, m, d] = dateKey.split('-').map(Number);
  return `${m} 月 ${d} 日`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
