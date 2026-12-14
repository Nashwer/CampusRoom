export function notificationDto(row) {
  return { id: row.id, type: row.type, message: row.message, reservationId: row.reservation_id,
    waitlistId: row.waitlist_id, readAt: row.read_at?.toISOString() ?? null, createdAt: row.created_at.toISOString() };
}
export async function notify(client, { userId, type, message, reservationId = null, waitlistId = null }, now) {
  await client.query(`INSERT INTO notifications(user_id,type,message,reservation_id,waitlist_id,created_at) VALUES($1,$2,$3,$4,$5,$6)`,
    [userId, type, message, reservationId, waitlistId, now]);
}
export async function notifyMany(client, notifications, now) {
  await client.query(`INSERT INTO notifications(user_id,type,message,reservation_id,waitlist_id,created_at)
    SELECT "userId",type,message,"reservationId","waitlistId",$2 FROM jsonb_to_recordset($1::jsonb)
    AS entries("userId" uuid,type text,message text,"reservationId" uuid,"waitlistId" uuid)`, [JSON.stringify(notifications), now]);
}
export async function findNotification(client, id) { return (await client.query('SELECT * FROM notifications WHERE id=$1', [id])).rows[0]; }
export async function markRead(client, id, now) {
  return (await client.query('UPDATE notifications SET read_at=COALESCE(read_at,$2) WHERE id=$1 RETURNING *', [id, now])).rows[0];
}
export async function unreadCount(client, userId) {
  return Number((await client.query('SELECT count(*) FROM notifications WHERE user_id=$1 AND read_at IS NULL', [userId])).rows[0].count);
}
export async function listNotifications(client, userId, { page, pageSize, unreadOnly = false }) {
  const where = 'user_id=$1' + (unreadOnly ? ' AND read_at IS NULL' : '');
  const total = Number((await client.query(`SELECT count(*) FROM notifications WHERE ${where}`, [userId])).rows[0].count);
  const { rows } = await client.query(`SELECT * FROM notifications WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [userId, pageSize, (page - 1) * pageSize]);
  return { items: rows.map(notificationDto), total, page, pageSize };
}
