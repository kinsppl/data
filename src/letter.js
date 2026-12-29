// The letter of intent: its words, and the PDF made from them. Used by the cape page and by the server (kinsppl/data),
// so both make exactly the same PDF. Change the words here only, then give VERSION a new number.
export const VERSION = '1';
export const PRICES = { 279: 'early bird', 299: 'standard' };
export const SHIPPING = 30;
export const CONTACT = '[contact email]';   // the address to write to when someone cancels. Must be filled in before this goes live
export const when = ms => new Date(ms).toLocaleString('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/[\u202f\u00a0]/g, ' ') + ' (Toronto time)';
export const words = price => [
  ['', 'To Jaywhynot Inc., the company behind Bluejesus, in Toronto, Ontario.'],
  ['What I want', `I want to buy one Revival Cape when it is ready, at CA$${price} (${PRICES[price]}) plus CA$${SHIPPING} shipping in Canada. That is CA$${Number(price) + SHIPPING} before tax.`],
  ['When I would buy it', 'After Jaywhynot Inc. has finished the cape and sent me its final design, price and delivery date. The delivery estimate today is June 2028, and it can change.'],
  ['What this letter is', 'An honest statement of what I plan to do. It is not an order or a contract. I pay nothing today. I do not have to buy the cape, and Jaywhynot Inc. does not have to make or sell it.'],
  ['If I change my mind', `I can cancel this letter at any time, for any reason, by writing to ${CONTACT}.`],
  ['How it may be used', 'Jaywhynot Inc. may count my letter and share the total number of letters and the prices with investors and other funders. It keeps my name, email and signature to manage this letter and to write to me about the cape.'],
];
export const shareLine = yes => yes ? 'I also agree that investors and other funders may see this signed letter.' : 'Investors and other funders may not see my name, email or signature.';

// Latin letters go into the PDF as text. Other writing, such as Korean, is drawn by the page and added as a picture.
const EXTRA = { '€': 128, '‚': 130, '„': 132, '…': 133, 'Š': 138, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, 'š': 154, 'œ': 156, 'ž': 158, 'Ÿ': 159 };
const code = c => EXTRA[c] ?? (c.charCodeAt(0) < 127 || (c.charCodeAt(0) > 160 && c.charCodeAt(0) < 256) ? c.charCodeAt(0) : -1);
export const plain = s => [...s].every(c => code(c) >= 32);
const W = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const width = (s, size) => [...s].reduce((n, c) => n + (W[code(c) - 32] ?? 610), 0) * size / 1000 * 1.06;   // 1.06: bold is a little wider
const wrap = (s, size, max) => { const out = []; let line = ''; for (const w of s.split(' ')) { if (line && width(line + ' ' + w, size) > max) { out.push(line); line = w; } else line = line ? line + ' ' + w : w; } out.push(line); return out; };

// The size of a JPEG picture, or null when it is not one
export function jpeg(b) {
  if (b.length < 4 || b[0] !== 255 || b[1] !== 216 || b[b.length - 2] !== 255 || b[b.length - 1] !== 217) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 255) return null;
    const m = b[i + 1], n = b[i + 2] * 256 + b[i + 3];
    if (m >= 0xC0 && m <= 0xC2) return { h: b[i + 5] * 256 + b[i + 6], w: b[i + 7] * 256 + b[i + 8], c: b[i + 9] };
    if (n < 2) return null; i += 2 + n;
  }
  return null;
}
export const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// d = { id, at, name, email, price, share, sign, nameImage }. sign and nameImage are JPEG pictures as base64.
export function pdf(d) {
  const L = 64, MAX = 612 - 2 * L; let y = 726, page = '';
  const esc = s => [...s].map(c => { const n = code(c); return n < 32 ? '?' : c === '(' || c === ')' || c === '\\' ? '\\' + c : n < 127 ? c : '\\' + n.toString(8).padStart(3, '0'); }).join('');
  const text = (s, x, size, bold, grey) => { page += `BT /F${bold ? 2 : 1} ${size} Tf ${grey ? '0.3 0.33 0.42' : '0 0.05 0.2'} rg ${x} ${y.toFixed(1)} Td (${esc(s)}) Tj ET\n`; };
  const para = (s, size = 11, grey) => { for (const l of wrap(s, size, MAX)) { text(l, L, size, false, grey); y -= size * 1.42; } };
  text('Letter of intent', L, 24, true); y -= 20; text('Revival Cape by Bluejesus', L, 12, false, true); y -= 32;
  for (const [head, body] of words(d.price)) { if (head) { text(head, L, 11, true); y -= 16; } para(body); y -= 9; }
  para(shareLine(d.share)); y -= 14;
  const pics = [], put = (b64, h, max) => { const b = bytes(b64), s = jpeg(b), k = Math.min(h / s.h, max / s.w); pics.push({ b, s }); page += `q ${(s.w * k).toFixed(1)} 0 0 ${(s.h * k).toFixed(1)} ${L} ${(y - s.h * k).toFixed(1)} cm /P${pics.length} Do Q\n`; y -= s.h * k; };
  text('Signature', L, 9, false, true); y -= 6; put(d.sign, 62, 230); y -= 4;
  page += `0.6 0.63 0.7 RG 0.7 w ${L} ${y.toFixed(1)} m ${L + 230} ${y.toFixed(1)} l S\n`; y -= 16;
  if (plain(d.name)) { text(d.name, L, 11, true); y -= 15; } else { y += 10; put(d.nameImage, 16, 300); y -= 13; }
  text(d.email, L, 10); y -= 15; text('Signed online on ' + when(d.at), L, 10); y -= 15;
  text(`Letter ${d.id} · version ${VERSION}`, L, 9, false, true);
  const parts = [], at = []; let size = 0;
  const add = x => { const b = typeof x === 'string' ? Uint8Array.from(x, c => c.charCodeAt(0)) : x; parts.push(b); size += b.length; };
  const obj = (n, head, body) => { at[n] = size; add(`${n} 0 obj\n${head}\n`); if (body) { add('stream\n'); add(body); add('\nendstream\n'); } add('endobj\n'); };
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R /Lang (en-CA) >>'); obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /XObject << ${pics.map((_, i) => `/P${i + 1} ${8 + i} 0 R`).join(' ')} >> >> >>`);
  obj(4, `<< /Length ${page.length} >>`, page);
  obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); obj(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  obj(7, '<< /Title (Letter of intent for a Revival Cape) /Author (Jaywhynot Inc.) >>');
  pics.forEach(({ b, s }, i) => obj(8 + i, `<< /Type /XObject /Subtype /Image /Width ${s.w} /Height ${s.h} /ColorSpace /${s.c === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${b.length} >>`, b));
  const start = size, n = 8 + pics.length;
  add(`xref\n0 ${n}\n0000000000 65535 f \n` + at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${n} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const out = new Uint8Array(size); let o = 0; for (const b of parts) { out.set(b, o); o += b.length; } return out;
}
