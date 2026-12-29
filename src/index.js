// Visitor alerts for Kinsppl and Blue Jesus, sent to Telegram.
// GET  /v.js  the small script both websites load
// POST /hit   one visit: counted, then sent to Telegram straight away
// GET  /test  setup check: finds your Telegram ID, then sends one test message
// Schedule    the daily summary at 5 am Toronto time
// Secrets: VISITS_BOT_TOKEN, TELEGRAM_ADMIN_ID
import { DurableObject } from 'cloudflare:workers';
import { CLIENT } from './client.js';

const SITES = { kinsppl: 'Kinsppl', bluejesus: 'Blue Jesus' };
const ORIGINS = ['https://kinsppl.com', 'https://www.kinsppl.com', 'https://kinsppl.github.io'];
const BOTS = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|whatsapp|telegram|monitor|curl|wget|python|axios|scrap/i;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SUMMARY_HOUR = 5;
const MAX_ALERTS_PER_MINUTE = 15;
const DAY_MS = 86400000;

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
  return [cf?.city, country].filter(Boolean).join(', ') || 'Unknown place';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/v.js') {
      return new Response(CLIENT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'cross-origin-resource-policy': 'cross-origin' } });
    }
    if (request.method === 'GET' && pathname === '/test') {
      return new Response(await env.COUNTER.getByName('main').test(), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (request.method !== 'POST' || pathname !== '/hit') return new Response('Not found', { status: 404 });
    if (!ORIGINS.includes(request.headers.get('origin'))) return new Response(null, { status: 403 });

    const ua = request.headers.get('user-agent') ?? '';
    if (!ua || BOTS.test(ua)) return new Response(null, { status: 204 });

    const raw = await request.text();
    if (raw.length > 1000) return new Response(null, { status: 413 });
    let b; try { b = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
    if (!b || !Object.hasOwn(SITES, b.site) || !UUID.test(b.id)) return new Response(null, { status: 400 });

    await env.COUNTER.getByName('main').visit({
      site: b.site, id: b.id, place: place(request.cf), device: device(ua), source: source(b.from),
      page: /^[\w.-]{1,60}$/.test(b.page ?? '') ? b.page : 'home',
    });
    return new Response(null, { status: 204 });
  },

  // Runs a few times around 5 am so a failed send is tried again. The counter sends it only once.
  async scheduled(event, env) {
    if (torontoTime(event.scheduledTime).hour !== SUMMARY_HOUR) return;
    await env.COUNTER.getByName('main').summary(event.scheduledTime);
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
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    this.recent = [];
  }

  count(day, site) {
    const r = this.sql.exec('SELECT COUNT(DISTINCT id) people, COUNT(DISTINCT CASE WHEN is_new = 1 THEN id END) fresh, COUNT(*) visits FROM visits WHERE day = ? AND site = ?', day, site).one();
    return { ...r, returning: r.people - r.fresh };
  }

  async visit(v) {
    const now = Date.now(), { day } = torontoTime(now);
    const isNew = this.sql.exec('SELECT 1 FROM visitors WHERE site = ? AND id = ?', v.site, v.id).toArray().length === 0;
    this.sql.exec('INSERT INTO visitors VALUES (?, ?, ?) ON CONFLICT (site, id) DO UPDATE SET last = excluded.last', v.site, v.id, now);
    this.sql.exec('INSERT INTO visits VALUES (?, ?, ?, ?, ?, ?, ?)', day, v.site, v.id, now, isNew ? 1 : 0, v.place, v.source);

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
      if (c.people) lines.push(`${c.fresh} new, ${c.returning} returning`, plural(c.visits, 'visit'), `From: ${top('source', site)}`, `Places: ${top('place', site)}`);
      return lines.join('\n');
    });
    if (!await this.send(`📊 ${title}\n\n${blocks.join('\n\n')}`)) throw new Error('Summary not sent');

    this.sql.exec("INSERT INTO meta VALUES ('summary', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", day);
    this.sql.exec('DELETE FROM visits WHERE at < ?', ms - 90 * DAY_MS);
    this.sql.exec('DELETE FROM visitors WHERE last < ?', ms - 365 * DAY_MS);
  }

  // Never shows a secret or an ID on the page. The ID goes only to the person who wrote to the bot.
  async test() {
    if (this.sql.exec("SELECT 1 FROM meta WHERE k = 'connected'").toArray().length) return 'Already connected.';
    if (Date.now() - (this.tested ?? 0) < 5000) return 'Wait 5 seconds, then reload.';
    this.tested = Date.now();
    if (!this.env.VISITS_BOT_TOKEN) return 'VISITS_BOT_TOKEN is not set yet.';
    if (!this.env.TELEGRAM_ADMIN_ID) {
      const r = await this.telegram('getUpdates', { allowed_updates: ['message'] });
      if (r.status === 401 || r.status === 404) return 'Telegram does not accept this bot token. Check VISITS_BOT_TOKEN.';
      if (r.status === 409) return 'This bot is already connected to another service, so it cannot look up your ID here.';
      if (!r.ok) return 'Telegram could not be reached. Reload in a minute.';
      const people = [...new Set((r.data.result ?? []).filter(u => u.message?.chat?.type === 'private').map(u => u.message.chat.id))].slice(-5);
      if (!people.length) return 'The bot token works. Now open your bot in Telegram, press Start, and reload this page.';
      for (const id of people) await this.telegram('sendMessage', { chat_id: id, text: `Your Telegram ID is ${id}` });
      return 'The bot token works. Your bot just sent you your Telegram ID. Save it in Cloudflare as TELEGRAM_ADMIN_ID.';
    }
    const r = await this.telegram('sendMessage', { chat_id: this.env.TELEGRAM_ADMIN_ID.trim(), text: '✅ Connected. Visitor alerts will arrive here.' });
    if (r.status === 401 || r.status === 404) return 'Telegram does not accept this bot token. Check VISITS_BOT_TOKEN.';
    if (r.status === 400 || r.status === 403) return 'The bot cannot write to you. Press Start in your bot, check TELEGRAM_ADMIN_ID, and reload.';
    if (!r.ok) return 'Telegram could not be reached. Reload in a minute.';
    this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('connected', '1')");
    return 'Connected. Check Telegram for the test message.';
  }

  async send(text) {
    const r = await this.telegram('sendMessage', { chat_id: this.env.TELEGRAM_ADMIN_ID?.trim(), text, link_preview_options: { is_disabled: true } });
    if (!r.ok) console.error('Telegram message not sent', r.status);
    return r.ok;
  }

  async telegram(method, body) {
    try {
      const r = await fetch(`${this.env.TELEGRAM_API ?? 'https://api.telegram.org'}/bot${this.env.VISITS_BOT_TOKEN?.trim()}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  }
}
