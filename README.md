# Semut — Anonymous Telegram Bot on Cloudflare Workers

Migration of the supplied Anonymous Hub 2.3 aiogram bot to **JavaScript + Telegram webhooks + SQLite-backed Durable Objects**. No VPS, Python process, SMTP server, Redis, or separate D1 database is needed.

**Email collection and OTP verification are removed completely.** New onboarding is: self-declared adult consent → fixed nickname → gender → age 18–70 → optional region → optional hobbies. This is not independent age or identity verification.

Repository: [wumokidowsa11092-arch/semut](https://github.com/wumokidowsa11092-arch/semut).

## 1. Exact settings you must fill in

Set these in your Worker under **Settings → Variables and Secrets**, choosing **Secret** for all three. These are **runtime secrets**, not Workers Builds variables.

| Name | Required | Value |
| --- | --- | --- |
| `BOT_TOKEN` | Yes | Telegram bot token from [@BotFather](https://t.me/BotFather). Use `/newbot`, or revoke/regenerate the old token if it was shared. |
| `ADMIN_IDS` | Yes | Your Telegram **numeric user ID**. For several admins, comma-separated IDs, e.g. `123456789,987654321`. No `@username`, spaces within numbers, brackets, or group IDs. |
| `WEBHOOK_SECRET` | Yes | A new random 16–256-character string containing only letters, digits, `_` and `-`. It authenticates Telegram webhook requests; it is **not user-facing OTP**. |
| `DEFAULT_LANGUAGE` | Optional | `id` by default; also `en` or `hi`. Edit `wrangler.jsonc` to change the default. |
| `DONATE_TEXT` | Optional | Text shown on the donation page. Edit `wrangler.jsonc`. |

**You do not need Telegram `API_ID` or `API_HASH`.** Those belong to Telegram client/MTProto applications, not this Bot API bot. `BOT_USERNAME` is not required either; the bot gets its own username using `getMe`.

**You do not need any `SMTP_*`, `OTP_PEPPER`, `DATABASE_PATH`, `REDIS_URL`, polling, or local backup-folder settings.** Do not copy the old `.env` into GitHub or upload the old database to a public repository.

To find your admin ID, use a trusted Telegram ID bot before deployment. Once this bot is deployed, `/myid` returns your numeric ID even before registration. If an ID is not configured in `ADMIN_IDS`, `/admin` will deny access.

Each admin should privately open the bot and send `/start` or `/myid` before expecting report/quiz/feedback delivery. Telegram may reject unsolicited messages to an admin who has never opened the bot.

Generate a webhook secret locally:

```bash
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

Keep this value private; set the **same exact value** in the Worker and in Telegram's `setWebhook` request.

## 2. Deploy using the Cloudflare dashboard (recommended)

1. Open [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → create a **Worker**, using **Import repository / Connect Git**. Choose `wumokidowsa11092-arch/semut`, branch `main`.
2. Use Worker name **`semut`** to match `wrangler.jsonc`. If you want a different name, change `name` in that file too.
3. Set the root directory to the repository root. This is a Worker project, **not Cloudflare Pages** and not a static website.
4. Use these build settings:

   | Setting | Value |
   | --- | --- |
   | Build command | Leave empty; no frontend compilation is needed. |
   | Deploy command | `npm run deploy` (equivalent to `npx wrangler deploy`) |
   | Production branch | `main` |
   | Node.js | Node 22 or later; set the build variable `NODE_VERSION=22` if necessary. |

5. Deploy. Cloudflare installs the dependencies and reads `wrangler.jsonc`. It provisions the **`BOT_STATE`** binding and **`BotState`** class with SQLite storage from the `v1` migration. **Do not manually create D1 or KV.** If Cloudflare asks you to enable Durable Objects, enable the SQLite-backed option. Check your account's plan/limits.
6. Open the deployed Worker → **Settings → Variables and Secrets**. Add `BOT_TOKEN`, `ADMIN_IDS`, and `WEBHOOK_SECRET` as **Secrets**, then save/deploy the updated configuration.
7. Open `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/health`. It should show `"status":"configured"`. This is a configuration check, not a live Telegram connectivity test.
8. Register the Telegram webhook using section 4. Without this step, Telegram will not send updates to the Worker.

**Build secrets are not runtime secrets.** Putting `BOT_TOKEN` only under Settings → Build will not make it available as `env.BOT_TOKEN`. Runtime secrets survive code deployments; non-secret variables should be maintained in `wrangler.jsonc`.

For this Worker with Durable Objects, use `wrangler deploy`, not `wrangler versions upload`, for initial deployment. Keep preview builds disabled unless you deliberately configure separate test resources and a separate test bot token.

**Do not just upload the old ZIP into the browser code editor.** Import this Git repository or use Wrangler, so that all modules and the Durable Object migration are included.

## 3. Alternative: deploy from your terminal

Requires Node.js 22.13+ and npm.

```bash
git clone https://github.com/wumokidowsa11092-arch/semut.git
cd semut
npm ci
npx wrangler login
npm run deploy
npx wrangler secret put BOT_TOKEN
npx wrangler secret put ADMIN_IDS
npx wrangler secret put WEBHOOK_SECRET
```

Each `secret put` prompts privately for the value. You do not need to paste secrets into source code. Normal dashboard/Wrangler login deployment does not require a Cloudflare API token in this repository.

## 4. Connect Telegram to your deployed Worker

**Stop the old aiogram polling process first.** Never run the old poller and the new webhook bot simultaneously with the same token.

### Easy local setup

From this repository, copy the blank example and fill it locally:

```bash
cp .dev.vars.example .dev.vars
```

In `.dev.vars`, set:

- `BOT_TOKEN`: the same Telegram bot token used in Cloudflare.
- `ADMIN_IDS`: your numeric admin IDs.
- `WEBHOOK_SECRET`: the same exact secret used in Cloudflare.
- `WORKER_URL`: the deployed HTTPS origin, e.g. `https://semut.YOUR-SUBDOMAIN.workers.dev`. **No `/webhook` suffix.**

Then run:

```bash
npm run telegram:setup
```

The included setup utility configures commands, the Telegram Menu button, and the webhook at `WORKER_URL/webhook`. It uses **one webhook connection** and enables `message`, `callback_query`, `poll_answer`, and `my_chat_member` updates. It does **not** print the bot token and does **not** discard pending updates.

`WORKER_URL` is used by this local setup utility only. It is not a required Worker runtime secret. `.dev.vars` is ignored by Git; never commit its filled-in contents.

### If you prefer another trusted API client

Privately send an HTTPS POST to Telegram's `setWebhook` endpoint using your bot token, with JSON fields:

- `url`: your deployed HTTPS URL ending in `/webhook`.
- `secret_token`: the exact `WEBHOOK_SECRET`.
- `max_connections`: `1`.
- `allowed_updates`: `["message","callback_query","poll_answer","my_chat_member"]`.
- `drop_pending_updates`: `false`.

Inspect `getWebhookInfo` privately to confirm the URL and delivery errors. Do not put token-bearing URLs into public screenshots, online request-testing websites, or browser bookmarks. If the old bot left incompatible pending onboarding updates, you may deliberately discard them by setting `drop_pending_updates=true`; that loses those pending updates.

### Easiest: the built-in setup page

After deploying, open `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/setup`, enter your `WEBHOOK_SECRET`, and press **Hubungkan bot**. The Worker registers the webhook itself, so the bot token never goes into a URL. The page also shows Telegram's last delivery error.

## 5. Features retained

| Feature | New behavior |
| --- | --- |
| Random chat | Random matching, mutual gender/age/hobby filters, Next, Stop, Block, image-backed Report, text and supported media relay. |
| Personal links | Fixed registered nickname, separate threads by Telegram user ID, paginated inbox, replies both ways, Block/Skip/Remove/Report. |
| Personal chatting | Owner sends an invitation; recipient must accept within 5 minutes. One active chat per user, across both random and personal chats. |
| Link settings | Enable/disable the link and up to two regenerations after initial creation. Disabling stops owned personal sessions and pending requests. |
| Optional photo | Off by default; upload a Telegram photo to share only with future random partners; disable sharing at any time. Delivered photos are not recalled. |
| Profile and menus | Fixed nickname, self-declared age, language preference; Indonesian/English/Hindi main menus. Secondary workflows remain English-first. |
| Leaderboard and donate | Activity counted as distinct active UTC days; configurable donation text. |
| Feedback | Copied by Telegram message reference to configured admins. |
| Quizzes | Admin creation/toggling of button and native poll quizzes; answers shared with admins with a privacy notice. |
| Moderation | Admin-only stats, recent evidence reports, security events, ban/unban; banned users lose active chats and cannot enter new chats. |
| Persistence | Profiles, queue, blocks, bans, workflow states, threads, sessions, answers, reports, update dedupe, and outbound delivery intent survive isolate restarts. |

Commands: `/start`, `/search`, `/next`, `/stop`, `/cancel`, `/myid`, `/admin`. `/cancel` closes an input prompt, not an active conversation; `/stop` ends the conversation and queue. Opening a new prompt while queued cancels searching where needed; active chats must be ended before starting unrelated reply/feedback/admin workflows.

### Intentional changes from the old project

- **Removed:** email collection, SMTP, OTP generation/verification, verified-email access checks and admin email lookup.
- **Replaced:** polling loop, aiogram FSM, Python dependencies, local SQLite files, Redis, local logs and restart scripts.
- **Changed:** personal first messages are copied, followed by a nickname/action card. The database keeps thread metadata, not message-body history.
- **Changed:** local backup button now explains Cloudflare recovery. It does not falsely claim to create a phone/VPS backup.
- **Hardened:** contacts and locations are not relayed, to reduce accidental identity disclosure. Other message text/media can still identify you; this is not guaranteed anonymity.

## 6. Existing users and the old database

**This release starts a fresh cloud database. Existing users must register again; there is no OTP step.** The uploaded `.env`, local database, reports, virtual environment, and old logs are not included or automatically imported.

The original upload is unchanged. Keep your original SQLite database and private backups separately if you need the old user history. Old personal links will not resolve against the new database; users should generate new links in this bot.

No automatic import or in-place alteration of the old database is performed. A selective migration would need a separate, reviewed import that excludes email/OTP records and handles old consent/session state; never publish the old database to GitHub to do it.

## 7. Reliability, limits and privacy

- Telegram sends HTTPS updates to `/webhook`. Requests must have the correct `X-Telegram-Bot-Api-Secret-Token` header, JSON content type and a body no larger than 1 MiB.
- One stable Durable Object named **`semut-v3`** owns matching and storage. SQLite transactions and unique active membership prevent two partners claiming the same user. This is intentionally a small/medium-bot design, not a horizontally sharded high-throughput bot.
- Every update ID is recorded with state and outbound intent in one transaction. Duplicate IDs are retained for 48 hours. Idle workflow state expires after 14 days; queue entries expire after 15 minutes; security events are cleaned after 30 days during activity.
- Relay limit: 8 messages / 10 seconds per user. Global limit: 20 updates / 10 seconds per user. Personal first messages: 3 / minute and 5 / hour to the same target. Replies: 6 / minute per user and 12 / hour per thread. Reports: 5 / hour.
- Limits use persistent **fixed windows**, rather than the legacy sliding-window algorithm. They are abuse mitigation, not identity verification.
- Outbound effects are persisted and retried using alarms for Telegram 429/network/5xx failures. Initial attempt plus at most five retries; retry lifetime capped at 24 hours. Permanent failures are recorded without logging token-bearing URLs or message text.
- Delayed messages are validated against the original session/thread before delivery. A stopped/blocked/banned conversation cannot silently redirect old messages to a new partner.
- Delivery is **at least once**, not exactly once: a crash after Telegram accepted a message but before recording success can cause a duplicate. Telegram Bot API provides no general idempotency key for message sends.
- SQLite stores operational IDs/profile data/report image references/quiz answers and temporary delivery references. It does not store random or inbox message bodies as transcripts. Telegram and the operator still have privacy responsibilities. Report evidence and quiz/feedback IDs are available to admins.
- **Do not rename `BotState`, remove the migration/binding, or change object name `semut-v3` casually.** That can select a new empty database or make the existing one unreachable.

SQLite-backed Durable Objects are available on Workers Free. At the time of this migration, the documented daily free allowances include **100,000 Durable Object requests (including alarms)**, **13,000 GB-s duration**, **5 million rows read**, **100,000 rows written**, and **5 GB total stored data**. Worker frontend limits apply separately. One Telegram update can cause many row writes, index changes and retries, so **100,000 request allowance does not mean 100,000 bot messages/day**. Watch usage; free limits can stop processing until reset. See current [Durable Objects pricing][1] and [Worker limits][2].

## 8. Backups and recovery

Cloudflare documents SQLite-backed Durable Object **point-in-time recovery for the last 30 days**. It restores the same object in place and is not an off-platform backup.[3]

For a private off-platform SQLite export, install/sign into the [Cloudflare CLI (`cf`)](https://developers.cloudflare.com/cf/) with the required Worker access, then run in a private backup directory:

```bash
cf durable-objects export --worker semut --class BotState --name semut-v3 --output semut-private-backup.sqlite
```

The exported database is sensitive: it contains user IDs, profiles, personal-link tokens, reports and delivery metadata. Encrypt it and keep it outside public Git. Do not export it through an unprotected bot/web endpoint. Before any restoration, take a current private backup and understand that later database changes may be lost; this code does not expose a destructive restore button.[3]

## 9. Tests and pre-launch checklist

```bash
npm ci
npm run check
npm test
npm run build
```

Tests use real SQLite for state/permission checks and the actual local Workers runtime for webhook validation, durable persistence/eviction, concurrent matching, Telegram delivery errors and poll mappings. Telegram network calls are mocked in tests; they do not use your real token. GitHub Actions runs tests and a Wrangler dry-run build, **not a live deployment**.

Before inviting users, test with at least two separate Telegram accounts:

- Admin `/myid` and `/admin`; verify a non-admin is denied.
- Registration without email/OTP; invalid age rejected.
- Random matching, media relay, Next/Stop, Block and filter behavior.
- Personal deep-link onboarding, inbox, replies, invite acceptance/decline/expiry, link disable/regeneration.
- Image-backed report delivery to admins; admin ban/unban.
- Quiz creation, poll/button answers and admin notifications.
- `getWebhookInfo` shows no current delivery error; usage stays within your plan.

## 10. Troubleshooting

| Symptom | Check |
| --- | --- |
| `/health` says `configuration_required` | All three runtime secrets exist and match required formats; redeploy after saving. |
| Webhook returns 401 | `WEBHOOK_SECRET` and Telegram `secret_token` differ. Run setup again with the correct value. |
| Bot silent, health configured | Stop old poller; run webhook setup; check `getWebhookInfo`; check token and Cloudflare quotas. |
| Admin access denied | Use positive numeric **user IDs**, not usernames or group IDs; update `ADMIN_IDS` runtime secret. |
| Admin evidence not arriving | Admin must have opened/unblocked the bot; inspect Security and Recent reports; Telegram may rate-limit delivery. |
| `BOT_STATE`/SQLite unavailable | Deploy with `wrangler.jsonc`; ensure migration uses `new_sqlite_classes`, not legacy KV-backed storage. |
| Token changed in BotFather | Update runtime `BOT_TOKEN`, then rerun webhook setup. Old delivery/personal-file references may not be reusable if you changed to a different bot. |
| Old personal link fails | Fresh cloud database: regenerate a new link from this bot. |
| Termux or build runtime too old | Install Node 22.13+; local test suite uses `node:sqlite`. |

### Official references

[1]: https://developers.cloudflare.com/durable-objects/platform/pricing/
[2]: https://developers.cloudflare.com/workers/platform/limits/
[3]: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
[4]: https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
[5]: https://core.telegram.org/bots/api#setwebhook

- [Workers Builds: configuration and runtime versus build secrets][4]
- [SQLite-backed Durable Objects: transactions, PITR and export][3]
- [Telegram Bot API: webhook setup and authentication][5]
