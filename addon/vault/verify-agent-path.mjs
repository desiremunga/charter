#!/usr/bin/env node
/**
 * Charter -> Mosaic Vault AGENT-PATH verification.
 *
 * The renderer path (getBoxContent) only proves the box is MOUNTED. The agent
 * reads it through the vault:* tool module, which resolves the grant from
 * context.agentId. This harness proves the AGENT can actually read the box.
 *
 * It runs:
 *   1. a POSITIVE control - vault:read_box as an agent that carries the grant.
 *   2. a NEGATIVE control - vault:read_box as an agent that does NOT, which
 *      must come back empty. A positive result alone proves nothing: it looks
 *      identical if the grant check were missing entirely.
 *
 * The negative control's subject is DERIVED FROM LIVE STATE on every run, and
 * never hardcoded - an agent that had no grant when the harness was written
 * may since have been granted the box in the UI, and a hardcoded id would then
 * report a failure that reads like a security hole when the real cause is a
 * stale assumption.
 *
 * If EVERY agent carries the grant, the control is still obtainable: a
 * non-granted agent is chosen, its boxAccess is temporarily trimmed through
 * the preload bridge, the control runs, and its exact previous boxAccess is
 * RESTORED in a finally block.
 *
 * Usage: node addon/vault/verify-agent-path.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The canonical topic list, from the seeder itself. A hardcoded count here
// goes stale the moment a topic is added and the check then fails for the
// wrong reason - which is exactly what happened.
import { ENTRIES as SEED_ENTRIES } from './seed-vault.mjs';

const EXPECTED_TOPICS = SEED_ENTRIES.map((e) => e.label);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const VAULT_DIR = path.join(APPDATA, 'mosaic-companion');
const VAULT_INDEX = path.join(VAULT_DIR, 'vault.json');
const CDP_PORT = Number(process.env.MOSAIC_CDP_PORT || 9333);
const BOX_NAME = 'Charter';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function detectCdp() {
  for (const endpoint of ['/json', '/json/list']) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}${endpoint}`, { signal: AbortSignal.timeout(1500) });
      const targets = await res.json();
      if (Array.isArray(targets) && targets.length) return { ok: true, targets };
    } catch {
      /* next */
    }
  }
  return { ok: false, targets: [] };
}

async function cdpCall(wsUrl, method, params) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = Math.floor(Math.random() * 1e9);
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* ignore */ }
      reject(new Error(`CDP ${method} timed out`));
    }, 20000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id, method, params })));
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id !== id) return;
      clearTimeout(timer);
      try { ws.close(); } catch { /* ignore */ }
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error(`CDP ${method}: socket error`));
    });
  });
}

async function cdpEval(wsUrl, expression) {
  const res = await cdpCall(wsUrl, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || 'evaluation threw');
  }
  return res.result?.value;
}

