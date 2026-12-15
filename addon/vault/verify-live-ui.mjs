/**
 * LIVE UI VERIFIER — drives the real renderer inside the running Mosaic app.
 *
 * Unlike the other verifiers in this folder, this one is not a static or
 * API-level check: it clicks the real Issue form and the real simulation
 * panel in the live webview over CDP, and asserts that the service's ledger
 * actually grew as a result. It proves the product works for a user, not
 * that its parts exist.
 *
 * It needs the Charter tab open in Mosaic. Run:
 *
 *   node addon/vault/verify-live-ui.mjs
 *
 * IMPORTANT: Mosaic serves the add-on from an INSTALLED COPY
 * (%APPDATA%\mosaic-companion\addons\charter), not from this repository.
 * Re-run `node addon/scripts/install-addon.js` after editing the renderer,
 * then reload the Charter tab, or this verifier will test stale code.
 */

const CDP = Number(process.env.MOSAIC_CDP_PORT || 9333);
const SERVICE = process.env.CHARTER_SERVICE_URL || 'http://127.0.0.1:4520';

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

function evalIn(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = Math.floor(Math.random() * 1e9);
    const t = setTimeout(() => { try { ws.close(); } catch { /* */ } reject(new Error('timed out')); }, 40000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({
      id, method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true },
    })));
    ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id !== id) return;
      clearTimeout(t); try { ws.close(); } catch { /* */ }
      if (m.error) reject(new Error(m.error.message));
      else if (m.result?.exceptionDetails) {
        reject(new Error(m.result.exceptionDetails.exception?.description || 'threw'));
      } else resolve(m.result?.result?.value);
    });
    ws.addEventListener('error', () => { clearTimeout(t); try { ws.close(); } catch { /* */ } reject(new Error('socket error')); });
  });
}

let pass = 0, fail = 0;
const failures = [];
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; failures.push(`${name}  ${extra}`); console.log('  FAIL', name, extra); }
};

const list = await targets();
const charterTarget = list.find((t) => (t.url || '').includes('mosaic-addon://charter'));
if (!charterTarget) {
  console.log('FAIL: the Charter webview is not open');
  process.exit(1);
}
const WS = charterTarget.webSocketDebuggerUrl;

/* ---------------------------------------------------------------- issuer */
const inventory = await (await fetch(`${SERVICE}/api/inventory`)).json();
const ISSUER = inventory.issuerDid;
if (!ISSUER) {
  console.log('FAIL: the service did not report an issuer DID');
  process.exit(1);
}
console.log('issuer:', ISSUER);

/* --------------------------------------------------------------- ledger */
const ledgerCount = async () => {
  const r = await (await fetch(`${SERVICE}/api/charters`)).json();
  return r.count ?? 0;
};
const beforeCount = await ledgerCount();

/* ----------------------------------------------------------- 1. issue */
const issued = JSON.parse(await evalIn(WS, `(async () => {
  const set = (sel, v) => {
    const el = document.querySelector(sel);
    if (!el) return 'missing ' + sel;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  };
  const errs = [];
  // Go to the Issue view first, so the form is laid out and its handlers
  // are attached.
  const tab = document.querySelector('.tab[data-view="issue"]');
  if (tab) tab.click();
  await new Promise(r => setTimeout(r, 400));

  errs.push(set('#f-principal', ${JSON.stringify(ISSUER)}));
  errs.push(set('#f-scope', 'mcp://tool/live-ui-probe/**'));
  errs.push(set('#f-amount', '100'));
  errs.push(set('#f-currency', 'USDC'));
  errs.push(set('#f-maxcalls', '7'));
  errs.push(set('#f-ttl', '3600'));
  document.querySelector('#btn-new-delegatee').click();
  await new Promise(r => setTimeout(r, 1200));
  errs.push(set('#f-label', 'live-ui-probe'));
  document.querySelector('#btn-issue').click();
  for (let i = 0; i < 120; i++) {
    await new Promise(r => setTimeout(r, 250));
    const el = document.querySelector('#issue-result');
    if (el && !el.classList.contains('result-empty') && el.innerText.trim().length > 0) {
      return JSON.stringify({ text: el.innerText, ok: true, errs });
    }
  }
  return JSON.stringify({ ok: false, text: document.querySelector('#issue-result')?.innerText ?? '', errs });
})()`));

console.log('\nISSUING');
check('the issue form produced a result in the live UI', issued.ok === true, String(issued.text).slice(0, 220));

// The delegation id of the charter THIS run issued. It is needed below,
// because the ledger is append-only: a picker that is matched on the scope
// alone finds every charter this gate has ever issued, and the oldest ones
// have expired. Simulating against those proves nothing and looks like a
// product fault when the product is right to refuse them.
const issuedId = (String(issued.text).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0] || '';
check('the issue result carries a full delegation id', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(issuedId), issuedId || String(issued.text).slice(0, 260));
check('no form control was missing', (issued.errs ?? []).every((e) => e === null), JSON.stringify(issued.errs));
check('the UI result shows the scope that was typed', /live-ui-probe/.test(String(issued.text)), String(issued.text).slice(0, 260));
check('the UI result shows the delegation id', /delegation/i.test(String(issued.text)), String(issued.text).slice(0, 260));

