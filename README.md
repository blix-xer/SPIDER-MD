<div align="center">

# SPIDER-MD

**A modular WhatsApp automation bot built with Node.js and Baileys.**

A multi-device bot framework by **BLIX-XER**, with a plugin-based command system, media tools, group management, and flexible deployment options.

<p>
  <img src="https://img.shields.io/badge/Version-1.1.1-222222?style=flat-square" alt="Version 1.1.1" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Baileys-7.2.4-25D366?style=flat-square&logo=whatsapp&logoColor=white" alt="Baileys 7.2.4" />
  <img src="https://img.shields.io/badge/License-MIT-2563EB?style=flat-square" alt="MIT License" />
</p>

[Getting Started](#getting-started) · [Deployment](#deployment) · [Features](#features) · [Commands](#commands) · [Configuration](#configuration)

</div>

---

## About

SPIDER-MD is a multi-device WhatsApp bot developed by **BLIX-XER**. It uses the Baileys library and a modular JavaScript architecture to provide messaging utilities, media processing, group tools, and automation features.

The project can be run on a Linux server, Docker host, Render, or Android through Termux.

## Getting Started

### Requirements

- Node.js 20 or newer
- Git
- FFmpeg
- yt-dlp
- A WhatsApp account to link with the bot

The included Dockerfile installs the system dependencies required for supported media features.

### Installation

Clone the repository and install its dependencies:

```bash
git clone https://github.com/blix-xer/SPIDER-MD.git
cd SPIDER-MD
npm ci
```

Start the bot:

```bash
npm start
```

On first launch, SPIDER-MD uses QR pairing by default. Follow the terminal instructions to link your WhatsApp account.

## Connection and Session

SPIDER-MD supports these connection methods, depending on the deployment configuration:

- **QR pairing** — scan the QR code shown during startup.
- **Phone-number pairing** — use the configured phone-number pairing mode where enabled.
- **Session restoration** — restore an existing session using the supported session configuration.
- **Hosted pairing handoff** — deployments configured with the Supabase pairing service can receive a delivered session through `PAIRING_SESSION_ID`.

Keep session IDs, pairing codes, QR codes, and authentication files private. Never commit them to GitHub or share them publicly.

## Deployment

### Render

SPIDER-MD includes a `render.yaml` Blueprint and a Dockerfile.

1. Fork this repository to your GitHub account.
2. Open the [Render Dashboard](https://dashboard.render.com/).
3. Create a new Blueprint and connect your fork.
4. Review the services and environment variables defined in `render.yaml`.
5. Add the required secret values in the Render environment settings.
6. Deploy and review the service logs and health endpoint.

The included service configuration uses Docker and the `/health` health-check path. Hosting limits and availability depend on the selected Render plan.

### Docker

Build the image:

```bash
docker build -t spider-md .
```

Create a private `config.env` file containing the variables required for your setup, then run:

```bash
docker run -d \
  --name spider-md \
  --restart unless-stopped \
  --env-file config.env \
  -e PORT=10000 \
  -p 10000:10000 \
  spider-md
```

Do not upload `config.env` to your repository.

### Linux / VPS

Install Node.js 20 or newer, Git, FFmpeg, and yt-dlp on your server. Clone the repository, install dependencies with `npm ci`, configure your environment, and start the bot with `npm start`.

Use a process manager or service supervisor if you need automatic restarts.

### Android / Termux

SPIDER-MD can also run in Termux on compatible Android devices.

Install Node.js, Git, FFmpeg, and yt-dlp in Termux, then follow the same installation steps. Android background restrictions, battery management, available storage, and network stability can affect long-running sessions.

## Features

- **Multi-device connection** — connect through supported WhatsApp pairing and session methods.
- **Plugin architecture** — modular commands with aliases and access controls.
- **Media tools** — audio, video, sticker, image, and media conversion utilities.
- **Music tools** — YouTube search and audio workflows, plus supported music integrations.
- **Audio tagging** — add title, artist, and cover artwork to supported audio with `.take`.
- **Group tools** — group administration, participant utilities, greetings, and moderation features.
- **Chat utilities** — AFK replies, mentions, WhatsApp link tools, and scheduled messaging.
- **Runtime tools** — configuration, platform information, uptime, recovery reporting, and health checks.

## Commands

The default command prefix is `.`. It can be changed through the bot's runtime configuration.

| Command | Description |
| :--- | :--- |
| `.menu` | Display the available command menu. |
| `.ping` | Check the bot response. |
| `.play <song>` | Search for a song and request audio. |
| `.yts <query>` | Search YouTube. |
| `.ytv` | Use the video search and download workflow. |
| `.take` | Process replied media, including supported audio metadata tagging. |
| `.afk` | Manage the AFK status. |
| `.calendar` | Display date and time information. |
| `.cinfo <channel-link>` | Retrieve WhatsApp Channel information. |
| `.wm <number>` | Create a WhatsApp chat link. |

This is a short command overview, not the complete command list. Available commands can depend on the plugins and configuration in your running version. Use `.menu` in WhatsApp to see the commands currently available to you.

## Configuration

SPIDER-MD reads environment variables from the hosting environment. Runtime settings such as the bot name, command prefix, and public/private mode are managed through the project's runtime configuration.

| Variable | Purpose |
| :--- | :--- |
| `PAIRING_MODE` | Select the configured connection mode. QR is the default. |
| `PAIRING_SESSION_ID` | Delivered session identifier for the hosted Supabase pairing handoff. |
| `SESSION_ID` | Existing session identifier for deployments using session restoration. |
| `SUPABASE_URL` | Supabase project URL for the hosted pairing service. |
| `SUPABASE_SECRET_KEY` | Server-side Supabase secret. Keep it private. |
| `SESSION_ENCRYPTION_KEY` | Encryption key required by the hosted pairing handoff. |
| `AUDIO_DATA` | Optional audio metadata in the format `title;artist;cover_image_url`. |
| `PORT` | HTTP health-server port supplied by the hosting platform. |

### Audio metadata

The optional `AUDIO_DATA` value uses this format:

```env
AUDIO_DATA=Your Title;Your Artist;https://example.com/cover.jpg
```

If it is not configured, SPIDER-MD uses its built-in default audio metadata. A configured value takes precedence.

### Security

- Never commit environment files, session IDs, pairing codes, QR codes, API keys, or database credentials.
- Keep Supabase secrets and encryption keys in your hosting provider's secret settings.
- Do not publish WhatsApp authentication files or private runtime data.

## Project Structure

```text
SPIDER-MD/
├── src/
│   ├── index.js
│   ├── config.js
│   ├── commandHandler.js
│   ├── plugins/
│   └── utils/
├── data/                 # Private runtime data
├── supabase/             # Database migrations
├── scripts/
├── .github/workflows/
├── Dockerfile
├── render.yaml
├── package.json
└── README.md
```

## Development

Check the syntax of a JavaScript file:

```bash
node --check path/to/file.js
```

Install dependencies and start the project:

```bash
npm ci
npm start
```

Contributions should preserve existing command permissions and keep credentials, session files, and private runtime data out of commits.

## Disclaimer

SPIDER-MD is an independent project and is not affiliated with, endorsed by, or sponsored by WhatsApp or Meta. It uses the Baileys library to connect to WhatsApp. Use the project responsibly and follow applicable platform terms.

## Credits

- **Developer:** [BLIX-XER](https://github.com/blix-xer)
- **WhatsApp library:** [Baileys](https://github.com/WhiskeySockets/Baileys)
- **Project inspiration:** [JARVIS](https://github.com/Loki-Xer/jarvis) and [X-BOT-MD](https://github.com/Aswin-Sparky/XBOTMD)

## License

SPIDER-MD is released under the [MIT License](LICENSE).

---

<div align="center">

**SPIDER-MD — Developed by BLIX-XER**

</div>
