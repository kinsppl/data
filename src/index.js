// Visitor alerts for Kinsppl, Blue Jesus and Kinsmusic, sent to Telegram.
// GET  /v.js  the small script both websites load
// POST /hit   one visit: counted, then sent to Telegram straight away
// POST /step  one thing a Kinsmusic visitor did. Only counted for the summaries, no message of its own
// GET  /ask    may this visit be counted? The map asks before it saves or sends anything
// GET  /test  setup check: finds your Telegram ID, then sends one test message
// POST /city  someone asks for a new city on the map: counted, then sent to Telegram
// POST /letter a signed letter of intent for the Revival Cape: saved, then sent to Telegram as a PDF, and to the signer by email
// POST /chat, /telegram  messages and bookings between kinsppl.com and Jaywhy's Telegram (src/chat.js)
// Schedule    the daily summary at 5 am Toronto time, and on Mondays the summary of the week before
// Secrets: DATA_BOT_TOKEN, TELEGRAM_ADMIN_ID. For emails to signers: RESEND_API_KEY and MAIL_FROM (nothing is emailed without both)
// New cities for the map (src/cities.js): MAPS_GITHUB_TOKEN starts the build in kinsppl/maps. Without it you only get the message.
import { DurableObject } from 'cloudflare:workers';
import { CLIENT } from './client.js';
import { PRICES, VERSION, bytes, jpeg, pdf, plain } from './letter.js';
import * as NC from './cities.js';
import { Chat, chat, telegram } from './chat.js';
import { Gate, person } from './person.js';
export { Chat };

const SITES = { kinsppl: 'Kinsppl', bluejesus: 'Bluejesus', map: 'Bluejesus Map', music: 'Kinsmusic' };
// What people can do on Kinsmusic, in the order the summaries show it. It counts visitors only after they agree to its Privacy Policy.
const STEPS = { play: 'pressed Play', search: 'searched for a song', request: 'requested a song', voice: 'added a voice message', support: 'opened the payment page to support' };
const ORIGINS = ['https://kinsppl.com', 'https://www.kinsppl.com', 'https://kinsppl.github.io', 'https://bluejesus.design', 'https://www.bluejesus.design', 'https://maps.bluejesus.design', 'https://music.kinsppl.com'];
const CAPE = ['https://bluejesus.design', 'https://www.bluejesus.design', 'https://maps.bluejesus.design', 'https://kinsppl.github.io'];   // where a letter can be signed
const BOTS = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|whatsapp|telegram|monitor|curl|wget|python|axios|scrap/i;
// Visits are not counted where the law wants a yes first: Quebec, the EU and EEA, the UK and Switzerland.
export const askFirst = cf => cf?.isEUCountry === '1' || ['GB', 'NO', 'IS', 'LI', 'CH'].includes(cf?.country) || (cf?.country === 'CA' && cf?.regionCode === 'QC');
// Computers in data centers (Amazon, Google Cloud, Microsoft, DigitalOcean, OVH, Hetzner, Oracle, Linode, Vultr) are programs, not people.
// Apple's Private Relay, used by many iPhones, runs through Akamai, Cloudflare and Fastly, so those are never on this list.
const MACHINES = [16509, 14618, 396982, 8075, 14061, 16276, 24940, 31898, 63949, 20473];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SUMMARY_HOUR = 5;
const MAX_ALERTS_PER_MINUTE = 15;
const DAY_MS = 86400000;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const cors = { 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST', vary: 'origin' };


// A signed letter, or null when something is missing or wrong
export function readLetter(b) {
  const name = typeof b?.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '', email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
  const picture = (s, max) => { try { if (typeof s !== 'string' || s.length > max) return false; const j = jpeg(bytes(s)); return !!j && j.w > 9 && j.h > 9 && j.w < 2001 && j.h < 2001 && (j.c === 1 || j.c === 3); } catch { return false; } };
  if (name.length < 2 || name.length > 80 || /[\u0000-\u001f]/.test(name) || email.length > 254 || !EMAIL.test(email)) return null;
  if (!Object.hasOwn(PRICES, b.price) || b.version !== VERSION || b.agree !== true || !picture(b.sign, 120000)) return null;
  if (!plain(name) && !picture(b.nameImage, 60000)) return null;
  return { name, email, price: Number(b.price), share: b.share === true, sign: b.sign, nameImage: plain(name) ? null : b.nameImage };
}

const toronto = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});
export function torontoTime(ms) {
  const p = Object.fromEntries(toronto.formatToParts(ms).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
export function dayBefore(day) {
  return new Date(Date.parse(day + 'T12:00:00Z') - DAY_MS).toISOString().slice(0, 10);
}

export function device(ua) {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Windows/.test(ua)) return 'Windows computer';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux/.test(ua)) return 'Linux computer';
  return 'Unknown device';
}

