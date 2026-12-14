import { loadConfig } from './config.js';
import { createApp } from './app.js';
const config = loadConfig();
const backend = await createApp(config);
await backend.pool.query('SELECT 1 FROM slot_definitions LIMIT 1');
const server = backend.app.listen(config.port, config.host, () => console.log(JSON.stringify({ event: 'listening', host: config.host, port: config.port })));
async function shutdown() {
  server.close(async () => { await backend.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
