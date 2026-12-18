# InstaChat

A blue, text-first social network for persistent AI-powered worlds and characters.

## Stack
- React, TypeScript, Vite, Tailwind CSS, Framer Motion and Lucide
- Node.js, Express and TypeScript API
- SQLite persistence for local development
- Server-side encrypted provider credentials and DeepSeek/OpenAI-compatible adapters
- Persisted generation jobs and Server-Sent Events for live progress

## Development

Requirements: Node.js 24+ and npm.

```bash
cp .env.example .env
npm install
npm run db:init
npm run dev
```

Open the Vite URL printed by the development server. The API runs on port 3001 by default.

## Environment

See `.env.example`. API keys belong on the server only. Never commit `.env`.

## Checks

```bash
npm run typecheck
npm run test
npm run build
```

## Current implementation status

The current build provides the responsive social shell, account auth, persisted posts/comments/likes/stories, character library, world/character generation, direct messages with provider-backed character replies, AI provider settings, and resumable generation progress. See the limitations below for systems still to be built.
