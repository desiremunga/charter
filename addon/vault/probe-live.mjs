// Probe the LIVE MCP server for its real tool list. No parsing of source text.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER = path.join(ROOT, 'addon', 'mcp', 'server.js');
const API = process.env.CHARTER_API || 'http://127.0.0.1:4520';

const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env, CHARTER_API: API },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
const pending = new Map();
child.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});
child.stderr.on('data', (d) => process.stderr.write(`[mcp stderr] ${d}`));

let nextId = 1;
function send(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${method} timed out`)), 20000);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

const init = await send('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'charter-vault-probe', version: '1.0.0' },
});
const tools = await send('tools/list', {});

console.log('=== HANDSHAKE ===');
console.log(JSON.stringify(init.result?.serverInfo || init.result || {}, null, 1));
const list = tools.result?.tools || [];
console.log(`=== LIVE TOOL LIST (${list.length} tools) ===`);
for (const t of list) {
  const props = Object.entries(t.inputSchema?.properties || {}).map(([k, v]) => {
    const req = (t.inputSchema?.required || []).includes(k) ? '*' : '';
    return `${k}${req}:${v.type}`;
  });
  console.log(`- ${t.name}(${props.join(', ')})`);
}
console.log('=== TOOL NAMES ONLY ===');
console.log(JSON.stringify(list.map((t) => t.name)));

// Live API surface
console.log('=== LIVE API ROUTES (from the running service) ===');
const api = await fetch(`${API}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
console.log(JSON.stringify(api, null, 1));

child.kill();
process.exit(0);
