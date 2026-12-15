/**
 * Scope matching.
 *
 * A Charter's `scope` is a list of URI patterns. A call matches when the
 * request's resource URI matches at least one pattern, and the pattern's
 * method constraint (if any) admits the request method.
 *
 * Grammar:
 *   <scheme>://<authority><path>[#<fragment>]
 *
 * Wildcards:
 *   `*`   matches one path segment
 *   `**`  matches zero or more path segments (last segment only)
 *
 * Examples:
 *   hypercycle://node-eu-1/aim/0/mail/DOUBLE_STAR   every mail endpoint on any node
 *   mcp://tool/payments#transfer        one MCP tool
 *   mcp://tool/SINGLE_STAR               any tool
 *
 * (the literal token `**` is the "match the rest" wildcard)
 */

/**
 * @typedef {object} ScopePattern
 * @property {string} scheme
 * @property {string} authority
 * @property {string[]} segments
 * @property {string|null} fragment
 * @property {string[]} methods  allowed HTTP methods; empty means any
 */

const METHOD_ALIASES = {
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
  HEAD: 'HEAD',
  OPTIONS: 'OPTIONS',
};

/**
 * Parse a scope pattern string.
 * @param {string} pattern
 * @returns {ScopePattern}
 */
export function parseScopePattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('scope pattern must be a non-empty string');
  }

  let rest = pattern;
  let fragment = null;
  const hashAt = rest.indexOf('#');
  if (hashAt >= 0) {
    fragment = rest.slice(hashAt + 1);
    rest = rest.slice(0, hashAt);
  }

  const sep = rest.indexOf('://');
  if (sep < 0) throw new Error(`scope pattern must contain "://": ${pattern}`);

  const scheme = rest.slice(0, sep).toLowerCase();
  const remainder = rest.slice(sep + 3);

  const slashAt = remainder.indexOf('/');
  const authority = (slashAt < 0 ? remainder : remainder.slice(0, slashAt)).toLowerCase();
  const path = slashAt < 0 ? '' : remainder.slice(slashAt);

  const segments = path.split('/').filter((s) => s.length > 0);

  // A trailing "#method" on the authority-less form (e.g. "mcp://tool#POST")
  // is not a fragment but a method constraint.
  let methods = [];
  if (fragment) {
    // The multi-method form emitted by scopePattern: "method=POST,GET".
    //
    // Without this, that form parses as a LITERAL FRAGMENT with no method
    // constraint at all - so a pattern built by the helper authorised every
    // method while looking like it constrained two.
    if (/^method=/i.test(fragment)) {
      const list = fragment
        .slice('method='.length)
        .split(',')
        .map((m) => m.trim())
        .filter((m) => m.length > 0);
      if (list.length === 0) throw new Error(`scope pattern has an empty method list: ${pattern}`);
      methods = list.map((m) => METHOD_ALIASES[m.toUpperCase()] ?? m.toUpperCase());
      fragment = null;
    } else if (/^[A-Z]+$/i.test(fragment) && METHOD_ALIASES[fragment.toUpperCase()]) {
      methods = [METHOD_ALIASES[fragment.toUpperCase()]];
      fragment = null;
    }
  }

  return { scheme, authority, segments, fragment, methods, raw: pattern };
}

/**
 * Build a scope pattern with an explicit method constraint.
 * @param {string} uri
 * @param {string|string[]|null} methods
 * @returns {string}
 */
export function scopePattern(uri, methods = null) {
  if (!methods) return uri;
  const list = Array.isArray(methods) ? methods : [methods];
  const normalised = list.map((m) => METHOD_ALIASES[String(m).toUpperCase()] ?? String(m).toUpperCase());
  if (normalised.length === 0) return uri;
  if (normalised.length === 1) return `${uri}#${normalised[0]}`;
  return `${uri}#method=${normalised.join(',')}`;
}

/** Match path segments against a pattern's segments. */
function matchSegments(patternSegments, pathSegments) {
  let i = 0;
  for (; i < patternSegments.length; i++) {
    const p = patternSegments[i];
    if (p === '**') {
      // `**` must be the last pattern segment and swallows the remainder.
      return i === patternSegments.length - 1;
    }
    if (i >= pathSegments.length) return false;
    if (p !== '*' && p.toLowerCase() !== pathSegments[i].toLowerCase()) return false;
  }
  return i === pathSegments.length;
}

/**
 * Does a resource URI match a scope pattern?
 * @param {ScopePattern} pattern
 * @param {string} resourceUri
 * @param {string|null} [method]
 * @returns {boolean}
 */
export function matchesUri(pattern, resourceUri, method = null) {
  const sep = resourceUri.indexOf('://');
  if (sep < 0) return false;

  const scheme = resourceUri.slice(0, sep).toLowerCase();
  if (scheme !== pattern.scheme) return false;

  // Split the resource's own fragment off before parsing the path, so that
  // "mcp://tool/payments#transfer" yields the path segment "payments".
  const hashAt = resourceUri.indexOf('#');
  const withoutFragment = hashAt < 0 ? resourceUri : resourceUri.slice(0, hashAt);
  const resourceFragment = hashAt < 0 ? null : resourceUri.slice(hashAt + 1);

  const remainder = withoutFragment.slice(sep + 3);
  const slashAt = remainder.indexOf('/');
  const authority = (slashAt < 0 ? remainder : remainder.slice(0, slashAt)).toLowerCase();
  if (pattern.authority !== '*' && authority !== pattern.authority) return false;

  const path = slashAt < 0 ? '' : remainder.slice(slashAt);
  const segments = path.split('/').filter((s) => s.length > 0);
  if (!matchSegments(pattern.segments, segments)) return false;

  if (pattern.fragment !== null) {
    if (resourceFragment === null) return false;
    if (resourceFragment.toLowerCase() !== pattern.fragment.toLowerCase()) return false;
  }

  // A method constraint must FAIL CLOSED. If the pattern pins a method and
  // the call supplies none, the call cannot be shown to be permitted, so it
  // is refused — never admitted because the method was missing.
  if (pattern.methods.length > 0) {
    if (!method) return false;
    const m = METHOD_ALIASES[String(method).toUpperCase()];
    if (!m || !pattern.methods.includes(m)) return false;
  }

  return true;
}

/**
 * Find the scope pattern that admits a call.
 * @param {string[]} scope
 * @param {string} resourceUri
 * @param {string|null} [method]
 * @returns {{ pattern: string, parsed: ScopePattern }|null}
 */
export function findMatchingScope(scope, resourceUri, method = null) {
  for (const raw of scope) {
    const parsed = parseScopePattern(raw);
    if (matchesUri(parsed, resourceUri, method)) {
      return { pattern: raw, parsed };
    }
  }
  return null;
}

/**
 * Narrow a scope to a subset of it — used when a delegatee re-delegates.
 * The result only keeps patterns that are already present in the parent
 * scope, which guarantees attenuation.
 * @param {string[]} parentScope
 * @param {string[]} childScope
 * @returns {string[]}
 */
export function attenuateScope(parentScope, childScope) {
  const allowed = new Set(parentScope);
  return childScope.filter((s) => allowed.has(s));
}