/* -------------------------------------------------- 2. the ledger grew */
console.log('\nLEDGER');
const afterCount = await ledgerCount();
check('the ledger grew by exactly one charter', afterCount === beforeCount + 1, `${beforeCount} -> ${afterCount}`);

const rendered = await evalIn(WS, `(async () => {
  const src = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
  let scriptText = '';
  for (const s of src) {
    try { scriptText += await (await fetch(s)).text(); } catch (e) { scriptText += 'ERR ' + e.message; }
  }
  return JSON.stringify({
    hasScope: document.body.innerText.includes('live-ui-probe'),
    scripts: src,
    servedHasCostCurrency: scriptText.includes('costCurrency'),
    servedLength: scriptText.length,
  });
})()`);
const renderedJson = JSON.parse(rendered);
check('the new charter appears in the rendered UI', renderedJson.hasScope === true, rendered);
console.log('  renderer scripts:', JSON.stringify(renderedJson.scripts));
check('the SERVED renderer carries the currency fix', renderedJson.servedHasCostCurrency === true, JSON.stringify(renderedJson).slice(0, 400));

/* --------------------------------------- 3. the simulation panel works */
console.log('\nSIMULATION (live UI)');

// The charter select is populated from the service; pick the probe charter
// by its label, then describe an in-scope call WITH its cost and currency.
const sim = JSON.parse(await evalIn(WS, `(async () => {
  const set = (sel, v) => {
    const el = document.querySelector(sel);
    if (!el) return 'missing ' + sel;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  };
  const errs = [];
  const tab = document.querySelector('.tab[data-view="simulate"]');
  if (tab) tab.click();
  await new Promise(r => setTimeout(r, 500));

  const sel = document.querySelector('#s-charter');
  if (!sel) return JSON.stringify({ ok: false, errs: ['missing #s-charter'] });
  const opts = [...sel.options].map(o => ({ v: o.value, t: o.textContent }));
  const probe = opts.find(o => o.v === ${JSON.stringify(issuedId)});
  if (!probe) return JSON.stringify({ ok: false, errs: ['the charter this run issued is not in the picker'], opts: opts.slice(0, 8) });
  if (/expired|revoked/i.test(probe.t)) return JSON.stringify({ ok: false, errs: ['the charter this run issued is already dead: ' + probe.t], opts: opts.slice(0, 8) });
  errs.push(set('#s-charter', probe.v));
  errs.push(set('#s-method', 'POST'));
  errs.push(set('#s-uri', 'mcp://tool/live-ui-probe/charge'));
  errs.push(set('#s-cost', '5'));
  errs.push(set('#s-currency', 'USDC'));
  document.querySelector('#btn-simulate').click();
  for (let i = 0; i < 80; i++) {
    await new Promise(r => setTimeout(r, 250));
    const el = document.querySelector('#simulate-result');
    if (el && !el.classList.contains('result-empty') && el.innerText.trim().length > 0) {
      return JSON.stringify({ ok: true, text: el.innerText, errs, opts });
    }
  }
  return JSON.stringify({ ok: false, text: document.querySelector('#simulate-result')?.innerText ?? '', errs });
})()`));

check('the simulation panel produced a verdict', sim.ok === true, String(sim.text).slice(0, 220));
check('no simulation control was missing', (sim.errs ?? []).every((e) => e === null), JSON.stringify(sim.errs));
check('an in-scope call with its cost is ALLOWED', /Allowed/i.test(String(sim.text)), String(sim.text).slice(0, 260));

/* ------------------------------- 4. an out-of-scope call is refused */
const denied = JSON.parse(await evalIn(WS, `(async () => {
  const set = (sel, v) => {
    const el = document.querySelector(sel);
    if (!el) return 'missing ' + sel;
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  };
  const errs = [];
  errs.push(set('#s-uri', 'mcp://tool/somewhere-else/charge'));
  errs.push(set('#s-cost', '5'));
  document.querySelector('#btn-simulate').click();
  await new Promise(r => setTimeout(r, 1200));
  const el = document.querySelector('#simulate-result');
  return JSON.stringify({ text: el?.innerText ?? '', errs });
})()`));
check('an out-of-scope call is REFUSED in the UI', /Refused/i.test(String(denied.text)), String(denied.text).slice(0, 260));
check('the refusal names the rule that refused it', /scope_violation/.test(String(denied.text)), String(denied.text).slice(0, 260));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) for (const f of failures) console.log(`  FAILED: ${f}`);
process.exit(fail ? 1 : 0);
