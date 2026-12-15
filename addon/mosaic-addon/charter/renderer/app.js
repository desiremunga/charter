/*
 * Charter — add-on renderer.
 *
 * The renderer is a view. It holds no authority of its own: every action
 * goes to the local service, which is the single implementation of the
 * rules. That means the assistant (through MCP) and this page can never
 * disagree about what a charter authorises.
 *
 * config.js publishes the API base URL, because the renderer cannot read
 * process env.
 */

(() => {
  'use strict';

  const CFG = window.CHARTER_ADDON_CONFIG || {};
  const API = (CFG.apiBaseUrl || 'http://127.0.0.1:4520').replace(/\/+$/, '');

  /** The last payload the server returned, so views can share it. */
  const state = {
    charters: [],
    inventory: null,
    tree: [],
    audit: [],
    lastCharter: null,
  };

  const $ = (id) => document.getElementById(id);
  const el = (sel) => document.querySelector(sel);

  /* ------------------------------------------------------------------ net */

  async function api(path, opts = {}) {
    const res = await fetch(`${API}${path}`, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let payload;
    try {
      payload = await res.json();
    } catch {
      throw new Error(`the service returned a non-JSON response (HTTP ${res.status})`);
    }
    if (!res.ok && payload?.error === undefined) {
      throw new Error(`the service returned HTTP ${res.status}`);
    }
    return payload;
  }

  /* ---------------------------------------------------------------- toast */

  let toastTimer = null;
  function toast(message, kind = '') {
    const t = $('toast');
    t.textContent = message;
    t.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, kind === 'copy' ? 12000 : 4200);
  }

  /* ---------------------------------------------------------------- copy */

  // The ledger shows the short id; other tools need the full one. Copy the
  // full delegation id so an operator never has to retype it.
  //
  // The clipboard API is the happy path but is refused in some webview
  // contexts, and execCommand is the older fallback. Neither may BLOCK the
  // renderer: a window.prompt() here would freeze the whole add-on tab, so
  // the last resort simply shows the id for the operator to select.
  async function copyId(value) {
    try {
      await navigator.clipboard.writeText(value);
      toast('Delegation id copied', 'ok');
      return;
    } catch {
      /* fall through to the legacy path */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        toast('Delegation id copied', 'ok');
        return;
      }
    } catch {
      /* fall through to the manual path */
    }
    toast(`Delegation id: ${value}`, 'copy');
  }

  /* ------------------------------------------------------------ formatting */
  const shortenDid = (did) => {
    if (!did) return '—';
    if (did.length <= 22) return did;
    return `${did.slice(0, 14)}…${did.slice(-8)}`;
  };

  const fmtTime = (unix) => {
    if (!unix) return '—';
    return new Date(unix * 1000).toLocaleString();
  };

  const fmtRelative = (unix) => {
    if (!unix) return '—';
    const delta = unix - Math.floor(Date.now() / 1000);
    const abs = Math.abs(delta);
    const units = [
      ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1],
    ];
    for (const [name, secs] of units) {
      if (abs >= secs || name === 'second') {
        const n = Math.round(abs / secs);
        return delta > 0 ? `in ${n} ${name}${n === 1 ? '' : 's'}` : `${n} ${name}${n === 1 ? '' : 's'} ago`;
      }
    }
    return '—';
  };

  const statusPill = (status) => {
    const map = { active: 'ok', delegated: 'violet', revoked: 'bad', expired: 'warn' };
    return `<span class="pill ${map[status] || ''}">${status}</span>`;
  };

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /**
   * Render a verdict into a result panel.
   *
   * The panels start life with class "result-empty" (dashed border, faint
   * centred placeholder text). Writing innerHTML alone leaves that class in
   * place, so the verdict ends up styled as an empty placeholder and the
   * panel still reads as empty to anything inspecting it. Clear the class
   * first, every time.
   */
  function setResult(id, html) {
    const el = $(id);
    if (!el) return;
    el.className = 'result';
    el.innerHTML = html;
  }

  /* ------------------------------------------------------------------ nav */

  function showView(name) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = $(`view-${name}`);
    if (target) target.classList.add('active');
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.view === name);
    });
    // Deep links from the hero.
    window.location.hash = name === 'overview' ? '' : name;
  }

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => showView(tab.dataset.view));
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.goto));
  });

  /* --------------------------------------------------------------- render */

  function renderStats() {
    const inv = state.inventory || {};
    const hero = $('hero-stats');
    hero.innerHTML = [
      ['violet', inv.total ?? 0, 'Charters'],
      ['green', inv.active ?? 0, 'Active'],
      ['amber', inv.revoked ?? 0, 'Revoked'],
      ['cyan', inv.delegated ?? 0, 'Delegated'],
    ].map(([cls, n, k]) => `
      <div class="hero-stat ${cls}">
        <div class="n">${n}</div>
        <div class="k">${k}</div>
      </div>`).join('');

    $('stat-cards').innerHTML = [
      ['violet', inv.total ?? 0, 'Total issued'],
      ['green', inv.active ?? 0, 'Active now'],
      ['amber', inv.expired ?? 0, 'Expired'],
      ['rose', inv.revoked ?? 0, 'Revoked'],
      ['cyan', inv.delegated ?? 0, 'Delegated children'],
      ['', inv.revocations ?? 0, 'Revocation records'],
    ].map(([cls, n, k]) => `
      <div class="card">
        <div class="k">${k}</div>
        <div class="v ${cls ? `c-${cls}` : ''}" ${cls ? `style="color:var(--${cls === 'violet' ? 'violet-soft' : cls})"` : ''}>${n}</div>
      </div>`).join('');
  }

  function renderCharters() {
    const tbody = $('charter-tbody');
    if (!state.charters.length) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="8">No charters yet — issue one from the Issue tab.</td></tr>';
      return;
    }
    tbody.innerHTML = state.charters.map((c) => {
      const b = c.boundaries || {};
      const bits = [];
      if (b.maxSpend) bits.push(`${b.maxSpend.amount} ${b.maxSpend.currency}`);
      if (b.maxCalls !== undefined) bits.push(`${b.maxCalls} calls`);
      if (b.allowedMethods?.length) bits.push(b.allowedMethods.join('/'));
      return `
        <tr>
          <td class="mono">
            <button class="copy-id" data-copy="${esc(c.delegationId)}" title="Copy the full delegation id (${esc(c.shortId)} is the short form shown here)">${esc(c.shortId)}</button>
          </td>
          <td>${statusPill(c.status)}</td>
          <td><span class="did" title="${esc(c.principal)}">${esc(shortenDid(c.principal))}</span></td>
          <td><span class="did" title="${esc(c.delegatee)}">${esc(shortenDid(c.delegatee))}</span></td>
          <td>${c.scope.map((s) => `<span class="scope-tag">${esc(s)}</span>`).join('')}</td>
          <td class="mono">${esc(bits.join(' · ') || '—')}</td>
          <td title="${esc(fmtTime(c.expiresAt))}">${esc(fmtRelative(c.expiresAt))}</td>
          <td class="row-actions">
            <button class="btn btn-ghost btn-sm" data-select="${esc(c.delegationId)}">Inspect</button>
            ${c.status === 'revoked' ? '' : `<button class="btn btn-danger btn-sm" data-revoke="${esc(c.delegationId)}" data-revoke-label="${esc(c.shortId)}">Revoke</button>`}
          </td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('[data-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.select;
        $('v-charter').value = id;
        $('s-charter').value = id;
        showView('verify');
        runVerify();
      });
    });

    tbody.querySelectorAll('[data-revoke]').forEach((btn) => {
      btn.addEventListener('click', () => askRevoke(btn.dataset.revoke, btn.dataset.revokeLabel));
    });

    // The ledger DISPLAYS the short id but other tools need the full one,
    // so make the displayed id copyable. (See the D9 note in the audit
    // report: the identifier an operator can see must be usable.)
    tbody.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => copyId(btn.dataset.copy));
    });
  }

  function fillCharterSelects() {
    for (const sel of ['v-charter', 's-charter']) {
      const node = $(sel);
      const current = node.value;
      const options = state.charters.map((c) => {
        const label = `${c.shortId} · ${c.status} · ${c.scope[0] || ''}${c.scope.length > 1 ? ` +${c.scope.length - 1}` : ''}`;
        return `<option value="${esc(c.delegationId)}">${esc(label)}</option>`;
      }).join('');
      node.innerHTML = `<option value="">— select a charter —</option>${options}`;
      if (current && state.charters.some((c) => c.delegationId === current)) {
        node.value = current;
      } else {
        // Default to the newest LIVE charter. The ledger is append-only, so
        // a long-running install fills the picker with grants that expired
        // or were revoked hours ago. Handing the operator one of those by
        // default produces a verdict that can only be "refused", which reads
        // like a fault in the product rather than in the choice. The status
        // is still printed on every option, so nothing is hidden.
        const live = state.charters.filter((c) => c.status === 'active');
        const newest = live.reduce((a, c) => (a === null || c.expiresAt > a.expiresAt ? c : a), null);
        if (newest) node.value = newest.delegationId;
      }
    }

    const parent = $('f-parent');
    const current = parent.value;
    const roots = state.charters.filter((c) => !c.parentDelegationId);
    parent.innerHTML = '<option value="">— none: this is a root charter —</option>'
      + roots.map((c) => `<option value="${esc(c.delegationId)}">${esc(c.shortId)} · ${esc(c.scope[0] || '')}</option>`).join('');
    if (current) parent.value = current;
  }

  function renderChain() {
    const host = $('chain-tree');
    if (!state.tree.length) {
      host.innerHTML = '<div class="result-empty">No delegation chains yet.</div>';
      return;
    }
    const node = (n, depth) => `
      <div class="chain-node ${depth === 0 ? 'root' : ''}" style="margin-left:${depth * 22}px">
        <div class="chain-node-head">
          <span class="mono">${esc(n.shortId)}</span>
          ${statusPill(n.status)}
          ${n.childCount ? `<span class="pill violet">${n.childCount} child${n.childCount === 1 ? '' : 'ren'}</span>` : ''}
          ${n.status === 'revoked' ? '' : `<button class="btn btn-danger btn-sm chain-revoke" data-revoke="${esc(n.delegationId)}" data-revoke-label="${esc(n.shortId)}">Revoke</button>`}
        </div>
        <div class="chain-node-meta">
          ${esc(n.scope.join(', '))}
          ${n.boundaries?.maxSpend ? ` · max ${n.boundaries.maxSpend.amount} ${n.boundaries.maxSpend.currency}` : ''}
        </div>
      </div>
      ${(n.children || []).map((c) => node(c, depth + 1)).join('')}`;
    host.innerHTML = state.tree.map((r) => node(r, 0)).join('');

    host.querySelectorAll('[data-revoke]').forEach((btn) => {
      btn.addEventListener('click', () => askRevoke(btn.dataset.revoke, btn.dataset.revokeLabel));
    });
  }

  function renderAudit() {
    const tbody = $('audit-tbody');
    if (!state.audit.length) {
      tbody.innerHTML = '<tr class="empty-row"><td colspan="3">Nothing recorded yet.</td></tr>';
      return;
    }
    tbody.innerHTML = state.audit.map((row) => {
      const { at, event, ...rest } = row;
      const detail = Object.entries(rest)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join('  ');
      return `<tr>
        <td class="mono" title="${esc(at)}">${esc(new Date(at).toLocaleTimeString())}</td>
        <td class="mono">${esc(event)}</td>
        <td class="mono">${esc(detail)}</td>
      </tr>`;
    }).join('');
  }

  function renderStatusPills() {
    const inv = state.inventory || {};
    const connected = state.connected;
    $('status-pills').innerHTML = `
      <span class="pill ${connected ? 'ok' : 'bad'}"><span class="dot"></span>${connected ? 'Service online' : 'Service offline'}</span>
      <span class="pill violet">${inv.total ?? 0} charters</span>
      <span class="pill info">port ${esc(String(CFG.port || 4520))}</span>`;
  }

  /* ----------------------------------------------------------------- load */

  async function load() {
    try {
      const [inv, charters, tree, audit] = await Promise.all([
        api('/api/inventory'),
        api('/api/charters'),
        api('/api/tree'),
        api('/api/audit?limit=120'),
      ]);
      state.connected = true;
      state.inventory = inv;
      state.charters = charters.charters || [];
      state.tree = tree.tree || [];
      state.audit = audit.rows || [];
    } catch (err) {
      state.connected = false;
      state.charters = [];
      state.tree = [];
      state.audit = [];
      renderStatusPills();
      renderCharters();
      renderChain();
      renderAudit();
      toast(`Cannot reach the Charter service at ${API} — ${err.message}`, 'bad');
      return;
    }
    renderStatusPills();
    renderStats();
    renderCharters();
    fillCharterSelects();
    renderChain();
    renderAudit();
  }

  /* ---------------------------------------------------------------- issue */

  async function runIssue() {
    const principal = $('f-principal').value.trim();
    const delegatee = $('f-delegatee').value.trim();
    const scope = $('f-scope').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const amountRaw = $('f-amount').value.trim();
    const currency = $('f-currency').value.trim();
    const maxCallsRaw = $('f-maxcalls').value.trim();
    const methods = $('f-methods').value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

    if (!principal) return toast('A principal DID is required.', 'bad');
    if (!delegatee) return toast('A delegatee DID is required.', 'bad');
    if (!scope.length) return toast('At least one scope pattern is required.', 'bad');

    const boundaries = {};
    if (amountRaw !== '') {
      boundaries.maxSpend = { amount: Number(amountRaw), currency: currency || 'USD' };
    }
    if (maxCallsRaw !== '') {
      boundaries.maxCalls = Number(maxCallsRaw);
    }
    if (methods.length) boundaries.allowedMethods = methods;

    const payload = {
      principalDid: principal,
      delegateeDid: delegatee,
      scope,
      boundaries,
      instructions: $('f-instructions').value.trim() || null,
      ttlSeconds: Number($('f-ttl').value),
      parentDelegationId: $('f-parent').value || null,
      label: $('f-label').value.trim() || null,
    };

    try {
      const res = await api('/api/charters', { method: 'POST', body: payload });
      if (!res.ok) {
        setResult('issue-result', `
          <div class="verdict fail">
            <div class="verdict-head"><span class="mark">✕</span>Refused</div>
            <div class="verdict-body">
              <span class="err-code">${esc(res.error)}</span>
              <div style="margin-top:9px">${esc(res.message)}</div>
            </div>
          </div>`);
        toast(`Refused: ${res.message}`, 'bad');
        return;
      }

      const c = res.charter;
      state.lastCharter = c;
      setResult('issue-result', `
        <div class="verdict pass">
          <div class="verdict-head"><span class="mark">✓</span>Charter issued and signed</div>
          <div class="verdict-body">
            <dl class="kv">
              <dt>Delegation id</dt><dd>${esc(c.claims.delegationId)}</dd>
              <dt>Issuer</dt><dd>${esc(c.signature.kid)}</dd>
              <dt>Principal</dt><dd>${esc(c.claims.principal.did)}</dd>
              <dt>Delegatee</dt><dd>${esc(c.claims.delegatee.did)}</dd>
              <dt>Expires</dt><dd>${esc(fmtTime(c.claims.expiresAt))} (${esc(fmtRelative(c.claims.expiresAt))})</dd>
              <dt>Scope</dt><dd>${c.claims.scope.map((s) => esc(s)).join('<br>')}</dd>
              <dt>Instructions hash</dt><dd>${esc(c.claims.instructionsHash || '— none —')}</dd>
            </dl>
            <p style="margin:12px 0 8px;color:var(--ink-faint);font-size:11.5px">
              The signed envelope — this is exactly what travels in the <code>tx-charter</code> header.
            </p>
            <pre class="code">${esc(JSON.stringify(c, null, 2))}</pre>
          </div>
        </div>`);
      toast('Charter issued.', 'ok');
      await load();
      $('v-charter').value = c.claims.delegationId;
      $('s-charter').value = c.claims.delegationId;
    } catch (err) {
      toast(`Issue failed: ${err.message}`, 'bad');
    }
  }

  $('btn-issue').addEventListener('click', runIssue);

  $('btn-new-delegatee').addEventListener('click', async () => {
    try {
      const res = await api('/api/delegatee', { method: 'POST', body: {} });
      $('f-delegatee').value = res.did;
      toast('New delegatee key generated. Copy it now — the private key is not stored.', 'ok');
    } catch (err) {
      toast(`Could not generate a key: ${err.message}`, 'bad');
    }
  });

  $('btn-reset-issue').addEventListener('click', () => {
    ['f-label', 'f-principal', 'f-delegatee', 'f-instructions'].forEach((id) => { $(id).value = ''; });
    $('f-parent').value = '';
    $('issue-result').className = 'result-empty';
    $('issue-result').textContent = 'Issue a charter to see the signed envelope, its claims digest and the delegation id here.';
  });

  /* --------------------------------------------------------------- verify */

  async function runVerify() {
    const id = $('v-charter').value;
    if (!id) {
      $('verify-result').className = 'result-empty';
      $('verify-result').textContent = 'Select a charter and press Verify.';
      return;
    }
    try {
      const res = await api('/api/verify', { method: 'POST', body: { charterId: id } });
      if (!res.ok) {
        setResult('verify-result', `
          <div class="verdict fail">
            <div class="verdict-head"><span class="mark">✕</span>Refused</div>
            <div class="verdict-body">
              <span class="err-code">${esc(res.error)}</span>
              <div style="margin-top:9px">${esc(res.message)}</div>
              ${res.detail ? `<pre class="code" style="margin-top:10px">${esc(JSON.stringify(res.detail, null, 2))}</pre>` : ''}
            </div>
          </div>`);
        return;
      }
      const chain = (res.chain || []).map((cid, i) => `
        <div class="chain-step">
          <span class="idx">${i + 1}</span>
          <span>${esc(cid)}</span>
        </div>`).join('');
      setResult('verify-result', `
        <div class="verdict pass">
          <div class="verdict-head"><span class="mark">✓</span>Valid</div>
          <div class="verdict-body">
            <dl class="kv">
              <dt>Delegation id</dt><dd>${esc(res.delegationId)}</dd>
              <dt>Issuer</dt><dd>${esc(res.issuerDid)}</dd>
            </dl>
            <p style="margin:12px 0 0;color:var(--ink-faint);font-size:11.5px">
              Chain, oldest ancestor first — every link was verified to its root.
            </p>
            <div class="chain-list">${chain}</div>
          </div>
        </div>`);
    } catch (err) {
      toast(`Verify failed: ${err.message}`, 'bad');
    }
  }

  $('btn-verify').addEventListener('click', runVerify);

  $('btn-verify-all').addEventListener('click', async () => {
    try {
      const res = await api('/api/audit-report');
      const rows = (res.results || []).map((r) => `
        <tr>
          <td class="mono">${esc(r.shortId)}</td>
          <td>${r.ok ? '<span class="pill ok">valid</span>' : `<span class="pill bad">${esc(r.error)}</span>`}</td>
          <td class="mono">${esc(r.ok ? (r.chain || []).join(' → ') : r.message)}</td>
        </tr>`).join('');
      setResult('verify-result', `
        <div class="verdict ${res.invalid ? 'fail' : 'pass'}">
          <div class="verdict-head"><span class="mark">${res.invalid ? '!' : '✓'}</span>
            ${esc(res.valid)} of ${esc(res.checked)} charters valid${res.invalid ? ` — ${esc(res.invalid)} invalid` : ''}
          </div>
        </div>
        <div class="table-wrap" style="margin-top:12px">
          <table>
            <thead><tr><th>Delegation</th><th>Result</th><th>Detail</th></tr></thead>
            <tbody>${rows || '<tr class="empty-row"><td colspan="3">No charters.</td></tr>'}</tbody>
          </table>
        </div>`);
    } catch (err) {
      toast(`Audit failed: ${err.message}`, 'bad');
    }
  });

  /* ------------------------------------------------------------- simulate */

  async function runSimulate() {
    const id = $('s-charter').value;
    if (!id) {
      $('simulate-result').className = 'result-empty';
      $('simulate-result').textContent = 'Pick a charter and describe a call.';
      return;
    }
    const costRaw = $('s-cost').value.trim();
    const currencyRaw = $('s-currency').value.trim();
    const payload = {
      charterId: id,
      method: $('s-method').value,
      resourceUri: $('s-uri').value.trim(),
      cost: costRaw === '' ? null : Number(costRaw),
      // A charter with a spend limit cannot be checked without knowing the
      // currency of the cost, so it travels with every check.
      costCurrency: currencyRaw === '' ? null : currencyRaw.toUpperCase(),
    };
    try {
      const res = await api('/api/check', { method: 'POST', body: payload });
      if (res.ok) {
        setResult('simulate-result', `
          <div class="verdict pass">
            <div class="verdict-head"><span class="mark">✓</span>Allowed</div>
            <div class="verdict-body">
              <dl class="kv">
                <dt>Matched scope</dt><dd>${esc(res.matchedScope)}</dd>
                <dt>Delegation id</dt><dd>${esc(res.delegationId)}</dd>
              </dl>
              <p style="margin:12px 0 0;color:var(--ink-faint);font-size:11.5px">
                The call is inside the charter's scope, the charter is live and unrevoked,
                and the whole delegation chain verifies.
              </p>
            </div>
          </div>`);
      } else {
        setResult('simulate-result', `
          <div class="verdict fail">
            <div class="verdict-head"><span class="mark">✕</span>Refused</div>
            <div class="verdict-body">
              <span class="err-code">${esc(res.error)}</span>
              <div style="margin-top:9px">${esc(res.message)}</div>
              ${res.detail ? `<pre class="code" style="margin-top:10px">${esc(JSON.stringify(res.detail, null, 2))}</pre>` : ''}
            </div>
          </div>`);
      }
    } catch (err) {
      toast(`Check failed: ${err.message}`, 'bad');
    }
  }

  $('btn-simulate').addEventListener('click', runSimulate);

  $('btn-preset').addEventListener('click', () => {
    const first = state.charters[0];
    if (!first) return toast('Issue a charter first.', 'bad');
    $('s-charter').value = first.delegationId;
    $('s-method').value = 'GET';
    $('s-uri').value = first.scope[0]?.replace(/\*\*$/, 'list').replace(/\*$/, 'list') || 'hypercycle://node1/aim/2/mail/list';
    $('s-cost').value = '';
    toast('Preset loaded.', 'ok');
  });

  /* --------------------------------------------------------------- revoke */

  /**
   * Revocation is the one action in this UI that takes authority away, so it
   * is a dialog with a stated reason and an explicit confirm, never a single
   * click. The reason travels into the revocation record and the audit trail,
   * which is what an operator reads months later when asking "why was this
   * withdrawn?".
   */
  let revokeTargetId = null;

  function askRevoke(delegationId, label) {
    revokeTargetId = delegationId;
    $('revoke-target').textContent = label || delegationId;
    $('revoke-reason').value = '';
    $('revoke-modal').hidden = false;
    $('revoke-reason').focus();
  }

  function closeRevoke() {
    revokeTargetId = null;
    $('revoke-modal').hidden = true;
  }

  async function confirmRevoke() {
    if (!revokeTargetId) return;
    const id = revokeTargetId;
    const reason = $('revoke-reason').value.trim() || 'revoked by operator';
    const btn = $('revoke-confirm');
    btn.disabled = true;
    try {
      const res = await api('/api/revoke', { method: 'POST', body: { delegationId: id, reason } });
      if (res.ok) {
        toast(`Revoked ${reason}`, 'ok');
        closeRevoke();
        await load();
      } else {
        toast(`Refused (${res.error}): ${res.message}`, 'bad');
      }
    } catch (err) {
      toast(`Revoke failed: ${err.message}`, 'bad');
    } finally {
      btn.disabled = false;
    }
  }

  $('revoke-cancel').addEventListener('click', closeRevoke);
  $('revoke-confirm').addEventListener('click', confirmRevoke);
  $('revoke-modal').addEventListener('click', (e) => {
    if (e.target === $('revoke-modal')) closeRevoke();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('revoke-modal').hidden) closeRevoke();
  });

  /* --------------------------------------------------------------- wiring */

  $('btn-refresh').addEventListener('click', () => { load().then(() => toast('Reloaded.', 'ok')); });

  const initial = (window.location.hash || '').replace('#', '');
  if (initial && $(`view-${initial}`)) showView(initial);

  load();
  // Keep the view fresh without hammering the service.
  setInterval(load, 20000);
})();
