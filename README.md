# Musicio

Musicio is a local-first private AI radio prototype.

It combines a browser player, a local Node.js server, QQ Music provider adapters, recommendation memory, optional weather/calendar context, and optional TTS.

## Features

- PWA radio UI with player, queue, log, and setup views
- QQ Music search, playback URL resolution, playlist cache, recommendations, and lyrics
- Pluggable AI providers: mock for development, Codex CLI for local experiments
- Local SQLite memory for messages, plays, feedback, and daily plans
- Optional Open-Meteo weather and ICS calendar context
- Optional Fish Audio TTS integration

## Quick Start

```bash
npm install
cp .env.example .env
npm start
```

Open:

```txt
http://127.0.0.1:3001
```

By default, use mock providers first:

```env
AI_PROVIDER=mock
MUSIC_PROVIDER=mock
```

See [docs/SETUP.md](docs/SETUP.md) for local provider configuration.

## Private Local Files

These files are intentionally ignored by git:

- `.env`
- `state.db`
- `cache/`
- `logs/`
- `user/taste.md`
- `user/routines.md`
- `user/mood-rules.md`
- `user/playlists.json`

Use the templates in [user/](user/) to create local profile files.

## Notes

This project is designed for personal local use. Do not expose a local CLI or personal music login session as a public API.
