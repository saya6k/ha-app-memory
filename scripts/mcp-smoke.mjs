// Full-container smoke test: exercises the MCP endpoint end to end against the
// real local embedding sidecar (no mocks anywhere in this path).
import { readFileSync } from 'node:fs';

const URL = 'http://127.0.0.1:8099/mcp';
// Runs inside the container, which wrote it on start; in Home Assistant only
// the discovered MCP entry holds it.
const TOKEN = readFileSync('/data/mcp_token', 'utf8').trim();
let failures = 0;

function post(method, params, authorization = `Bearer ${TOKEN}`) {
  return fetch(URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
}

async function rpc(method, params) {
  const res = await post(method, params);
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  // Streamable HTTP may answer as SSE; take the last data: line.
  const line = text.includes('data:')
    ? text.split('\n').filter((l) => l.startsWith('data:')).pop().slice(5).trim()
    : text;
  const json = JSON.parse(line);
  if (json.error) throw new Error(`RPC error: ${JSON.stringify(json.error)}`);
  return json.result;
}

function check(label, ok, detail = '') {
  console.log(`  [${ok ? 'OK ' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
}

const content = (r) => JSON.parse(r.content[0].text);

console.log('\n=== 0. only the token gets in ===');
for (const [label, authorization] of [
  ['no token', ''],
  ['wrong token', 'Bearer wrong'],
]) {
  const res = await post('tools/list', {}, authorization);
  check(`${label} is refused with 401`, res.status === 401, `HTTP ${res.status}`);
}

console.log('\n=== 0. initialize (serverInfo.name) ===');
const info = await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'smoke', version: '1' },
});
console.log('  ', JSON.stringify(info.serverInfo));
check('server name is "Memory"', info.serverInfo?.name === 'Memory', String(info.serverInfo?.name));

console.log('\n=== 1. tools/list ===');
const tools = (await rpc('tools/list', {})).tools.map((t) => t.name).sort();
console.log('  ', tools.join(', '));
check('6 tools exposed', tools.length === 6, `got ${tools.length}`);

console.log('\n=== 2. save (실제 로컬 임베딩) ===');
const saved = content(
  await rpc('tools/call', {
    name: 'save',
    arguments: { content: '사용자가 가장 좋아하는 프로그래밍 언어는 타입스크립트다.', tags: ['pref'] },
  }),
);
console.log('  ', JSON.stringify(saved));
check('returned an id', typeof saved.id === 'string' && saved.id.length > 0);

await rpc('tools/call', {
  name: 'save',
  arguments: { content: '내일 서울 날씨는 비가 오고 최고기온은 24도다.', tags: ['weather'] },
});

console.log('\n=== 3. get ===');
const got = content(await rpc('tools/call', { name: 'get', arguments: { id: saved.id } }));
check('round-trips content', got.content.includes('타입스크립트'), got.content);

console.log('\n=== 4. search (의미 기반 검색) ===');
const found = content(
  await rpc('tools/call', { name: 'search', arguments: { query: 'what language do I like to code in?' } }),
);
console.log('  ', JSON.stringify(found).slice(0, 400));
const top = found.results?.[0] ?? found[0];
check(
  'cross-lingual semantic hit ranks first',
  top && JSON.stringify(top).includes('타입스크립트'),
  top ? JSON.stringify(top).slice(0, 120) : 'no results',
);

console.log('\n=== 5. similar ===');
const sim = content(await rpc('tools/call', { name: 'similar', arguments: { id: saved.id } }));
const simStr = JSON.stringify(sim);
check('excludes self', !simStr.includes(saved.id), simStr.slice(0, 160));

console.log('\n=== 6. delete ===');
await rpc('tools/call', { name: 'delete', arguments: { id: saved.id } });
// A tool that throws surfaces as an error *result* (isError), not a JSON-RPC error.
const after = await rpc('tools/call', { name: 'get', arguments: { id: saved.id } });
check(
  'deleted fact is gone (explicit error result, not silent success)',
  after.isError === true,
  JSON.stringify(after).slice(0, 160),
);

console.log('\n=== 7. manuals in the one search (smoke.sh mounts test/fixtures as /share/manuals) ===');
// Indexing runs in the background after startup, one file at a time, so wait
// until the manual being asked about is in the results — the other fixture may
// be indexed, and found, first.
const findManual = async (query, title) => {
  let hits = [];
  for (let i = 0; i < 60; i++) {
    hits = content(
      await rpc('tools/call', { name: 'search', arguments: { query, limit: 5 } }),
    ).filter((h) => h.type === 'manual');
    if (hits.some((h) => h.title === title)) return hits;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return hits;
};

const pdfHits = await findManual('What does error E3 mean on the washer?', 'washer-ko');
console.log('  ', JSON.stringify(pdfHits).slice(0, 300));
check(
  'cross-lingual PDF manual hit lands on the right page',
  pdfHits[0]?.title === 'washer-ko' && pdfHits[0]?.page === 2 && pdfHits[0]?.content.includes('배수 필터'),
  pdfHits[0] ? `${pdfHits[0].title} p.${pdfHits[0].page}` : 'no results',
);

const mdHits = await findManual('How do I empty the water tank on the dryer?', 'dryer-ko');
console.log('  ', JSON.stringify(mdHits).slice(0, 300));
check(
  'cross-lingual Markdown manual hit lands on the right section',
  mdHits[0]?.title === 'dryer-ko' && mdHits[0]?.section === '물통 비우기',
  mdHits[0] ? `${mdHits[0].title} / ${mdHits[0].section}` : 'no results',
);

console.log(`\n===== ${failures === 0 ? '전부 통과' : failures + '건 실패'} =====`);
process.exit(failures ? 1 : 0);
