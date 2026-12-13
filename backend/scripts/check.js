import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
const config = loadConfig(), pool = createPool(config.databaseUrl);
try {
  const result = await pool.query(`SELECT current_user AS role, version(),
    (SELECT count(*)::int FROM slot_definitions) AS slots, (SELECT count(*)::int FROM rooms) AS rooms,
    has_table_privilege(current_user, 'slot_definitions', 'UPDATE') AS can_update_slots`);
  console.log(JSON.stringify({ node: process.version, ...result.rows[0] }, null, 2));
} finally { await pool.end(); }
