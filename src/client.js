// The script both websites load. It sends one message per visit, not per page.
// A visit ends after 30 minutes with no page opened.
// Open a page with #notme at the end of the address to stop counting your own browser (#countme undoes it).
export const CLIENT = `(() => {
  const tag = document.currentScript, site = tag.dataset.site, api = new URL('/hit', tag.src).href;
  const KEY = 'visit_' + site, OFF = 'visit_off', GAP = 30 * 60 * 1000;
  if (navigator.webdriver) return;
  let store = null;
  try { store = localStorage; store.getItem(KEY); } catch { store = null; }
  try {
    if (location.hash === '#notme') { store.setItem(OFF, '1'); alert('This browser is no longer counted.'); }
    if (location.hash === '#countme') { store.removeItem(OFF); alert('This browser is counted again.'); }
    if (store.getItem(OFF)) return;
  } catch {}
  let from = '';
  try { const u = new URL(document.referrer); from = u.origin === location.origin ? '' : u.hostname; if (!store && u.origin === location.origin) return; } catch {}
  from = new URLSearchParams(location.search).get('utm_source') || from;
  const newId = () => {
    const h = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  };
  const go = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', go);
    let me = {};
    try { me = JSON.parse(store.getItem(KEY)) || {}; } catch {}
    const now = Date.now(), fresh = !me.id || now - me.last > GAP;
    me = { id: me.id || newId(), last: now };
    try { store.setItem(KEY, JSON.stringify(me)); } catch {}
    if (!fresh) return;
    const page = (location.pathname.split('/').pop() || 'home').replace(/\\.html$/, '').replace(/^index$/, 'home');
    fetch(api, { method: 'POST', mode: 'no-cors', keepalive: true, body: JSON.stringify({ site, id: me.id, from, page }) }).catch(() => {});
  };
  document.addEventListener('visibilitychange', go);
  go();
})();
`;
