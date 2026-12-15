// Prove the generated artwork actually loads inside the LIVE Mosaic
// webview, and that it is painted - not merely present in the DOM.
//
// A background-image that 404s is invisible, and the renderer would still
// look "fine" in a text dump. So this checks:
//   1. the image requests resolve (naturalWidth > 0, complete === true)
//   2. the computed background-image on each layer names a real file
//   3. the layer is actually visible (non-zero size, not fully transparent)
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

// Watch the network directly. The page's own performance API does not
// record CSS background images inside the Mosaic webview, so the only
// trustworthy answer to "which bytes did the renderer actually pull?" comes
// from the Network domain.
async function artworkRequests(wsUrl) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const seen = new Set();
    let seq = 0;
    const send = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params }));
    const finish = () => { clearTimeout(timer); try { ws.close(); } catch { } resolve([...seen]); };
    const timer = setTimeout(finish, 12000);
    ws.addEventListener('open', () => {
      send('Network.enable');
      send('Runtime.evaluate', { expression: 'location.reload()' });
    });
    ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.method !== 'Network.responseReceived') return;
      const url = m.params?.response?.url || '';
      if (!url.endsWith('.webp') && !url.endsWith('.png')) return;
      seen.add(url.split('/').pop());
    });
    ws.addEventListener('error', finish);
  });
}

const ts = await targets();
const webview = ts.find((t) => (t.url || '').includes('mosaic-addon://charter'));
if (!webview) { console.error('The Charter webview is not mounted.'); process.exit(1); }

console.log('=== THE ARTWORK, IN THE LIVE WEBVIEW ===');
const art = await evalIn(webview.webSocketDebuggerUrl, `(async () => {
  const files = ['assets/hero.webp', 'assets/hero.png', 'assets/panel.webp', 'assets/panel.png', 'assets/seal.webp', 'assets/seal.png'];
  const loaded = [];
  for (const f of files) {
    const ok = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ f, ok: true, w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve({ f, ok: false, w: img.naturalWidth, h: img.naturalHeight });
      img.src = f + '?probe=' + Date.now();
    });
    loaded.push(ok);
  }

  // The stat cards live on the Dashboard view. If another view is active
  // they are display:none, so their box is 0x0 and every layout assertion
  // below would fail for the wrong reason. Switch to the Dashboard first.
  // The overview view holds the stat cards. Select it by its tab, falling
  // back to the first tab if the name ever changes - the point is that the
  // cards must be LAID OUT, not which view happens to hold them.
  const dashTab = document.querySelector('.tab[data-view="overview"]')
    || document.querySelector('.tab');
  if (dashTab) {
    dashTab.click();
    await new Promise((r) => setTimeout(r, 500));
  }

  // Which elements carry a background image, and are they visible?
  const layers = [];
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (!cs.backgroundImage || cs.backgroundImage === 'none') continue;
    const r = el.getBoundingClientRect();
    layers.push({
      sel: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : ''),
      image: cs.backgroundImage.slice(0, 130),
      size: cs.backgroundSize,
      blend: cs.backgroundBlendMode,
      w: Math.round(r.width), h: Math.round(r.height),
      visible: r.width > 0 && r.height > 0 && cs.opacity !== '0' && cs.visibility !== 'hidden',
    });
  }

  // The heading gradient clip, and the panel blur.
  const h1 = document.querySelector('h1, .brand-title, [class*="brand"] h1');
  const h1cs = h1 ? getComputedStyle(h1) : null;
  // Select the actual card, not the ".cards" CONTAINER: a [class*="card"]
  // selector matches "cards" first, and the container has no blur.
  const card = document.querySelector('.card');
  const cardcs = card ? getComputedStyle(card) : null;
  const statCards = [...document.querySelectorAll('.card')].map((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter,
      bg: cs.backgroundColor.slice(0, 60),
      w: Math.round(r.width), h: Math.round(r.height),
    };
  });

  // Which asset files were actually requested over the wire. This is what
  // settles whether the renderer is using the small WebP or quietly pulling
  // the 1.6 MB PNG as well.
  const requested = performance.getEntriesByType('resource')
    .map((e) => e.name)
    .filter((n) => n.endsWith('.webp') || n.endsWith('.png'))
    .map((n) => n.split('/').pop().split('?')[0]);

  return {
    loaded,
    requested: [...new Set(requested)],
    layers,
    heading: h1 ? { text: (h1.textContent||'').trim().slice(0,60), bgImage: h1cs.backgroundImage.slice(0,130), clip: h1cs.webkitBackgroundClip || h1cs.backgroundClip, color: h1cs.color } : null,
    card: card ? { backdrop: cardcs.backdropFilter || cardcs.webkitBackdropFilter, bg: cardcs.backgroundColor.slice(0,60), border: cardcs.borderColor } : null,
    statCards,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  };
})()`);
console.log(JSON.stringify(art, null, 1));

console.log('\n=== CHECKS ===');
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  ok ? pass++ : fail++;
};
for (const l of art.loaded) {
  check(`image ${l.f} loads`, l.ok, l.ok ? `${l.w}x${l.h}` : 'failed to load');
}
const artLayers = art.layers.filter((l) => l.image.includes('url('));
check('a background layer uses a generated image', artLayers.length > 0, `${artLayers.length} image layers`);
check('every image layer is visible', artLayers.every((l) => l.visible), artLayers.map((l) => `${l.sel} ${l.w}x${l.h}`).join(' | '));

// A comma-separated list of url()s in background-image is NOT a fallback:
// the browser paints EVERY one of them as its own layer. So the backdrop
// must carry exactly ONE image layer - two means the 1.6 MB PNG is being
// drawn on top of the WebP and the size saving is being thrown away.
const topLevelLayers = (s) => {
  let depth = 0, parts = 1;
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) parts++;
  }
  return parts;
};
const maxImageLayers = Math.max(0, ...artLayers.map((l) =>
  topLevelLayers(l.image) - (l.image.startsWith('linear-gradient') ? 1 : 0)));
check('no background paints the same artwork twice', maxImageLayers <= 1, `max ${maxImageLayers} image layers in one element`);

// And the bytes on the wire must be the small ones. This is measured from
// the Network domain, not from the page's resource timing, which does not
// record CSS background images inside the Mosaic webview.
const wire = await artworkRequests(webview.webSocketDebuggerUrl);
const webpFetched = wire.filter((n) => n.endsWith('.webp'));
const bigPngFetched = wire.filter((n) => /^(hero|panel)\.png$/.test(n));
check('the renderer fetches the WebP artwork', webpFetched.length > 0, `webp: ${webpFetched.join(', ') || 'none'}`);
check('the renderer does not pull the large PNG backdrops', bigPngFetched.length === 0, `large png on the wire: ${bigPngFetched.join(', ') || 'none'}`);
if (art.heading) check('the heading uses a gradient text clip', /text/.test(art.heading.clip || ''), `clip=${art.heading.clip}`);
if (art.card) check('the panel uses a backdrop blur', /blur/.test(art.card.backdrop || ''), art.card.backdrop);
check('every stat card is blurred and laid out', art.statCards.length > 0 && art.statCards.every((c) => /blur/.test(c.backdrop || '') && c.w > 0 && c.h > 0), `${art.statCards.length} cards, widths ${[...new Set(art.statCards.map((c) => c.w))].join('/')}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
