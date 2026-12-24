/** The password-reset capability stays in memory on the canonical login
 * screen. Browser fragments are never sent to the HTTP server; remove this
 * one from the currently visible/history URL before using it. */
export function takePasswordResetFragment(
  location: Pick<Location,'hostname'|'protocol'|'pathname'|'search'|'hash'>,
  history: Pick<History,'state'|'replaceState'>,
): string | null {
  const exactHost = (location.hostname === 'auth.operatoros.net' && location.protocol === 'https:')
    || ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  if (!exactHost || location.pathname !== '/login'
    || new URLSearchParams(location.search).get('mode') !== 'reset-password'
    || !location.hash) return null;
  const capability = new URLSearchParams(location.hash.slice(1)).getAll('token');
  // Multiple candidate tokens are ambiguous. Erase either way, and retain no
  // token in memory if invalid. The user can still paste a token manually.
  history.replaceState(history.state,'',location.pathname+location.search);
  return capability.length === 1 && /^[a-f0-9]{64}$/.test(capability[0]!) ? capability[0]! : null;
}
