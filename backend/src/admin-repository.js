export async function createRoom(client, input) {
  return (await client.query('INSERT INTO rooms(name,location,capacity,description) VALUES($1,$2,$3,$4) RETURNING *',
    [input.name, input.location, input.capacity, input.description])).rows[0];
}
export async function updateRoom(client, id, input) {
  return (await client.query(`UPDATE rooms SET name=COALESCE($2,name),location=COALESCE($3,location),
    capacity=COALESCE($4,capacity),description=COALESCE($5,description) WHERE id=$1 RETURNING *`,
    [id, input.name, input.location, input.capacity, input.description])).rows[0];
}
export async function hasCapacityConflict(client, roomId, capacity, now) {
  return (await client.query(`SELECT EXISTS(SELECT 1 FROM reservations WHERE room_id=$1 AND status='confirmed' AND starts_at>$3 AND attendees>$2)
    OR EXISTS(SELECT 1 FROM waitlist_entries w JOIN slot_definitions s ON s.slot_index=w.slot_index
      WHERE w.room_id=$1 AND w.status='waiting' AND w.attendees>$2
      AND (w.date+s.start_time) AT TIME ZONE 'Asia/Shanghai' > $3::timestamptz+interval '30 minutes') AS conflict`, [roomId, capacity, now])).rows[0].conflict;
}
export async function hasHistory(client, roomId) {
  return (await client.query(`SELECT EXISTS(SELECT 1 FROM reservations WHERE room_id=$1)
    OR EXISTS(SELECT 1 FROM waitlist_entries WHERE room_id=$1) OR EXISTS(SELECT 1 FROM closures WHERE room_id=$1) AS history`, [roomId])).rows[0].history;
}
export async function deleteRoom(client, roomId) { await client.query('DELETE FROM rooms WHERE id=$1', [roomId]); }
export async function weeklyOpenings(client, roomId) {
  const rows = (await client.query('SELECT weekday,slot_index FROM weekly_openings WHERE room_id=$1 ORDER BY weekday,slot_index', [roomId])).rows;
  return Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, slotIndexes: rows.filter(row => row.weekday === i + 1).map(row => row.slot_index) }));
}
export async function replaceWeeklyOpenings(client, roomId, days) {
  await client.query('DELETE FROM weekly_openings WHERE room_id=$1', [roomId]);
  const records = days.flatMap(day => day.slotIndexes.map(slotIndex => ({ weekday: day.weekday, slot_index: slotIndex })));
  await client.query(`INSERT INTO weekly_openings(room_id,weekday,slot_index)
    SELECT $1,weekday,slot_index FROM jsonb_to_recordset($2::jsonb) AS entries(weekday smallint,slot_index smallint)`, [roomId, JSON.stringify(records)]);
}
const closureSelect = `SELECT c.*,array_agg(cs.slot_index ORDER BY cs.slot_index) AS slot_indexes
  FROM closures c JOIN closure_slots cs ON cs.closure_id=c.id`;
function closureDto(row) {
  return { id: row.id, roomId: row.room_id, date: row.date, slotIndexes: row.slot_indexes, reason: row.reason,
    status: row.released_at ? 'released' : 'active', releasedAt: row.released_at?.toISOString() ?? null, createdAt: row.created_at.toISOString() };
}
export async function listClosures(client, roomId, { page, pageSize }) {
  const total = Number((await client.query('SELECT count(*) FROM closures WHERE room_id=$1', [roomId])).rows[0].count);
  const rows = (await client.query(`${closureSelect} WHERE c.room_id=$1 GROUP BY c.id ORDER BY c.date DESC,c.id DESC LIMIT $2 OFFSET $3`, [roomId, pageSize, (page - 1) * pageSize])).rows;
  return { items: rows.map(closureDto), total, page, pageSize };
}
export async function findClosure(client, roomId, id) {
  return (await client.query('SELECT * FROM closures WHERE id=$1 AND room_id=$2', [id, roomId])).rows[0];
}
export async function hasClosureConflict(client, roomId, change) {
  return (await client.query(`SELECT EXISTS(SELECT 1 FROM closures c JOIN closure_slots s ON s.closure_id=c.id
    WHERE c.room_id=$1 AND c.date=$2 AND c.released_at IS NULL AND s.slot_index=ANY($3::smallint[])) AS conflict`,
    [roomId, change.date, change.slotIndexes])).rows[0].conflict;
}
export async function createClosure(client, roomId, adminId, change, now) {
  const row = (await client.query('INSERT INTO closures(room_id,date,reason,created_by,created_at) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [roomId, change.date, change.reason, adminId, now])).rows[0];
  await client.query('INSERT INTO closure_slots(closure_id,slot_index) SELECT $1,unnest($2::smallint[])', [row.id, change.slotIndexes]);
  return row.id;
}
export async function releaseClosure(client, id, now) { await client.query('UPDATE closures SET released_at=$2 WHERE id=$1', [id, now]); }
export async function incrementRevision(client, roomId) {
  return (await client.query('UPDATE rooms SET availability_revision=availability_revision+1 WHERE id=$1 RETURNING availability_revision', [roomId])).rows[0].availability_revision;
}
export async function futureApplications(client, roomId, now) {
  const reservations = (await client.query(`SELECT r.*,r.updated_at::text AS update_version,u.display_name AS owner_display_name,rm.name AS room_name
    FROM reservations r JOIN users u ON u.id=r.user_id JOIN rooms rm ON rm.id=r.room_id
    WHERE r.room_id=$1 AND r.status='confirmed' AND r.starts_at>$2 ORDER BY r.starts_at,r.id`, [roomId, now])).rows;
  const waitlists = (await client.query(`SELECT w.*,w.updated_at::text AS update_version,u.display_name AS owner_display_name,r.name AS room_name,
    (w.date+s.start_time) AT TIME ZONE 'Asia/Shanghai' AS starts_at,
    (w.date+s.end_time) AT TIME ZONE 'Asia/Shanghai' AS ends_at,
    row_number() OVER(PARTITION BY w.date,w.slot_index ORDER BY w.queue_order) AS position
    FROM waitlist_entries w JOIN users u ON u.id=w.user_id JOIN rooms r ON r.id=w.room_id JOIN slot_definitions s ON s.slot_index=w.slot_index
    WHERE w.room_id=$1 AND w.status='waiting' AND (w.date+s.start_time) AT TIME ZONE 'Asia/Shanghai' > $2::timestamptz+interval '30 minutes'
    ORDER BY w.queue_order`, [roomId, now])).rows;
  return { reservations, waitlists };
}
