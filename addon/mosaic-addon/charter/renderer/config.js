/**
 * Published configuration for the Charter add-on.
 *
 * This file is written by `node addon/mcp/setup.js` and read by the renderer
 * page before the page's own script runs. The renderer cannot read process
 * env, so the API base URL has to be published here.
 *
 * It contains no secrets. The API is a local service bound to loopback and
 * it holds no credentials of its own.
 */
window.CHARTER_ADDON_CONFIG = {
  // Absolute base URL of the local Charter API. The renderer runs on the
  // `mosaic-addon://charter` origin, so a relative `/api/...` fetch would
  // resolve against that scheme and 404.
  apiBaseUrl: 'http://127.0.0.1:4520',

  // Mode is informational only: 'local' means the API runs on this machine.
  mode: 'local',

  // Published by the setup script so the page can show where the data comes
  // from. Never put credentials here.
  generatedAt: '__GENERATED_AT__'
};
