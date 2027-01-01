# Data

Sends a Telegram message when someone opens Kinsppl, Blue Jesus or Kinsmusic, and a summary of the day before at 5 am Toronto time. On Mondays, a summary of the whole week too.

It runs on Cloudflare Workers, separate from Kinsmusic.

## Secrets (set in Cloudflare, never in this repo)

- `DATA_BOT_TOKEN`: the token of the analytics bot
- `TELEGRAM_ADMIN_ID`: your Telegram user ID, the same number Kinsmusic uses

- `RESEND_API_KEY` and `MAIL_FROM`: only for the email copy of a signed letter. Without both, nothing is emailed. `MAIL_REPLY_TO` is optional.

- `TURNSTILE_SECRET`: stops robots on letters, messages, bookings and Kinsperson applications (`src/person.js`). It is the secret key of the Turnstile widget that the websites use. Add `kinsppl.com` and `bluejesus.design` to that widget, and update the websites, before you set it. Without it, nothing is checked.

- `MAPS_GITHUB_TOKEN`: lets the bot start the **Add a city** workflow in kinsppl/maps. A fine-grained GitHub token for that one repository, with Actions set to Read and write. Without it, you still get the message that a city is ready, and nothing is built.

## Messages from kinsppl.com

Someone writes to Jaywhy on kinsppl.com. It arrives in Telegram, from the same bot as the visitor alerts. Swipe left on the message to answer, and the answer shows on the website. A 👍 on your answer means it got there.

- The bot connects itself to `/telegram` within an hour of the first deploy, or with the first message. Nothing to set up.
- Answer with `/stop` to stop a person from writing, `/allow` to undo it.
- 3 messages before the first answer. Phone numbers, emails and links are blocked on both sides.
- Kept: the name they gave, the messages and their times, until a year after the last message or until the person deletes their account. Messages already in Telegram stay there until you delete them.
- Accounts (`src/accounts.js`): sign in with Google, through the Supabase project that Kinsmusic uses too. Off until the variable `SUPABASE_KEY` is set in Cloudflare (Supabase: the publishable key). In Supabase, the redirect address `https://www.kinsppl.com/my.html` has to be allowed.
  - Kept here: first and last name, city, languages, likes and about, until the person deletes the account, or a year after it was last used. No email, and no Google or Supabase token.
  - Someone who wrote or booked before they had an account keeps it: it moves into the account when they sign in on that browser.
  - Without an account, old chats keep working. With a live Stripe key, a booking needs an account.
- Optional secret `CHAT_BOT_TOKEN`: a second bot, so messages come in a chat of their own. Press Start in it first.

## Booking requests from kinsppl.com

A request arrives in the same chat, with **Accept** and **Decline**. For a plan someone made up, answer the message with your price, for example `60`. The answer shows on the website.

- When you accept, the message shows your PIN and theirs. The guest types yours to start.
- **I can't make it** cancels a confirmed plan. Decline and cancel ask once more before they do it.
- Two people can't get the same time. A confirmed plan closes that time for everyone.
- No answer in 24 hours ends the request. All times are Toronto time.
- Payments: off until the secret `STRIPE_KEY` is set in Cloudflare. A test key (`sk_test_`) turns on test mode, a live key takes real money. No webhook is needed. The bot says in Telegram when the key works.
  - Asking holds the card, accepting charges it. No, no answer, or a cancelled request ends the hold.
  - Cancelled by the guest 24 hours or more before, or by you at any time: full refund. Later: you keep it, and **Give the money back** refunds it anyway.
  - The card is charged when you accept, not after the meeting, because a hold ends after about 7 days. `src/stripe.js` talks to Stripe.
- The rules and words are in `src/bookings.js`. The price of A Curious Afternoon is there and in `my.js` of kinsppl/home. Change both.
- Kept like the messages: until a year after the last contact, or until the person deletes them.

## Kinsperson applications from kinsppl.com

Someone finishes the 6 steps of Become a Kinsperson. It arrives in the same Telegram chat: name, mobile number and what they wrote. Photos stay on their phone, you see them on the video call.

- Swipe left on it to answer. The answer shows in their messages on kinsppl.com.
- When they change something, you get it again, marked as changed.
- Each message says how many people have applied so far.
- Kept like the messages: until a year after the last contact, or until the person deletes them. The rules and words are in `src/hosts.js`.

## New cities on Bluejesus Map

When 3 different people from a US or Canadian city that has no map open the map, the bot starts that city's map and tells you in Telegram. Every hour it checks: a finished city gets a ✅ message, a build that takes over 3 hours gets a ⚠️ message, and the next waiting city starts. One city is built at a time.

- Size: the bot reads the site and repo sizes from `cities.json` on the map (`siteMB`, `repoMB`) and the repo size from GitHub, and uses the biggest. At 750 MB it tells you it's time to plan for more room. It stops adding cities before 900 MB, so the site stays under GitHub Pages' 1 GB limit. Waiting cities stay in the list.
- Optional settings (Cloudflare variables): `NEW_CITY_VISITORS` (default 3) and `NEW_CITY_COUNTRIES` (default `US,CA`, because the map's safety help is written for 911).
- Kept for this: each new city's name, country and Cloudflare's rough point for it (rounded to about 10 km), and where its map stands. Nothing about a person.

## The line each page needs, just before `</body>`

Kinsppl: `<script src="https://jaywhynot-server.kinsppl.workers.dev/v.js" data-site="kinsppl" defer></script>`

Blue Jesus: `<script src="https://jaywhynot-server.kinsppl.workers.dev/v.js" data-site="bluejesus" defer></script>`

Bluejesus Map (maps.bluejesus.design): no line. The map has its own small counter in `app.js` of kinsppl/map. It asks `GET /ask` first, then sends `POST /hit` with `site: "map"`, only after the person agreed to its Privacy Policy.

Kinsmusic: no line. The site loads `v.js` itself, only after the person taps Agree and continue (`source/src/lib/visits.ts` of kinsppl/music). It also sends `POST /step` when someone presses Play, searches, requests a song, adds a voice message or opens the payment page. Steps show in the summaries only.

`POST /city` receives a city that someone asked for on the map.

## Good to know

- Visits from data centers (for example Boardman, Oregon) are programs, so they are not counted. The list is `MACHINES` in `src/index.js`.
- One connection can add 30 new visitors and 120 visits an hour. More than that is not counted. The address is only in memory, for an hour at most.
- To stop counting your own browser, open each website once with `#notme` at the end of the address. `#countme` undoes it.
- Visits from Quebec, the EU and EEA, the UK and Switzerland are not counted, because the law there wants a yes first.
- The privacy policies of both websites describe what is kept. Change them when this changes.
- A new website address must be added to `ORIGINS` in `src/index.js`.
- Kept: a random ID per browser (deleted after a year without a visit), and each visit's time, city, country and source, and the Kinsmusic steps (deleted after 90 days). IP addresses are not saved.
- Letters of intent for the Revival Cape (`POST /letter`) are kept until deleted: name, email, price, signature and time. One per email, and the first one stays: to change a letter, the person writes to you. `src/letter.js` holds the words and makes the PDF. The cape page has a copy of the same file.
