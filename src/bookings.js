// The rules and the words of a booking on kinsppl.com. src/chat.js keeps them and talks to Telegram.
// Money (d.pay): nothing = made while payments were off. held = on hold. charged = paid. returning, returned = given back. kept = paid, cancelled too late.
export const DAY = 86400000, HOUR = 3600000;
export const TITLE = 'A Curious Afternoon';
const PRICE = 25, PLACE = 'Starbucks, downtown Toronto';   // the same as X in my.js of kinsppl/home
export const TAKES = ['confirmed', 'live'];                    // these keep Jaywhy's time
export const OPEN = ['waiting', 'offered', 'confirmed', 'live'];
const zone = { timeZone: 'America/Toronto' };
const hour = ms => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map(p => [p.type, p.value]));
const clock = ms => new Intl.DateTimeFormat('en-US', { ...zone, hour: 'numeric', minute: '2-digit' }).format(ms).toLowerCase();
const day = ms => new Intl.DateTimeFormat('en-US', { ...zone, weekday: 'short', month: 'short', day: 'numeric' }).format(ms);
/** Must the money go back? Not when the guest cancelled less than 24 hours before, or did not come. */
export const goesBack = d => (['held', 'charged'].includes(d.pay) && (['declined', 'expired'].includes(d.status) || (d.status === 'cancelled' && !d.late))) || (d.back === true && ['charged', 'kept'].includes(d.pay));
export const money = n => `$${n.toFixed(2)} CAD`;
export const mins = b => b.minutes ?? 60;
export const ends = b => Date.parse(b.start) + mins(b) * 60000;
export const span = (start, m) => { const s = Date.parse(start); return `${day(s)}, ${clock(s)} to ${clock(s + m * 60000)}`; };

/** A start time a guest may ask for: on the hour from 10 am to 5 pm in Toronto, 24 hours to 8 days from now. */
export function goodStart(s) {
  const t = typeof s === 'string' ? Date.parse(s) : NaN; if (!Number.isFinite(t)) return null;
  const p = hour(t), wait = t - Date.now();
  return p.minute === '00' && +p.hour >= 10 && +p.hour <= 17 && t % 60000 === 0 && wait > DAY - 300000 && wait < 8 * DAY ? new Date(t).toISOString() : null;
}

/** What the website sent, checked. The price is set here, never by the website. Returns an error word or the booking. */
export function read(b, clean, contact) {
  const one = (t, max) => clean(t).replace(/\s+/g, ' ').slice(0, max), many = (t, max) => clean(t).slice(0, max);
  const start = goodStart(b?.start); if (!start) return 'time';
  if (![1, 2].includes(b.guests)) return 'bad';
  const list = x => (Array.isArray(x) ? x.slice(0, 11).map(t => one(t, 40)).filter(Boolean) : []);
  const out = { start, guests: b.guests, note: many(b.note, 300), about: many(b.about, 300), langs: list(b.langs), status: 'waiting', created: Date.now(), hv: 0 };
  if (b.custom === true) {
    Object.assign(out, { custom: true, title: one(b.title, 60), place: one(b.place, 60), minutes: b.minutes, total: null });
    if (out.title.length < 5 || out.note.length < 20 || !out.place || ![60, 90, 120, 180].includes(b.minutes)) return 'bad';
  } else {
    out.total = PRICE * b.guests;
    if (Array.isArray(b.plan)) {
      if (!b.plan.length || b.plan.length > 6 || b.plan.some(s => !Array.isArray(s) || s.length !== 2)) return 'bad';
      out.plan = b.plan.map(([t, s]) => [one(t, 60), many(s, 200)]);
      if (out.plan.some(([t, s]) => t.length < 3 || s.length < 3)) return 'bad';
    }
  }
  return contact([out.title, out.place, out.note, out.about, ...out.langs, ...(out.plan ?? []).flat()].filter(Boolean).join(' \n ')) ? 'contact' : out;
}

/** What time alone changes. True when something changed. */
export function sweep(b) {
  const now = Date.now(), start = Date.parse(b.start); let on = false;
  if (b.move && now > Math.min(start, b.move.created + DAY)) { delete b.move; b.said = 'Nobody answered about the new time, so the time stays the same.'; on = true; }
  const to = b.status === 'waiting' && now > Math.min(start, b.created + DAY, (b.heldAt ?? Infinity) + 6 * DAY) ? 'expired' : b.status === 'offered' && now > Math.min(start, b.created + DAY) ? 'expired'
    : b.status === 'confirmed' && now > ends(b) ? 'missed' : b.status === 'live' && now > b.liveEnd ? 'feedback' : '';
  if (to) { b.status = to; on = true; }
  return on;
}

