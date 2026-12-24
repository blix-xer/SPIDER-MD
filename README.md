<div align="center">

# 🕷️ SPIDER-MD

### A modular, multi-device WhatsApp automation bot

**Built with Node.js, Baileys v7, and a plugin-based command system.**

<p>
  <img src="https://img.shields.io/badge/Version-1.1.1-111827?style=for-the-badge" alt="Version 1.1.1" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Baileys-7.2.4-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Baileys 7.2.4" />
  <img src="https://img.shields.io/badge/Docker-Supported-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker supported" />
  <img src="https://img.shields.io/badge/License-MIT-2563EB?style=for-the-badge" alt="MIT License" />
</p>

[Features](#-features) · [Getting Started](#-getting-started) · [Configuration](#-configuration) · [Deployment](#-deployment) · [Commands](#-command-highlights)

</div>

---

## Overview

**SPIDER-MD** is a lightweight, extensible WhatsApp bot framework developed by **BLIX-XER**. It combines a modular JavaScript plugin system with media utilities, group tools, messaging automation, and flexible connection options.

The project is designed to run on a Node.js environment, including Linux servers, Docker-based hosting, Render, and Android through Termux.

## ✨ Features

| Area | Capabilities |
| :--- | :--- |
| **WhatsApp connection** | Baileys multi-device connection with QR and phone-number pairing modes. |
| **Session handling** | Session restoration and encrypted session backup support, plus a Supabase-backed pairing-session handoff for configured deployments. |
| **Plugin system** | Modular command plugins with aliases, categories, and owner-level access controls. |
| **Music and media** | YouTube search and audio delivery, video search/download tools, social-media download integrations, and media conversion utilities. |
| **Sticker tools** | Sticker creation and conversion utilities, including media-to-sticker workflows. |
| **Audio metadata** | Add title, artist, and cover artwork to supported audio using the `.take` command. |
| **Group management** | Group administration tools, participant management, greetings, and moderation utilities. |
| **Messaging tools** | AFK auto-replies, mention tools, scheduled messaging, and other chat utilities. |
| **Runtime management** | Runtime configuration, platform information, uptime, recovery reporting, and health endpoint support. |

## 🚀 Getting Started

### Requirements

- **Node.js 20 or newer**
- **Git**
- **FFmpeg** for media processing
- **yt-dlp** for supported media workflows
- A WhatsApp account for linking the bot

> The included Dockerfile installs FFmpeg, Python 3, and yt-dlp in the container image.

### 1. Clone the repository

```bash
git clone https://github.com/blix-xer/SPIDER-MD.git
cd SPIDER-MD
```

### 2. Install dependencies

```bash
npm ci
```

### 3. Start SPIDER-MD

```bash
npm start
```

On first startup, the default connection mode is QR pairing. Follow the terminal prompts and complete the WhatsApp linking process.

## 🔐 Connection and Session Options

SPIDER-MD supports more than one connection path:

- **QR pairing** — the default connection mode.
- **Phone-number pairing** — set `PAIRING_MODE=number` and provide `PAIRING_NUMBER` with the country code.
- **Existing session** — restore a previously generated `SESSION_ID` where the session-backup configuration is available.
- **Hosted pairing handoff** — deployments configured with the Supabase pairing service can use `PAIRING_SESSION_ID`.

Keep session identifiers private. Never publish a session ID, QR code, pairing code, or WhatsApp authentication files.

## ⚙️ Configuration

SPIDER-MD reads environment variables supplied by your shell or hosting platform. Runtime bot settings such as the command prefix, bot name, and public/private mode are stored through the project's runtime configuration.

### Main environment variables

| Variable | Purpose |
| :--- | :--- |
| `PAIRING_MODE` | Connection mode: `qr` (default) or `number`. |
| `PAIRING_NUMBER` | WhatsApp number with country code when using phone-number pairing. |
| `SESSION_ID` | Existing session identifier for the session restoration flow. |
| `GITHUB_TOKEN` | GitHub token used by the encrypted session-backup flow. Keep it secret. |
| `PAIRING_SESSION_ID` | Delivered session identifier for deployments using the Supabase pairing handoff. |
| `SUPABASE_URL` | Supabase project URL required by the hosted pairing handoff. |
| `SUPABASE_SECRET_KEY` | Server-side Supabase secret required by the hosted pairing handoff. Never expose it publicly. |
| `SESSION_ENCRYPTION_KEY` | 64-character hexadecimal encryption key required by the hosted pairing handoff. |
| `AUDIO_DATA` | Optional audio metadata in the format `title;artist;cover_image_url`. |
| `PORT` | HTTP health-server port when hosting provides a port value. |

### Audio metadata

The `.take` command can process a replied-to audio message and apply MP3 title, artist, and cover artwork metadata.

Set the optional environment variable in your hosting dashboard:

```env
AUDIO_DATA=Your Title;Your Artist;https://example.com/cover.jpg
```

If `AUDIO_DATA` is not configured, SPIDER-MD uses its built-in default metadata. A configured value takes precedence over the defaults. This setting is deployment-wide when multiple bot instances share the same environment.

### Important security notes

- Do not commit `.env` files, `config.env`, session folders, API keys, database credentials, or encryption keys.
- Do not share `SESSION_ID`, `PAIRING_SESSION_ID`, pairing codes, or QR codes.
- Use server-side secret/environment settings for hosted deployments.
- Keep a secure backup of any configuration required to restore your bot.

## ☁️ Deployment

### Render

The repository includes a `render.yaml` Blueprint and a Dockerfile.

1. Open the [Render Dashboard](https://dashboard.render.com/).
2. Choose **New → Blueprint** and connect your fork of this repository.
3. Review the services and environment variables described by `render.yaml`.
4. Add the required secret values in Render's environment settings.
5. Deploy and check the service logs and health endpoint.

The included Render configuration uses Docker and exposes a `/health` endpoint. Hosting availability and free-plan limits are controlled by the hosting provider.

### Docker

Build the image:

```bash
docker build -t spider-md .
```

Run it with your own environment file:

```bash
docker run -d \
  --name spider-md \
  --restart unless-stopped \
  --env-file config.env \
  -e PORT=10000 \
  -p 10000:10000 \
  spider-md
```

Create `config.env` yourself and add only the environment variables required for your selected connection method. Do not upload this file to GitHub.

### Linux / VPS

Install Node.js 20+, Git, FFmpeg, and yt-dlp on your server, then follow the [Getting Started](#-getting-started) steps. Use a process manager or your hosting provider's service supervisor if you need automatic restarts.

### Android / Termux

SPIDER-MD can also run in Termux on a compatible Android device. Install Node.js, Git, FFmpeg, and yt-dlp in Termux before following the same clone, install, and start steps. Android background restrictions, device storage, network stability, and battery management can affect long-running operation.

## 💬 Command Highlights

The default command prefix is `.`. It can be changed through the runtime configuration.

| Command | Description |
| :--- | :--- |
| `.menu` | Display the command menu. |
| `.ping` | Check bot response. |
| `.play <song>` | Search for a song and send audio. |
| `.yts <query>` | Search YouTube videos. |
| `.ytv` | Use the video search/download workflow. |
| `.take` | Process replied media; supports audio metadata tagging. |
| `.afk [reason]` | Set an away status and automatic replies. |
| `.calendar` | Show the current date and time. |
| `.cinfo <channel-link>` | Retrieve WhatsApp Channel information. |
| `.wm <number>` | Generate a WhatsApp chat link. |

The full command list and availability depend on the plugins enabled in the checked-out version. Use `.menu` in WhatsApp to view the commands available to your running bot. Some commands are restricted to the bot owner or group administrators.

## 🧩 Project Structure

```text
SPIDER-MD/
├── src/
│   ├── index.js                 # Application entry point and WhatsApp connection
│   ├── config.js                # Runtime configuration
│   ├── commandHandler.js        # Command routing and plugin registration
│   ├── plugins/                 # Modular command and automation plugins
│   └── utils/                   # Session, messaging, storage, and helper modules
├── data/                        # Runtime data (keep private; not for public commits)
├── supabase/                    # Database migrations
├── .github/workflows/           # Automated checks
├── Dockerfile
├── render.yaml
├── package.json
└── README.md
```

## 🛠️ Development

Check JavaScript syntax for an individual file:

```bash
node --check path/to/file.js
```

Install dependencies and run the bot locally:

```bash
npm ci
npm start
```

Contributions should keep secrets and runtime data out of commits, preserve existing command permissions, and include appropriate checks for changed code.

## ⚠️ Disclaimer

SPIDER-MD is an independent, unofficial project that uses the Baileys library to connect to WhatsApp. It is not affiliated with, endorsed by, or sponsored by WhatsApp or Meta. Use it responsibly and understand that unofficial automation may be subject to WhatsApp's terms and platform restrictions.

## 🙌 Acknowledgements

- [Baileys](https://github.com/WhiskeySockets/Baileys) — WhatsApp Web multi-device library.
- [Loki-Xer/Jarvis](https://github.com/Loki-Xer/jarvis) — inspiration for useful WhatsApp bot workflows.
- [Aswin-Sparky/XBOTMD](https://github.com/Aswin-Sparky/XBOTMD) — inspiration for the README's technical documentation and presentation.

These projects are independent of SPIDER-MD; links are provided as acknowledgements and references.

## 📄 License

SPIDER-MD is distributed under the [MIT License](LICENSE).

---

<div align="center">

**SPIDER-MD · Developed by BLIX-XER**

*Built to keep WhatsApp automation modular, useful, and maintainable.*

</div>
