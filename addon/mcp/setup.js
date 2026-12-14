#!/usr/bin/env node
/**
 * Register the Charter MCP server with Mosaic Companion, and publish the
 * renderer's config.js.
 *
 * Writes one entry into `%APPDATA%\mosaic-companion\mcp-plugins.json`,
 * preserving every other plugin's entry, and backs that file up first.
 *
 * `command` is the absolute path of the Node interpreter that runs this
 * script — Mosaic inherits its own PATH when spawning the child, so a bare
 * `node` would resolve to whatever Mosaic finds first.
 *
 * `env` carries no secrets. The API base URL is a loopback address; the
 * issuer key never leaves the API server and is deliberately absent here.
 *
 * Usage:
 *   node addon/mcp/setup.js          register the MCP server and publish config.js
 *   node addon/mcp/setup.js --remove remove the registration
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const PLUGIN_ID = 'charter-mcp';
const PLUGIN_NAME = 'charter';
const SERVER_SCRIPT = path.join(HERE, 'server.js');

const API_BASE = process.env.CHARTER_API_URL || 'http://127.0.0.1:4520';

function roamingDir() {
  const appData = process.env.APPDATA;
  if (!appData) throw new Error('APPDATA is not set; cannot locate the Mosaic profile.');
  return path.join(appData, 'mosaic-companion');
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** The installed add-on folder — where config.js has to be published. */
function installedAddonDir(profile) {
  return path.join(profile, 'addons', PLUGIN_NAME);
}

/**
 * Write renderer/config.js into the add-on folder.
 *
 * The renderer runs on the `mosaic-addon://charter` origin and cannot read
 * process env, so the API base URL has to be published into a file the page
 * loads before its own script. The file is readable by the renderer, so it
 * must never contain a secret — it does not.
 */
export function publishConfig(targetDir) {
  const rendererDir = path.join(targetDir, 'renderer');
  fs.mkdirSync(rendererDir, { recursive: true });
  const file = path.join(rendererDir, 'config.js');
  const body = `/**
 * Published configuration for the Charter add-on.
 *
 * This file is written by \`node addon/mcp/setup.js\` (and by
 * \`node addon/scripts/install-addon.js\`) and is read by the renderer page
 * before the page's own script runs. The renderer cannot read process env,
 * so anything the page needs to know - the API base URL above all - has to
 * be published here.
 *
 * It contains no secrets. The API is a local service bound to loopback and
 * it holds no credentials of its own.
 */
window.CHARTER_ADDON_CONFIG = {
  // Absolute base URL of the local Charter API. The renderer runs on the
  // \`mosaic-addon://charter\` origin, so a relative \`/api/...\` fetch would
  // resolve against that scheme and 404.
  apiBaseUrl: '${API_BASE}',

  // Mode is informational only: 'local' means the API runs on this machine.
  mode: 'local',

  // Published by the setup script so the page can show where the data comes
  // from. Never put credentials here.
  generatedAt: '${new Date().toISOString()}'
};
`;
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

function loadPlugins(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

function main() {
  const profile = roamingDir();
  fs.mkdirSync(profile, { recursive: true });
  const pluginsFile = path.join(profile, 'mcp-plugins.json');

  const remove = process.argv.includes('--remove');
  const existing = loadPlugins(pluginsFile);
  const preserved = existing.filter((p) => p.id !== PLUGIN_ID && p.name !== PLUGIN_NAME);

  let plugins;
  if (remove) {
    plugins = preserved;
  } else {
    plugins = [
      ...preserved,
      {
        name: PLUGIN_NAME,
        description:
          'Delegation receipts for AI agents. Issue, verify, delegate, revoke and audit ' +
          'portable authority. charter_issue and charter_revoke MUTATE the ledger; the ' +
          'other tools are read-only.',
        transport: 'stdio',
        command: process.execPath,
        args: [SERVER_SCRIPT],
        env: {
          CHARTER_API_URL: API_BASE,
        },
        autoConnect: true,
        id: PLUGIN_ID,
      },
    ];
  }

  if (fs.existsSync(pluginsFile)) {
    const backup = `${pluginsFile}.charter.bak-${stamp()}`;
    fs.writeFileSync(backup, fs.readFileSync(pluginsFile, 'utf8'));
    console.log(`Backup: ${backup}`);
  }
  fs.writeFileSync(pluginsFile, JSON.stringify(plugins, null, 2), 'utf8');

  if (remove) {
    console.log(`Removed "${PLUGIN_NAME}" from ${pluginsFile}`);
    return;
  }

  const configFile = publishConfig(installedAddonDir(profile));
  console.log(`Registered "${PLUGIN_NAME}" in ${pluginsFile}`);
  console.log(`  command : ${process.execPath}`);
  console.log(`  args    : ${SERVER_SCRIPT}`);
  console.log(`  api     : ${API_BASE}`);
  console.log(`  config  : ${configFile}`);
  console.log('Restart Mosaic Companion to auto-connect it (MCP Servers -> Refresh then Connect also works).');
}

main();
