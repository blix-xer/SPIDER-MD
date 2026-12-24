<div align="center">

# SPIDER-MD

**A multi-device WhatsApp bot built with Node.js and Baileys.**

A modular and multi-functional WhatsApp automation project developed by BLIX-XER.

</div>

---

## About

SPIDER-MD is a WhatsApp bot built with JavaScript and the Baileys library. It provides a modular plugin system, media utilities, group management, and messaging automation.

The project is designed to run on cloud hosting platforms, Linux servers, Docker, and Android devices using Termux.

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
- Docker and Render deployment support

## Requirements

- Node.js 20 or newer
- Git
- FFmpeg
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
4. During the initial Blueprint setup, enter these values:

   | Variable | Purpose |
   | --- | --- |
   | `SESSION_ID` | Your private SPIDER-MD session ID. Required to restore WhatsApp on Render. |
   | `DATABASE_URL` | Your own PostgreSQL or MongoDB connection URL. Do not share it with another deployment. |
   | `WORK_TYPE` | `public` or `private`. |
   | `BOT_INFO` | Bot name;owner name;optional media URL, separated by semicolons. |
   | `PREFIX` | Command prefix (up to five characters). |
   | `SUDO` | Optional comma-separated list of trusted phone numbers with country codes. |
   | `RENDER_API_KEY` | Your private Render API key, used only by the owner-only `.update` command. |

5. Keep session and database values private, then apply the Blueprint and check the Render deploy logs.

The Blueprint asks for `SESSION_ID`, `DATABASE_URL`, `WORK_TYPE`, `BOT_INFO`, `PREFIX`, `SUDO`, and `RENDER_API_KEY` on initial setup. Render's `sync: false` prompts are only shown during initial Blueprint creation; later Blueprint updates do not prompt again. No `databases:` resource is defined, so each deployer must bring their own database. If `DATABASE_URL` is omitted outside the Blueprint flow, SPIDER-MD retains its existing SQLite/JSON fallback.

**Render update command:** the owner-only `.update` command (also `.redeploy`) requests a fresh deployment through Render's API. Add your own `RENDER_API_KEY` during initial Blueprint setup. Render automatically supplies `RENDER_SERVICE_ID`, so no service ID needs to be copied into the environment. Create an API key in your Render account with permission to run deployments for the workspace containing this service. Keep it private; never commit or share it. The command clears the build cache and triggers the latest commit on the service's configured branch. It does not pull changes from the upstream SPIDER-MD repository into your fork.

**Monitoring with Better Stack:** after deployment, create an HTTP uptime monitor for `https://YOUR-SERVICE.onrender.com/health`, using GET and expecting HTTP 200. SPIDER-MD already exposes this health endpoint, so no Better Stack API key or extra bot plugin is required. This endpoint confirms that the web process is responding; it does not prove that the WhatsApp session is connected. Better Stack alerts are for monitoring, not a guarantee that a free Render service will stay continuously awake.

**Audio configuration:** SPIDER-MD currently reads `BOT_INFO` for bot identity and optional media URL. JARVIS's `AUDIO_DATA` format is not currently consumed, so it is not requested as an unused variable.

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

## Configuration

SPIDER-MD reads deployment variables from the hosting environment and can also load local settings from a private `config.env` file. Hosting-provider variables take priority over values in `config.env`. See `config.env.example` for the supported settings and safe defaults.

Environment settings currently supported by SPIDER-MD include:

- Presence and connection: `ALWAYS_ONLINE`, `PAIRING_MODE`, `PAIRING_NUMBER`, `SESSION_ID`.
- Identity and access: `BOT_INFO`, `SUDO`, `PREFIX`, `WORK_TYPE`, `BAN_CHATS`, `DISABLE_GRP`, `DISABLE_PM`.
- Message handling: `READ_MSG`, `LOG_MSG`, `ERROR_MSG`, `CMD_REACTION`, `AUTO_REACTION`, `AUTO_REACTION_EMOJI`.
- Personal status automation: `AUTO_STATUS_VIEW`, `STATUS_REACTION`, `STATUS_REACTION_EMOJI`, `STATUS_REPLY`, `STATUS_REPLY_MSG` (disabled by default).
- Group controls: `ANTIGSTATUS_MSG`, `ANTILINK_MSG`, `ANTIWORD_MSG`, `WARN_COUNT`, `KICK_BLOCK`, `AUTOMUTE_MSG`, `AUTOUNMUTE_MSG`.
- Bot content and tools: `ALIVE_DATA`, `WELCOME_MSG`, `GOODBYE_MSG`, `TIMEZONE`, `LANGUAGE`, `STICKER_PACKNAME`, `FFMPEG_PATH`.
- Calls and API integration: `REJECT_CALL`, `REJECT_GROUP_CALL`, `SPIDER_API_URL`, `SPIDER_API_KEY`, `GITHUB_TOKEN`.

The always-online option refreshes presence periodically; it cannot guarantee uninterrupted WhatsApp connectivity. Keeping the account marked online can also affect push notifications on the paired phone. Some optional settings from other bot projects depend on features or hosting-provider integrations that SPIDER-MD does not currently have; those require their own implementation and are not exposed as inactive environment keys. Automatic reactions apply only to new incoming private and group messages, use a five-second per-sender cooldown, and are disabled by default. Set private values through your hosting provider's environment settings or a private local `config.env` file. Never commit credentials or session data.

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
