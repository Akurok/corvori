# Corvori

Corvori is a self-hosted, collaborative AI workspace for
agentic work, creative writing and general AI use.

[![Download the latest release](https://img.shields.io/github/v/release/danji6/corvori?style=for-the-badge&label=Download&labelColor=%231f6feb&color=%23238636)](https://github.com/danji6/corvori/releases/latest)

![Corvori workspace screenshot](docs/screenshot.png)

## Disclaimer

This application is still in early development, lacks some features and may
contain dangerous bugs. Use at your own risk. Always keep copies of your local
files if you're giving AI access to them.

## What it does

Corvori aims to give you full control over your models. Some features:

- Create agents with their own behavior, prompts, tools and appearance
- Work with files using the built-in harness tools
- Schedule tasks that can run at any time and interval
- Invite anyone to participate in your sessions, be it agents or other humans

### From coding agent to simple chatbot

Every tool can be switched off, allowing you to choose what your agents can see
and do. Filesystem access is only given if the required tools are enabled, and
every command runs inside a sandbox by default.

### Dynamic prompts

Prompts and messages can contain JavaScript code that evaluates before it is
sent to the chat. Evaluation runs in an environment bound to the session itself,
which lets you store data and retrieve it in a later prompt or message.

### Editable content

Messages support in-place editing with a Reword feature and text manipulation scripts,
making it easier to collaborate on drafts and creative writing.

### Material feel

Heavily inspired by Material Design 3, Corvori offers a pleasant UI that you can
customize to your liking.

### Built-in guides

Since Corvori has a lot of features, we try our best to document everything in-place.
Whenever you see a (?) mark, press it to get more information about that setting.

## Get started

### Desktop

Download a release for your platform from the
[releases page](https://github.com/danji6/corvori/releases).

### Terminal

Extract the source archive and run `./start.sh` on macOS or Linux, or
`.\start.ps1` or `.\start.bat` on Windows.

The launcher automatically downloads all the necessary dependencies on first run:

- [Bun](https://bun.sh/) (if missing or too old)
- [Convex](https://github.com/get-convex/convex-backend)
- [Node.js (pinned to v24)](https://nodejs.org)

## First setup

The first created user is automatically made an admin. You can then disable signups
if you wish via `.env.local`:

```sh
DISABLE_SIGNUP=true
```

### Profile locations

| Platform | Default profile                                   |
| -------- | ------------------------------------------------- |
| macOS    | `~/Library/Application Support/Corvori`           |
| Windows  | `%LOCALAPPDATA%\Corvori`                          |
| Linux    | `$XDG_CONFIG_HOME/Corvori` or `~/.config/Corvori` |

## Access from another LAN device

**Desktop:** Turn on **Settings → General → Allow access from other devices**

**Terminal:** Run `./start.sh --lan` or `.\start.ps1 --lan`

Make sure ports `4173`, `3210`, `3211` are exposed on your host machine, then
connect to `http://<LAN IP>:4173` from your other device.

### Access from outside your network

Set up [HTTPS with a reverse proxy](docs/https.md).

### Additional configuration

It's recommended to set up a [SearXNG](https://github.com/searxng/searxng)
instance if you want to give your models access to the internet, see
[docs/searxng.md](docs/searxng.md).

### Maintenance

Run `bun run prune` if your data folder ever grows too large. Add `--dev` to run
it on the development data folder (i.e. the checkout's local `.data` folder).

If you ever run into validation errors, you can temporarily disable schema
validation by passing the flag `--no-schema-validation` to the `start.sh`
script (doesn't work with `dev.sh`).

## Updating

Corvori has automatic update checking and installation.
You can control this behavior in the profile's `.env.local`:

```sh
AUTO_UPDATE=true    # install newer releases without asking
AUTO_UPDATE=false   # never check
```

You can also pass the following argument to undo the last update:

```sh
./start.sh --rollback
```

Every update snapshots the database beforehand, and rolling back restores that
snapshot. The database it replaces is kept in the regular profile's
`data/update/replaced` directory.

Note: a git clone never updates itself, since that would overwrite potential dev
work. You'll have to use `git pull` to update if you manually cloned the repo.

## Development

```sh
./dev.sh
```

Development uses the checkout's local `.data` and `.env.local` and these ports:

- 5173: Frontend
- 4210: Convex
- 4211: HTTP actions
- 4212: Sidecar

`bun run desktop` starts the Electron app.

Development mode also starts the Convex dashboard when Docker is available:

```text
http://localhost:6791/
```

To log in, copy `CONVEX_SELF_HOSTED_ADMIN_KEY` from `.env.local` and paste it
into the dashboard login form.

Useful checks:

```sh
bun test
bun typecheck
bun lint
bun run build
```

## Credits

This project uses some licensed assets:

- [**Roboto**](https://github.com/googlefonts/roboto-3-classic) as the default UI font · [SIL Open Font License 1.1](packages/client/src/assets/fonts/Roboto/LICENSE.txt)
- [**Maple Mono**](https://github.com/subframe7536/maple-font) as the default mono font · [SIL Open Font License 1.1](packages/client/src/assets/fonts/Maple%20Mono/LICENSE.txt)
- [**KaTeX fonts**](https://github.com/KaTeX/KaTeX) used to render math · [SIL Open Font License 1.1](https://openfontlicense.org/open-font-license-official-text/)
- [**Hugeicons Free**](https://github.com/hugeicons/hugeicons) for UI and picker icons · [MIT License](packages/client/public/assets/licenses/hugeicons.txt)
