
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

Edit `src/config.js` to configure your bot settings, including its command prefix.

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
