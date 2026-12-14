#!/usr/bin/env node
/**
 * Install the Charter add-on into Mosaic Companion.
 *
 * Two things happen here, and both are additive — nothing else in Mosaic's
 * state is touched:
 *
 *  1. The add-on folder is copied into `%APPDATA%\mosaic-companion\addons\
 *     charter\`, so Mosaic has a real installed copy on disk.
 *  2. One entry is added to `%APPDATA%\mosaic-companion\addon-state.json`
 *     pointing at that installed copy as a `dev` source. There is no `local`
 *     source type — the union is `registry | dev | bundled`.
 *
 * Every existing entry in addon-state.json is preserved verbatim, and the
 * file is backed up before it is written.
 *
 * Usage:  node addon/scripts/install-addon.js [--uninstall]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ADDON_ID = 'charter';
const ADDON_SRC = path.join(ROOT, 'mosaic-addon', ADDON_ID);

function roamingDir() {
  const appData = process.env.APPDATA;
  if (!appData) throw new Error('APPDATA is not set; cannot locate the Mosaic profile.');
  return path.join(appData, 'mosaic-companion');
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Validate the manifest against the rules Mosaic enforces, so a bad manifest
 * fails here with a readable message instead of silently never appearing as
 * a tab.
 */
function validateManifest(man, folderName) {
  const problems = [];
  if (man.id !== ADDON_ID) problems.push(`manifest.id "${man.id}" !== "${ADDON_ID}"`);
  if (man.id !== folderName) problems.push(`manifest.id "${man.id}" !== folder name "${folderName}"`);
  if (!/^[a-z][a-z0-9-]*$/.test(man.id || '')) problems.push('manifest.id must match ^[a-z][a-z0-9-]*$');
  if (!man.version) problems.push('manifest.version is required');
  const desc = man.description || '';
  if (desc.length < 1 || desc.length > 200) {
    problems.push(`manifest.description must be 1-200 chars (is ${desc.length})`);
  }
  if (man.mountPoint !== 'tab') problems.push('mountPoint must be "tab"');
  const ns = man.ipcNamespace || '';
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(ns)) {
    problems.push(`ipcNamespace "${ns}" must match /^[a-z][a-z0-9-]{1,40}$/`);
  }
  const entry = man.renderer?.entry;
  if (!entry) problems.push('renderer.entry is required for mountPoint "tab"');
  else {
    if (entry.includes('..')) problems.push('renderer.entry must not contain ".."');
    if (!fs.existsSync(path.join(ADDON_SRC, entry))) {
      problems.push(`renderer entry "${entry}" does not exist under the add-on folder`);
    }
  }
  if (problems.length) {
    throw new Error(`Manifest is not installable:\n  - ${problems.join('\n  - ')}`);
  }
  return man;
}

/** Recursive copy that never deletes anything in the destination tree. */
function copyTree(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function main() {
  const profile = roamingDir();
  const statePath = path.join(profile, 'addon-state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`No addon-state.json at ${statePath} — has Mosaic been run at least once?`);
  }
  if (!fs.existsSync(ADDON_SRC)) {
    throw new Error(`Add-on source folder not found: ${ADDON_SRC}`);
  }

  const uninstall = process.argv.includes('--uninstall');
  const man = validateManifest(
    JSON.parse(fs.readFileSync(path.join(ADDON_SRC, 'manifest.json'), 'utf8')),
    path.basename(ADDON_SRC),
  );

  const installDir = path.join(profile, 'addons', ADDON_ID);

  if (uninstall) {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (state.addons) delete state.addons[ADDON_ID];
    const backup = `${statePath}.${ADDON_ID}-uninstall.bak-${stamp()}`;
    fs.writeFileSync(backup, fs.readFileSync(statePath, 'utf8'));
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
    console.log(`Removed "${ADDON_ID}" from ${statePath}`);
    console.log(`Backup: ${backup}`);
    console.log(`The installed folder ${installDir} was left in place; remove it by hand if you want it gone.`);
    return;
  }

  // 1. Install the copy.
  if (fs.existsSync(installDir)) {
    const backupDir = `${installDir}.bak-${stamp()}`;
    fs.renameSync(installDir, backupDir);
    console.log(`Previous installed copy moved aside: ${backupDir}`);
  }
  copyTree(ADDON_SRC, installDir);
  console.log(`Installed add-on files -> ${installDir}`);

  // 2. Register it, preserving every pre-existing entry.
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.addons = state.addons ?? {};
  const existing = state.addons[ADDON_ID];
  const now = new Date().toISOString();
  const granted = Array.from(
    new Set([...(existing?.grantedPermissions ?? []), ...(man.permissions ?? [])]),
  );
  state.addons[ADDON_ID] = {
    version: man.version,
    activated: true,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    grantedPermissions: granted,
    linkVisibilityToActivation: existing?.linkVisibilityToActivation ?? true,
    updateCheckMode: man.updates?.checkMode ?? 'manual',
    source: { type: 'dev', path: installDir },
    name: man.name,
    description: man.description,
    buckets: existing?.buckets ?? { publishes: [], reads: [] },
  };

  const stateBackup = `${statePath}.${ADDON_ID}.bak-${stamp()}`;
  fs.writeFileSync(stateBackup, fs.readFileSync(statePath, 'utf8'));
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

  console.log(`Registered "${ADDON_ID}" ${man.version} in ${statePath}`);
  console.log(`  source : dev -> ${installDir}`);
  console.log(`  backup : ${stateBackup}`);
  console.log('Restart Mosaic Companion (or use Addons -> Reload) to load it.');
  console.log('Next: node addon/mcp/setup.js   (registers the MCP tools)');
}

main();
