// Select the Charter tab in the live Mosaic UI and prove the webview mounts.
//
// A registered add-on with an activated tab is not yet a MOUNTED one: the
// webview is created when the tab view is actually rendered. So this clicks
// the tab the way the user would, then waits for the webview target and
// checks the renderer inside it really ran.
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

// Find the tab element and click it.
const click = await evalIn(app.webSocketDebuggerUrl, `(() => {
  const cands = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      const txt = (el.textContent || '').trim();
      const attrs = ((el.getAttribute && el.getAttribute('data-tab-id')) || '')
        + '|' + ((el.getAttribute && el.getAttribute('data-addon-id')) || '')
        + '|' + ((el.getAttribute && el.getAttribute('id')) || '');
      if (attrs.includes('charter') || (txt === 'Charter' && el.children.length <= 3)) {
        cands.push({
          tag: el.tagName,
          attrs,
          txt: txt.slice(0, 40),
          cls: (el.getAttribute && el.getAttribute('class') || '').slice(0, 90),
        });
      }
    }
  };
  walk(document);
  // Click the most specific match.
  let clicked = null;
  for (const el of document.querySelectorAll('[data-tab-id*="charter"], [data-addon-id="charter"]')) {
    el.click();
    clicked = el.outerHTML.slice(0, 160);
    break;
  }
  if (!clicked) {
    // Fall back to a text match on a button-ish element.
    for (const el of document.querySelectorAll('button, [role="tab"], a, li, div')) {
      if ((el.textContent || '').trim() === 'Charter') {
        el.click();
        clicked = el.outerHTML.slice(0, 160);
        break;
      }
    }
  }
  return { candidates: cands.slice(0, 8), clicked };
})()`);
console.log('=== TAB CLICK ===');
console.log(JSON.stringify(click, null, 1));

await new Promise((r) => setTimeout(r, 3500));

const ts2 = await targets();
console.log('\n=== TARGETS AFTER CLICK ===');
for (const t of ts2) console.log(`  ${t.type.padEnd(8)} ${t.title} | ${t.url}`);

const webview = ts2.find((t) => (t.url || '').includes('mosaic-addon://charter'));
if (!webview) {
  console.log('\nThe Charter webview did not mount.');
  process.exit(1);
}

console.log('\n=== THE CHARTER RENDERER, LIVE ===');
const inner = await evalIn(webview.webSocketDebuggerUrl, `(() => ({
  title: document.title,
  url: location.href,
  hasBrand: !!document.querySelector('.brand-title, [class*="brand"]'),
  tabCount: document.querySelectorAll('[data-tab], .tab, nav button').length,
  sectionCount: document.querySelectorAll('section').length,
  bodyLength: document.body.innerText.trim().length,
  firstText: document.body.innerText.trim().slice(0, 260),
  bgImage: (() => {
    const el = document.querySelector('.backdrop, .hero, [class*="hero"]');
    return el ? getComputedStyle(el).backgroundImage.slice(0, 160) : null;
  })(),
  bgColor: getComputedStyle(document.body).backgroundColor,
  errors: window.__charterErrors || null,
}))()`);
console.log(JSON.stringify(inner, null, 1));

console.log('\n=== RENDERER CONSOLE ERRORS ===');
const errs = await evalIn(webview.webSocketDebuggerUrl, `(() => {
  const out = [];
  const orig = console.error;
  return { hasErrorHook: typeof window.__charterErrors !== 'undefined', out };
})()`);
console.log(JSON.stringify(errs));
