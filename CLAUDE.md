# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development (long-polling, loads .env.development)
npm run dev

# Deploy to production (Firebase Cloud Functions, project numismat-8502)
npm run deploy

# Lint & format (Biome handles both)
npx biome lint .
npx biome format --write .

# Tests
npx jest
npx jest tests/edgeCases.test.js   # single file
```

## Architecture

Telegram bot for a Ukrainian numismatic (coin) catalogue backed by a WordPress GraphQL API (WPGraphQL + JWT auth).

**Entry points:**
- `index.js` — long-polling (local development)
- `functions.js` — Firebase Cloud Functions 2nd gen entry point (**production**); exports `numismatWebhook` (`europe-west3`), a grammY `webhookCallback`. Bot is created lazily on first request; secrets/params are copied into `process.env` per request so `app/api.js` reads them as usual
- `app/setupBot.js` — registers all handlers; shared by all entry points

**Request flow:**

```
User message/callback
  → index.js (polling) / functions.js (webhook)
    → app/setupBot.js
      → app/commands/start.js       /start, example_<n> (one-tap example searches) → app/commands/search.js
      → app/commands/search.js      /search <query>  → app/api.js
      → app/commands/collection.js  /collection      → app/withAuth.js → app/api.js
      → app/commands/login.js       /login, /logout, register, forgot password
      → app/commands/news.js        /news subscription, admin review of news drafts
      → app/handlers/callbacks.js   coin_<id> / add_<id> / gallery_<id> / chart_<id> → app/api.js
```

**`app/api.js`** — all GraphQL calls via native `fetch` (Node 22+):
- `searchCoins(query)`
- `getPriceHistory(coinId)` / `getCoinGallery(coinId)` / `getCoinDetails(coinId)`
- `loginUser(username, password)` → `{ authToken, refreshToken }`
- `registerUser(username, email, password)` — WPGraphQL core `registerUser` mutation
- `sendPasswordResetEmail(usernameOrEmail)` — WPGraphQL core `sendPasswordResetEmail`; always "succeeds" (backend obfuscates account existence to prevent enumeration)
- `resetUserPassword(key, login, password)` — WPGraphQL core `resetUserPassword`; `key`/`login` come from the reset link WordPress emails the user
- `logoutUser(authToken)` / `refreshAuthToken(refreshToken)`
- `getCollection(authToken)` / `addToCollection(coinId, authToken)`

`API_BASE_URL` is the GraphQL endpoint (`https://coins.cybers.pro/graphql`).

**`app/withAuth.js`** — wraps authenticated API calls; on JWT expiry retries once after refreshing `authToken` via `refreshToken` from session.

**`app/session.js`** — in-memory `Map` keyed by Telegram `userId`: `{ state, username, authToken, refreshToken, ... }`. Handlers use it synchronously; in production `app/sessionStore.js` (middleware, first in `setupBot`) loads it from Firestore `bot_sessions/<userId>` before each update and saves it after if changed. Unfinished login/registration steps expire after 1 hour. Local polling (no `K_SERVICE`) stays in memory only.

**`app/commands/login.js`** — a single text-message state machine (`handleAuthMessage`, intercepted in `bot.on('message:text', ...)` before falling back to search) drives three flows via `session.state`:
- Login: `awaiting_username` → `awaiting_password` → `loginUser()`
- Register (button "📝 Зареєструватися"): `awaiting_reg_username` → `awaiting_reg_email` → `awaiting_reg_password` → `registerUser()`, then auto `loginUser()` with the same credentials
- Forgot password (button "❓ Забули пароль?"): `awaiting_reset_identifier` → `sendPasswordResetEmail()` → `awaiting_reset_link` (user pastes the full reset link WordPress emailed them; `parseResetLink()` regexes out `key`/`login` from the query string — `login` is `rawurlencode()`d server-side, hence `decodeURIComponent()`) → `awaiting_reset_password` → `resetUserPassword()`, then auto `loginUser()`

Registration requires the WordPress `users_can_register` option to be enabled (Settings → General → Membership), otherwise `registerUser` throws `User registration is currently not allowed.` — the error message is passed straight through to the user.

Password reset emails a WordPress-generated link pointing at `wp-login.php?action=rp&key=...&login=...` on the wp-coins site itself — the bot doesn't intercept the email, it just parses that link back out of whatever the user pastes. There's no in-bot way to customize that email's wording without a wp-coins-side change (the `retrieve_password_message` filter).

**`app/handlers/callbacks.js`** — callback-query handlers:
- `coin_(\d+)`: price history + collection status → coin card message
- `add_(\d+)`: add to collection, edits existing message in-place
- `gallery_(\d+)`: sends up to 5 photos as media group
- `chart_(\d+)`: renders `getPriceHistory` as a line chart via `app/chart.js` (QuickChart.io short-URL API) and sends it as a photo

