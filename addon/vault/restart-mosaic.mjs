// Restart Mosaic Companion cleanly, with the SAME flags it was launched
// with, so it re-reads addon-state.json and mounts the add-ons registered
// after the last start.
//
// The close goes through CDP Browser.close, which is a clean shutdown - the
// app flushes its own state on the way out, so nothing is lost. The relaunch
// uses the exact exe and flags observed from the live process.
//
// Usage: node addon/vault/restart-mosaic.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CDP = Number(process.env.MOSAIC_CDP_PORT || 9333);
const EXE = 'C:\\Users\\User\\AppData\\Local\\mosaic-companion\\app-0.1.14\\mosaic-companion.exe';

async function cdpBrowserClose() {
  try {
    const res = await fetch(`http://127.0.0.1:${CDP}/json/version`, { signal: AbortSignal.timeout(2000) });
    const v = await res.json();
    await new Promise((resolve) => {
      const ws = new WebSocket(v.webSocketDebuggerUrl);
      const t = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, 5000);
      ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
      ws.addEventListener('message', () => { clearTimeout(t); try { ws.close(); } catch {} resolve(); });
      ws.addEventListener('error', () => { clearTimeout(t); resolve(); });
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function waitForCdp(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP}/json/version`, { signal: AbortSignal.timeout(1200) });
      if (res.ok) return await res.json();
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 900));
  }
  return null;
}

if (!fs.existsSync(EXE)) {
  console.error(`Executable not found: ${EXE}`);
  process.exit(1);
}

console.log('1. closing Mosaic over CDP...');
console.log('  ', JSON.stringify(await cdpBrowserClose()));

// Give it time to exit and release the single-instance lock.
await new Promise((r) => setTimeout(r, 4000));

console.log('2. relaunching with --remote-debugging-port=' + CDP);
const child = spawn(EXE, [`--remote-debugging-port=${CDP}`], {
  detached: true,
  stdio: 'ignore',
});
child.unref();
console.log(`   launched pid ${child.pid}`);

console.log('3. waiting for the CDP endpoint...');
const v = await waitForCdp();
if (!v) {
  console.error('   the CDP endpoint did not come up in time');
  process.exit(1);
}
console.log(`   up: ${v.Browser}`);

// The renderer target registers a moment after the endpoint opens.
await new Promise((r) => setTimeout(r, 3500));

const list = await fetch(`http://127.0.0.1:${CDP}/json`).then((r) => r.json()).catch(() => []);
console.log('4. targets:');
for (const t of list) console.log(`     ${t.type.padEnd(8)} ${t.title} | ${t.url}`);
console.log('\nMosaic restarted.');