const KNOWN = [
  [/(^|\.)instagram\.com$|^instagram$|^ig$/, 'Instagram'], [/(^|\.)(facebook|fb)\.com$|^facebook$|^fb$/, 'Facebook'],
  [/(^|\.)tiktok\.com$|^tiktok$/, 'TikTok'], [/(^|\.)(linkedin\.com|lnkd\.in)$|^linkedin$/, 'LinkedIn'],
  [/(^|\.)(youtube\.com|youtu\.be)$|^youtube$/, 'YouTube'], [/(^|\.)(x\.com|twitter\.com|t\.co)$|^twitter$|^x$/, 'X'],
  [/(^|\.)threads\.(net|com)$|^threads$/, 'Threads'], [/(^|\.)reddit\.com$|^reddit$/, 'Reddit'],
  [/(^|\.)google\.[a-z.]+$|^google$/, 'Google'], [/(^|\.)bing\.com$/, 'Bing'],
];
export function source(value) {
  const s = String(value ?? '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,60}$/.test(s)) return 'Direct or unknown';
  return KNOWN.find(([re]) => re.test(s))?.[1] ?? s;
}

function place(cf) {
  let country = '';
  try { if (/^[A-Z]{2}$/.test(cf?.country)) country = new Intl.DisplayNames(['en'], { type: 'region' }).of(cf.country); } catch { /* unknown code */ }
  const state = ['US', 'CA'].includes(cf?.country) && cf.region && cf.region !== cf.city ? cf.region : '';   // there are many Springfields
  return [cf?.city, state, country].filter(Boolean).join(', ') || 'Unknown place';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/chat') return chat(request, env);
    if (pathname === '/telegram') return telegram(request, env);
    if (request.method === 'GET' && pathname === '/v.js') {
      return new Response(askFirst(request.cf) ? '' : CLIENT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'private, max-age=3600', 'cross-origin-resource-policy': 'cross-origin' } });
    }
    if (request.method === 'GET' && pathname === '/ask') {
      return new Response(askFirst(request.cf) ? 'no' : 'ok', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
    }
    if (request.method === 'GET' && pathname === '/test') {
      return new Response(await env.COUNTER.getByName('main').test(), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (request.method === 'POST' && pathname === '/city') {
      const origin = request.headers.get('origin'), head = { 'access-control-allow-origin': 'https://maps.bluejesus.design', vary: 'origin' };
      if (origin !== 'https://maps.bluejesus.design') return new Response(null, { status: 403 });
      const raw = await request.text(); let name = ''; try { name = raw.length < 500 ? JSON.parse(raw).city : ''; } catch { /* not ours */ }
      name = typeof name === 'string' ? name.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
      if (!/^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]{1,59}$/u.test(name)) return new Response(null, { status: 400, headers: head });
      const ok = await env.COUNTER.getByName('main').city(name, place(request.cf), request.headers.get('cf-connecting-ip') ?? '');
      return new Response(null, { status: ok ? 204 : 429, headers: head });
    }
    if (pathname === '/letter') {
      const origin = request.headers.get('origin'), allow = { ...cors, 'access-control-allow-origin': origin };
      if (!CAPE.includes(origin)) return new Response(null, { status: 403 });
      const reply = (body, status) => Response.json(body, { status, headers: { ...allow, 'cache-control': 'no-store' } });
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: allow });
      if (request.method !== 'POST') return reply({ error: 'Not allowed' }, 405);
      const raw = await request.text();
      if (raw.length > 200000) return reply({ error: 'Too large' }, 413);
      let b, letter; try { b = JSON.parse(raw); letter = readLetter(b); } catch { letter = null; }
      if (!letter) return reply({ error: 'Something is missing' }, 400);
      if (!await person(env, b.pass)) return reply({ error: 'Not checked' }, 403);
      const r = await env.COUNTER.getByName('main').letter(letter, request.headers.get('cf-connecting-ip') ?? '');
      if (r?.taken) return reply({ error: 'Already signed' }, 409);
      return r ? reply(r, 201) : reply({ error: 'Too many letters' }, 429);
    }
    if (request.method !== 'POST' || !['/hit', '/step'].includes(pathname)) return new Response('Not found', { status: 404 });
    if (!ORIGINS.includes(request.headers.get('origin'))) return new Response(null, { status: 403 });

    if (askFirst(request.cf)) return new Response(null, { status: 204 });
    const ua = request.headers.get('user-agent') ?? '';
    if (!ua || BOTS.test(ua) || MACHINES.includes(Number(request.cf?.asn))) return new Response(null, { status: 204 });

    const raw = await request.text();
    if (raw.length > 1000) return new Response(null, { status: 413 });
    let b; try { b = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
    if (!b || !Object.hasOwn(SITES, b.site) || !UUID.test(b.id)) return new Response(null, { status: 400 });

    if (pathname === '/step') {
      if (b.site !== 'music' || !Object.hasOwn(STEPS, b.step)) return new Response(null, { status: 400 });
      await env.COUNTER.getByName('main').step(b.site, b.id, b.step);
      return new Response(null, { status: 204 });
    }

    await env.COUNTER.getByName('main').visit({
      site: b.site, id: b.id, place: place(request.cf), device: device(ua), source: source(b.from),
      page: /^[\w.-]{1,60}$/.test(b.page ?? '') ? b.page : 'home', spot: b.site === 'map' ? NC.spot(request.cf) : null,
    }, request.headers.get('cf-connecting-ip') ?? '');
    return new Response(null, { status: 204 });
  },

  // Runs a few times around 5 am so a failed send is tried again. The counter sends it only once.
  async scheduled(event, env) {
    try { await env.CHAT.getByName('main').round(); } catch (e) { console.error('Chat round failed', e); }
    await env.COUNTER.getByName('main').sendWaiting();
    await env.COUNTER.getByName('main').cityRound();
    if (torontoTime(event.scheduledTime).hour !== SUMMARY_HOUR) return;
    await env.COUNTER.getByName('main').summary(event.scheduledTime);
    await env.COUNTER.getByName('main').week(event.scheduledTime);
  },
};

