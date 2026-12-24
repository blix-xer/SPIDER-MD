# SPIDER YTV API

A standalone API service stored inside the SPIDER-MD repository. It is designed to run as a **separate Render Web Service** and does not replace or modify the SPIDER-MD bot service.

Only use it with videos you own or are authorized to download and share. Respect YouTube's terms and applicable copyright rules.

## Endpoints

- `GET /health`
- `GET /api/ytv?url=YOUTUBE_URL&quality=360`
- `GET /api/ytv2?url=YOUTUBE_URL&quality=720`

Supported quality ceilings: 144, 240, 360, 480, 720.

Both API routes currently use the same implementation. The response includes `result.download` and `result.stream_url` for compatibility with SPIDER-MD's existing YTV response parser.

## Authentication

Set `YTV_API_KEY` as a secret environment variable on Render. Send it with every API request:

`x-api-key: YOUR_API_KEY`

Do not place the key in a public repository or expose it in client-side code.

## Render setup

Create a new Web Service from the existing `blix-xer/SPIDER-MD` repository:

- Branch: `feature/supabase-session-handoff-baileys-7-2-4-final`
- Root Directory: `ytv-api`
- Runtime: Docker
- Dockerfile Path: `Dockerfile`
- Health Check Path: `/health`
- Environment variable: `YTV_API_KEY` (generate a long random secret in Render)

This creates a separate service from the same repository. Do not change the existing SPIDER-MD service's Root Directory or Docker settings.

## Limits

The API applies a per-IP request limit and a 60-second extraction timeout. It does not store downloaded video files; it returns a temporary direct stream URL supplied by yt-dlp. Direct stream URLs may expire.