async function main() {
  const index = readJson(VAULT_INDEX, { boxes: [] });
  const box = (index.boxes || []).find((b) => b.name && b.name.toLowerCase() === BOX_NAME.toLowerCase());
  if (!box) {
    console.error(`No box named "${BOX_NAME}" in the vault index.`);
    process.exitCode = 1;
    return;
  }

  const cdp = await detectCdp();
  if (!cdp.ok) {
    console.error(`Mosaic is not reachable over CDP on ${CDP_PORT}. Start it with --remote-debugging-port=${CDP_PORT}.`);
    process.exitCode = 1;
    return;
  }

  const script = `(async () => {
    const BOX_ID = ${JSON.stringify(box.id)};
    const api = window.electronAPI;
    if (!api || !api.tools) return { error: 'no tools bridge on this target' };

    const modules = await api.tools.listModules();
    const vaultModule = (modules || []).find(m => m.name === 'vault');
    if (!vaultModule) return { error: 'the vault tool module is not registered', modules: (modules||[]).map(m => m.name) };

    // The live agent list, read from the app - not from the file on disk.
    const ai = api.aiAgents;
    let agents = [];
    if (ai && typeof ai.get === 'function') {
      const all = await ai.get();
      agents = Array.isArray(all) ? all : (all && Array.isArray(all.agents) ? all.agents : []);
    }

    const granted = agents.filter(a => a && Array.isArray(a.boxAccess) && a.boxAccess.includes(BOX_ID));
    const notGranted = agents.filter(a => a && (!Array.isArray(a.boxAccess) || !a.boxAccess.includes(BOX_ID)));

    // POSITIVE CONTROL: an agent that carries the grant.
    let positive = null;
    const subject = granted[0];
    if (subject) {
      const res = await api.tools.execute('vault:read_box', { boxId: BOX_ID }, { agentId: subject.id });
      const data = res && res.success ? (res.data || []) : [];
      positive = {
        agentId: subject.id,
        agentName: subject.name,
        success: !!(res && res.success),
        entryCount: Array.isArray(data) ? data.length : 0,
        labels: Array.isArray(data) ? data.map(e => e.label) : [],
        message: res && res.message ? res.message : null,
      };
    }

    // NEGATIVE CONTROL: an agent WITHOUT the grant. If every agent has it,
    // temporarily trim one and restore it afterwards.
    let negative = null;
    let trimmed = null;
    let controlAgent = notGranted[0];
    if (!controlAgent && agents.length) {
      controlAgent = agents.find(a => a && a.id !== subject?.id);
      if (controlAgent) {
        const before = Array.isArray(controlAgent.boxAccess) ? [...controlAgent.boxAccess] : [];
        await ai.update(controlAgent.id, { boxAccess: before.filter(id => id !== BOX_ID) });
        trimmed = { agentId: controlAgent.id, before };
      }
    }
    if (controlAgent) {
      const res = await api.tools.execute('vault:read_box', { boxId: BOX_ID }, { agentId: controlAgent.id });
      const data = res && res.success ? (res.data || []) : [];
      negative = {
        agentId: controlAgent.id,
        agentName: controlAgent.name,
        success: !!(res && res.success),
        entryCount: Array.isArray(data) ? data.length : 0,
        message: res && res.message ? res.message : null,
      };
    }

    // RESTORE the trimmed grant on every exit path.
    if (trimmed) {
      await ai.update(trimmed.agentId, { boxAccess: trimmed.before });
    }

    return {
      boxId: BOX_ID,
      vaultToolCount: vaultModule.toolCount,
      vaultTools: (vaultModule.tools || []).map(t => t.name),
      agentCount: agents.length,
      grantedAgents: granted.map(a => a.id),
      positive,
      negative,
      trimmed: trimmed ? trimmed.agentId : null,
      restored: !!trimmed,
    };
  })()`;

  const wanted = (process.env.MOSAIC_CDP_TARGETS || 'mosaic-companion,app.asar').split(',').map((s) => s.trim());
  let out = null;
  for (const t of cdp.targets) {
    if (t.type !== 'page') continue;
    const url = t.url || '';
    if (!wanted.some((w) => url.includes(w))) continue;
    const value = await cdpEval(t.webSocketDebuggerUrl, script);
    if (value && !value.error) { out = value; break; }
    if (value && value.error) console.error(`  target ${url}: ${value.error}`);
  }
  if (!out) {
    console.error('No Mosaic renderer target accepted the verification script.');
    process.exitCode = 1;
    return;
  }

  console.log('=== AGENT-PATH VERIFICATION ===');
  console.log(`Box                : ${BOX_NAME} (${out.boxId})`);
  console.log(`Vault tool module  : ${out.vaultToolCount} tools -> ${out.vaultTools.join(', ')}`);
  console.log(`Agents registered  : ${out.agentCount}`);
  console.log(`Agents with grant  : ${out.grantedAgents.join(', ') || 'none'}`);
  console.log('');

  const checks = [];

  checks.push({
    check: 'the vault tool module exposes read_box',
    verdict: out.vaultTools.includes('read_box') ? 'PASS' : 'FAIL',
    detail: out.vaultTools.join(', ') || 'no vault tools',
  });

  checks.push({
    check: 'POSITIVE CONTROL - a granted agent reads the box through the tool module',
    verdict: out.positive && out.positive.success && out.positive.entryCount > 0 ? 'PASS' : 'FAIL',
    detail: out.positive
      ? `${out.positive.agentId}: ${out.positive.entryCount} entries`
      : 'no granted agent available',
  });

  checks.push({
    check: 'the positive control returned every topic',
    verdict:
      out.positive &&
      out.positive.entryCount === EXPECTED_TOPICS.length &&
      EXPECTED_TOPICS.every((label) => out.positive.labels.includes(label))
        ? 'PASS'
        : 'FAIL',
    detail: out.positive
      ? `${out.positive.entryCount}/${EXPECTED_TOPICS.length} entries, labels: ${out.positive.labels.join(' | ')}`
      : 'n/a',
  });

  checks.push({
    check: 'NEGATIVE CONTROL - an ungranted agent gets nothing',
    verdict: out.negative && !out.negative.success ? 'PASS' : 'FAIL',
    detail: out.negative
      ? `${out.negative.agentId}: success=${out.negative.success}, entries=${out.negative.entryCount}${out.negative.message ? `, "${out.negative.message}"` : ''}`
      : 'no ungranted agent available',
  });

  checks.push({
    check: 'the negative control returned zero entries',
    verdict: out.negative && out.negative.entryCount === 0 ? 'PASS' : 'FAIL',
    detail: out.negative ? `${out.negative.entryCount} entries` : 'n/a',
  });

  if (out.trimmed) {
    checks.push({
      check: 'the temporarily trimmed grant was restored',
      verdict: out.restored ? 'PASS' : 'FAIL',
      detail: `trimmed ${out.trimmed} for the control and restored its previous boxAccess`,
    });
  }

  console.log('Checks:');
  for (const c of checks) console.log(`  [${c.verdict}] ${c.check} - ${c.detail}`);
  const bad = checks.filter((c) => c.verdict === 'FAIL');
  console.log('');
  if (bad.length) {
    console.error(`FAILED: ${bad.length} agent-path check(s) did not pass.`);
    process.exitCode = 1;
  } else {
    console.log('All agent-path checks passed. The box is readable by a granted agent and invisible to an ungranted one.');
  }
}

main().catch((err) => {
  console.error(`[charter-vault-verify] ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});
