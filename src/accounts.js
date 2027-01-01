// Accounts on kinsppl.com. Google says who someone is, through Supabase (the same project as Kinsmusic). The website brings a code, and the code is exchanged here,
// so no Google or Supabase token ever stays in a browser. An account is a chat that several browsers can open: each browser has its own key, and signing out drops it.
// Off until the variable SUPABASE_KEY (Supabase: the publishable key) is set in Cloudflare.
const URL_ = 'https://ihjjqusduetdpordcwpb.supabase.co';
const CODE = /^[\w-]{8,200}$/, VERIFIER = /^[\w.~-]{43,128}$/;

/** Who is this? Returns { uid, name } or { error }. */
export async function google(env, code, verifier) {
  const key = env.SUPABASE_KEY?.trim(); if (!key) return { error: 'off' };
  if (!CODE.test(code) || !VERIFIER.test(verifier)) return { error: 'code' };
  const at = (env.SUPABASE_API ?? URL_) + '/auth/v1/', headers = { apikey: key, 'content-type': 'application/json' };
  try {
    const r = await fetch(at + 'token?grant_type=pkce', { method: 'POST', headers, body: JSON.stringify({ auth_code: code, code_verifier: verifier }), signal: AbortSignal.timeout(8000) });
    const d = await r.json().catch(() => ({})), u = d.user;
    if (!r.ok) { console.error('Sign in', r.status, d.error_code ?? d.error ?? ''); return { error: r.status === 401 || r.status === 403 || r.status >= 500 ? 'off' : 'code' }; }
    // The sign-in was needed once, so it ends here. Only this one: the person stays signed in on Kinsmusic.
    await fetch(at + 'logout?scope=local', { method: 'POST', headers: { ...headers, authorization: `Bearer ${d.access_token}` }, signal: AbortSignal.timeout(4000) }).catch(() => {});
    const by = [u?.app_metadata?.provider, ...(u?.app_metadata?.providers ?? [])];
    if (!u?.id || u.is_anonymous || !by.includes('google')) return { error: 'code' };
    const m = u.user_metadata ?? {}, words = String(m.full_name ?? m.name ?? '').trim().split(/\s+/);
    return { uid: u.id, name: { first: words[0] ?? '', last: words.slice(1).join(' ') } };
  } catch { return { error: 'offline' }; }
}

/** Checks a profile. Returns it, or an error word. */
export function read(x, clean, contact) {
  if (!x || typeof x !== 'object') return 'bad';
  const d = {}; for (const [k, max] of [['first', 40], ['last', 40], ['city', 60], ['about', 600]]) { d[k] = clean(x[k]).slice(0, max); if (contact(d[k])) return 'contact'; }
  if (!d.first || !d.last || !d.city) return 'bad';
  for (const k of ['langs', 'likes']) { d[k] = (Array.isArray(x[k]) ? x[k] : []).slice(0, 12).map(t => clean(t).slice(0, 40)).filter(Boolean); if (d[k].some(contact)) return 'contact'; }
  return d;
}
