
# 🕷️ SPIDER-MD

**A Lightweight, Modular WhatsApp Bot**

SPIDER-MD is a WhatsApp automation bot built with JavaScript, Node.js, and the Baileys library.

## ✨ Features

- 🎵 YouTube playback through YouTube.js InnerTube with BotGuard PoToken support and yt-dlp fallback (no YouTube Data API key required)
- Music-engine approach informed by [XBOTMD by Aswin Sparky](https://github.com/Aswin-Sparky/XBOTMD)

- 📱 WhatsApp connection using Baileys
- ⚡ Ping command
- 🧩 Modular plugin structure
- 🔧 Easy configuration
- 🚀 Simple startup process

## 📦 Installation

Clone the repository:

```bash
git clone https://github.com/blix-xer/SPIDER-MD.git
cd SPIDER-MD
```

Install dependencies:

```bash
npm install
```

Start the bot:

```bash
npm start
```

## ⚙️ Configuration

Configure optional deployment environment variables in your hosting provider (for example, Render), or export them in your shell before starting SPIDER-MD:

| Key | Value format | Purpose |
|---|---|---|
| `ALWAYS_ONLINE` | `on` / `off` | Keep WhatsApp presence online while connected. |
| `SUDO` | `number` (multiple numbers may be comma/semicolon separated) | Give trusted numbers bot-owner-level command access, including in private mode. |
| `BOT_INFO` | `bot name;owner name;menu image URL` | Customise the menu identity and menu image. |
| `AUDIO_DATA` | `title;body;image URL` | Set title, artist/body and cover art for audio processed with `.take`. |

See `.env.example` for the value formats. These environment variables apply to the entire running service/deployment; they are not individual per-chat settings. Always-online is off by default. `AUDIO_DATA` must be configured to enable audio tagging through `.take`.

## 💬 Available Commands

| Command | Description |
|---|---|
| `.ping` | Check bot response |

## 📁 Project Structure

```text
SPIDER-MD/
├── src/
│   ├── index.js
│   ├── config.js
│   ├── commandHandler.js
│   └── plugins/
│       └── ping.js
├── package.json
└── README.md
```

## 👑 Owner

**BLIX-XER**

## 📄 License

This project is licensed under the MIT License.
