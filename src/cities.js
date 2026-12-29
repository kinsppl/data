// New cities for Bluejesus Map (maps.bluejesus.design, repo kinsppl/maps).
// When enough people from a city that has no map open the map, the worker asks GitHub to build that city's map,
// and tells you in Telegram when it starts, when it is live, and when the site gets near GitHub Pages' 1 GB limit.
// Nothing here is about one person: a city is kept as its name, country and Cloudflare's rough point for it.
export const LIST = 'https://maps.bluejesus.design/cities.json';
export const REPO = 'kinsppl/maps', WORKFLOW = 'add-city.yml';
export const WARN_MB = 750;   // tell you it's time to plan for more room
export const STOP_MB = 900;   // stop adding cities, so the site never passes GitHub Pages' 1 GB
export const CITY_MB = 80;    // a city map is about 60 to 90 MB
export const BUILD_HOURS = 3; // a build that takes longer than this has failed

// The visitor's city, from Cloudflare. Rounded to about 10 km, which is enough to centre a city's map.
export function spot(cf) {
  const lat = Number(cf?.latitude), lon = Number(cf?.longitude), name = String(cf?.city ?? '').trim();
  if (!name || name.length > 60 || /[\u0000-\u001f<>]/.test(name) || !/^[A-Z]{2}$/.test(cf?.country ?? '') || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { name, country: cf.country, lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 };
}

export const key = s => `${s.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${s.country.toLowerCase()}`;

// Already covered: inside a city box on the map, or within about 10 km of its edge (suburbs).
export const covered = (list, s) => list.some(c => { const b = c.bounds; return s.lon > b[0] - .1 && s.lon < b[2] + .1 && s.lat > b[1] - .1 && s.lat < b[3] + .1; });

export const allowed = (env, country) => String(env.NEW_CITY_COUNTRIES ?? 'US,CA').split(',').map(c => c.trim().toUpperCase()).includes(country);
export const needed = env => Math.max(1, Math.floor(Number(env.NEW_CITY_VISITORS ?? 3)) || 3);

export const cities = n => `${n} more ${n === 1 ? 'city' : 'cities'}`;
export const roomFor = mb => Math.max(0, Math.floor((STOP_MB - mb) / CITY_MB));
export const level = mb => mb >= STOP_MB ? 'stop' : mb >= WARN_MB ? 'warn' : 'ok';

const country = code => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return code; } };
export const where = s => `${s.name}, ${country(s.country)}`;

export const say = {
  other: s => `📍 ${where(s)} opened Bluejesus Map. It isn't added, because the map's safety help is made for the US and Canada, where you call 911.`,
  adding: (s, n) => `📍 New city: ${where(s)}, ${n} visitors so far. Its map is being made now. You'll get a message here when it's live.`,
  nokey: (s, n) => `📍 ${where(s)} is ready for its own map (${n} visitors), but the GitHub key isn't set up yet, so it waits.`,
  error: (s, status) => `⚠️ The map for ${where(s)} couldn't start. GitHub answered ${status}. It will be tried again in an hour.`,
  live: (s, mb) => `✅ ${where(s)} is on Bluejesus Map: https://maps.bluejesus.design\nThe site is now ${mb} MB of GitHub's 1 GB. There's room for about ${cities(roomFor(mb))}.`,
  failed: s => `⚠️ The map for ${where(s)} didn't finish. See what went wrong: https://github.com/kinsppl/maps/actions`,
  warn: mb => `⚠️ Bluejesus Map is at ${mb} MB of GitHub's 1 GB limit. There's room for about ${cities(roomFor(mb))}. Time to plan the move of the city maps to Cloudflare R2, so the map can keep growing.`,
  stop: mb => `⛔ Bluejesus Map is at ${mb} MB, close to GitHub's 1 GB limit, so new cities are on hold. Moving the city maps to Cloudflare R2 makes room. Cities that come in meanwhile are kept in a list.`,
};
