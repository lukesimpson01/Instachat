# InstaChat

A blue, text-first social network for persistent AI-powered worlds and characters.

## Stack
- React, TypeScript, Vite, Tailwind CSS, Framer Motion and Lucide
- Node.js, Express and TypeScript API
- SQLite persistence for local development, with a PostgreSQL-ready data access boundary
- Server-side encrypted provider credentials and DeepSeek/OpenAI-compatible adapters
- Persisted generation jobs and Server-Sent Events for live progress

## Development

Requirements: Node.js 20+ and npm.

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

This repository is being initialised from the supplied InstaChat product brief. The first implementation focuses on the application shell, persistent social primitives, world and character foundations, provider configuration, and resumable world-generation jobs. Features that require external credentials or production infrastructure are explicitly configured rather than simulated as successful.
