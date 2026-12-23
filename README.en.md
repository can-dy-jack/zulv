![zulv — Unified Control Plane for Coding Agents](./assets/promo-en.png)

[中文](README.md) | **English**

An Agent Control Plane (ADE) for coding agents. Manage projects and threads in one UI, drive agents such as pi and opencode, watch replies, reasoning and tool calls stream in, approve permission requests, review per-turn diffs, and use a built-in terminal.

![zulv UI preview](./assets/intro.png)

## Features

- **Multiple agents**: works with any ACP agent (e.g. `opencode acp`) and has a native adapter for pi.
- **Streaming timeline**: agent replies, collapsible reasoning, tool-call cards and change summaries; approval cards, queued input, and a stop button while a run is active.
- **Resumable**: reload the page or reconnect and the timeline picks up where it left off. After a server crash, unfinished runs are marked "interrupted" and data stays intact.
- **Changes and diffs**: review what each turn changed, file by file; git worktrees are supported.
- **Terminal panel**: open a terminal right in the UI.
- **MCP**: agents can call back into the ADE via `POST /mcp`.
- **Web and desktop**: the same UI in the browser or as an Electron app.
- **Themes and shortcuts**: built-in themes, custom accent color, a command palette and keyboard shortcuts.
- **Secure by default**: listens on `127.0.0.1` only, connections require a token and origin check, and pairing links are supported.

## Quick start

You need [Vite+](https://viteplus.dev) (the global `vp` CLI) and Node 26.13.1, and the agent you want to use (e.g. `pi`, `opencode`) must be installed and on your `PATH`.

```bash
git clone https://github.com/can-dy-jack/zulv.git
cd zulv
vp install
vp run build
vp run --filter @zulv/server start
```

The terminal prints a URL containing a token. Open it in your browser:

```text
open: http://127.0.0.1:27182/#token=...
```

The page reads the token and immediately removes it from the address bar. Data is stored in `~/.zulv`.

### Choosing an agent

There is nothing to set before starting: pick the agent in the composer when you start a new thread, and the thread keeps it. pi, Claude Code, Codex, omp, opencode, Grok Build, Antigravity, Kiro, fx, Devin and a free built-in Demo are included. pi, Claude Code and Codex are on by default (the ones that are not installed are greyed out); add the others under Settings → Providers → Add provider (you can add the same one several times, each with its own environment variables). Claude Code, Codex, Grok Build, Antigravity and Kiro can be installed from there with one click into zulv's own folder; for the others you install the CLI yourself (the ones that are not installed are greyed out, and the page shows the command). You can also search the ACP Registry for other npx agents, or enter any ACP / pi command (split on whitespace, no shell). The Providers page also refreshes status, shows versions and signs in from inside the app.

### Desktop app

```bash
vp run --filter @zulv/desktop setup   # first time: download Electron
vp run desktop                         # build the web UI and launch the desktop shell
```

The desktop app uses fixed port 27183, separate from the CLI default 27182, so both can run at the same time.

## Configuration

All settings are environment variables. They can also go in a `.env` file (dotenv format; only `ZULV_*` variables are read). The server and the desktop app read `.env` in the current directory, then `~/.zulv/.env`. Precedence: real environment variables > `./.env` > `~/.zulv/.env`. The `~/.zulv/.env` location is fixed, so it still works when `ZULV_HOME` points elsewhere or when the desktop app is launched from Finder.

| Variable               | Default                            | Description                                                                |
| ---------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `ZULV_HOME`            | `~/.zulv`                          | Data directory (SQLite, worktrees, pi sessions)                            |
| `ZULV_PORT`            | `27182`                            | Server port; `0` picks a free port                                         |
| `ZULV_HOST`            | `127.0.0.1`                        | Listen address; any non-loopback address enables remote access             |
| `ZULV_ALLOWED_ORIGINS` | -                                  | Comma-separated allowed origins; required when `ZULV_HOST` is non-loopback |
| `ZULV_PUBLIC_URL`      | first allowed origin               | Public URL, used to build pairing links                                    |
| `ZULV_WEB_DIST`        | `apps/web/dist`                    | Directory of the built web UI                                              |
| `ZULV_DESKTOP_PORT`    | `27183`                            | Desktop app port (`27193` on the dev channel)                              |
| `ZULV_CHANNEL`         | `prod` packaged, `dev` from source | Desktop channel: `prod` / `dev` keep data, port and icon apart             |
| `ZULV_LOG_DIR`         | `$ZULV_HOME/logs`                  | Log file directory (`server.log`; the desktop app uses the OS logs folder) |

### Remote access

Opening zulv to other machines means anyone with a credential can run commands on this machine. Put TLS in front of it, and prefer scoped pairing links over the owner token:

```bash
ZULV_HOST=0.0.0.0 \
ZULV_ALLOWED_ORIGINS=https://zulv.example.com \
ZULV_PUBLIC_URL=https://zulv.example.com \
vp run --filter @zulv/server start
```

## Contributing

See [CONTRIBUTING.en.md](CONTRIBUTING.en.md) for the dev setup, repo layout, tests and conventions.

## License

[MIT](LICENSE)
