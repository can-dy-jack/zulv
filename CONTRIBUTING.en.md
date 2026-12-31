# Contributing

[中文](CONTRIBUTING.md) | **English**

For usage instructions, see [README.en.md](README.en.md).

## Requirements

- Node 26.13.1 (see `devEngines` in the root `package.json`; managed by Vite+)
- [Vite+](https://viteplus.dev) (the global `vp` CLI)
- pnpm 10.18.0

Run `vp install` after cloning.

## Local development

```bash
# start server (27182) and web (5173) together
vp run dev

# or start them separately
vp run dev:server
vp run dev:web
```

The terminal prints a URL with a token, e.g. `http://127.0.0.1:5173/#token=...`. In dev mode the server additionally allows only the Vite dev server (5173) origin.

## Repository layout

```text
apps/
  server/     Node WebSocket server: orchestration, SQLite persistence, provider sessions, terminal, worktree, MCP
  web/        React + Vite + TanStack Router frontend
  desktop/    Electron shell (spawns the server as a child process, loads the same web UI)
packages/
  contracts/        Wire boundary: schemas for entities, commands, events and RPC (Effect Schema)
  shared/           Runtime utilities
  client-runtime/   Shared client runtime: connection, reconnect, thread state and reducers
  provider-core/    Adapter interface
  provider-acp/     Generic ACP adapter
  provider-pi/      pi adapter
docs/internals/     Design decisions, constraints and traps per area
```

Layering and code organization are in [docs/internals/architecture.md](docs/internals/architecture.md) (in Chinese).

## Before you submit

```bash
vp check          # format, lint, type check
vp test           # unit tests
vp run typecheck  # tsc --noEmit in each package
vp run test       # tests in each package
```

## Conventions

[AGENTS.md](AGENTS.md) (in Chinese) covers how to use Vite+, the repo-wide principles, and an index of which doc to read before changing each area. Design decisions, constraints and known traps for each area live in [docs/internals/](docs/internals/). The main ones:

- Use semantic tokens only for colors and radii (e.g. `var(--bg-panel)`); no hex values.
- New components use CSS Modules; interaction primitives such as Dialog and Menu are wrapped in `src/ui/`, and app code does not import Radix directly.
- Register shortcuts only in the `SHORTCUTS` table in `packages/shared/src/shortcuts.ts`; do not use alt combinations for new shortcuts.
- Routing uses TanStack Router with browser-history paths, not hashes.
