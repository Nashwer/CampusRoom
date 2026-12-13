import { slotTimes } from './time.js';
const effective = "(w.date + s.start_time) AT TIME ZONE 'Asia/Shanghai' > $2::timestamptz + interval '30 minutes'";
const selectEntry = `SELECT w.*,u.display_name AS owner_display_name,r.name AS room_name,
  (w.date + s.start_time) AT TIME ZONE 'Asia/Shanghai' AS starts_at,
  (w.date + s.end_time) AT TIME ZONE 'Asia/Shanghai' AS ends_at,
  CASE WHEN w.status='waiting' THEN (SELECT count(*) FROM waitlist_entries p WHERE p.room_id=w.room_id AND p.date=w.date AND p.slot_index=w.slot_index
    AND p.status='waiting' AND p.queue_order<=w.queue_order) END AS position
  FROM waitlist_entries w JOIN users u ON u.id=w.user_id JOIN rooms r ON r.id=w.room_id JOIN slot_definitions s ON s.slot_index=w.slot_index`;
export function waitlistDto(row, userId, now) {
  const { waitlistClosesAt } = slotTimes(row.date, row.slot_index);
  const expired = row.status === 'waiting' && now >= waitlistClosesAt;
  const status = expired ? 'expired' : row.status;
  return { id: row.id, userId: row.user_id, ownerDisplayName: row.owner_display_name, roomId: row.room_id,
    roomName: row.room_name, date: row.date, slotIndex: row.slot_index, startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(), waitlistClosesAt: waitlistClosesAt.toISOString(), purpose: row.purpose, attendees: row.attendees,
    status, reason: expired ? 'WAITLIST_CLOSED' : row.reason, position: status === 'waiting' ? Number(row.position) : null,
    promotedReservationId: row.promoted_reservation_id, canLeave: status === 'waiting' && row.user_id === userId,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}
export async function findWaitlist(client, id) { return (await client.query(`${selectEntry} WHERE w.id=$1`, [id])).rows[0]; }
export async function activeCount(client, userId, now) {
  return Number((await client.query(`SELECT count(*) FROM waitlist_entries w JOIN slot_definitions s ON s.slot_index=w.slot_index
    WHERE w.user_id=$1 AND w.status='waiting' AND ${effective}`, [userId, now])).rows[0].count);
}
export async function existingWaitlist(client, userId, roomId, date, slotIndex) {
  return (await client.query(`SELECT id FROM waitlist_entries WHERE user_id=$1 AND room_id=$2 AND date=$3 AND slot_index=$4 AND status='waiting'`, [userId, roomId, date, slotIndex])).rows[0];
}
export async function insertWaitlist(client, userId, input, now) {
  const row = (await client.query(`INSERT INTO waitlist_entries(user_id,room_id,date,slot_index,purpose,attendees,created_at,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$7) RETURNING id`, [userId, input.roomId, input.date, input.slotIndex, input.purpose, input.attendees, now])).rows[0];
  return findWaitlist(client, row.id);
}
export async function setWaitlistState(client, id, status, reason, now, reservationId = null) {
  await client.query('UPDATE waitlist_entries SET status=$2,reason=$3,updated_at=$4,promoted_reservation_id=$5 WHERE id=$1', [id, status, reason, now, reservationId]);
  return findWaitlist(client, id);
}
export async function nextWaiting(client, roomId, date, slotIndex) {
  return (await client.query(`SELECT * FROM waitlist_entries WHERE room_id=$1 AND date=$2 AND slot_index=$3
    AND status='waiting' ORDER BY queue_order LIMIT 1`, [roomId, date, slotIndex])).rows[0];
}
export async function endWaitlists(client, ids, reason, now) {
  return (await client.query(`UPDATE waitlist_entries SET status='cancelled',reason=$2,updated_at=$3
    WHERE id=ANY($1::uuid[]) AND status='waiting' RETURNING *`, [ids, reason, now])).rows;
}
export async function listWaitlists(client, userId, { page, pageSize, scope }, now) {
  const active = `w.status='waiting' AND ${effective}`;
  const where = `w.user_id=$1 AND ${scope === 'active' ? `(${active})` : `NOT (${active})`}`;
  const total = Number((await client.query(`SELECT count(*) FROM waitlist_entries w JOIN slot_definitions s ON s.slot_index=w.slot_index WHERE ${where}`, [userId, now])).rows[0].count);
  const { rows } = await client.query(`${selectEntry} WHERE ${where} ORDER BY w.created_at DESC,w.id DESC LIMIT $3 OFFSET $4`, [userId, now, pageSize, (page - 1) * pageSize]);
  return { items: rows.map(row => waitlistDto(row, userId, now)), total, page, pageSize };
}
export async function activeWaitlists(client, userId, now) {
  return (await client.query(`${selectEntry} WHERE w.user_id=$1 AND w.status='waiting' AND ${effective} ORDER BY w.queue_order LIMIT 5`, [userId, now])).rows.map(row => waitlistDto(row, userId, now));
}
