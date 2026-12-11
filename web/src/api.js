const WORKSPACE_HEADER = 'X-Lab-Workspace';

function workspaceId() {
  // A newly opened/duplicated browser context has an empty window.name but may
  // inherit sessionStorage. Its name and storage survive reload/navigation.
  // Prefer a valid stored legacy id once, then bind this context to its name.
  const key = 'idjag_workspace';
  const prefix = 'idjag-workspace:';
  const rawNamed = window.name.startsWith(prefix) ? window.name.slice(prefix.length) : null;
  const named = /^[a-z0-9][a-z0-9-]{0,31}$/.test(rawNamed || '') ? rawNamed : null;
  let id = null;
  let established = false;
  try {
    id = sessionStorage.getItem(key);
    established = sessionStorage.getItem('idjag_workspace_named') === '1';
  } catch { /* storage unavailable */ }
  if (!named && established) id = null; // a new context with copied storage
  if (named) id = named;
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id || '')) id = `tab-${Math.random().toString(36).slice(2, 10)}`;
  window.name = `${prefix}${id}`;
  try {
    sessionStorage.setItem(key, id);
    sessionStorage.setItem('idjag_workspace_named', '1');
  } catch { /* ignore */ }
  return id;
}

export const WORKSPACE = workspaceId();

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Request failed (HTTP ${status})`);
    this.status = status;
    this.body = body || {};
    this.detail = null;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      [WORKSPACE_HEADER]: WORKSPACE,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

export function truncateMiddle(text, head = 8, tail = 6) {
  const s = String(text ?? '');
  return s.length <= head + tail + 3 ? s : `${s.slice(0, head)}...${s.slice(-tail)}`;
}

export function relativeExpiry(claims, now = Date.now()) {
  if (!claims || typeof claims.exp !== 'number') return null;
  const seconds = Math.round(claims.exp - now / 1000);
  const abs = Math.abs(seconds);
  const unit = abs >= 3600 ? [Math.round(abs / 3600), 'hour'] : abs >= 60 ? [Math.round(abs / 60), 'minute'] : [abs, 'second'];
  return seconds >= 0 ? `expires in ${unit[0]} ${unit[1]}${unit[0] === 1 ? '' : 's'}` : `expired ${unit[0]} ${unit[1]}${unit[0] === 1 ? '' : 's'} ago`;
}

// Act 4 results are teaching payloads: a refusal is the expected, correct outcome.
export function isExpectedRefusal(result) {
  if (!result || typeof result !== 'object') return false;
  return result.expected === true && typeof result.pfError === 'string' && result.pfError.length > 0;
}
