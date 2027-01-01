// Applications to become a Kinsperson: what the website may send, and the message Jaywhy gets in Telegram.
const LISTS = { traits: 3, strengths: 3, does: 12, langs: 12 };

/** Checks an application. Returns it, or an error word. */
export function read(x, clean, contact) {
  if (!x || typeof x !== 'object') return 'bad';
  const phone = String(x.phone ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (!/^[2-9]\d{9}$/.test(phone)) return 'phone';
  const d = { phone };
  for (const k of ['about', 'hour']) { d[k] = clean(x[k]).slice(0, 300); if (d[k].length < 50) return 'bad'; if (contact(d[k])) return 'contact'; }
  for (const [k, max] of Object.entries(LISTS)) {
    d[k] = (Array.isArray(x[k]) ? x[k] : []).slice(0, max).map(t => clean(t).slice(0, 40)).filter(Boolean);
    if (!d[k].length) return 'bad'; if (d[k].some(contact)) return 'contact';
  }
  return d;
}

/** The Telegram message. */
export function card(d, who, again, total) {
  const title = again ? '✏️ Kinsperson application changed' : '🙌 New Kinsperson application', p = d.phone;
  const text = [title, who, '', `Phone: (${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`, '', `What they're like: ${d.traits.join(', ')}`, `Strengths: ${d.strengths.join(', ')}`, `Likes doing: ${d.does.join(', ')}`, `Languages: ${d.langs.join(', ')}`, '', `About: ${d.about}`, '', `An hour with them: ${d.hour}`, '',
    'Next: a short video call with their photo ID. Ask them: what made you apply?', `Applications so far: ${total}`].join('\n');
  return { text, entities: [{ type: 'bold', offset: 0, length: title.length }], link_preview_options: { is_disabled: true } };
}
