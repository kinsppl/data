// Messages and bookings between a visitor of kinsppl.com and Jaywhy. The visitor uses the website, Jaywhy answers in Telegram.
// POST /chat      the website: send, book, act (on a booking), busy, read, block, unblock or delete
// POST /telegram  Telegram: Jaywhy's answers. Only his Telegram account, and only with the secret made below.
// A chat belongs to whoever has its key. The key stays in the visitor's browser; here only its hash is kept.
import { DurableObject } from 'cloudflare:workers';
import * as BK from './bookings.js';

export const CHAT_ORIGINS = ['https://kinsppl.com', 'https://www.kinsppl.com', 'https://kinsppl.github.io'];
const HOOK = 'https://data.kinsppl.workers.dev/telegram';
const FREE = 3;               // messages before the first answer
const MAX = 500;              // letters in one message
const HOUR = 3600000, YEAR = 365 * 86400000;
const KEY = /^[0-9a-f]{64}$/, CID = /^[0-9a-f]{32}$/;
// The same rule as on the website: no phone numbers, emails or links, from either side.
export const contact = t => /\S+@\S+\.\S+|https?:|www\.|(\d[\s().-]*){7,}/i.test(t);
const clean = t => (typeof t === 'string' ? t.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() : '');
export const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');

export async function chat(request, env) {
  const origin = request.headers.get('origin');
  if (!CHAT_ORIGINS.includes(origin)) return new Response(null, { status: 403 });
  const allow = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST', 'access-control-max-age': '86400', vary: 'origin', 'cache-control': 'no-store' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: allow });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: allow });
  const raw = await request.text(); let b = null;
  try { if (raw.length < 12000) b = JSON.parse(raw); } catch { /* not ours */ }
  if (!b || !KEY.test(b.key)) return Response.json({ error: 'bad' }, { status: 400, headers: allow });
  const r = await env.CHAT.getByName('main').web({ do: b.do, id: await sha(b.key), name: b.name, text: b.text, cid: b.cid, after: b.after, booking: b.booking, bid: b.id, act: b.act, more: b.more }, request.headers.get('cf-connecting-ip') ?? '');
  return Response.json(r.body, { status: r.status, headers: allow });
}

export async function telegram(request, env) {
  if (request.method !== 'POST' || !token(env) || request.headers.get('x-telegram-bot-api-secret-token') !== await secret(env)) return new Response(null, { status: 403 });
  let u; try { u = await request.json(); } catch { return new Response(null, { status: 400 }); }
  await env.CHAT.getByName('main').answer(u);
  return new Response('ok');
}
const token = env => env.CHAT_BOT_TOKEN?.trim() || env.DATA_BOT_TOKEN?.trim();   // CHAT_BOT_TOKEN: only if messages should get a bot of their own
const secret = env => sha('kinsppl-chat:' + token(env));

