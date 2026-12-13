import { readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const layer = process.argv[2] ?? '第三层';
if (!['第一层', '第二层', '第三层'].includes(layer)) throw new Error('请选择第一层、第二层或第三层记录');
const dir = fileURLToPath(new URL(`../evidence/${layer}/`, import.meta.url));
const files = (await readdir(dir)).sort();
const testFile = files.filter(name => /^\d.*\.json$/.test(name) && !name.endsWith('-browser.json')).at(-1);
const browserFile = files.filter(name => name.endsWith('-browser.json')).at(-1);
const data = JSON.parse(await readFile(path.join(dir, testFile), 'utf8'));
const browser = browserFile ? JSON.parse(await readFile(path.join(dir, browserFile), 'utf8')) : null;
const groups = [];
const routePath = record => (record.path ?? record.endpoint).replace(/^\/api(?=\/)/, '');
const adminCommit = r => r.method === 'POST' && routePath(r).endsWith('/availability-changes');
const scenarios = layer === '第一层' ? ['16 ', '17 ', '18 '].map(prefix => ({ prefix, match: r => r.method === 'POST' && routePath(r) === '/reservations' })) : layer === '第三层' ? [
  { prefix: '32 ', match: r => adminCommit(r) || r.method === 'POST' && routePath(r) === '/reservations' },
  { prefix: '33 ', match: r => adminCommit(r) || r.method === 'POST' && routePath(r) === '/reservations' },
  { prefix: '34 ', match: r => r.method === 'PATCH' || r.method === 'POST' && routePath(r) === '/reservations' },
  { prefix: '35 ', match: r => r.method === 'DELETE' || r.method === 'POST' && routePath(r) === '/reservations' },
  { prefix: '36 ', match: adminCommit }
] : [
  { prefix: '18 ', match: r => r.method === 'DELETE' && routePath(r).startsWith('/reservations/') },
  { prefix: '19 ', match: r => r.method === 'DELETE' || (r.method === 'POST' && routePath(r) === '/waitlists') },
  { prefix: '20 ', match: r => r.method === 'POST' && routePath(r) === '/waitlists' },
  { prefix: '21 ', match: r => r.method === 'POST' && routePath(r) === '/waitlists', limit: 6 },
  { prefix: '22 ', match: r => r.method === 'DELETE' && routePath(r).startsWith('/reservations/') },
  { prefix: '34 ', match: r => r.method === 'POST' && routePath(r) === '/waitlists' }
];
for (const { prefix, match, limit } of scenarios) {
  let requests = data.requests.filter(r => r.case?.startsWith(prefix) && match(r) && (layer !== '第三层' || r.phase === 'race')).slice(0, limit);
  let logs = data.logs.filter(r => r.case?.startsWith(prefix) && r.event === 'http_request' && r.transaction && match(r)).slice(0, limit);
  if (layer === '第一层' && prefix === '18 ') {
    const rounds = data.logs.filter(r => r.event === 'concurrent_quota_verified');
    if (rounds.length) {
      const cohort = entries => {
        let offset = 0;
        return rounds.flatMap(round => {
          const size = round.success + round.conflict + round.exhausted;
          const result = entries.slice(offset, offset + size);
          offset += size + size - round.success;
          return result;
        });
      };
      requests = cohort(requests); logs = cohort(logs);
    }
  }
  if (logs.length !== requests.length) throw new Error(`场景${prefix}的事务日志数量与请求数量有差异`);
  const durations = requests.map(r => r.durationMs).sort((a, b) => a - b);
  const percentile = fraction => durations[Math.max(0, Math.ceil(durations.length * fraction) - 1)];
  groups.push({ scenario: data.cases.find(c => c.name.startsWith(prefix))?.name, requests: requests.length,
    success: requests.filter(r => r.status >= 200 && r.status < 300).length, conflict: requests.filter(r => r.status === 409).length,
    exhausted: requests.filter(r => r.status === 503).length, other: requests.filter(r => !(r.status >= 200 && r.status < 300) && ![409,503].includes(r.status)).length,
    serializationAborts: logs.reduce((sum, r) => sum + r.transaction.serializationAborts, 0),
    deadlocks: logs.reduce((sum, r) => sum + r.transaction.deadlocks, 0),
    retries: logs.reduce((sum, r) => sum + r.transaction.retries, 0),
    p50Ms: percentile(.5), p95Ms: percentile(.95), maxMs: durations.at(-1) });
}
const summary = { layer, testFile, browserFile, environment: data.environment, cases: data.cases.length,
  passed: data.cases.filter(c => c.passed).length, failed: data.cases.filter(c => !c.passed).length,
  browserPassed: browser ? (layer === '第三层' ? browser.passed === true : browser.results?.some(r => r.scenario && r.passed) === true) && browser.browserErrors.length === 0 : null,
  statusCounts: data.requests.reduce((counts, r) => ({ ...counts, [r.status]: (counts[r.status] ?? 0) + 1 }), {}),
  browserResults: browser?.results?.filter(r => r.scenario) ?? [], concurrency: groups };
await writeFile(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
