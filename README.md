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
4. Review the service configuration and provide the required environment values.
5. Deploy the service and check its logs.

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

SPIDER-MD reads deployment variables from the hosting environment and can also load local settings from a private `config.env` file. Hosting-provider variables take priority over values in `config.env`. See `config.env.example` for a safe template.

Common settings include:

- `ALWAYS_ONLINE` — set to `on` to refresh WhatsApp's online presence while connected, or `off` to leave presence unchanged. Defaults to `off`.
- `PAIRING_MODE` — selects the connection method; QR is the default.
- `PAIRING_NUMBER` — phone number used for phone-number pairing.
- `SESSION_ID` — session identifier used for session restoration.
- `SPIDER_API_URL` and `SPIDER_API_KEY` — configure the SPIDER-API integration.
- `GITHUB_TOKEN` — enables GitHub-backed session backup.

The always-online option refreshes presence periodically; it cannot guarantee uninterrupted WhatsApp connectivity. Keeping the account marked online can also affect push notifications on the paired phone. Set private values through your hosting provider's environment settings or a private local `config.env` file. Never commit credentials or session data.

## Note

SPIDER-MD uses the Baileys library to connect to WhatsApp. Connection stability and availability may depend on WhatsApp Web changes, network conditions, and the hosting environment. No uninterrupted service is guaranteed.

## Legal

SPIDER-MD is an independent, unofficial project. It is not affiliated with, authorized by, sponsored by, or endorsed by WhatsApp or Meta.

WhatsApp and related names and marks belong to their respective owners. Use the software responsibly and follow applicable terms and laws.

## License

SPIDER-MD is distributed under the MIT License. See the [LICENSE](LICENSE) file for details.
