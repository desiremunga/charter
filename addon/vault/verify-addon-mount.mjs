// Verify the Charter add-on is REGISTERED and MOUNTED in the live Mosaic
// app after a restart.
//
// Registered != mounted. A registered add-on appears in the add-on list and
// in the tab list; a MOUNTED one has a live webview target with the right
// src, and its renderer actually runs (a non-zero title, a document with
// content).
import fs from 'node:fs';

const CDP = Number(process.env.MOSAIC_CDP_PORT || 9333);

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
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`${method} timed out`)); }, 20000);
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
if (!app) { console.error('No Mosaic app page target.'); process.exit(1); }

const state = await evalIn(app.webSocketDebuggerUrl, `(async () => {
  const a = window.electronAPI.addons;
  const all = await a.list();
  const charter = (all || []).find(x => x.id === 'charter');
  const tabs = await a.listTabs();
  const charterTab = (tabs || []).find(t => t.addonId === 'charter');
  const views = [...document.querySelectorAll('webview')].map(v => v.getAttribute('src'));
  return {
    totalAddons: (all || []).length,
    charter,
    charterTab,
    webviews: views,
    allTabs: (tabs || []).map(t => t.addonId),
  };
})()`);

console.log('=== ADD-ON REGISTRY ===');
console.log(`total add-ons: ${state.totalAddons}`);
console.log('charter entry:', JSON.stringify(state.charter, null, 1));
console.log('\n=== TAB ===');
console.log(JSON.stringify(state.charterTab, null, 1));
console.log('\n=== WEBVIEWS (mounted) ===');
console.log(JSON.stringify(state.webviews, null, 1));
console.log('\n=== ALL TAB IDS ===');
console.log(state.allTabs.join(', '));

// If it is not mounted yet, activate it.
if (!state.webviews.some((v) => v && v.includes('charter'))) {
  console.log('\nnot mounted -> activating...');
  const act = await evalIn(app.webSocketDebuggerUrl, `(async () => {
    try { return { r: await window.electronAPI.addons.activate('charter') }; }
    catch (e) { return { error: String(e) }; }
  })()`);
  console.log(JSON.stringify(act, null, 1));
  await new Promise((r) => setTimeout(r, 3000));
  const ts2 = await targets();
  console.log('\ntargets after activation:');
  for (const t of ts2) console.log(`  ${t.type.padEnd(8)} ${t.title} | ${t.url}`);
}
