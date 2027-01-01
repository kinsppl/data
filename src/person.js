// Is this a person? Cloudflare Turnstile gives the page a pass, and the pass is checked here. Each pass works once.
// Off until the secret TURNSTILE_SECRET is set in Cloudflare, so the websites can be updated first.
const HOSTS = ['kinsppl.com', 'www.kinsppl.com', 'kinsppl.github.io', 'bluejesus.design', 'www.bluejesus.design', 'maps.bluejesus.design'];
const on = env => !!env.TURNSTILE_SECRET?.trim();
export async function person(env, pass) {
  if (!on(env)) return true;
  if (typeof pass !== 'string' || !pass || pass.length > 2048) return false;
  try {
    const r = await fetch(env.TURNSTILE_API ?? 'https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret: env.TURNSTILE_SECRET.trim(), response: pass }), signal: AbortSignal.timeout(8000) });
    const d = await r.json();
    return r.ok && d.success === true && HOSTS.includes(d.hostname);
  } catch { return false; }
}

// One connection, for counting. A home or phone on IPv6 has billions of addresses, and the first four groups are the same in all of them.
export function line(ip) {
  const s = String(ip ?? '').toLowerCase();
  if (!s.includes(':') || s.includes('.')) return s;
  const [a, b] = s.split('::'), head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
  const all = s.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return all.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':');
}

// Visits from one connection in an hour. High enough for a cafe or a crowd that shares one connection, too low to fake a big number.
export const VISITS = 120, NEW_VISITORS = 30;
export class Gate {
  constructor() { this.since = 0; this.seen = new Map(); }
  /** May this visit be counted? `isNew`: nobody with this ID came before. */
  let(ip, isNew, now = Date.now()) {
    if (now - this.since >= 3600000) { this.since = now; this.seen.clear(); }
    const k = line(ip), n = this.seen.get(k) ?? { all: 0, fresh: 0 };
    if (n.all >= VISITS || (isNew && n.fresh >= NEW_VISITORS)) return false;
    n.all++; if (isNew) n.fresh++; this.seen.set(k, n);
    return true;
  }
}
