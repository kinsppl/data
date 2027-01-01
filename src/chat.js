// Messages and bookings between a visitor of kinsppl.com and Jaywhy. The visitor uses the website, Jaywhy answers in Telegram.
// POST /chat      the website: send, book, act (on a booking), host (apply to be a Kinsperson), busy, read, block, unblock or delete,
//                 and enter, profile and leave for accounts (src/accounts.js)
// POST /telegram  Telegram: Jaywhy's answers. Only his Telegram account, and only with the secret made below.
// A chat belongs to whoever has its key. The key stays in the visitor's browser; here only its hash is kept. Of an account, every browser has its own key.
import { DurableObject } from 'cloudflare:workers';
import { person } from './person.js';
import * as BK from './bookings.js';
import * as PAY from './stripe.js';
import * as HOST from './hosts.js';
import * as ACC from './accounts.js';

export const CHAT_ORIGINS = ['https://kinsppl.com', 'https://www.kinsppl.com', 'https://kinsppl.github.io'];
const HOOK = 'https://jaywhynot-server.kinsppl.workers.dev/telegram', HOOK_OLD = 'https://data.kinsppl.workers.dev/telegram';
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
  const r = await env.CHAT.getByName('main').web({ do: b.do, id: await sha(b.key), name: b.name, text: b.text, cid: b.cid, after: b.after, booking: b.booking, host: b.host, bid: b.id, act: b.act, more: b.more, site: origin }, request.headers.get('cf-connecting-ip') ?? '');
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
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, booking TEXT, cents INTEGER, url TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS returns (pi TEXT PRIMARY KEY, booking TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS hosts (chat TEXT PRIMARY KEY, data TEXT, at INTEGER, sent INTEGER DEFAULT 0, again INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS accounts (chat TEXT PRIMARY KEY, profile TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS keys (id TEXT PRIMARY KEY, chat TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS keys_chat ON keys (chat, at);
    `);
    this.recent = [];
    this.tries = [];
    this.locks = new Set();   // bookings whose money is moving right now
  }

  /* ---------------------------------- accounts ---------------------------------- */
  account(chat) { return this.sql.exec('SELECT * FROM accounts WHERE chat = ?', chat).toArray()[0]; }
  /** Everything of one chat goes to another: what someone wrote or booked before they had an account. */
  move(from, to) {
    if (from === to) return;
    for (const t of ['messages', 'hosts']) { this.sql.exec(`UPDATE OR IGNORE ${t} SET chat = ? WHERE chat = ?`, to, from); this.sql.exec(`DELETE FROM ${t} WHERE chat = ?`, from); }
    for (const t of ['bookings', 'shown']) this.sql.exec(`UPDATE ${t} SET chat = ? WHERE chat = ?`, to, from);
    const a = this.row(from), b = this.row(to); if (!a) return;
    if (!b) return void this.sql.exec('UPDATE chats SET id = ? WHERE id = ?', to, from);
    this.sql.exec('UPDATE chats SET last = MAX(last, ?), blocked = MAX(blocked, ?), stopped = MAX(stopped, ?) WHERE id = ?', a.last, a.blocked, a.stopped, to); this.sql.exec('DELETE FROM chats WHERE id = ?', from);
  }
  /** Google brought someone back to the website. This browser now opens their account. */
  async enter(b, ip) {
    const no = (error, status) => ({ status, body: { error } }), now = Date.now(), had = b.id !== b.browser && this.account(b.id);
    let name = {}, chat = b.id;
    if (!had) {   // the same sign-in, sent twice by a slow connection, needs no new code
      this.recent = this.recent.filter(r => now - r.at < HOUR);
      if (this.recent.filter(r => r.enter).length >= 300 || this.recent.filter(r => r.enter && r.ip === ip).length >= 30) return no('slow', 429);
      this.recent.push({ at: now, ip, enter: true });
      const who = await ACC.google(this.env, b.more?.code, b.more?.verifier); if (who.error) return no(who.error, who.error === 'code' ? 400 : 503);
      name = who.name; chat = await sha('kinsppl-account:' + who.uid);
      this.sql.exec('INSERT INTO accounts (chat, at) VALUES (?, ?) ON CONFLICT (chat) DO UPDATE SET at = excluded.at', chat, now);
      this.sql.exec('INSERT OR REPLACE INTO keys VALUES (?, ?, ?)', b.browser, chat, now);
      this.sql.exec('DELETE FROM keys WHERE chat = ? AND id NOT IN (SELECT id FROM keys WHERE chat = ? ORDER BY at DESC LIMIT 20)', chat, chat);
      this.move(b.browser, chat);
    }
    const p = this.account(chat).profile, h = this.sql.exec('SELECT data FROM hosts WHERE chat = ?', chat).toArray()[0]?.data;
    return { status: 200, body: { name, me: p ? JSON.parse(p) : null, host: h ? JSON.parse(h) : null, blocked: !!this.row(chat)?.blocked, ...this.view(chat) } };
  }

  row(id) { return this.sql.exec('SELECT * FROM chats WHERE id = ?', id).toArray()[0]; }
  left(id) {
    if (this.sql.exec("SELECT 1 FROM messages WHERE chat = ? AND by = 'host' LIMIT 1", id).toArray().length || this.sql.exec("SELECT 1 FROM bookings WHERE chat = ? AND status IN ('confirmed', 'live', 'feedback', 'done') LIMIT 1", id).toArray().length) return null;   // answered: no limit
    return Math.max(0, FREE - this.sql.exec('SELECT COUNT(*) n FROM messages WHERE chat = ?', id).one().n);
  }
  view(id, after = 0) {
    const c = this.row(id);
    return { messages: c ? this.sql.exec('SELECT n, by, text, at FROM messages WHERE chat = ? AND n > ? ORDER BY n LIMIT 500', id, after).toArray() : [], left: this.left(id), stopped: !!c?.stopped, account: !!this.account(id), bookings: this.mine(id), busy: this.busyTimes(), pay: PAY.mode(this.env) };
  }

  /* ---------------------------------- bookings ---------------------------------- */
  get(id) { const x = typeof id === 'string' && this.sql.exec('SELECT * FROM bookings WHERE id = ?', id).toArray()[0]; if (!x) return null; const b = { ...x, data: JSON.parse(x.data) }; if (BK.sweep(b.data)) this.put(b); return b; }
  put(b) {
    if (BK.goesBack(b.data)) {   // the only place where money starts its way back
      Object.assign(b.data, { got: b.data.pay === 'held' ? 'hold' : 'money', pay: 'returning' });
      this.sql.exec('INSERT OR IGNORE INTO returns VALUES (?, ?, ?)', b.data.pi, b.id, Date.now()); this.soon(1000);
    }
    this.sql.exec('UPDATE bookings SET status = ?, data = ? WHERE id = ?', b.data.status, JSON.stringify(b.data), b.id);
  }
  /** What the guest may see: never Jaywhy's PIN, and nothing that was not sent yet. */
  mine(chat) { return this.sql.exec('SELECT id FROM bookings WHERE chat = ? AND status != \'unpaid\' ORDER BY at DESC LIMIT 100', chat).toArray().map(({ id }) => { const { hostPin, about, langs, pi, ...b } = this.get(id).data; return { id, ...b }; }); }
  taken() { return this.sql.exec("SELECT id FROM bookings WHERE status IN ('confirmed', 'live')").toArray().map(x => this.get(x.id)).filter(b => BK.TAKES.includes(b.data.status)); }
  /** Only times, never who. */
  busyTimes() { return this.taken().map(b => [Date.parse(b.data.start), BK.ends(b.data)]); }
  clash(start, minutes, skip) { const s = Date.parse(start), e = s + minutes * 60000; return this.taken().some(b => b.id !== skip && s < BK.ends(b.data) && e > Date.parse(b.data.start)); }
  tell(id, kind) { this.sql.exec('INSERT INTO outbox (booking, kind) VALUES (?, ?)', id, kind); }
  pin() { return String(1000 + crypto.getRandomValues(new Uint32Array(1))[0] % 9000); }

  /** Something the guest did with a booking. Returns an error word, or nothing. */
  guestDid(b, act, more) {
    const d = b.data, is = (...x) => x.includes(d.status);
    if (this.locks.has(b.id)) return 'moment';
    if (act === 'cancel') { if (!is('waiting', 'offered', 'confirmed')) return 'late'; if (is('confirmed') && d.pay === 'charged' && (d.fixed || Date.parse(d.start) - Date.now() < BK.DAY)) Object.assign(d, { late: true, pay: 'kept' }); d.status = 'cancelled'; d.by = 'guest'; delete d.move; this.tell(b.id, 'gone'); }
    else if (act === 'offeryes') { if (!is('offered')) return 'late'; if (PAY.mode(this.env) && d.total > 0) return 'pay'; if (this.clash(d.start, BK.mins(d), b.id)) return 'taken'; Object.assign(d, { status: 'confirmed', pin: this.pin(), hostPin: this.pin() }); this.tell(b.id, 'took'); }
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
    else if (act === 'rf!') { if (!['charged', 'kept'].includes(d.pay) || ['confirmed', 'live'].includes(d.status)) return late; d.back = true; }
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
    if (this.locks.has(id)) return void await note('One moment, the payment is moving. Please try again.', true);
    if (['no', 'off', 'rf'].includes(act)) { const ok = act === 'no' ? ['waiting', 'offered'].includes(b.data.status) : act === 'off' ? b.data.status === 'confirmed' : ['charged', 'kept'].includes(b.data.pay); await note(ok ? '' : 'This has changed.'); return void await this.redraw(b, ok ? act : ''); }
    if (act === 'yes' && b.data.pay === 'held' && b.data.status === 'waiting' && !this.clash(b.data.start, BK.mins(b.data), id)) {
      this.locks.add(id); const paid = await PAY.take(this.env, b.data.pi).finally(() => this.locks.delete(id));
      if (!paid) return void await note("Stripe couldn't charge the card, so nothing changed. Try again in a minute. If it keeps failing, decline.", true);
      const now = this.get(id); now.data.pay = 'charged'; this.put(now);
      const text = this.hostDid(now, act); await note(text, !text.startsWith('Done')); await this.work(); return void await this.redraw(this.get(id));
    }
    const text = act === 'back' ? '' : this.hostDid(b, act);
    await note(text, text && !text.startsWith('Done')); await this.work(); await this.redraw(this.get(id));
  }

  /** True when a robot could be sending this. Asked for every booking and every application to become a Kinsperson, and for messages until Jaywhy has answered. What already arrived is not asked again. */
  async unchecked(b) {
    if (b.do === 'host') return !await person(this.env, b.more?.pass);
    if (!['send', 'book'].includes(b.do) || !CID.test(b.cid)) return false;   // a wrong cid is refused further on
    if (b.do === 'book' ? this.get((await sha(b.id + b.cid)).slice(0, 20)) : this.left(b.id) === null || this.sql.exec('SELECT 1 FROM messages WHERE chat = ? AND ref = ?', b.id, b.cid).toArray().length) return false;
    return !await person(this.env, b.more?.pass);
  }
  async web(b, ip) {
    const ok = body => ({ status: 200, body }), no = (error, status = 400) => ({ status, body: { error } });
    b.browser = b.id; b.id = this.sql.exec('SELECT chat FROM keys WHERE id = ?', b.id).toArray()[0]?.chat ?? b.id;   // from here on, the chat of the account
    if (b.do === 'enter') return this.enter(b, ip);
    if (b.do === 'leave') { this.sql.exec('DELETE FROM keys WHERE id = ?', b.browser); return ok({}); }
    if (b.do === 'profile') {
      if (!this.account(b.id)) return no('signin', 401);
      const d = ACC.read(b.more?.me, clean, contact); if (typeof d === 'string') return no(d);
      this.sql.exec('UPDATE accounts SET profile = ?, at = ? WHERE chat = ?', JSON.stringify(d), Date.now(), b.id); return ok({});
    }
    if (b.do === 'book' && PAY.mode(this.env) === 'live' && !this.account(b.id)) return no('signin', 401);   // real money only with an account, so a booking is never lost with a phone
    if (await this.unchecked(b)) return no('robot', 403);
    const c = this.row(b.id), now = Date.now();
    if (b.do === 'read') return ok(this.view(b.id, Number.isSafeInteger(b.after) && b.after > 0 ? b.after : 0));
    if (b.do === 'busy') { await this.hello(); return ok({ busy: this.busyTimes(), pay: PAY.mode(this.env) }); }
    if (b.do === 'delete') {
      const list = this.sql.exec('SELECT id FROM bookings WHERE chat = ?', b.id).toArray().map(x => this.get(x.id));
      if (list.some(x => BK.OPEN.includes(x.data.status))) return no('open', 409);
      this.sql.exec('DELETE FROM outbox WHERE booking IN (SELECT id FROM bookings WHERE chat = ?)', b.id); this.sql.exec('DELETE FROM bookings WHERE chat = ?', b.id);
      for (const [t, k] of [['messages', 'chat'], ['shown', 'chat'], ['hosts', 'chat'], ['keys', 'chat'], ['accounts', 'chat'], ['chats', 'id']]) this.sql.exec(`DELETE FROM ${t} WHERE ${k} = ?`, b.id); return ok({});
    }
    if ((b.do === 'block' || b.do === 'unblock') && this.sql.exec('SELECT id FROM bookings WHERE chat = ?', b.id).toArray().some(x => this.locks.has(x.id))) return no('moment', 409);
    if (b.do === 'block' || b.do === 'unblock') { this.sql.exec('UPDATE chats SET blocked = ? WHERE id = ?', b.do === 'block' ? 1 : 0, b.id);
      if (b.do === 'block') for (const x of this.sql.exec("SELECT id FROM bookings WHERE chat = ? AND status IN ('waiting', 'offered')", b.id).toArray()) { const k = this.get(x.id); if (!['waiting', 'offered'].includes(k.data.status)) continue; Object.assign(k.data, { status: 'cancelled', by: 'guest' }); this.put(k); await this.redraw(k); }
      await this.work(); return ok({});
    }
    if (b.do === 'act') {
      const x = this.get(b.bid); if (!x || x.chat !== b.id) return no('late', 404);
      if (b.act === 'check') { await this.look(x.id); await this.pass(); const s = this.get(b.bid)?.data.status; return ok({ now: s ?? 'gone', ...this.view(b.id) }); }
      if (b.act === 'pay') return this.payOffer(x, b);
      const why = this.guestDid(x, b.act, b.more); if (why) return { status: why === 'slow' ? 429 : 409, body: { error: why, ...this.view(b.id) } };
      await this.connect(); await this.work(); return ok(this.view(b.id));
    }
    if (b.do === 'book') return this.book(b, c, ip);
    if (b.do === 'host') return this.apply(b, c, ip);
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
    const had = this.get(id);
    if (had?.data.status === 'unpaid') { const url = this.sql.exec('SELECT url FROM sessions WHERE booking = ?', id).toArray()[0]?.url; return url ? { status: 200, body: { id, url, ...this.view(b.id) } } : no('stripe', 502); }
    if (had) return { status: 200, body: { id, ...this.view(b.id) } };   // the same request, sent twice by a slow connection
    const d = BK.read(b.booking, clean, contact); if (typeof d === 'string') return no(d);
    if (this.clash(d.start, BK.mins(d))) return no('taken', 409);
    this.recent = this.recent.filter(r => now - r.at < HOUR);
    if (this.mine(b.id).filter(x => ['waiting', 'offered'].includes(x.status)).length >= 3 || this.recent.filter(r => r.book).length >= 60 || this.recent.filter(r => r.book && r.ip === ip).length >= 8) return no('slow', 429);
    this.recent.push({ at: now, ip, book: true });
    this.sql.exec('INSERT INTO chats (id, name, at, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, last = excluded.last', b.id, name, now, now);
    const paying = !!PAY.mode(this.env); if (paying) d.money = true;
    if (paying && d.total > 0) d.status = 'unpaid';   // Jaywhy hears about it when the card is held
    this.sql.exec("INSERT INTO bookings (id, chat, status, at, data, kind) VALUES (?, ?, ?, ?, ?, 'new')", id, b.id, d.status, now, JSON.stringify(d));
    if (d.status === 'unpaid') {
      const url = await this.checkout(this.get(id), b.site, b.cid, true);
      if (!url) { this.sql.exec("DELETE FROM bookings WHERE id = ? AND status = 'unpaid'", id); return no('stripe', 502); }
      return { status: 200, body: { id, url, ...this.view(b.id) } };
    }
    this.tell(id, 'new');
    await this.connect(); await this.pass();
    return { status: 200, body: { id, ...this.view(b.id) } };
  }

  /** Someone applies to be a Kinsperson, or changes what they sent. Saved first, so it is never lost when Telegram is down. */
  async apply(b, c, ip) {
    const now = Date.now(), no = (error, status = 400) => ({ status, body: { error } }), name = clean(b.name).replace(/\s+/g, ' ').slice(0, 60);
    if (!name || contact(name)) return no('bad');
    if (c?.stopped || c?.blocked) return no('stopped', 403);
    const d = HOST.read(b.host, clean, contact); if (typeof d === 'string') return no(d);
    const data = JSON.stringify(d), had = this.sql.exec('SELECT data, sent FROM hosts WHERE chat = ?', b.id).toArray()[0];
    if (had?.data !== data || c?.name !== name) {   // the same application, sent twice, is one message
      this.recent = this.recent.filter(r => now - r.at < HOUR);
      if (this.recent.filter(r => r.host).length >= 60 || this.recent.filter(r => r.host && r.ip === ip).length >= 8) return no('slow', 429);
      this.recent.push({ at: now, ip, host: true });
      this.sql.exec('INSERT INTO chats (id, name, at, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, last = excluded.last', b.id, name, now, now);
      this.sql.exec('INSERT INTO hosts (chat, data, at) VALUES (?, ?, ?) ON CONFLICT (chat) DO UPDATE SET data = excluded.data, again = MAX(again, sent), sent = 0', b.id, data, now);
    }
    await this.connect(); await this.pass();
    return { status: 200, body: {} };
  }

  /* ----------------------------------- money ----------------------------------- */
  /** Opens a Stripe page for a booking. Returns its address, or nothing. */
  async checkout(b, site, cid, ask) {
    const d = b.data, cents = Math.round(d.total * 100);
    const r = await PAY.session(this.env, { id: b.id, cents, title: `${d.title ?? BK.TITLE} with Jaywhy`, when: `${BK.span(d.start, BK.mins(d))} (Toronto time), ${d.guests} ${d.guests > 1 ? 'guests' : 'guest'}`, site, cid, ask });
    if (!r.ok || !r.data.url) return '';
    this.sql.exec('INSERT OR REPLACE INTO sessions VALUES (?, ?, ?, ?, ?)', r.data.id, b.id, cents, r.data.url, Date.now()); this.soon(60000);
    return r.data.url;
  }
  /** Jaywhy sent a price and the guest says yes: they pay, and that confirms it. */
  async payOffer(b, w) {
    const no = (error, status = 409) => ({ status, body: { error, ...this.view(w.id) } }), d = b.data, cents = Math.round((d.total ?? 0) * 100);
    if (d.status !== 'offered' || !cents || !PAY.mode(this.env)) return no('late');
    if (this.clash(d.start, BK.mins(d), b.id)) return no('taken');
    const open = this.sql.exec('SELECT url FROM sessions WHERE booking = ? AND cents = ? AND at > ?', b.id, cents, Date.now() - 25 * 60000).toArray()[0]?.url;
    const url = open ?? await this.checkout(b, w.site, `${b.id}-${cents}-${Date.now()}`, false);
    return url ? { status: 200, body: { url, ...this.view(w.id) } } : no('stripe', 502);
  }
  /** Asks Stripe whether these pages were paid. All of them, or only those of one booking. */
  async look(only) {
    for (const s of this.sql.exec('SELECT * FROM sessions').toArray()) {
      if (only && s.booking !== only) continue;
      const r = await PAY.stripe(this.env, 'GET', `checkout/sessions/${s.id}`);
      if (!r.ok || !['complete', 'expired'].includes(r.data.status)) continue;
      if (!this.sql.exec('SELECT 1 FROM sessions WHERE id = ?', s.id).toArray().length) continue;   // the page and the clock asked at the same time
      if (r.data.status === 'expired') { this.sql.exec('DELETE FROM sessions WHERE id = ?', s.id); this.sql.exec("DELETE FROM bookings WHERE id = ? AND status = 'unpaid'", s.booking); continue; }
      const pi = r.data.payment_intent, b = this.get(s.booking), d = b?.data, away = () => { this.sql.exec('DELETE FROM sessions WHERE id = ?', s.id); this.sql.exec('INSERT OR IGNORE INTO returns VALUES (?, ?, ?)', pi, '', Date.now()); this.soon(1000); };
      if (!pi) continue;
      if (!b || !['unpaid', 'offered'].includes(d.status) || d.total * 100 !== s.cents || this.locks.has(b.id)) { if (!this.locks.has(s.booking)) away(); continue; }
      const gone = this.clash(d.start, BK.mins(d), b.id) || Date.parse(d.start) < Date.now();
      if (d.status === 'unpaid' || gone) {
        this.sql.exec('DELETE FROM sessions WHERE id = ?', s.id);
        Object.assign(d, { pi, pay: 'held', heldAt: Date.now(), created: Date.now(), status: gone ? 'cancelled' : 'waiting', ...(gone && { by: 'taken' }) });
        this.put(b); if (!gone) this.tell(b.id, 'new'); else await this.redraw(b); continue;
      }
      this.locks.add(b.id); const paid = await PAY.take(this.env, pi).finally(() => this.locks.delete(b.id));
      if (!paid) { away(); continue; }
      const now = this.get(b.id); this.sql.exec('DELETE FROM sessions WHERE id = ?', s.id);
      Object.assign(now.data, { pi, pay: 'charged', money: true }); if (now.data.status === 'offered') { Object.assign(now.data, { status: 'confirmed', pin: this.pin(), hostPin: this.pin() }); this.tell(b.id, 'took'); }
      this.put(now);
    }
  }
  /** Gives back what has to go back. What fails is tried again every minute. */
  async back() {
    for (const x of this.sql.exec('SELECT * FROM returns').toArray()) {
      if (!await PAY.giveBack(this.env, x.pi)) { if (Date.now() - x.at > BK.HOUR && this.once('stuck-' + x.pi)) await this.call('sendMessage', { chat_id: this.admin(), text: `⚠️ A refund on Kinsppl didn't go through for an hour. Please do it in Stripe: https://dashboard.stripe.com/payments/${x.pi}` }); continue; }
      this.sql.exec('DELETE FROM returns WHERE pi = ?', x.pi);
      const b = this.get(x.booking); if (b?.data.pay === 'returning') { b.data.pay = 'returned'; this.put(b); await this.redraw(b); }
    }
  }
  once(k) { if (this.sql.exec('SELECT 1 FROM meta WHERE k = ?', k).toArray().length) return false; this.sql.exec("INSERT INTO meta VALUES (?, '1')", k); return true; }
  soon(ms) { const at = Date.now() + ms; if (this.next && this.next > Date.now() && this.next <= at) return; this.next = at; this.ctx.storage.setAlarm(at); }
  /** A new Stripe key: checks it and says so in Telegram, once. */
  async hello() {
    const m = PAY.mode(this.env); if (!m) return;
    const k = 'pay-' + (await sha(PAY.keyOf(this.env))).slice(0, 16); if (this.sql.exec('SELECT 1 FROM meta WHERE k = ?', k).toArray().length || this.greeting) return;
    this.greeting = true;
    try {
      const r = await PAY.stripe(this.env, 'GET', 'checkout/sessions?limit=1'); if (!r.ok && r.status !== 401 && r.status !== 403) return;
      this.once(k);
      await this.call('sendMessage', { chat_id: this.admin(), text: r.ok ? (m === 'test' ? '💳 Payments on Kinsppl are on in TEST mode. No real money moves. Pay with card 4242 4242 4242 4242, any future date and any 3 numbers.' : '💳 Payments on Kinsppl are on. Real cards are charged from now on.') : '⚠️ Stripe does not accept the key in Cloudflare (STRIPE_KEY), so nobody can book. Please check it.' });
    } finally { this.greeting = false; }
  }
  /** Money first, then the messages about it. Runs again in a minute while something is left. */
  async work() {
    if (PAY.mode(this.env)) {
      if (this.moving) { this.moreMoney = true; return; }   // the one that is running also sends the messages, when the money is where it says
      { this.moving = true; try { do { this.moreMoney = false; await this.look(); await this.back(); } while (this.moreMoney); } finally { this.moving = false; } } }
    await this.pass();
    if (this.sql.exec('SELECT (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM returns) n').one().n) this.soon(60000);
  }

  /** Sends what has not reached Telegram yet, in order. If Telegram is down, it is tried again every minute. */
  async pass() {
    await this.connect();   // before anything with buttons goes out, so a tap always finds its way back
    if (this.busy) { this.more = true; return; }
    this.busy = true;
    try {
      do {
        this.more = false;
        for (const m of this.sql.exec('SELECT m.n, m.chat, m.text, c.name FROM messages m JOIN chats c ON c.id = m.chat WHERE m.sent = 0 ORDER BY m.n LIMIT 20').toArray()) {
          const first = this.sql.exec('SELECT MIN(n) n FROM messages WHERE chat = ?', m.chat).one().n === m.n;
          const title = '📩 New message on Kinsppl';   // bold, so it stands out from the visitor alerts
          const r = await this.call('sendMessage', { chat_id: this.admin(), text: `${title}\nFrom: ${m.name} (${m.chat.slice(0, 4).toUpperCase()})\n\n${m.text}\n\n↩️ Swipe left on this message to answer.${first ? ' Your answer shows on kinsppl.com. To stop this person, answer with /stop' : ''}`, entities: [{ type: 'bold', offset: 0, length: title.length }], link_preview_options: { is_disabled: true } });
          if (!r.ok) { console.error('Message saved but not sent to Telegram', r.status); this.soon(60000); return; }
          this.sql.exec('UPDATE messages SET sent = 1 WHERE n = ?', m.n);
          this.sql.exec('INSERT OR REPLACE INTO shown VALUES (?, ?)', r.data.result.message_id, m.chat);
        }
        for (const a of this.sql.exec('SELECT * FROM hosts WHERE sent = 0 ORDER BY at LIMIT 20').toArray()) {
          const r = await this.call('sendMessage', { chat_id: this.admin(), ...HOST.card(JSON.parse(a.data), this.who(a.chat), a.again, this.sql.exec('SELECT COUNT(*) n FROM hosts').one().n) });
          if (!r.ok) { console.error('Application saved but not sent to Telegram', r.status); this.soon(60000); return; }
          this.sql.exec('UPDATE hosts SET sent = 1 WHERE chat = ? AND data = ?', a.chat, a.data);
          this.sql.exec('INSERT OR REPLACE INTO shown VALUES (?, ?)', r.data.result.message_id, a.chat);
        }
        for (const o of this.sql.exec('SELECT * FROM outbox ORDER BY n LIMIT 20').toArray()) {
          const b = this.get(o.booking);
          if (b) {
            const r = await this.call('sendMessage', { chat_id: this.admin(), ...BK.card(b.data, b.id, this.who(b.chat), o.kind) });
            if (!r.ok) { console.error('Booking saved but not sent to Telegram', r.status); this.soon(60000); return; }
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
  async alarm() { this.next = 0; await this.work(); }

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
    if (/^\$?\s*0[.,]\d/.test(text) && this.sql.exec("SELECT 1 FROM bookings WHERE mid = ? AND status IN ('waiting', 'offered')", m.reply_to_message.message_id).toArray().length) return void await say('Not sent. The lowest price is $1, or 0 for free.');
    const price = /^\$?\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:\$|cad|dollars?)?$/i.exec(text)?.[1], pid = price && this.sql.exec('SELECT id FROM bookings WHERE mid = ?', m.reply_to_message.message_id).toArray()[0]?.id, b = pid && this.get(pid);
    if (b?.data.custom && ['waiting', 'offered'].includes(b.data.status)) {
      Object.assign(b.data, { status: 'offered', total: Number(price.replace(',', '.')), created: Date.now(), money: !!PAY.mode(this.env) }); b.data.hv++; this.put(b);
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
    if (this.sql.exec("SELECT v FROM meta WHERE k = 'hook'").toArray()[0]?.v === key + ':3') return;   // :2 since the booking buttons, :3 since the name jaywhynot-server
    const now = await this.call('getWebhookInfo', {});
    if (!now.ok) return;
    if (now.data.result?.url && ![url, HOOK_OLD].includes(now.data.result.url)) return console.error('This bot already brings its messages to another service');
    const r = await this.call('setWebhook', { url, secret_token: key, allowed_updates: ['message', 'callback_query'] });
    if (r.ok) this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('hook', ?)", key + ':3'); else console.error('Telegram did not connect', r.status);
  }

  /** Every hour: connect if needed, send what waits, and delete chats a year after their last message. */
  async round() {
    await this.connect(); await this.hello();
    for (const x of this.sql.exec("SELECT id, status FROM bookings WHERE status IN ('waiting', 'offered', 'confirmed', 'live')").toArray()) { const b = this.get(x.id); if (b.data.status !== x.status) await this.redraw(b); }
    await this.work();
    const old = Date.now() - YEAR;
    this.sql.exec('DELETE FROM bookings WHERE chat IN (SELECT id FROM chats WHERE last < ?)', old);
    for (const [t, k] of [['messages', 'chat'], ['shown', 'chat'], ['hosts', 'chat'], ['chats', 'id']]) this.sql.exec(`DELETE FROM ${t} WHERE ${k} IN (SELECT id FROM chats WHERE last < ?)`, old);
    this.sql.exec('DELETE FROM accounts WHERE at < ? AND chat NOT IN (SELECT id FROM chats)', old); this.sql.exec('DELETE FROM keys WHERE chat NOT IN (SELECT chat FROM accounts)');   // not used for a year
  }

  admin() { return this.env.TELEGRAM_ADMIN_ID?.trim() ?? ''; }
  async call(method, body) {
    try {
      const r = await fetch(`${this.env.TELEGRAM_API ?? 'https://api.telegram.org'}/bot${token(this.env)}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  }
}