const TITLES = {
  new: '📅 New booking request on Kinsppl', time: '🕒 New time for a request on Kinsppl', move: '🕒 They ask for a new time on Kinsppl', moveback: '🕒 They keep the old time on Kinsppl',
  took: '✅ They accepted your price on Kinsppl', turned: '❌ They declined your price on Kinsppl', gone: '❌ Booking cancelled on Kinsppl',
  start: '🤝 Your time together started', more: '⏳ They ask for more time', over: '👋 Your time together ended', done: '❤️ New feedback on Kinsppl',
};
const button = (text, act, id) => ({ text, callback_data: `${act}:${id}` });

/** The Telegram message of a booking: words, bold title and buttons, always as the booking is now. */
export function card(b, id, who, kind, sure = '') {
  const title = TITLES[kind] ?? TITLES.new, by = `Answer by ${day(b.created + DAY)}, ${clock(b.created + DAY)}.`;
  const foot = b.move ? `They ask for: ${span(b.move.start, mins(b))}\nUntil you say yes, the time above stays.` : {
    waiting: b.custom ? `↩️ Swipe left on this message and answer with your price, for example 60. ${by}` : by,
    offered: `You offered ${money(b.total ?? 0)}. They have 24 hours to say yes. To change it, answer with a new price.`,
    confirmed: `✅ Confirmed${b.pay === 'charged' ? ' and paid' : ''}.\nWhen you meet, show your PIN: ${b.hostPin}\nTheir PIN has to be: ${b.pin}\nNo match, no meeting.`,
    declined: '❌ You said no.', expired: '⌛ Nobody answered in time, so it ended.', missed: `⌛ This time passed without a start.${b.pay === 'charged' ? ' If you could not come, please give the money back.' : ''}`,
    cancelled: b.by === 'taken' ? '❌ The time was just taken, so this ended.' : b.by === 'host' ? '❌ You cancelled.' : '❌ They cancelled.', live: `Together until ${clock(b.liveEnd)}.`, feedback: 'Your time together is over.', done: `Feedback: ${b.rating} of 5${b.good?.length ? `\nGood: ${b.good.join(', ')}` : ''}${b.words ? `\n“${b.words}”` : ''}`,
  }[b.status];
  const lines = [title, `From: ${who}`, '', b.title ?? TITLE, `🗓 ${span(b.start, mins(b))} (Toronto time)`, `📍 ${b.place ?? PLACE}`, `👥 ${b.guests} ${b.guests > 1 ? 'guests' : 'guest'}`];
  if (b.total != null) lines.push(`💵 ${money(b.total)}, ${{ held: 'on hold. You get it when you accept', charged: 'paid', returning: b.got === 'hold' ? 'hold ends, they pay nothing' : 'refund on its way', returned: b.got === 'hold' ? 'hold ended, they pay nothing' : 'refunded', kept: 'paid, and yours: they cancelled less than 24 hours before' }[b.pay] ?? (b.money ? 'they pay when they say yes' : "not charged (payments aren't open yet)")}`);
  if (['waiting', 'offered', 'confirmed'].includes(b.status)) {
    if (b.note) lines.push('', b.custom ? 'What they want to do:' : 'Their note:', b.note);
    if (b.plan) lines.push('', 'They changed the itinerary:', ...b.plan.map(([t, s], i) => `${i + 1}. ${t}: ${s}`));
    if (b.about || b.langs?.length) lines.push('', 'About them:', ...(b.about ? [b.about] : []), ...(b.langs?.length ? [`Speaks ${b.langs.join(', ')}`] : []));
  }
  if (kind === 'more' && b.status === 'live') lines.push('', `They ask for ${b.asked} more. Tell them yes or no in person.`);
  lines.push('', foot);
  if (kind === 'new' && b.status === 'waiting') lines.push('', b.custom ? 'Any other words you answer go to their chat.' : '↩️ To write to them, swipe left on this message.');
  const keys = sure ? [[button({ no: 'Yes, decline', off: b.pay === 'charged' ? 'Yes, cancel and refund' : 'Yes, cancel it', rf: `Yes, refund ${money(b.total ?? 0)}` }[sure], sure + '!', id), button('Go back', 'back', id)]]
    : b.move?.by === 'guest' ? [[button('✅ New time is OK', 'myes', id), button('Keep the old time', 'mno', id)]]
    : b.status === 'waiting' ? [b.custom ? [button('Decline', 'no', id)] : [button('✅ Accept', 'yes', id), button('Decline', 'no', id)]]
    : b.status === 'offered' ? [[button('Take it back', 'no', id)]]
    : b.status === 'confirmed' ? [[button("I can't make it", 'off', id)]]
    : ['charged', 'kept'].includes(b.pay) && b.status !== 'live' ? [[button('Give the money back', 'rf', id)]] : [];
  return { text: lines.join('\n'), entities: [{ type: 'bold', offset: 0, length: title.length }], reply_markup: { inline_keyboard: keys }, link_preview_options: { is_disabled: true } };
}
