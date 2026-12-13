export const TIMEZONE = 'Asia/Shanghai';
export const slots = Array.from({ length: 6 }, (_, i) => ({ slotIndex: i + 1,
  startTime: `${String(8 + i * 2).padStart(2, '0')}:00`, endTime: `${String(10 + i * 2).padStart(2, '0')}:00` }));
export function localDate(now) { return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10); }
export function dateOffset(date, days) { return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10); }
export function slotTimes(date, slotIndex) {
  const slot = slots[slotIndex - 1];
  const startsAt = new Date(`${date}T${slot.startTime}:00+08:00`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + 7200000), waitlistClosesAt: new Date(startsAt.getTime() - 1800000) };
}
export function weekday(date) { return new Date(`${date}T12:00:00+08:00`).getUTCDay() || 7; }
export function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
