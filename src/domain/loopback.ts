const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export type LoopbackCheck = { ok: true; url: string } | { ok: false; reason: string };

/**
 * Phase 1a allows inference only against a loopback host. There is no authorization
 * mechanism for remote inference yet, and deliberately no bypass flag.
 */
export function checkLoopbackBaseUrl(baseUrl: string): LoopbackCheck {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return { ok: false, reason: `baseUrl is not a valid URL.` };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'baseUrl must use http or https.' };
  if (u.username || u.password) return { ok: false, reason: 'baseUrl must not contain credentials.' };
  if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
    return {
      ok: false,
      reason: `Refusing non-loopback host "${u.hostname}". Only localhost, 127.0.0.1 and ::1 are allowed; remote inference would need explicit future authorization, which does not exist in this build.`,
    };
  }
  return { ok: true, url: u.origin + u.pathname.replace(/\/+$/, '') };
}
