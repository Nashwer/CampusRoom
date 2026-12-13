const reservationSelect = `SELECT r.*, u.display_name AS owner_display_name, rm.name AS room_name
  FROM reservations r JOIN users u ON u.id = r.user_id JOIN rooms rm ON rm.id = r.room_id`;
export const userDto = row => ({ id: row.id, username: row.username, displayName: row.display_name, role: row.role });
export const roomDto = row => ({ id: row.id, name: row.name, location: row.location, capacity: row.capacity, description: row.description });
export function reservationDto(row, userId, now) {
  const canAct = row.user_id === userId && row.status === 'confirmed' && row.starts_at > now;
  return { id: row.id, userId: row.user_id, ownerDisplayName: row.owner_display_name,
    roomId: row.room_id, roomName: row.room_name, date: row.date, slotIndex: row.slot_index,
    startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(), purpose: row.purpose,
    attendees: row.attendees, status: row.status === 'confirmed' && row.ends_at <= now ? 'completed' : row.status,
    cancellationReason: row.cancellation_reason, canCancel: canAct, canEdit: canAct,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}
export async function findUser(client, id) { return (await client.query('SELECT id, username, display_name, role FROM users WHERE id = $1', [id])).rows[0]; }
export async function findLogin(client, username) { return (await client.query('SELECT * FROM users WHERE username = $1', [username])).rows[0]; }
export async function insertUser(client, { username, displayName }, hash) {
  return (await client.query(`INSERT INTO users(username, display_name, password_hash) VALUES ($1, $2, $3)
    RETURNING id, username, display_name, role`, [username, displayName, hash])).rows[0];
}
export async function findRoom(client, roomId) { return (await client.query('SELECT * FROM rooms WHERE id = $1', [roomId])).rows[0]; }
export async function listRooms(client, { page, pageSize, minCapacity = 1 }) {
  const total = Number((await client.query('SELECT count(*) FROM rooms WHERE capacity >= $1', [minCapacity])).rows[0].count);
  const { rows } = await client.query('SELECT * FROM rooms WHERE capacity >= $1 ORDER BY id LIMIT $2 OFFSET $3', [minCapacity, pageSize, (page - 1) * pageSize]);
  return { items: rows.map(roomDto), page, pageSize, total };
}
export async function isOpen(client, roomId, date, slotIndex) {
  const { rows } = await client.query(`SELECT
    EXISTS(SELECT 1 FROM weekly_openings WHERE room_id = $1 AND weekday = extract(isodow FROM $2::date) AND slot_index = $3) AS weekly,
    (SELECT c.reason FROM closures c JOIN closure_slots cs ON cs.closure_id = c.id
     WHERE c.room_id = $1 AND c.date = $2 AND c.released_at IS NULL AND cs.slot_index = $3 ORDER BY c.id LIMIT 1) AS closure`, [roomId, date, slotIndex]);
  return { open: rows[0].weekly && !rows[0].closure, reason: rows[0].closure ?? (rows[0].weekly ? null : '该节次按每周规律关闭') };
}
export async function findReservation(client, id) { return (await client.query(`${reservationSelect} WHERE r.id = $1`, [id])).rows[0]; }
export async function upcomingReservations(client, userId, now) {
  return (await client.query(`${reservationSelect} WHERE r.user_id=$1 AND r.status='confirmed' AND r.ends_at>$2 ORDER BY r.starts_at,r.id LIMIT 4`, [userId, now])).rows;
}
export async function futureCount(client, userId, now) {
  return Number((await client.query("SELECT count(*) FROM reservations WHERE user_id = $1 AND status = 'confirmed' AND starts_at > $2", [userId, now])).rows[0].count);
}
export async function slotReservations(client, userId, roomId, date, slotIndex) {
  return (await client.query(`SELECT * FROM reservations WHERE date = $1 AND slot_index = $2
    AND status = 'confirmed' AND (user_id = $3 OR room_id = $4)`, [date, slotIndex, userId, roomId])).rows;
}
export async function insertReservation(client, userId, input, times, now) {
  const { rows } = await client.query(`INSERT INTO reservations(user_id, room_id, date, slot_index, starts_at, ends_at, purpose, attendees, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`, [userId, input.roomId, input.date, input.slotIndex, times.startsAt, times.endsAt, input.purpose, input.attendees, now]);
  return findReservation(client, rows[0].id);
}
export async function updateReservation(client, id, input, now) {
  await client.query('UPDATE reservations SET purpose = COALESCE($2,purpose), attendees = COALESCE($3,attendees), updated_at = $4 WHERE id = $1', [id, input.purpose, input.attendees, now]);
  return findReservation(client, id);
}
export async function cancelReservation(client, id, now) {
  await client.query("UPDATE reservations SET status = 'cancelled', cancellation_reason = 'USER_CANCELLED', updated_at = $2 WHERE id = $1", [id, now]);
  return findReservation(client, id);
}
export async function endReservations(client, ids, reason, now) {
  return (await client.query(`UPDATE reservations SET status='cancelled',cancellation_reason=$2,updated_at=$3
    WHERE id=ANY($1::uuid[]) AND status='confirmed' AND starts_at>$3 RETURNING *`, [ids, reason, now])).rows;
}
export async function clearOtherWaitlists(client, userId, date, slotIndex, reservationId, now) {
  const { rows } = await client.query(`UPDATE waitlist_entries SET status = 'cancelled', reason = 'OTHER_ROOM_RESERVED', updated_at = $4
    WHERE user_id = $1 AND date = $2 AND slot_index = $3 AND status = 'waiting'
    AND (date + time '08:00' + (slot_index - 1) * interval '2 hours') AT TIME ZONE 'Asia/Shanghai' > $4::timestamptz + interval '30 minutes' RETURNING id`, [userId, date, slotIndex, now]);
  for (const row of rows) await client.query(`INSERT INTO notifications(user_id, type, message, reservation_id, waitlist_id, created_at)
    VALUES ($1,'WAITLIST_ENDED','您已取得同时段预约，该候补已结束',$2,$3,$4)`, [userId, reservationId, row.id, now]);
  return rows.map(row => row.id);
}
export async function listReservations(client, userId, { page, pageSize, scope }, now) {
  const where = `r.user_id = $1 AND ${scope === 'upcoming' ? "r.status = 'confirmed' AND r.ends_at > $2" : "(r.status = 'cancelled' OR r.ends_at <= $2)"}`;
  const total = Number((await client.query(`SELECT count(*) FROM reservations r WHERE ${where}`, [userId, now])).rows[0].count);
  const { rows } = await client.query(`${reservationSelect} WHERE ${where} ORDER BY r.date DESC, r.slot_index DESC, r.id DESC LIMIT $3 OFFSET $4`, [userId, now, pageSize, (page - 1) * pageSize]);
  return { items: rows.map(row => reservationDto(row, userId, now)), total, page, pageSize };
}
// 日程采用批量读取，查询次数由页面固定，房间数量通过分页限制。
export async function scheduleData(client, userId, date, roomIds, now) {
  const openings = (await client.query('SELECT room_id, slot_index FROM weekly_openings WHERE room_id = ANY($1::uuid[]) AND weekday = extract(isodow FROM $2::date)', [roomIds, date])).rows;
  const closures = (await client.query(`SELECT c.room_id, cs.slot_index, c.reason FROM closures c JOIN closure_slots cs ON cs.closure_id = c.id
    WHERE c.room_id = ANY($1::uuid[]) AND c.date = $2 AND c.released_at IS NULL ORDER BY c.id`, [roomIds, date])).rows;
  const reservations = (await client.query(`SELECT id,user_id,room_id,slot_index FROM reservations WHERE date = $1 AND status = 'confirmed'
    AND (room_id = ANY($2::uuid[]) OR user_id = $3)`, [date, roomIds, userId])).rows;
  const waitlists = (await client.query(`SELECT id,user_id,room_id,slot_index FROM waitlist_entries WHERE date = $1 AND status = 'waiting'
    AND room_id = ANY($2::uuid[]) AND (date + time '08:00' + (slot_index - 1) * interval '2 hours') AT TIME ZONE 'Asia/Shanghai' > $3::timestamptz + interval '30 minutes'`, [date, roomIds, now])).rows;
  const waitingCount = Number((await client.query(`SELECT count(*) FROM waitlist_entries WHERE user_id = $1 AND status = 'waiting'
    AND (date + time '08:00' + (slot_index - 1) * interval '2 hours') AT TIME ZONE 'Asia/Shanghai' > $2::timestamptz + interval '30 minutes'`, [userId, now])).rows[0].count);
  return { openings, closures, reservations, waitlists, waitingCount, futureCount: await futureCount(client, userId, now) };
}
