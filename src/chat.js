// Messages between a visitor of kinsppl.com and Jaywhy. The visitor writes on the website, Jaywhy answers in Telegram.
// POST /chat      the website: send, read, block, unblock or delete
// POST /telegram  Telegram: Jaywhy's answers. Only his Telegram account, and only with the secret made below.
// A chat belongs to whoever has its key. The key stays in the visitor's browser; here only its hash is kept.
import { DurableObject } from 'cloudflare:workers';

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
  try { if (raw.length < 5000) b = JSON.parse(raw); } catch { /* not ours */ }
  if (!b || !KEY.test(b.key)) return Response.json({ error: 'bad' }, { status: 400, headers: allow });
  const r = await env.CHAT.getByName('main').web({ do: b.do, id: await sha(b.key), name: b.name, text: b.text, cid: b.cid, after: b.after }, request.headers.get('cf-connecting-ip') ?? '');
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
    `);
    this.recent = [];
  }

  row(id) { return this.sql.exec('SELECT * FROM chats WHERE id = ?', id).toArray()[0]; }
  left(id) {
    if (this.sql.exec("SELECT 1 FROM messages WHERE chat = ? AND by = 'host' LIMIT 1", id).toArray().length) return null;   // answered: no limit
    return Math.max(0, FREE - this.sql.exec('SELECT COUNT(*) n FROM messages WHERE chat = ?', id).one().n);
  }
  view(id, after = 0) {
    const c = this.row(id);
    return { messages: c ? this.sql.exec('SELECT n, by, text, at FROM messages WHERE chat = ? AND n > ? ORDER BY n LIMIT 500', id, after).toArray() : [], left: this.left(id), stopped: !!c?.stopped };
  }

  async web(b, ip) {
    const ok = body => ({ status: 200, body }), no = (error, status = 400) => ({ status, body: { error } });
    const c = this.row(b.id), now = Date.now();
    if (b.do === 'read') return ok(this.view(b.id, Number.isSafeInteger(b.after) && b.after > 0 ? b.after : 0));
    if (b.do === 'delete') { for (const [t, k] of [['messages', 'chat'], ['shown', 'chat'], ['chats', 'id']]) this.sql.exec(`DELETE FROM ${t} WHERE ${k} = ?`, b.id); return ok({}); }
    if (b.do === 'block' || b.do === 'unblock') { this.sql.exec('UPDATE chats SET blocked = ? WHERE id = ?', b.do === 'block' ? 1 : 0, b.id); return ok({}); }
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
      } while (this.more);
    } finally { this.busy = false; }
  }
  async alarm() { await this.pass(); }

  /** Something Jaywhy wrote to the bot. */
  async answer(u) {
    const m = u?.message; if (!m || String(m.from?.id) !== this.admin() || String(m.chat?.id) !== this.admin()) return;
    const say = text => this.call('sendMessage', { chat_id: this.admin(), text, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
    if (/^\/start\b/.test(m.text ?? '')) return;
    const id = m.reply_to_message && this.sql.exec('SELECT chat FROM shown WHERE mid = ?', m.reply_to_message.message_id).toArray()[0]?.chat, c = id && this.row(id);
    if (!c) return void await say(m.reply_to_message ? 'Not sent. That message is not from a chat, or the person deleted it.' : 'Not sent. Swipe left on the person\'s message first, then write your answer.');
    const text = clean(m.text);
    if (/^\/stop$/i.test(text) || /^\/allow$/i.test(text)) { const on = /stop/i.test(text); this.sql.exec('UPDATE chats SET stopped = ? WHERE id = ?', on ? 1 : 0, id); return void await say(on ? `${c.name} can't write to you anymore. Answer with /allow to undo it.` : `${c.name} can write to you again.`); }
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
    if (this.sql.exec("SELECT v FROM meta WHERE k = 'hook'").toArray()[0]?.v === key) return;
    const now = await this.call('getWebhookInfo', {});
    if (!now.ok) return;
    if (now.data.result?.url && now.data.result.url !== url) return console.error('This bot already brings its messages to another service');
    const r = await this.call('setWebhook', { url, secret_token: key, allowed_updates: ['message'] });
    if (r.ok) this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('hook', ?)", key); else console.error('Telegram did not connect', r.status);
  }

  /** Every hour: connect if needed, send what waits, and delete chats a year after their last message. */
  async round() {
    await this.connect(); await this.pass();
    const old = Date.now() - YEAR;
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