export class Counter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS visitors (site TEXT, id TEXT, last INTEGER, PRIMARY KEY (site, id));
      CREATE TABLE IF NOT EXISTS visits (day TEXT, site TEXT, id TEXT, at INTEGER, is_new INTEGER, place TEXT, source TEXT);
      CREATE INDEX IF NOT EXISTS visits_day ON visits (day, site);
      CREATE TABLE IF NOT EXISTS steps (day TEXT, site TEXT, id TEXT, step TEXT, at INTEGER, PRIMARY KEY (day, site, id, step));
      CREATE TABLE IF NOT EXISTS wanted (name TEXT PRIMARY KEY, n INTEGER);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS cities (key TEXT PRIMARY KEY, name TEXT, country TEXT, lat REAL, lon REAL, place TEXT, state TEXT, at INTEGER, told TEXT);
      CREATE TABLE IF NOT EXISTS letters (id TEXT PRIMARY KEY, at INTEGER, email TEXT UNIQUE, name TEXT, price INTEGER, share INTEGER, sign TEXT, name_image TEXT, version TEXT, sent INTEGER DEFAULT 0);
    `);
    this.recent = [];
    this.signed = [];
    this.asked = [];
    this.gate = new Gate();   // in memory only, for an hour at most
  }

  count(day, site) {
    const r = this.sql.exec('SELECT COUNT(DISTINCT id) people, COUNT(DISTINCT CASE WHEN is_new = 1 THEN id END) fresh, COUNT(*) visits FROM visits WHERE day = ? AND site = ?', day, site).one();
    return { ...r, returning: r.people - r.fresh };
  }

  // Once per person, per day and per step. Only for people whose visit was counted.
  async step(site, id, step) {
    if (!this.sql.exec('SELECT 1 FROM visitors WHERE site = ? AND id = ?', site, id).toArray().length) return;
    const now = Date.now();
    this.sql.exec('INSERT OR IGNORE INTO steps VALUES (?, ?, ?, ?, ?)', torontoTime(now).day, site, id, step, now);
  }

  // What people did between two days, and how many did none of it. Everyone counts once per line.
  did(site, a, b) {
    if (site !== 'music') return [];
    const n = Object.fromEntries(this.sql.exec('SELECT step, COUNT(DISTINCT id) n FROM steps WHERE site = ? AND day BETWEEN ? AND ? GROUP BY step', site, a, b).toArray().map(r => [r.step, r.n]));
    const none = this.sql.exec('SELECT COUNT(DISTINCT id) n FROM visits WHERE site = ? AND day BETWEEN ? AND ? AND id NOT IN (SELECT id FROM steps WHERE site = ? AND day BETWEEN ? AND ?)', site, a, b, site, a, b).one().n;
    return ['What they did:', ...Object.entries(STEPS).map(([k, text]) => `• ${n[k] ?? 0} ${text}`), `• ${none} did none of these`];
  }

  async visit(v, ip) {
    const now = Date.now(), { day } = torontoTime(now);
    const isNew = this.sql.exec('SELECT 1 FROM visitors WHERE site = ? AND id = ?', v.site, v.id).toArray().length === 0;
    if (!this.gate.let(ip, isNew, now)) return;   // one connection pretending to be many people
    this.sql.exec('INSERT INTO visitors VALUES (?, ?, ?) ON CONFLICT (site, id) DO UPDATE SET last = excluded.last', v.site, v.id, now);
    this.sql.exec('INSERT INTO visits VALUES (?, ?, ?, ?, ?, ?, ?)', day, v.site, v.id, now, isNew ? 1 : 0, v.place, v.source);
    if (v.spot) try { await this.newCity(v.spot, v.place); } catch (e) { console.error('New city check failed', e); }

    this.recent = this.recent.filter(t => now - t < 60000);
    this.recent.push(now);
    if (this.recent.length > MAX_ALERTS_PER_MINUTE + 1) return;
    if (this.recent.length === MAX_ALERTS_PER_MINUTE + 1) {
      await this.send('⏸ Many visitors at once. Alerts are paused until it slows down. Everyone is still counted.');
      return;
    }
    const c = this.count(day, v.site);
    await this.send([
      `${isNew ? '🟢 New' : '🔵 Returning'} visitor on ${SITES[v.site]}`,
      `${v.place} · ${v.device}`,
      `Came from: ${v.source}`,
      `Page: ${v.page}`,
      `Today: ${plural(c.people, 'visitor')} (${c.fresh} new, ${c.returning} returning)`,
    ].join('\n'));
  }

  // At most 5 cities an hour from one connection, and 100 in total.
  async city(name, from, ip) {
    const at = Date.now(), key = name.toLowerCase();
    this.asked = this.asked.filter(a => at - a.at < 3600000);
    if (this.asked.length >= 100 || this.asked.filter(a => a.ip === ip).length >= 5) return false;
    this.asked.push({ at, ip });
    this.sql.exec('INSERT INTO wanted VALUES (?, 1) ON CONFLICT (name) DO UPDATE SET n = n + 1', key);
    const { n } = this.sql.exec('SELECT n FROM wanted WHERE name = ?', key).one();
    return this.send(`🏙 City wanted: ${name}\nAsked for ${plural(n, 'time')}\nSent from: ${from}`);
  }

  // One letter per email, and the first one stays. Nobody can replace it by typing the same email.
  // The same letter sent twice by a slow connection gets the same answer again.
  async letter(d, ip) {
    const at = Date.now();
    this.signed = this.signed.filter(s => at - s.at < 3600000);
    if (this.signed.length >= 100 || this.signed.filter(s => s.ip === ip).length >= 5) return null;
    this.signed.push({ at, ip });
    const had = this.sql.exec('SELECT id, at, name, price, sign FROM letters WHERE email = ?', d.email).toArray()[0];
    if (had) return had.name === d.name && had.price === d.price && had.sign === d.sign ? { id: had.id, at: had.at, emailed: false } : { taken: true };
    const set = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', c = [...crypto.getRandomValues(new Uint8Array(8))].map(n => set[n % set.length]).join(''), id = c.slice(0, 4) + '-' + c.slice(4);
    this.sql.exec('INSERT INTO letters (id, at, email, name, price, share, sign, name_image, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, at, d.email, d.name, d.price, d.share ? 1 : 0, d.sign, d.nameImage, VERSION);
    const file = pdf({ ...d, id, at });
    await this.tell({ ...d, id }, file);
    return { id, at, emailed: await this.mail({ ...d, id }, file) };
  }

  async tell(d, file) {
    const { n, total } = this.sql.exec('SELECT COUNT(*) n, SUM(price) total FROM letters').one(), form = new FormData();
    form.set('chat_id', this.env.TELEGRAM_ADMIN_ID?.trim() ?? '');
    form.set('caption', `✍️ New letter of intent\n\n${d.name}\n${d.email}\nCA$${d.price}\nInvestors may see it: ${d.share ? 'yes' : 'no'}\n\n${plural(n, 'letter')} so far, worth CA$${total.toLocaleString('en-CA')} if everyone buys`);
    form.set('document', new Blob([file], { type: 'application/pdf' }), `Letter of intent ${d.id}.pdf`);
    let ok = false;
    try { ok = (await fetch(`${this.env.TELEGRAM_API ?? 'https://api.telegram.org'}/bot${this.env.DATA_BOT_TOKEN?.trim()}/sendDocument`, { method: 'POST', body: form })).ok; } catch { /* tried again later */ }
    if (ok) this.sql.exec('UPDATE letters SET sent = 1 WHERE id = ?', d.id); else console.error('Letter saved but not sent to Telegram', d.id);
  }

  async sendWaiting() {
    for (const l of this.sql.exec('SELECT * FROM letters WHERE sent = 0 AND version = ? ORDER BY at LIMIT 20', VERSION).toArray()) { const d = { ...l, share: !!l.share, nameImage: l.name_image }; await this.tell(d, pdf(d)); }
  }

  async mail(d, file) {
    if (!this.env.RESEND_API_KEY || !this.env.MAIL_FROM) return false;
    let content = ''; for (let i = 0; i < file.length; i += 0x6000) content += String.fromCharCode(...file.subarray(i, i + 0x6000));
    try {
      const r = await fetch(`${this.env.RESEND_API ?? 'https://api.resend.com'}/emails`, {
        method: 'POST', headers: { authorization: `Bearer ${this.env.RESEND_API_KEY.trim()}`, 'content-type': 'application/json', 'idempotency-key': 'letter-' + d.id },
        body: JSON.stringify({
          from: this.env.MAIL_FROM, to: [d.email], ...(this.env.MAIL_REPLY_TO && { reply_to: this.env.MAIL_REPLY_TO }), subject: 'Your letter of intent for the Revival Cape',
          text: `Thank you for supporting the Revival Cape.\n\nYour signed letter is attached. It is not an order, and you have paid nothing. We will write to you when the final design, price and delivery date are ready.\n\nThe letter says how to cancel. If you did not sign it, please tell us and we will delete it.\n\nBluejesus\nJaywhynot Inc., Toronto, Ontario`,
          attachments: [{ filename: 'Letter of intent - Revival Cape.pdf', content: btoa(content) }],
        }),
      });
      if (!r.ok) console.error('Email not sent', r.status);
      return r.ok;
    } catch { return false; }
  }

  async summary(ms) {
    const { day: today } = torontoTime(ms), day = dayBefore(today), before = dayBefore(day);
    const sent = this.sql.exec("SELECT v FROM meta WHERE k = 'summary'").toArray()[0]?.v;
    if (sent === day) return;

    const top = (column, site) => this.sql.exec(`SELECT ${column} name, COUNT(DISTINCT id) n FROM visits WHERE day = ? AND site = ? GROUP BY ${column} ORDER BY n DESC, name LIMIT 3`, day, site)
      .toArray().map(r => `${r.name} ${r.n}`).join(' · ');
    const title = new Date(day + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const blocks = Object.entries(SITES).map(([site, name]) => {
      const c = this.count(day, site), p = this.count(before, site);
      const lines = [name, `${plural(c.people, 'visitor')} (${p.people} the day before)`];
      if (c.people) lines.push(`${c.fresh} new, ${c.returning} returning`, plural(c.visits, 'visit'), `From: ${top('source', site)}`, `Places: ${top('place', site)}`, ...this.did(site, day, day));
      return lines.join('\n');
    });
    if (!await this.send(`📊 ${title}\n\n${blocks.join('\n\n')}`)) throw new Error('Summary not sent');

    this.sql.exec("INSERT INTO meta VALUES ('summary', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", day);
    this.sql.exec('DELETE FROM visits WHERE at < ?', ms - 90 * DAY_MS);
    this.sql.exec('DELETE FROM steps WHERE at < ?', ms - 90 * DAY_MS);
    this.sql.exec('DELETE FROM visitors WHERE last < ?', ms - 365 * DAY_MS);
  }

  // Mondays: Monday to Sunday of the week before, next to the week before that. Someone who came on three days is one visitor.
  async week(ms) {
    const { day: today } = torontoTime(ms);
    if (new Date(today + 'T12:00:00Z').getUTCDay() !== 1) return;
    if (this.sql.exec("SELECT v FROM meta WHERE k = 'week'").toArray()[0]?.v === today) return;
    const back = n => new Date(Date.parse(today + 'T12:00:00Z') - n * DAY_MS).toISOString().slice(0, 10);
    const span = (site, a, b) => this.sql.exec('SELECT COUNT(DISTINCT id) people, COUNT(DISTINCT CASE WHEN is_new = 1 THEN id END) fresh, COUNT(*) visits FROM visits WHERE site = ? AND day BETWEEN ? AND ?', site, a, b).one();
    const top = (column, site) => this.sql.exec(`SELECT ${column} name, COUNT(DISTINCT id) n FROM visits WHERE site = ? AND day BETWEEN ? AND ? GROUP BY ${column} ORDER BY n DESC, name LIMIT 3`, site, back(7), back(1)).toArray().map(r => `${r.name} ${r.n}`).join(' · ');
    const say = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'long', day: 'numeric', timeZone: 'UTC' });
    const blocks = Object.entries(SITES).map(([site, name]) => {
      const c = span(site, back(7), back(1)), p = span(site, back(14), back(8)), lines = [name, `${plural(c.people, 'visitor')} (${p.people} the week before)`];
      if (c.people) lines.push(`${c.fresh} new, ${c.people - c.fresh} returning`, plural(c.visits, 'visit'), `From: ${top('source', site)}`, `Places: ${top('place', site)}`, ...this.did(site, back(7), back(1)));
      return lines.join('\n');
    });
    const letters = this.sql.exec('SELECT at FROM letters WHERE at > ?', ms - 9 * DAY_MS).toArray().filter(l => { const d = torontoTime(l.at).day; return d >= back(7) && d <= back(1); }).length;
    if (!await this.send(`🗓 Your week: ${say(back(7))} to ${say(back(1))}\n\n${blocks.join('\n\n')}\n\n${plural(letters, 'signed letter')}`)) throw new Error('Week not sent');
    this.sql.exec("INSERT INTO meta VALUES ('week', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", today);
  }

  // Never shows a secret or an ID on the page. The ID goes only to the person who wrote to the bot.
  async test() {
    if (this.sql.exec("SELECT 1 FROM meta WHERE k = 'connected'").toArray().length) return 'Already connected.';
    if (Date.now() - (this.tested ?? 0) < 5000) return 'Wait 5 seconds, then reload.';
    this.tested = Date.now();
    if (!this.env.DATA_BOT_TOKEN) return 'DATA_BOT_TOKEN is not set yet.';
    if (!this.env.TELEGRAM_ADMIN_ID) {
      const r = await this.telegram('getUpdates', { allowed_updates: ['message'] });
      if (r.status === 401 || r.status === 404) return 'Telegram does not accept this bot token. Check DATA_BOT_TOKEN.';
      if (r.status === 409) return 'This bot is already connected to another service, so it cannot look up your ID here.';
      if (!r.ok) return 'Telegram could not be reached. Reload in a minute.';
      const people = [...new Set((r.data.result ?? []).filter(u => u.message?.chat?.type === 'private').map(u => u.message.chat.id))].slice(-5);
      if (!people.length) return 'The bot token works. Now open your bot in Telegram, press Start, and reload this page.';
      for (const id of people) await this.telegram('sendMessage', { chat_id: id, text: `Your Telegram ID is ${id}` });
      return 'The bot token works. Your bot just sent you your Telegram ID. Save it in Cloudflare as TELEGRAM_ADMIN_ID.';
    }
    const r = await this.telegram('sendMessage', { chat_id: this.env.TELEGRAM_ADMIN_ID.trim(), text: '✅ Connected. Visitor alerts will arrive here.' });
    if (r.status === 401 || r.status === 404) return 'Telegram does not accept this bot token. Check DATA_BOT_TOKEN.';
    if (r.status === 400 || r.status === 403) return 'The bot cannot write to you. Press Start in your bot, check TELEGRAM_ADMIN_ID, and reload.';
    if (!r.ok) return 'Telegram could not be reached. Reload in a minute.';
    this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('connected', '1')");
    return 'Connected. Check Telegram for the test message.';
  }

  // ---- New cities for Bluejesus Map ----
  // The map's own list of cities, from the live site. Kept for 30 minutes.
  async mapList(fresh) {
    if (!fresh && this.list && Date.now() - this.list.at < 1800000) return this.list.d;
    const r = await fetch(NC.LIST + '?t=' + Date.now(), { cf: { cacheTtl: 0 } });
    if (!r.ok) throw new Error('map list ' + r.status);
    const d = await r.json(); if (!Array.isArray(d.cities)) throw new Error('map list');
    this.list = { at: Date.now(), d }; return d;
  }

  github(path, init = {}) {
    const headers = { accept: 'application/vnd.github+json', 'user-agent': 'bluejesus-map-bot', 'x-github-api-version': '2022-11-28', ...init.headers };
    if (this.env.MAPS_GITHUB_TOKEN) headers.authorization = `Bearer ${this.env.MAPS_GITHUB_TOKEN.trim()}`;
    return fetch(`${this.env.GITHUB_API ?? 'https://api.github.com'}/repos/${NC.REPO}${path}`, { ...init, headers });
  }

  // The bigger of: what GitHub Pages publishes, and the whole repo with its history (GitHub suggests under 1 GB for both).
  async sizeMB() {
    const d = await this.mapList(true); let repo = 0;
    try { const r = await this.github(''); if (r.ok) repo = Math.round((await r.json()).size / 1024); } catch { /* use the site size */ }
    return Math.max(Number(d.siteMB) || 0, Number(d.repoMB) || 0, repo);   // repoMB: GitHub's own number can be days behind
  }

  once(k) { if (this.sql.exec('SELECT 1 FROM meta WHERE k = ?', k).toArray().length) return false; this.sql.exec('INSERT INTO meta VALUES (?, ?)', k, String(Date.now())); return true; }

  // A visitor of the map from this city. Counts people, not visits, from the last 90 days.
  async newCity(s, place) {
    const list = (await this.mapList()).cities;
    if (NC.covered(list, s)) return;
    const k = NC.key(s); let row = this.sql.exec('SELECT * FROM cities WHERE key = ?', k).toArray()[0];
    if (!row) { this.sql.exec("INSERT INTO cities VALUES (?, ?, ?, ?, ?, ?, 'seen', ?, '')", k, s.name, s.country, s.lat, s.lon, place, Date.now()); row = { state: 'seen' }; }
    if (row.state !== 'seen') return;
    if (!NC.allowed(this.env, s.country)) { this.sql.exec("UPDATE cities SET state = 'other' WHERE key = ?", k); await this.send(NC.say.other(s)); return; }
    if (this.people(place) < NC.needed(this.env)) return;
    this.sql.exec("UPDATE cities SET state = 'queued', at = ? WHERE key = ?", Date.now(), k);
    await this.nextCity();
  }

  people(place) { return this.sql.exec("SELECT COUNT(DISTINCT id) n FROM visits WHERE site = 'map' AND place = ?", place).one().n; }

  // Starts the oldest waiting city, one at a time, unless the site is near the limit.
  async nextCity() {
    if (this.sql.exec("SELECT 1 FROM cities WHERE state = 'building'").toArray().length) return;
    const c = this.sql.exec("SELECT * FROM cities WHERE state = 'queued' ORDER BY at LIMIT 1").toArray()[0];
    if (!c) return;
    const mb = await this.sizeMB(), lv = NC.level(mb + NC.CITY_MB);
    if (lv !== 'ok' && this.once('size-' + lv)) await this.send(NC.say[lv](mb));
    if (lv === 'stop') return;
    const n = this.people(c.place);
    if (!this.env.MAPS_GITHUB_TOKEN) { if (c.told !== 'nokey') { this.sql.exec("UPDATE cities SET told = 'nokey' WHERE key = ?", c.key); await this.send(NC.say.nokey(c, n)); } return; }
    const r = await this.github(`/actions/workflows/${NC.WORKFLOW}/dispatches`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { name: c.name, country: c.country, lat: String(c.lat), lon: String(c.lon) } }) }).catch(() => ({ ok: false, status: 0 }));
    if (!r.ok) { if (c.told !== 'error') { this.sql.exec("UPDATE cities SET told = 'error' WHERE key = ?", c.key); await this.send(NC.say.error(c, r.status)); } return; }
    this.sql.exec("UPDATE cities SET state = 'building', at = ?, told = 'adding' WHERE key = ?", Date.now(), c.key);
    await this.send(NC.say.adding(c, n));
  }

  // Every hour: a finished city is announced, a stuck one is reported, and the next one starts.
  async cityRound() {
    try {
      for (const c of this.sql.exec("SELECT * FROM cities WHERE state = 'building'").toArray()) {
        const list = (await this.mapList(true)).cities;
        if (list.some(x => NC.covered([x], c))) { this.sql.exec("UPDATE cities SET state = 'added' WHERE key = ?", c.key); await this.send(NC.say.live(c, await this.sizeMB())); }
        else if (Date.now() - c.at > NC.BUILD_HOURS * 3600000) { this.sql.exec("UPDATE cities SET state = 'failed' WHERE key = ?", c.key); await this.send(NC.say.failed(c)); }
      }
      await this.nextCity();
    } catch (e) { console.error('City round failed', e); }
  }

  async send(text) {
    const r = await this.telegram('sendMessage', { chat_id: this.env.TELEGRAM_ADMIN_ID?.trim(), text, link_preview_options: { is_disabled: true } });
    if (!r.ok) console.error('Telegram message not sent', r.status);
    return r.ok;
  }

  async telegram(method, body) {
    try {
      const r = await fetch(`${this.env.TELEGRAM_API ?? 'https://api.telegram.org'}/bot${this.env.DATA_BOT_TOKEN?.trim()}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  }
}