export class Chat extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, name TEXT, at INTEGER, last INTEGER, blocked INTEGER DEFAULT 0, stopped INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS messages (n INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT, by TEXT, text TEXT, at INTEGER, ref TEXT, sent INTEGER DEFAULT 1, UNIQUE (chat, ref));
      CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat, n);
      CREATE TABLE IF NOT EXISTS shown (mid INTEGER PRIMARY KEY, chat TEXT);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, chat TEXT, status TEXT, at INTEGER, data TEXT, mid INTEGER, kind TEXT);
      CREATE INDEX IF NOT EXISTS bookings_chat ON bookings (chat, at);
      CREATE INDEX IF NOT EXISTS bookings_status ON bookings (status);
      CREATE TABLE IF NOT EXISTS outbox (n INTEGER PRIMARY KEY AUTOINCREMENT, booking TEXT, kind TEXT);
    `);
    this.recent = [];
    this.tries = [];
  }

  row(id) { return this.sql.exec('SELECT * FROM chats WHERE id = ?', id).toArray()[0]; }
  left(id) {
    if (this.sql.exec("SELECT 1 FROM messages WHERE chat = ? AND by = 'host' LIMIT 1", id).toArray().length || this.sql.exec("SELECT 1 FROM bookings WHERE chat = ? AND status IN ('confirmed', 'live', 'feedback', 'done') LIMIT 1", id).toArray().length) return null;   // answered: no limit
    return Math.max(0, FREE - this.sql.exec('SELECT COUNT(*) n FROM messages WHERE chat = ?', id).one().n);
  }
  view(id, after = 0) {
    const c = this.row(id);
    return { messages: c ? this.sql.exec('SELECT n, by, text, at FROM messages WHERE chat = ? AND n > ? ORDER BY n LIMIT 500', id, after).toArray() : [], left: this.left(id), stopped: !!c?.stopped, bookings: this.mine(id), busy: this.busyTimes() };
  }

  /* ---------------------------------- bookings ---------------------------------- */
  get(id) { const x = typeof id === 'string' && this.sql.exec('SELECT * FROM bookings WHERE id = ?', id).toArray()[0]; if (!x) return null; const b = { ...x, data: JSON.parse(x.data) }; if (BK.sweep(b.data)) this.put(b); return b; }
  put(b) { this.sql.exec('UPDATE bookings SET status = ?, data = ? WHERE id = ?', b.data.status, JSON.stringify(b.data), b.id); }
  /** What the guest may see: never Jaywhy's PIN. */
  mine(chat) { return this.sql.exec('SELECT id FROM bookings WHERE chat = ? ORDER BY at DESC LIMIT 100', chat).toArray().map(({ id }) => { const { hostPin, about, langs, ...b } = this.get(id).data; return { id, ...b }; }); }
  taken() { return this.sql.exec("SELECT id FROM bookings WHERE status IN ('confirmed', 'live')").toArray().map(x => this.get(x.id)).filter(b => BK.TAKES.includes(b.data.status)); }
  /** Only times, never who. */
  busyTimes() { return this.taken().map(b => [Date.parse(b.data.start), BK.ends(b.data)]); }
  clash(start, minutes, skip) { const s = Date.parse(start), e = s + minutes * 60000; return this.taken().some(b => b.id !== skip && s < BK.ends(b.data) && e > Date.parse(b.data.start)); }
  tell(id, kind) { this.sql.exec('INSERT INTO outbox (booking, kind) VALUES (?, ?)', id, kind); }
  pin() { return String(1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000); }

  /** Something the guest did with a booking. Returns an error word, or nothing. */
  guestDid(b, act, more) {
    const d = b.data, is = (...x) => x.includes(d.status);
    if (act === 'cancel') { if (!is('waiting', 'offered', 'confirmed')) return 'late'; d.status = 'cancelled'; d.by = 'guest'; delete d.move; this.tell(b.id, 'gone'); }
    else if (act === 'offeryes') { if (!is('offered')) return 'late'; if (this.clash(d.start, BK.mins(d), b.id)) return 'taken'; Object.assign(d, { status: 'confirmed', pin: this.pin(), hostPin: this.pin() }); this.tell(b.id, 'took'); }
    else if (act === 'offerno') { if (!is('offered')) return 'late'; d.status = 'cancelled'; d.by = 'guest'; this.tell(b.id, 'turned'); }
    else if (act === 'change') {
      if (!is('waiting', 'confirmed') || d.move) return 'late';
      const start = BK.goodStart(more?.start); if (!start) return 'time';
      if (this.clash(start, BK.mins(d), b.id)) return 'taken';
      delete d.said;
      if (is('waiting')) { Object.assign(d, { start, created: Date.now(), said: 'Your request has the new time.' }); this.tell(b.id, 'time'); }
      else { d.move = { start, by: 'guest', created: Date.now(), late: Date.parse(d.start) - Date.now() < BK.DAY }; this.tell(b.id, 'move'); }
    }
    else if (act === 'moveno') { if (!d.move) return 'late'; delete d.move; d.said = 'The time stays the same.'; this.tell(b.id, 'moveback'); }
    else if (act === 'begin') {
      if (!is('confirmed')) return 'late';
      if (Date.now() < Date.parse(d.start) - BK.HOUR) return 'early';
      this.tries = this.tries.filter(t => Date.now() - t.at < BK.HOUR);
      if (this.tries.filter(t => t.id === b.id).length >= 10) return 'slow';
      if (more?.pin !== d.hostPin) { this.tries.push({ id: b.id, at: Date.now() }); return 'pin'; }
      delete d.move; Object.assign(d, { status: 'live', liveEnd: Date.now() + BK.mins(d) * 60000 }); this.tell(b.id, 'start');
    }
    else if (act === 'more') { if (!is('live') || !['15 min', '30 min', '45 min', '1 hr'].includes(more?.add)) return 'late'; if (d.asked === more.add) return; d.asked = more.add; this.tell(b.id, 'more'); }
    else if (act === 'leave') { if (is('feedback')) return; if (!is('live')) return 'late'; d.status = 'feedback'; this.tell(b.id, 'over'); }
    else if (act === 'feedback') {
      if (!is('feedback')) return 'late';
      const words = clean(more?.words).slice(0, 300), good = Array.isArray(more?.good) ? more.good.filter(g => ['Friendly', 'Easy to talk to', 'On time', 'I felt safe', 'Matched the description', 'Great place'].includes(g)) : [];
      if (![1, 2, 3, 4, 5].includes(more?.rating)) return 'bad'; if (contact(words)) return 'contact';
      Object.assign(d, { status: 'done', rating: more.rating, good, words }); this.tell(b.id, 'done');
    }
    else return 'bad';
    this.put(b);
    this.sql.exec('UPDATE chats SET last = ? WHERE id = ?', Date.now(), b.chat);
  }

  /** Jaywhy tapped a button. Returns the short note Telegram shows him. */
  hostDid(b, act) {
    const d = b.data, is = (...x) => x.includes(d.status), late = 'This has changed. The message now shows how it is.';
    if (act === 'yes') { if (!is('waiting') || d.custom) return late; if (this.clash(d.start, BK.mins(d), b.id)) return 'You already have a plan at that time. Decline this one, or cancel the other first.'; Object.assign(d, { status: 'confirmed', pin: this.pin(), hostPin: this.pin() }); }
    else if (act === 'no!') { if (!is('waiting', 'offered')) return late; d.status = 'declined'; }
    else if (act === 'off!') { if (!is('confirmed')) return late; d.status = 'cancelled'; d.by = 'host'; delete d.move; }
    else if (act === 'myes') { if (!is('confirmed') || !d.move) return late; if (this.clash(d.move.start, BK.mins(d), b.id)) return 'You already have a plan at that time.'; if (d.move.late) d.fixed = true; Object.assign(d, { start: d.move.start, said: 'The new time is agreed.' }); delete d.move; }
    else if (act === 'mno') { if (!is('confirmed') || !d.move) return late; delete d.move; d.said = 'Jaywhy can\'t do the new time, so the time stays the same.'; }
    else return '';
    d.hv++; this.put(b);
    return 'Done. They see it on kinsppl.com.';
  }
  who(chat) { const c = this.row(chat); return `${c?.name ?? 'Someone'} (${chat.slice(0, 4).toUpperCase()})`; }
  /** Draws the Telegram message of a booking again, as it is now. */
  async redraw(b, sure = '') { if (b.mid) await this.call('editMessageText', { chat_id: this.admin(), message_id: b.mid, ...BK.card(b.data, b.id, this.who(b.chat), b.kind, sure) }); }

  async tapped(c) {
    const note = (text, alert) => this.call('answerCallbackQuery', { callback_query_id: c.id, ...(text && { text, show_alert: !!alert }) });
    const [act, id] = String(c.data ?? '').split(':'), b = this.get(id);
    if (!b) return void await note('This booking was deleted.', true);
    if (act === 'no' || act === 'off') { const ok = act === 'no' ? ['waiting', 'offered'].includes(b.data.status) : b.data.status === 'confirmed'; await note(ok ? '' : 'This has changed.'); return void await this.redraw(b, ok ? act : ''); }
    const text = act === 'back' ? '' : this.hostDid(b, act);
    await note(text, text && !text.startsWith('Done')); await this.redraw(b);
  }

  async web(b, ip) {
    const ok = body => ({ status: 200, body }), no = (error, status = 400) => ({ status, body: { error } });
    const c = this.row(b.id), now = Date.now();
    if (b.do === 'read') return ok(this.view(b.id, Number.isSafeInteger(b.after) && b.after > 0 ? b.after : 0));
    if (b.do === 'busy') return ok({ busy: this.busyTimes() });
    if (b.do === 'delete') {
      const list = this.sql.exec('SELECT id FROM bookings WHERE chat = ?', b.id).toArray().map(x => this.get(x.id));
      if (list.some(x => BK.OPEN.includes(x.data.status))) return no('open', 409);
      this.sql.exec('DELETE FROM outbox WHERE booking IN (SELECT id FROM bookings WHERE chat = ?)', b.id); this.sql.exec('DELETE FROM bookings WHERE chat = ?', b.id);
      for (const [t, k] of [['messages', 'chat'], ['shown', 'chat'], ['chats', 'id']]) this.sql.exec(`DELETE FROM ${t} WHERE ${k} = ?`, b.id); return ok({});
    }
    if (b.do === 'block' || b.do === 'unblock') { this.sql.exec('UPDATE chats SET blocked = ? WHERE id = ?', b.do === 'block' ? 1 : 0, b.id);
      if (b.do === 'block') for (const x of this.sql.exec("SELECT id FROM bookings WHERE chat = ? AND status IN ('waiting', 'offered')", b.id).toArray()) { const k = this.get(x.id); if (!['waiting', 'offered'].includes(k.data.status)) continue; Object.assign(k.data, { status: 'cancelled', by: 'guest' }); this.put(k); await this.redraw(k); }
      return ok({});
    }
    if (b.do === 'act') {
      const x = this.get(b.bid); if (!x || x.chat !== b.id) return no('late', 404);
      const why = this.guestDid(x, b.act, b.more); if (why) return { status: why === 'slow' ? 429 : 409, body: { error: why, ...this.view(b.id) } };
      await this.connect(); await this.pass(); return ok(this.view(b.id));
    }
    if (b.do === 'book') return this.book(b, c, ip);
    if (b.do !== 'send') return no('bad');

    const text = clean(b.text), name = clean(b.name).replace(/\s+/g, ' ').slice(0, 60);
    if (!text || text.length > MAX || !name || !CID.test(b.cid)) return no('bad');
    if (contact(text) || contact(name)) return no('contact');
    if (c?.stopped || c?.blocked) return no('stopped', 403);
    if (c && this.sql.exec('SELECT 1 FROM messages WHERE chat = ? AND ref = ?', b.id, b.cid).toArray().length) return ok(this.view(b.id));   // the same message, sent twice by a slow connection
    if (this.left(b.id) === 0) return no('wait', 403);
    this.recent = this.recent.filter(r => now - r.at < HOUR);
    if (this.recent.length >= 300 || this.recent.filter(r => r.ip === ip).length >= 30) return no('slow', 429);
    this.recent.push({ at: now, ip });
    this.sql.exec('INSERT INTO chats (id, name, at, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, last = excluded.last', b.id, name, now, now);
    this.sql.exec("INSERT INTO messages (chat, by, text, at, ref, sent) VALUES (?, 'guest', ?, ?, ?, 0)", b.id, text, now, b.cid);
    await this.connect();
    await this.pass();
    return ok(this.view(b.id));
  }

  async book(b, c, ip) {
    const now = Date.now(), no = (error, status = 400) => ({ status, body: { error, ...this.view(b.id) } }), name = clean(b.name).replace(/\s+/g, ' ').slice(0, 60);
    if (!name || contact(name) || !CID.test(b.cid)) return no('bad');
    if (c?.stopped || c?.blocked) return no('stopped', 403);
    const id = (await sha(b.id + b.cid)).slice(0, 20);
    if (this.get(id)) return { status: 200, body: { id, ...this.view(b.id) } };   // the same request, sent twice by a slow connection
    const d = BK.read(b.booking, clean, contact); if (typeof d === 'string') return no(d);
    if (this.clash(d.start, BK.mins(d))) return no('taken', 409);
    this.recent = this.recent.filter(r => now - r.at < HOUR);
    if (this.mine(b.id).filter(x => ['waiting', 'offered'].includes(x.status)).length >= 3 || this.recent.filter(r => r.book).length >= 60 || this.recent.filter(r => r.book && r.ip === ip).length >= 8) return no('slow', 429);
    this.recent.push({ at: now, ip, book: true });
    this.sql.exec('INSERT INTO chats (id, name, at, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, last = excluded.last', b.id, name, now, now);
    this.sql.exec("INSERT INTO bookings (id, chat, status, at, data, kind) VALUES (?, ?, 'waiting', ?, ?, 'new')", id, b.id, now, JSON.stringify(d));
    this.tell(id, 'new');
    await this.connect(); await this.pass();
    return { status: 200, body: { id, ...this.view(b.id) } };
  }

  /** Sends what has not reached Telegram yet, in order. If Telegram is down, it is tried again every minute. */
  async pass() {
    if (this.busy) { this.more = true; return; }
    this.busy = true;
    try {
      do {
        this.more = false;
        for (const m of this.sql.exec('SELECT m.n, m.chat, m.text, c.name FROM messages m JOIN chats c ON c.id = m.chat WHERE m.sent = 0 ORDER BY m.n LIMIT 20').toArray()) {
          const first = this.sql.exec('SELECT MIN(n) n FROM messages WHERE chat = ?', m.chat).one().n === m.n;
          const title = '📩 New message on Kinsppl';   // bold, so it stands out from the visitor alerts
          const r = await this.call('sendMessage', { chat_id: this.admin(), text: `${title}\nFrom: ${m.name} (${m.chat.slice(0, 4).toUpperCase()})\n\n${m.text}\n\n↩️ Swipe left on this message to answer.${first ? ' Your answer shows on kinsppl.com. To stop this person, answer with /stop' : ''}`, entities: [{ type: 'bold', offset: 0, length: title.length }], link_preview_options: { is_disabled: true } });
          if (!r.ok) { console.error('Message saved but not sent to Telegram', r.status); await this.ctx.storage.setAlarm(Date.now() + 60000); return; }
          this.sql.exec('UPDATE messages SET sent = 1 WHERE n = ?', m.n);
          this.sql.exec('INSERT OR REPLACE INTO shown VALUES (?, ?)', r.data.result.message_id, m.chat);
        }
        for (const o of this.sql.exec('SELECT * FROM outbox ORDER BY n LIMIT 20').toArray()) {
          const b = this.get(o.booking);
          if (b) {
            const r = await this.call('sendMessage', { chat_id: this.admin(), ...BK.card(b.data, b.id, this.who(b.chat), o.kind) });
            if (!r.ok) { console.error('Booking saved but not sent to Telegram', r.status); await this.ctx.storage.setAlarm(Date.now() + 60000); return; }
            const mid = r.data.result.message_id;
            this.sql.exec('INSERT OR REPLACE INTO shown VALUES (?, ?)', mid, b.chat);
            this.sql.exec('UPDATE bookings SET mid = ?, kind = ? WHERE id = ?', mid, o.kind, b.id);
            if (b.mid) await this.call('editMessageReplyMarkup', { chat_id: this.admin(), message_id: b.mid });   // only the newest message has buttons
          }
          this.sql.exec('DELETE FROM outbox WHERE n = ?', o.n);
        }
      } while (this.more);
    } finally { this.busy = false; }
  }
  async alarm() { await this.pass(); }

  /** Something Jaywhy wrote to the bot. */
  async answer(u) {
    if (u?.callback_query) { if (String(u.callback_query.from?.id) === this.admin()) await this.tapped(u.callback_query); return; }
    const m = u?.message; if (!m || String(m.from?.id) !== this.admin() || String(m.chat?.id) !== this.admin()) return;
    const say = text => this.call('sendMessage', { chat_id: this.admin(), text, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
    if (/^\/start\b/.test(m.text ?? '')) return;
    const id = m.reply_to_message && this.sql.exec('SELECT chat FROM shown WHERE mid = ?', m.reply_to_message.message_id).toArray()[0]?.chat, c = id && this.row(id);
    if (!c) return void await say(m.reply_to_message ? 'Not sent. That message is not from a chat, or the person deleted it.' : 'Not sent. Swipe left on the person\'s message first, then write your answer.');
    const text = clean(m.text);
    if (/^\/stop$/i.test(text) || /^\/allow$/i.test(text)) { const on = /stop/i.test(text); this.sql.exec('UPDATE chats SET stopped = ? WHERE id = ?', on ? 1 : 0, id); return void await say(on ? `${c.name} can't write to you anymore. Answer with /allow to undo it.` : `${c.name} can write to you again.`); }
    // A price: a number, answered to a request that has no fixed price
    const price = /^\$?\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:\$|cad|dollars?)?$/i.exec(text)?.[1], pid = price && this.sql.exec('SELECT id FROM bookings WHERE mid = ?', m.reply_to_message.message_id).toArray()[0]?.id, b = pid && this.get(pid);
    if (b?.data.custom && ['waiting', 'offered'].includes(b.data.status)) {
      Object.assign(b.data, { status: 'offered', total: Number(price.replace(',', '.')), created: Date.now() }); b.data.hv++; this.put(b);
      await this.redraw(b); return void await say(`Sent: ${BK.money(b.data.total)}. They have 24 hours to say yes.`);
    }
    if (!text) return void await say('Not sent. Only words can go to the website for now.');
    if (text.length > 2000) return void await say('Not sent. Please keep it under 2,000 letters.');
    if (contact(text)) return void await say('Not sent. Phone numbers, emails and links are blocked in Kinsppl chats, for both sides.');
    if (c.blocked) return void await say('Not sent. This chat is closed.');
    const now = Date.now();
    this.sql.exec("INSERT OR IGNORE INTO messages (chat, by, text, at, ref) VALUES (?, 'host', ?, ?, ?)", id, text, now, 'tg' + m.message_id);   // Telegram may send the same answer twice
    this.sql.exec('UPDATE chats SET last = ? WHERE id = ?', now, id);
    this.sql.exec('INSERT OR REPLACE INTO shown VALUES (?, ?)', m.message_id, id);   // answering your own answer works too
    await this.call('setMessageReaction', { chat_id: this.admin(), message_id: m.message_id, reaction: [{ type: 'emoji', emoji: '👍' }] });
  }

  /** Tells Telegram where to bring the answers. Once, and never over a connection that something else uses. */
  async connect() {
    if (!token(this.env) || !this.admin()) return;
    const key = await secret(this.env), url = this.env.HOOK_URL ?? HOOK;
    if (this.sql.exec("SELECT v FROM meta WHERE k = 'hook'").toArray()[0]?.v === key + ':2') return;   // :2 since the booking buttons
    const now = await this.call('getWebhookInfo', {});
    if (!now.ok) return;
    if (now.data.result?.url && now.data.result.url !== url) return console.error('This bot already brings its messages to another service');
    const r = await this.call('setWebhook', { url, secret_token: key, allowed_updates: ['message', 'callback_query'] });
    if (r.ok) this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('hook', ?)", key + ':2'); else console.error('Telegram did not connect', r.status);
  }

  /** Every hour: connect if needed, send what waits, and delete chats a year after their last message. */
  async round() {
    await this.connect(); await this.pass();
    for (const x of this.sql.exec("SELECT id, status FROM bookings WHERE status IN ('waiting', 'offered', 'confirmed', 'live')").toArray()) { const b = this.get(x.id); if (b.data.status !== x.status) await this.redraw(b); }
    const old = Date.now() - YEAR;
    this.sql.exec('DELETE FROM bookings WHERE chat IN (SELECT id FROM chats WHERE last < ?)', old);
    for (const [t, k] of [['messages', 'chat'], ['shown', 'chat'], ['chats', 'id']]) this.sql.exec(`DELETE FROM ${t} WHERE ${k} IN (SELECT id FROM chats WHERE last < ?)`, old);
  }

  admin() { return this.env.TELEGRAM_ADMIN_ID?.trim() ?? ''; }
  async call(method, body) {
    try {
      const r = await fetch(`${this.env.TELEGRAM_API ?? 'https://api.telegram.org'}/bot${token(this.env)}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  }
}
