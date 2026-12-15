// After a Mosaic restart, verify the Charter MCP plugin reconnected, and
// capture a screenshot of the live Charter tab.
//
// The MCP handshake is proven by the TOOL LIST, not by a state field: a
// connected server is the one that serves tools.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = Number(process.env.MOSAIC_CDP_PORT || 9333);
// Default to the repository's docs/ folder so a verification run does not
// litter the working tree with an untracked screenshot at the repo root.
const OUT =
  process.env.SHOT_OUT ||
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'screenshot-charter-tab.png');

async function targets() {
  for (const ep of ['/json', '/json/list']) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP}${ep}`, { signal: AbortSignal.timeout(1500) });
      const t = await res.json();
      if (Array.isArray(t) && t.length) return t;
    } catch { /* next */ }
  }
  return [];
}

async function cdpCall(wsUrl, method, params) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = Math.floor(Math.random() * 1e9);
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`${method} timed out`)); }, 30000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id, method, params })));
    ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== id) return;
      clearTimeout(t); try { ws.close(); } catch {}
      if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result);
    });
    ws.addEventListener('error', () => { clearTimeout(t); reject(new Error(`${method}: socket error`)); });
  });
}

async function evalIn(wsUrl, expression) {
  const r = await cdpCall(wsUrl, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'threw');
  return r.result?.value;
}

const ts = await targets();
const app = ts.find((t) => t.type === 'page' && (t.url || '').includes('app.asar'));
const webview = ts.find((t) => (t.url || '').includes('mosaic-addon://charter'));

console.log('=== MCP PLUGIN STATE AFTER RESTART ===');
const mcp = await evalIn(app.webSocketDebuggerUrl, `(async () => {
  const api = window.electronAPI.mcpAPI;
  const servers = await api.listServers();
  const charter = (servers || []).find(s => JSON.stringify(s).toLowerCase().includes('charter'));
  let tools = null;
  try {
    const t = await api.listTools(charter && charter.name ? charter.name : 'charter');
    tools = t;
  } catch (e) { tools = { error: String(e) }; }
  return {
    serverCount: (servers || []).length,
    serverNames: (servers || []).map(s => s.name || s.id || JSON.stringify(s).slice(0, 60)),
    charter: charter || null,
    tools,
  };
})()`);
console.log(JSON.stringify(mcp, null, 1).slice(0, 3000));

if (webview) {
  console.log('\n=== SCREENSHOT ===');
  const shot = await cdpCall(webview.webSocketDebuggerUrl, 'Page.captureScreenshot', { format: 'png' });
  if (shot && shot.data) {
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
    const size = fs.statSync(OUT).size;
    console.log(`written: ${OUT} (${size} bytes)`);
  } else {
    console.log('no screenshot data');
  }
}
