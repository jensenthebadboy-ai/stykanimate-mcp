# StykAnimate MCP

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant make stick-figure animations
with [StykAnimate](https://stykanimate.com) and export them as video — for example a 1080 × 1920 YouTube
Short — from a plain scene description. It runs the real StykAnimate app headless, so every frame comes
from the app's own renderer and exporter, and the saved `.styk` project opens in the app for hand editing.

## Install

Claude Code:

```sh
claude mcp add stykanimate -- npx -y github:mashhoorahdal/stykanimate-mcp
```

Any other agent, or several at once:

```sh
npx -y github:mashhoorahdal/stykanimate-mcp install            # list agents and which are installed
npx -y github:mashhoorahdal/stykanimate-mcp install all        # every agent found
npx -y github:mashhoorahdal/stykanimate-mcp install codex cursor
```

| Agent | id | Registered with |
| --- | --- | --- |
| Claude Code | `claude` | `claude mcp add --scope user` |
| Codex CLI | `codex` | `codex mcp add` |
| Gemini CLI | `gemini` | `gemini mcp add --scope user`, or `~/.gemini/settings.json` |
| VS Code | `vscode` | `code --add-mcp` |
| Cursor | `cursor` | `~/.cursor/mcp.json` |
| opencode | `opencode` | `~/.config/opencode/opencode.json` |
| Windsurf | `windsurf` | `~/.codeium/windsurf/mcp_config.json` |
| Claude Desktop | `claude-desktop` | `claude_desktop_config.json` |

Options: `--output <dir>` for videos (default `~/styk-videos`), `--name <name>`, `--dry-run`, and `remove`
instead of `install` to unregister. Config files are edited in place, keeping their other entries.

Any MCP client can also run `npx -y github:mashhoorahdal/stykanimate-mcp` as a stdio server.

### Animation skills

Two skills teach an agent to animate well with these tools:

- **stykanimate-natural-motion**: acting and timing for human-like motion. It covers beat sheets, holds,
  anticipation, overshoot, overlap, talking, reacting, handing things over, walking and shots for Shorts,
  plus a review checklist.
- **stykanimate-physics**: gravity, weight, momentum, balance and contact. It covers jumps, throws,
  catches, drops, bounces, heavy lifting and falls, using `physics_plan` and `arc`.

Every MCP client gets them as the prompts `natural-motion` and `physics` (in Claude Code:
`/mcp__stykanimate__natural-motion`). To install them as skills that load automatically:

```sh
npx -y github:mashhoorahdal/stykanimate-mcp skills all      # ~/.claude/skills and ~/.agents/skills
npx -y github:mashhoorahdal/stykanimate-mcp skills claude   # Claude Code only (opencode reads it too)
npx -y github:mashhoorahdal/stykanimate-mcp skills agents   # Codex, opencode and other ~/.agents/skills readers
```

`--dir <path>` copies them somewhere else; `--remove` uninstalls them.

## Requirements

- **Node.js 22** or newer.
- **Python 3.11** or newer, which runs StykAnimate's codec service (`STYK_PYTHON` picks the interpreter).
- **Google Chrome** for direct MP4 export. Without it, Playwright's Chromium is downloaded once (about
  150 MB) and MP4s are made from WebM with ffmpeg.
- **ffmpeg** for MP4 with sound, and for MP4 without Chrome. WebM and GIF never need it.

The first start downloads StykAnimate's source (about 16 MB) into your cache folder. To do that ahead of
time, together with the browser check: `npx -y github:mashhoorahdal/stykanimate-mcp prepare`.

## What it can do

| Tool | What it does |
| --- | --- |
| `stykanimate_guide` | How to write a spec: coordinates, the rig, poses, timing, tips and an example |
| `build_animation` | Spec → animation in the headless editor, optionally saved as `.styk` |
| `physics_plan` | Gravity-timed keyframes for a jump, toss, drop or bounce, scaled to the figures |
| `preview_frames` | A contact sheet of chosen frames, drawn by the exporter |
| `export_video` | MP4, WebM or GIF; presets `shorts`, `youtube`, `tiktok`, `instagram`, `x`, `gif`, `best` |
| `save_project` | Save as `.styk` |
| `open_project` | Open a `.styk`, `.piv`, `.stk` or Stick Nodes file to preview or export it |
| `project_info` | Canvas, frame rate, length, figures and sound |

A spec lists the cast once (stickmen with optional eyes, rectangles, lines, circles, captions and Pivot
`.stk` figures), then keyframes that only say what changes. Motion between keyframes tweens with the app's
easing. Natural motion is built in:

- `walk` keyframes expand into a stride-matched walk or run cycle that faces the way it goes.
- `attach` holds a prop in a hand with an app join, so it follows every frame and can be handed over.
- `bend` and `turn` pose joints relative to their parent bone (forward kinematics).
- `overshoot` swings past a pose and settles; `still` pauses on a pose before the next move.
- `arc` moves a figure along a gravity parabola into a keyframe, sampled smoothly while the rest of the
  scene keeps moving; `physics_plan` picks heights and flight times that match real gravity.
- `face` turns the eyes to the viewer or sideways; about forty named poses cover talking, reaching,
  knocking, picking up, sitting and more.
- Voiceover and music files can be placed on the timeline, and the animation stretches to fit them.

