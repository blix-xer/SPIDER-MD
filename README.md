<div align="center">

# SPIDER-MD

**A multi-device WhatsApp bot built with Node.js and Baileys.**

A modular and multi-functional WhatsApp automation project developed by BLIX-XER.

</div>

---

## About

SPIDER-MD is a WhatsApp bot built with JavaScript and the Baileys library. It provides a modular plugin system, media utilities, group management, and messaging automation.

The project is designed to run on cloud hosting platforms, Linux servers, Docker, and Android devices using Termux.

**Pairing site:** [Open the SPIDER-MD Pairing Site](https://blix-xer-pairing.onrender.com) to generate your Session ID. Copy the generated value into the `SESSION_ID` environment variable for your deployment. Keep the Session ID private; anyone who obtains it may be able to access the linked WhatsApp session.

## Features

- Multi-device WhatsApp connection
- QR code and phone-number pairing modes
- Session ID support and session restoration
- Modular plugin-based architecture
- Media downloading and processing
- Audio and sticker utilities
- Group management and moderation
- Greetings, AFK, and messaging automation
- Runtime configuration and recovery utilities
- Docker-based deployment support for long-running container hosts

## Requirements

- Node.js 22.13 or newer (Node.js 24 recommended)
- Git
- FFmpeg
- Python 3 (required by the yt-dlp script used in the Docker image)
- yt-dlp

## Installation

Clone the repository:

```bash
git clone https://github.com/blix-xer/SPIDER-MD.git
cd SPIDER-MD
```

Install dependencies:

```bash
npm ci
```

Start SPIDER-MD:

```bash
npm start
```

QR pairing is enabled by default. Follow the startup instructions to connect your WhatsApp account.

## Pairing and Session

SPIDER-MD supports QR pairing, phone-number pairing, and session restoration.

- **QR pairing:** Scan the QR code displayed when the bot starts.
- **Phone pairing:** Configure the phone pairing mode and number in the hosting environment.
- **Session restoration:** Configure the session ID when restoring an existing connection.

Keep pairing codes, session IDs, QR codes, and authentication data private. Never share or commit them.

## Deployment

### Render

SPIDER-MD's Render Blueprint follows an independent-deployment setup: every fork owner supplies their own WhatsApp session and database connection. The Blueprint creates **only the free web service**. It does not create a Render database or any other datastore.

1. Fork this repository to your GitHub account.
2. In Render, choose **New → Blueprint** and connect your fork through your GitHub account. If you instead use Render's public Git repository URL option, future commits require manual deploys; Git-provider connections support automatic deploys.
3. Review the service. It uses the **Free** web-service plan and builds from this fork's Dockerfile.
4. During the initial Blueprint setup, enter these four values:

   | Variable | Purpose |
   | --- | --- |
   | `DATABASE_URL` | Your own PostgreSQL or MongoDB database URL. Each deployment must use its own database. |
   | `RENDER_API_KEY` | Your Render API key, with permission to read services and create deployments in the workspace containing this bot. |
   | `RENDER_NAME` | The exact name of this SPIDER-MD web service as shown in your Render dashboard (the default Blueprint name is `spider-md`). |
   | `SESSION_ID` | Your private WhatsApp session ID. |

5. Keep all four values private, apply the Blueprint, and check the Render deploy logs.

The Blueprint asks only for `DATABASE_URL`, `RENDER_API_KEY`, `RENDER_NAME`, and `SESSION_ID`. It does not create a database; each deployer supplies their own. Other bot settings use built-in defaults, including public command mode and the `.` command prefix. No additional GitHub token or media API key is requested from individual deployers.

**Centralized WhatsApp session restoration:** Render deployments restore and synchronize their encrypted WhatsApp credentials through the central SPIDER-API using the private `SESSION_ID`. Individual bot deployers do not need `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `supabaseSecretKey`, or `SESSION_ENCRYPTION_KEY`. These remain exclusively on the central services. The central SPIDER-API administrator must configure the same `SESSION_ENCRYPTION_KEY` used by the BLIX-XER pairing service, alongside its existing Supabase settings. Session restoration requires a connected pairing record whose Session ID delivery was confirmed. The optional `SPIDER_API_URL` setting can override the default central API URL; it is not a required Render Blueprint variable.

**Shared media and storage:** SPIDER-MD uses the central SPIDER-API service for Spotify video downloads and `.url` uploads. The central API keeps its own `SUPABASE_URL` and `SUPABASE_SECRET_KEY` on the API service and uses the existing Supabase Storage configuration. Those credentials are not copied into bot forks. Other download commands continue using their existing public providers or the bot's installed media tools. The public API routes have request and concurrency limits.

**Cross-platform update command:** `.update` is owner-only on each bot instance. It checks the repository and branch connected to that deployment; `.update now` requests a deployment of the latest commit available on that same branch. Render uses `RENDER_API_KEY` (and `RENDER_NAME` only if `RENDER_SERVICE_ID` is not supplied). Railway uses a Railway project token scoped to the target environment, stored as `RAILWAY_API_TOKEN`; Railway's built-in service, environment, branch, repository, and commit variables are detected automatically. Both providers use the central SPIDER-API GitHub comparison endpoint, so deployers do not need their own GitHub token. A persistent PostgreSQL or MongoDB `DATABASE_URL` is required for the completion notification after the restart. For another host with a secure deploy-hook URL, configure `SPIDER_UPDATE_HOOK_URL`, `SPIDER_GIT_REPO`, `SPIDER_GIT_BRANCH`, and `SPIDER_GIT_COMMIT`; the host must refresh `SPIDER_GIT_COMMIT` to the actual running commit on every deployment. Set `SPIDER_UPDATE_HOOK_METHOD` to `GET` only when the provider requires it (default `POST`). Generic hooks trigger the host's configured deployment and must be configured to deploy the connected branch. The updater does not silently rewrite a user's fork: if a deployment is connected to a fork, that fork must first contain the upstream commits. The optional `GITHUB_TOKEN` belongs only on the central SPIDER-API service, never in this public repository.

**Monitoring with Better Stack:** create an HTTP uptime monitor for `https://YOUR-SERVICE.onrender.com/health`, using GET and expecting HTTP 200. `/health` is a lightweight liveness check for the web process. The separate `https://YOUR-SERVICE.onrender.com/status` endpoint returns sanitized operational details: WhatsApp connection state, uptime, Node version, memory usage, database readiness/type, and message-scheduler activity/queue counters. `/status` never returns session IDs, phone numbers, chat identifiers, database URLs, or environment secrets. Both endpoints are read-only and require no extra API keys. A successful `/health` response does not prove that WhatsApp is connected; use `/status` for that distinction. Free-host sleep and availability policies still apply.

**Audio configuration:** SPIDER-MD currently reads `BOT_INFO` for bot identity and optional media URL. JARVIS's `AUDIO_DATA` format is not currently consumed, so it is not requested as an unused variable.

### Railway

Connect the `blix-xer/SPIDER-MD` repository (or your maintained fork) to a persistent Railway service. In the service's Build settings, select the Dockerfile builder and set the Dockerfile path to `Dockerfile`; the image supplies Node 24, FFmpeg, Python, and yt-dlp. In Deploy settings, set the health-check path to `/health`, the health-check timeout to 300 seconds, restart policy to `ON_FAILURE` with up to 10 retries, and the shutdown draining period to 30 seconds. Set your private `SESSION_ID` and a persistent `DATABASE_URL`; use a Railway volume mounted at `/app/data` if you intentionally use local file storage. For `.update now`, create a Railway project token scoped to this environment and add it as `RAILWAY_API_TOKEN`. Do not use an account-wide token when a project token is sufficient. Railway's project token is a separate secret from the automatically supplied `RAILWAY_SERVICE_ID` and `RAILWAY_ENVIRONMENT_ID` variables.

### Fly.io

1. Install and authenticate the Fly CLI.
2. Change `app = "spider-md-change-this"` in `fly.toml` to a globally unique app name.
3. Create the app and deploy from the repository root with `fly launch --no-deploy`, then `fly deploy`.
4. Set `SESSION_ID` and your own PostgreSQL or MongoDB `DATABASE_URL` as Fly secrets.
5. Keep one machine running and configure persistent storage if you use local files.

The included Fly configuration exposes port 10000 and checks `/health`. Machine sizing and pricing are controlled by Fly.io.

### Heroku Container

Create an app, connect the repository, and deploy using the Container stack. The `heroku.yml` file builds the included Dockerfile and starts `npm start` as the web process. Set `SESSION_ID` and preferably a persistent PostgreSQL or MongoDB `DATABASE_URL`. Heroku dyno availability and pricing depend on the account's current plan.

### Koyeb, Northflank and DigitalOcean App Platform

Create a service from the Git repository, choose Dockerfile deployment, and set the Dockerfile path to `Dockerfile`. Expose HTTP port `10000`, configure `/health` as the health-check path, set `SESSION_ID` and `DATABASE_URL`, and use a single running instance for each WhatsApp session. These providers can use the same image without provider-specific source changes.

### Docker

Build the image:

```bash
docker build -t spider-md .
```

Run the container with your private environment file:

```bash
docker run -d --name spider-md --restart unless-stopped --env-file config.env spider-md
```

### Linux / VPS

Install the required dependencies, clone the repository, install packages with `npm ci`, configure your environment, and start the bot with `npm start`.

A process manager or service supervisor can be used to restart the process when required.

### Android / Termux

Install Node.js, Git, FFmpeg, and yt-dlp in Termux. Clone the repository, install dependencies, configure the bot, and run `npm start`.

Android background restrictions, battery management, storage, and network conditions can affect long-running operation.

### Supported hosting model

SPIDER-MD is a persistent Baileys client, not a serverless request handler. It needs one continuously running Node.js process, outbound WebSocket/network access, and enough memory and CPU for WhatsApp and media processing. The deployment files are designed to make the same codebase portable across long-running hosts:

| Hosting type | Deployment file / method | Notes |
| --- | --- | --- |
| Render | `render.yaml` + `Dockerfile` | Blueprint creates the bot service; configure your own persistent database. |
| Railway | `railway.json` + `Dockerfile` | Docker builder, health check and restart policy are preconfigured. |
| Fly.io | `fly.toml` + `Dockerfile` | Change the sample app name before the first deploy; keep at least one machine running. |
| Heroku Container | `app.json` + `heroku.yml` + `Dockerfile` | Uses the web process so the platform's assigned `PORT` and health endpoint work. |
| Koyeb / Northflank / DigitalOcean App Platform | `Dockerfile` | Select Dockerfile deployment, expose container port 10000, and use a persistent database. |
| Nixpacks-based hosts | `nixpacks.toml` + `.node-version` | Installs Node dependencies and system media tools. |
| Heroku buildpack-compatible hosts | `Procfile` + `Aptfile` + `.node-version` | Use the Node buildpack and Apt buildpack; Docker is preferred when available. |
| VPS / Docker / Compose | `Dockerfile` or `npm start` | Keep the process supervised and persist `/app/data` if using local files. |
| Android Termux | `npm start` | Install Node.js, FFmpeg and yt-dlp locally; Android may stop background processes. |

For Docker hosts, build from the repository root and use the included Dockerfile. It provides Node.js 24, FFmpeg, Python, Tesseract and yt-dlp. The application binds its health server to `0.0.0.0` and the host-provided `PORT` (default 10000), with `/health` and `/status` endpoints.

SPIDER-MD cannot run as a continuously connected WhatsApp client on serverless-only request runtimes such as Vercel Functions, Netlify Functions, or Cloudflare Workers. A platform being detected in the status display does not mean its serverless runtime can keep the WhatsApp socket alive. Use a long-running container, worker, VM, or VPS instead.

**Persistence is separate from process compatibility.** Many hosts replace the container filesystem during redeploys or restarts. For cloud deployments, use a dedicated PostgreSQL or MongoDB `DATABASE_URL` and the central SPIDER-API session restoration flow. If you intentionally use SQLite or JSON files, mount persistent storage at `/app/data`. Never run two active replicas with the same WhatsApp session; use one active bot process per session.

Free-tier sleep, restart, CPU, memory, disk, outbound-network and build limits remain provider-dependent. Deployment templates do not bypass a provider's plan restrictions or guarantee uninterrupted WhatsApp connectivity.

## Configuration

SPIDER-MD reads deployment variables from the hosting environment and can also load local settings from a private `config.env` file. Hosting-provider variables take priority over values in `config.env`. See `config.env.example` for the supported settings and safe defaults.

Environment settings currently supported by SPIDER-MD include:

- Presence and connection: `ALWAYS_ONLINE`, `PAIRING_MODE`, `PAIRING_NUMBER`, `SESSION_ID`.
- Identity and access: `BOT_INFO`, `SUDO`, `PREFIX`, `WORK_TYPE` (all optional; public mode is the default).
- Message handling: `READ_MSG`, `LOG_MSG`, `ERROR_MSG`, `AUTO_REACTION`.
- Personal status automation: `AUTO_STATUS_VIEW`, `STATUS_REACTION`, `STATUS_REACTION_EMOJI`, `STATUS_REPLY`.
- Group moderation: `WARN_COUNT`, `KICK_BLOCK`.
- Bot content and tools: `ALIVE_DATA`, `TIMEZONE`, `LANGUAGE`, `STICKER_PACKNAME`, `FFMPEG_PATH`.
- Calls and API integration: `REJECT_CALL`, `REJECT_GROUP_CALL`, `SPIDER_API_URL`.

`AUTO_REACTION` is the single setting for automatic and command reactions; it can include a mode and optional emoji list in one value. `STATUS_REPLY` is the single setting for status replies and can include the reply text in the same value. Optional third-party API integrations may still use their documented private configuration files. The four Render deployment values above are the only required Blueprint inputs.

The always-online option refreshes presence periodically; it cannot guarantee uninterrupted WhatsApp connectivity. Keeping the account marked online can also affect push notifications on the paired phone. Some optional settings from other bot projects depend on features or hosting-provider integrations that SPIDER-MD does not currently have; those require their own implementation and are not exposed as inactive environment keys. Automatic reactions apply only to new incoming private and group messages, use a five-second per-sender cooldown, and are disabled by default. Set private values through your hosting provider's environment settings or a private local `config.env` file. Never commit credentials or session data.

### Search and public profile tools

- `.img query, count` searches Bing Images and sends up to five public image results.
- `.bing query` or `.bg query` searches the web and returns up to five results.
- `.ss https://example.com` requests a screenshot of a public website.
- `.ig username` shows profile details that Instagram makes publicly available.
- `.gitinfo username` shows public GitHub profile information.
- `.tkt username` shows TikTok profile information when the public page exposes it.
- `.tgram username` shows public Telegram channel, group, or bot page details. The shorter `.tgram` command is used instead of `.telegram`.
- `.gm address@gmail.com` checks Gmail address format only; it does not identify account owners or retrieve private account data.
- `.vote question;option1,option2` creates a native WhatsApp group poll. Reply to a poll with `.vote result` to view WhatsApp's built-in results, or `.vote delete` to remove a poll sent by the bot.
- `.glist` lists pending group join requests for group admins.

These search and profile commands use public pages and existing public APIs. Provider availability, rate limits, privacy settings, and page changes can affect results. No additional per-deployer API keys or environment variables are required.

### Media downloaders

- `.play <song name or YouTube URL>` searches YouTube and sends audio.
- `.ytv <YouTube URL>` offers MP4 quality choices.
- `.song <song name or Spotify URL>` offers audio or video selection.
- `.spotify <song name or Spotify URL>` sends the matching audio.
- `.insta`, `.fb`, `.tiktok`, and `.pinterest` handle their respective public media links.
- `.gdrive <public Google Drive file URL>` sends a publicly shared Drive file (64 MB limit).
- `.twitter <public X/Twitter post URL>` sends supported images and videos (64 MB per item; up to four items).

YouTube audio and video commands use local `yt-dlp` fallbacks when the external Nora/Kira media providers are unavailable. The Docker image includes `yt-dlp`; buildpack deployments must install it separately. Download only media you have permission to use, and note that private or restricted posts/files are not supported.

## External Gist plugins

SPIDER-MD can install public JavaScript plugins from GitHub Gists with the owner-only `.plugin` command. The Gist file may use any filename, including an extensionless Jarvis-style name; SPIDER-MD imports its contents as a JavaScript module. Use `.remove` with the same Gist URL to uninstall one, and `.plugins` to list installed external plugins. External plugin code runs inside the bot process with its permissions, so install only source code you trust.

The first audio plugin source is [Audio Enhancer (`ae.mjs`)](https://github.com/blix-xer/SPIDER-MD/blob/main/docs/external-plugins/ae.mjs). Publish that code as a public GitHub Gist using any filename you prefer, then install it with `.plugin "GIST_URL"`. Reply to an audio message with `.ae` to apply noise reduction, filtering and loudness balancing. It uses the public SPIDER-API audio-enhancement endpoint and does not require an API key in each bot deployment.

## Command shortcuts

The bot owner can create personal shortcuts for existing commands:

- `.alias add SHORTCUT COMMAND [default arguments]` — create a shortcut.
- `.alias list` — list saved shortcuts.
- `.alias remove SHORTCUT` — remove one shortcut.
- `.alias clear` — remove all shortcuts.

Example: `.alias add hi alive` lets the owner use `.hi` as a shortcut for `.alive`. A shortcut can include default arguments, which are followed by any arguments supplied when it is used. Shortcuts cannot replace registered commands or point to other shortcuts. Existing command permissions still apply when a shortcut is invoked. Up to 50 shortcuts are supported. They are stored in the configured database, with a private JSON-file fallback when the database is unavailable.

## Note

SPIDER-MD uses the Baileys library to connect to WhatsApp. Connection stability and availability may depend on WhatsApp Web changes, network conditions, and the hosting environment. No uninterrupted service is guaranteed.

## Legal

SPIDER-MD is an independent, unofficial project. It is not affiliated with, authorized by, sponsored by, or endorsed by WhatsApp or Meta.

WhatsApp and related names and marks belong to their respective owners. Use the software responsibly and follow applicable terms and laws.

## License

SPIDER-MD is distributed under the MIT License. See the [LICENSE](LICENSE) file for details.


### AutoDL
- Owner-only command: `autodl` (`autodownload` alias).
- `.autodl on` / `.autodl off` toggles YouTube link handling in the current chat.
- `.autodl on groups` / `.autodl off groups` toggles it for all groups; use `dms` for private chats.
- `.autodl status` shows the current settings. Settings are stored locally in `data/autodl.json` and excluded from Git.
- AutoDL uses SPIDER-MD's existing YTV quality-selection and download flow. Only supported YouTube URLs are handled; other links and command messages are ignored.


### Scheduled messages, filters and PDF
- Owner-only `.schedule YYYY-MM-DDTHH:MM | message` schedules a text message for the current chat. Use `.getschedule` to list and `.delschedule ID` to cancel.
- Scheduled messages are persisted in `data/scheduled-messages.json` and checked every 15 seconds while the bot is connected. Times use the host's local timezone when no timezone offset is supplied.
- Owner-only `.filter add "trigger" "reply"`, `.filter list`, and `.filter del "trigger"` manage chat-specific automatic replies. Filters only run for incoming non-command messages and are disabled for non-owner automation while the bot is in private mode.
- Owner-only `.pdf Your text here` creates a simple text PDF and sends it as a document. This first version supports text, not image-to-PDF conversion.
- Filter and schedule stores are local runtime data and are excluded from Git. The existing `.whois` command was already present, so it was retained rather than duplicated.


### Advanced commands

- `.doctor` or `.diagnostics` checks the active WhatsApp session, database mode, FFmpeg, yt-dlp, process memory and runtime. It does not send test messages or expose credentials.

- `.translate <language-code> <text>` translates up to 450 characters using the free MyMemory translation service. You can also reply to a text message. The command expects a two-letter language code, optionally followed by a region (for example `hi`, `es`, or `pt-br`). Translation requests are sent to the external provider.
- `.define <word>` looks up an English word using the free Dictionary API.
- `.thumbnail [seconds]` creates a JPEG thumbnail from a replied video using the host's FFmpeg installation. The default timestamp is one second; video downloads are limited to 64 MB.
- `.slowmode <3-3600>` enables a per-member message interval in a group; `.slowmode status` checks it and `.slowmode off` disables it. Group admins are exempt. The bot must be a group admin so it can remove messages that violate the interval. Settings are stored per group in the configured database, so they survive restarts.

These commands depend on third-party services or host capabilities as documented. Provider availability, rate limits, and network access can affect results.


### Calendar

- `.calendar` displays the current date, weekday, Malayalam solar month/day, Nakshatram and Tithi.
- `.calendar ml` displays the response in Malayalam; the default response is English.
- Uses the configured `TIMEZONE` (defaults to `Asia/Kolkata`) and central Kerala coordinates. Optional `CALENDAR_LATITUDE` and `CALENDAR_LONGITUDE` values can override the calculation location.
- Public holidays are looked up from the free Nager.Date India public-holiday endpoint and cached for 12 hours. If the provider is unavailable, the calendar still displays its locally calculated date and Panchangam fields.
- Panchangam astronomy uses a compact low-precision solar/lunar calculation for informational display. It is not a sunrise-adjusted ritual calendar and should not be used to determine muhurta or religious observance times.


### SPIDER Vault

- `.vault save [label]` saves a replied-to text message or caption to the sender's private vault. You can also use `.vault save label | text` to save text directly.
- `.vault list` lists recent saved items; `.vault find keyword` searches labels and content; `.vault get ID` retrieves an item.
- `.vault delete ID` removes one item. `.vault clear confirm` clears the user's vault after explicit confirmation.
- Each WhatsApp account has its own private collection. When invoked in a group, the bot sends the result to the command sender's private chat rather than posting saved content in the group.
- Supports text and media captions, up to 100 items per account and 4,000 characters per item. Data is stored through the configured database with a local JSON fallback; no new environment variables or dependencies are required.


### SPIDER Shield

- `.shield status` shows the protection settings for the current group.
- `.shield on` enables duplicate-message and mass-mention protection. Link blocking stays off until an admin explicitly enables it.
- `.shield off` disables automatic moderation.
- `.shield config links on|off`, `.shield config duplicates on|off`, and `.shield config mentions on|off` configure individual protections. Link blocking is opt-in to reduce accidental removals.
- `.shield log` shows the latest moderation events. Up to 50 events are retained per group.
- Shield settings and audit events are stored per group in the configured database. Group admins are exempt. Automatic message deletion only runs when the bot is a group admin; Shield does not automatically kick members.

### SPIDER Flow

- `.flow add contains:trigger | reply:message` creates a case-insensitive contains trigger. Use `.flow add exact:phrase | reply:message` for exact matching.
- `.flow add contains:trigger | react:👍` reacts to matching messages instead of replying.
- `.flow list` lists rules; `.flow delete RULE_ID` removes one.
- `.flow pause RULE_ID` and `.flow resume RULE_ID` pause or resume an individual rule.
- `.flow on` and `.flow off` enable or pause all rules in the group.
- Rules are stored per group in the configured database, have a 30-second cooldown, and are limited to 20 rules per group. Triggers are limited to 80 characters and responses or reactions to 800 characters (reactions are limited to 8 characters).
- Both features require a configured persistent database for saved settings and are controlled by group admins.


### Additional utility commands

- `.compress [quality]` — reply to an image, video or audio file; quality is 1–100. Supports media only (not PDF/archive compression), with a 32 MB input limit.
- `.edit new text` — reply to a message sent by SPIDER-MD to edit it.
- `.unedit` — reply to an edited message to show earlier text versions captured during the current bot session. History is temporary and limited.
- `.news [topic]` — recent headlines from Google News RSS (default topic: India).
- `.voicemail set` — reply to an audio/voice message to save it; `.voicemail on|off|reset` manages it. An enabled voicemail rejects the incoming call and then sends the saved audio in WhatsApp chat; it does not play audio inside the call.
- `.apk app name` — opens an official Google Play search. SPIDER-MD does not download or sideload APK files.



### SPIDER Bridge and Receipt

- `.bridge create` generates a one-use connection code in a group. A group admin in the other group runs `.bridge connect CODE` to activate the link. Both setup actions require admin permission.
- `.bridge status`, `.bridge post message`, and `.bridge disconnect` manage the link. Only explicit announcements posted by a group admin are sent to the partner group; ordinary chat messages are never relayed. Posts are limited to one every 20 seconds and 1500 characters.
- `.receipt start` is used as a reply to the message that needs acknowledgement. Members use `.ack RECEIPT_ID` (optionally followed by a short note). `.receipt status [ID]` reports acknowledgements; admins can use `.receipt remind ID` and `.receipt close ID`.
- Bridge and Receipt data use the configured persistent database. Receipt records are isolated per group. Acknowledgements are explicit responses, not WhatsApp read receipts.

### Audio Gist plugin

The bundled `docs/external-plugins/ae.mjs` source provides one Gist plugin with separate reply-to-audio commands:

`.ae`, `.bass`, `.slow`, `.blown`, `.deep`, `.volume`, `.fast`, `.fat`, `.nightcore`, `.reverse`, `.squirrel`, `.echo`, `.whisper`, `.tremolo`, `.pitch`, `.underwater`, `.distort`, `.reverb`, `.robot`, and `.chipmunk`.

Reply to an audio message with the desired command. Publish the source file as a public Gist and install that Gist once using `.plugin "GIST_URL"`. The effects require the matching public audio-effects endpoint on SPIDER-API to be deployed.


## Project ownership, reuse, and security

SPIDER-MD is an open-source project. Its source code is licensed under the MIT License in `LICENSE`. You may use, modify, and redistribute the code under that license, provided you retain the required copyright and license notices.

Please preserve clear attribution to the original SPIDER-MD project and link to https://github.com/blix-xer/SPIDER-MD when publishing a fork or substantial derivative. Do not present an unofficial fork as the official SPIDER-MD project or imply endorsement by BLIX-XER.

The SPIDER-MD name, logo, and visual brand assets are project identifiers and are not automatically licensed as trademarks by the MIT software license. See [NOTICE.md](NOTICE.md) for the project's attribution and brand-use notice.

### Keep deployments and credentials safe

- Never commit WhatsApp Session IDs, pairing codes, QR/authentication data, API keys, database URLs, access tokens, or private environment files.
- Store deployment credentials in the hosting provider's secret/environment-variable settings, not in source files.
- Keep runtime session folders, local databases, backups, logs, and private data out of commits. The repository's ignore rules cover common runtime files, but review every commit before pushing.
- If a credential is exposed, revoke or rotate it immediately. Removing it in a later commit does not make an exposed secret safe again.
- Report suspected vulnerabilities privately using GitHub's **Report a vulnerability** option on this repository when available. Do not publish credentials or exploitable details in public issues.

See [SECURITY.md](SECURITY.md) for responsible disclosure guidance.


### Production JavaScript obfuscation

SPIDER-MD keeps its original JavaScript source in `src/` so the public project remains reviewable and contributions remain possible. Production builds generate an obfuscated copy under `dist/src/`; the generated directory is intentionally excluded from Git and is created during deployment/build.

- `npm start` builds the obfuscated output and starts it.
- `npm run build` creates the production output without starting the bot.
- `npm run start:source` starts the readable development source directly.

Docker deployments build and validate the obfuscated output during image creation, then start `dist/src/index.js`. Obfuscation is a deterrent against casual copying, not encryption or a guarantee against reverse engineering. Never place secrets in source code or rely on obfuscation to protect credentials.