**`app/news/`** — news about new NBU coins, sent only to subscribers and only after an admin approves:
- `newsCheck` (every 15 min) → `checkNews()`: parses the public page `t.me/s/nbu_ua` (`channel.js`; HTML, so admins get an alert if parsing fails), filters posts about new coins, collectible banknotes and sets, and builds a short text (`draft.js`), sends it to `BOT_ADMIN_IDS` with ✅/✏️/❌ buttons. Posts older than 3 days are ignored
- Sale starts come from NBU shop emails: `newsMail` (every 5 min) → `checkMail()` reads the dedicated mailbox `NEWS_MAIL_USER` over IMAP, read-only (`mailbox.js`); admins get an alert if the mailbox or an email can't be read. Or an admin sends the bot the email's web link (`app.sendexpert.com/…/view/…`) and gets a draft (`email.js`). Links from the email are personal to the subscriber, so news link to `coins.bank.gov.ua` instead
- `newsSend` (every 5 min) → `sendApprovedNews()`: sends in batches of 20, resuming from a cursor saved *before* each batch, so a crash never sends twice
- Firestore (`store.js`): `bot_news/<tg<postId> or mail<mailingId>>` (`draft` → `approved` → `sent`, or `skipped`), `bot_subscribers/<userId>` (exists = subscribed; deleted on a 403), `bot_news_state`
- Approval uses the strict `isAdminId()` from `app/admin.js`: with `BOT_ADMIN_IDS` unset nobody can approve, unlike `/stats`

## Environment variables

| Variable | Description |
|---|---|
| `BOT_TOKEN` | Telegram bot token (Secret Manager in prod) |
| `API_BASE_URL` | WPGraphQL endpoint |
| `WEBAPP_URL` | Public URL of the r-numismat Mini App; unset disables the Mini App button and `/app` |
| `BOT_ADMIN_IDS` | Comma-separated Telegram IDs who review news drafts and may run `/stats`; unset leaves `/stats` open and disables news drafts (set in `.env.numismat-8502` for prod) |
| `NEWS_MAIL_USER` | Mailbox that receives NBU shop emails; unset disables reading it (prod only) |

Copy `.env.example` to `.env.development` for local dev.

## Production deployment (Firebase Cloud Functions)

The bot runs as the 2nd-gen function `numismatWebhook` (Node 22, `europe-west3`) in its own GCP/Firebase project **`numismat-8502`** (`.firebaserc`). It is isolated from the unrelated `my-budget-eb39d` project it used to share — don't touch that one.

- **Firestore** `(default)` in `numismat-8502` (`europe-central2`) stores user sessions (`bot_sessions`, contains JWTs; security rules deny all client access) and analytics: `bot_events`, `bot_stats/counters`, `bot_users` (see `app/analytics.js`, `/stats`). `start` events store the deep-link source (`t.me/<bot>?start=<source>`), language, and username/premium flags; a user who blocks within 10 s of `/start` without doing anything gets `quickBlock: true`. `firebase-admin` uses the function's default credentials, so no key file is needed.
- **Secrets** (Secret Manager): `BOT_TOKEN`, `NEWS_MAIL_PASSWORD` (mailbox with NBU emails). Set with `firebase functions:secrets:set <NAME> --project numismat-8502`.
- **Plain params** come from `.env.numismat-8502` (gitignored): `API_BASE_URL`, `WEBAPP_URL`, `BOT_ADMIN_IDS`, `NEWS_MAIL_USER`.
- **Scheduled functions:** `newsCheck`, `newsMail`, `newsSend` (Cloud Scheduler).
- **Required APIs:** Cloud Scheduler (for the news functions), Cloud Functions, Cloud Build, Artifact Registry, Cloud Run, Secret Manager, Firestore (all but Cloud Scheduler already enabled).
- **Image cleanup:** `firebase functions:artifacts:setpolicy --location europe-west3 --project numismat-8502` (already applied, 1 day).

```bash
npm run deploy

# Point Telegram at the function (once, or after changing project/region)
curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://europe-west3-numismat-8502.cloudfunctions.net/numismatWebhook"

# Inspect
firebase functions:list --project numismat-8502
firebase functions:log --only numismatWebhook --project numismat-8502
```

## Code style

- CommonJS (`require`/`module.exports`), no ESM
- Single quotes, 2-space indent, trailing commas, semicolons (enforced by Biome)
- `parse_mode: 'HTML'` throughout — use `escapeHtml()` from `app/utils.js` before interpolating any user/API data
- User-facing messages are in Ukrainian
- Node.js 22 required