[`examples/grocery-run.json`](examples/grocery-run.json) is a complete 24-second Short: a man walks to a
shop, orders, pays and carries his groceries home.

## Configuration

| Variable | Meaning |
| --- | --- |
| `STYK_OUTPUT_DIR` | Where relative output paths go (default: the client's working directory) |
| `STYK_APP_ROOT` | Use this StykAnimate-App checkout instead of downloading one |
| `STYK_APP_REF`, `STYK_APP_REPOSITORY` | Which app commit and repository to download |
| `STYK_CACHE_DIR` | Where downloads are kept |
| `STYK_BROWSER_PATH`, `STYK_BROWSER_CHANNEL` | Which browser to use |
| `STYK_FFMPEG`, `STYK_PYTHON` | ffmpeg and Python executables |
| `STYK_HEADED=1` | Show the browser window while debugging |
| `MAX_UPLOAD_BYTES` | Maximum upload size in bytes (default 104857600; hard maximum 524288000) |
| `MAX_CONCURRENT_UPLOADS` | Simultaneous streamed uploads (default 2; maximum 5) |

## How it works

`src/spec.mjs` compiles a spec into a native StykAnimate document with the app's own document factories
and validates it with the app's scene validator. `src/session.mjs` starts the app's codec service and a
headless browser on the app, loads the document into the editor and drives the app's export dialog and Save
As, so exports match what the app produces. `src/app.mjs` downloads the pinned app source once;
`src/browser.mjs` finds or installs a browser. The server answers its client's handshake immediately and
loads the app on the first tool call.

## Development

```sh
npm ci
npm test            # spec compiler unit tests (downloads the app on first run)
npm run smoke       # build, preview, save and export examples/hello-short.json into out/smoke
npm run test:mcp    # a full stdio round trip with sound; needs ffmpeg
```

## License

GPL-3.0-or-later. This server runs and builds on [StykAnimate](https://github.com/filippocalippo/StykAnimate-App)
(GPL-3.0-or-later), which it downloads at run time; it is not affiliated with the StykAnimate project.

## Remote deployment (Railway / Streamable HTTP)

The default remains the original local stdio transport. Set `MCP_TRANSPORT=http` to expose the
server over the MCP Streamable HTTP protocol at `/mcp`. The HTTP endpoint requires a bearer token.

### Required environment variables

- `MCP_TRANSPORT=http`
- `MCP_AUTH_TOKEN`: generate a unique random secret of at least 32 characters and set it in the
  hosting provider's private Variables/Secrets panel. Never commit it to Git.
- `PORT`: supplied automatically by Railway; the container defaults to 8080 locally.
- `PUBLIC_BASE_URL` (optional): the public HTTPS service URL used to create temporary download links;
  Railway's `RAILWAY_PUBLIC_DOMAIN` is used automatically when available.

The public `/healthz` endpoint is intended only for platform health checks. All MCP methods at
`/mcp` require `Authorization: Bearer <MCP_AUTH_TOKEN>`. The remote adapter supports up to five in-memory MCP sessions per container. Sessions are not shared
between replicas, so keep this service at one replica unless session storage is later externalized.

### Railway deployment

1. Create a Railway service from this repository and select the `railway-remote-http` branch.
2. Let Railway build from the included Dockerfile.
3. Add `MCP_TRANSPORT=http` and `MCP_AUTH_TOKEN` in the service Variables panel.
4. Add a persistent volume mounted at `/data` so animation outputs and the StykAnimate cache survive
   restarts. The configured paths are `/data/outputs` and `/data/cache`. Set `PUBLIC_BASE_URL` to your Railway HTTPS domain if automatic signed download URLs are not generated.
5. Confirm the service health check passes at `/healthz`. The MCP endpoint is
   `https://<your-railway-domain>/mcp`.
6. Provide the endpoint and bearer token only to an MCP client that supports remote Streamable HTTP
   with bearer authentication.

### Mobile file uploads

Open `https://<your-railway-domain>/upload` in your Android browser. Enter the same `MCP_AUTH_TOKEN` used by the MCP endpoint, choose a file, and upload it. The page keeps the token only in its current page memory; it does not write it to browser storage. Uploads are streamed to the persistent volume under `/data/outputs/uploads` and return a relative path such as `uploads/<generated-id>.mp3`, which can be used as an input path in StykAnimate tools. The original filename is metadata only; the stored filename is a random ID to prevent collisions and path traversal.

The default maximum is 100 MiB per file and two concurrent uploads. Supported extensions are MP3, WAV, OGG, M4A, PNG, JPG/JPEG, WEBP, STYK, PIV and STK. Common media formats receive basic file-signature checks; project formats are extension-checked. The upload route requires the bearer token, rejects oversized files and writes to a temporary file before atomically moving a completed upload into place. Do not expose or share the token. Keep the Railway volume mounted at `/data`; uploads are not retained if the service filesystem is ephemeral.

The Railway deployment is not automatically connected to Grok. Confirm that the specific Grok client
supports custom remote MCP servers and bearer-token headers before entering the endpoint.

### Container notes

The Docker image includes Node.js 22, Python 3.11, Playwright Chromium and FFmpeg. Video rendering is
resource-intensive; set usage limits at the hosting provider and monitor memory, CPU and storage.

