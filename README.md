# Data

Sends a Telegram message when someone opens Kinsppl, Blue Jesus or Kinsmusic, and a summary of the day before at 5 am Toronto time. On Mondays, a summary of the whole week too.

It runs on Cloudflare Workers, separate from Kinsmusic.

## Secrets (set in Cloudflare, never in this repo)

- `DATA_BOT_TOKEN`: the token of the analytics bot
- `TELEGRAM_ADMIN_ID`: your Telegram user ID, the same number Kinsmusic uses

- `RESEND_API_KEY` and `MAIL_FROM`: only for the email copy of a signed letter. Without both, nothing is emailed. `MAIL_REPLY_TO` is optional.

## The line each page needs, just before `</body>`

Kinsppl: `<script src="https://data.kinsppl.workers.dev/v.js" data-site="kinsppl" defer></script>`

Blue Jesus: `<script src="https://data.kinsppl.workers.dev/v.js" data-site="bluejesus" defer></script>`

Bluejesus Map (maps.bluejesus.design): no line. The map has its own small counter in `app.js` of kinsppl/map. It asks `GET /ask` first, then sends `POST /hit` with `site: "map"`, only after the person agreed to its Privacy Policy.

Kinsmusic: no line. The site loads `v.js` itself, only after the person taps Agree and continue (`source/src/lib/visits.ts` of kinsppl/music). It also sends `POST /step` when someone presses Play, searches, requests a song, adds a voice message or opens the payment page. Steps show in the summaries only.

`POST /city` receives a city that someone asked for on the map.

## Good to know

- Visits from data centers (for example Boardman, Oregon) are programs, so they are not counted. The list is `MACHINES` in `src/index.js`.
- To stop counting your own browser, open each website once with `#notme` at the end of the address. `#countme` undoes it.
- Visits from Quebec, the EU and EEA, the UK and Switzerland are not counted, because the law there wants a yes first.
- The privacy policies of both websites describe what is kept. Change them when this changes.
- A new website address must be added to `ORIGINS` in `src/index.js`.
- Kept: a random ID per browser (deleted after a year without a visit), and each visit's time, city, country and source, and the Kinsmusic steps (deleted after 90 days). IP addresses are not saved.
- Letters of intent for the Revival Cape (`POST /letter`) are kept until deleted: name, email, price, signature and time. One per email. `src/letter.js` holds the words and makes the PDF. The cape page has a copy of the same file.
