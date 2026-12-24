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

SPIDER-MD includes a Render Blueprint and Dockerfile.

1. Fork this repository.
2. Open the Render Dashboard.
3. Create a new Blueprint and connect your repository.
4. During the initial Blueprint setup, provide your own `DATABASE_URL`. SPIDER-MD does not create or provision a database in `render.yaml`. Use a PostgreSQL or MongoDB connection URI from a database you control. Each independent deployment should use its own database; do not reuse another deployer's connection string.
5. Keep the database URL private, then deploy the service and check its logs.

If you do not configure `DATABASE_URL`, SPIDER-MD uses its existing local SQLite/JSON compatibility fallback. The Blueprint only prompts for the value; it does not create a Render Postgres database or any other database resource.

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
