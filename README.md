# Data

Sends a Telegram message when someone opens Kinsppl or Blue Jesus, and a summary of the day before at 5 am Toronto time.

It runs on Cloudflare Workers, separate from Kinsmusic.

## Secrets (set in Cloudflare, never in this repo)

- `VISITS_BOT_TOKEN`: the token of the analytics bot
- `TELEGRAM_ADMIN_ID`: your Telegram user ID, the same number Kinsmusic uses

## The line each page needs, just before `</body>`

Kinsppl: `<script src="https://data.kinsppl.workers.dev/v.js" data-site="kinsppl" defer></script>`

Blue Jesus: `<script src="https://data.kinsppl.workers.dev/v.js" data-site="bluejesus" defer></script>`

## Good to know

- To stop counting your own browser, open each website once with `#notme` at the end of the address. `#countme` undoes it.
- A new website address must be added to `ORIGINS` in `src/index.js`.
- Kept: a random ID per browser (deleted after a year without a visit), and each visit's time, city, country and source (deleted after 90 days). IP addresses are not saved.
