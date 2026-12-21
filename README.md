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

Open the desktop package for your platform from the
[releases page](https://github.com/danji6/corvori/releases) when available.
Choose **Use this computer** for an offline local workspace or **Connect to a
server** and enter its frontend address. External model providers still need
their own connections. Closing the window keeps the local server running by
default. Choose **Quit** in the tray or app menu to stop it.

**Existing users** should read [Moving an existing installation](docs/desktop.md#moving-an-existing-installation)
before starting. Desktop and terminal start share a new per-user profile.
The launcher leaves your checkout's old data in place.

### Terminal

Extract the source archive and run `./start.sh` on macOS or Linux, or
`.\start.ps1` or `.\start.bat` on Windows. The source launcher downloads
Bun, Convex and Node.js on first use. Open <http://localhost:4173>.
Stop any other local launcher using this profile before starting.

## First setup

After signing in, open Settings and add at least one model provider under
Models. Then create or edit an agent and select a model for it.

Workspace tools require an admin user and a bound workspace. The first created
user is automatically made an admin. \
You can then disable signups if you wish in the [profile's](docs/desktop.md#profiles) `.env.local` file.

```sh
DISABLE_SIGNUP=true
```

## Access from another device

By default only this computer can connect. In **Settings → General**, turn on
**Allow access from other devices** and confirm the restart. Desktop and
terminal launches remember this preference. For a single terminal run, use
`./start.sh --lan` or `.\start.ps1 --lan`.

Connect to `http://YOUR_HOST_LAN_IP:4173`. Allow TCP ports 4173 (frontend),
3210 (Convex) and 3211 (sign-in and HTTP actions) through the host firewall
only for trusted clients. Sharing listens on all IPv4 interfaces, including
VPNs. Plain HTTP exposes passwords, sessions and conversations to interception.
Keep the sidecar private. See [network settings](docs/desktop.md#network-settings)
for overrides, recovery and remote mode restrictions.

### Access from outside your network

Use [HTTPS with a reverse proxy](docs/https.md). Pass the exact public frontend
origin with `--expose=https://app.example.com` to configure origin trust.
This flag is independent of LAN binding. Bare `--expose` trusts every origin
and is unsafe for a public deployment.

### Additional configuration

It's recommended to set up a [SearXNG](https://github.com/searxng/searxng)
instance if you want to give your models access to the internet, see
[docs/searxng.md](docs/searxng.md).

### Maintenance

Stop the server and back up the profile before pruning. Run `bun run prune`
for the regular profile or `bun run prune --dev` for the checkout. Check the
displayed target before proceeding.

If you ever run into validation errors, you can temporarily disable schema
validation by passing the flag `--no-schema-validation` to the `start.sh`
script (doesn't work with `dev.sh`).

## Updating

In Desktop, use the sidebar update button or **Settings → General** to check
for releases. Review the [backup and recovery instructions](docs/desktop.md#updates-and-recovery)
before updating. Unsigned macOS and Windows builds require manual installation.

A downloaded source release will automatically update itself after confirmation.
You can set an environment variable to control this behavior:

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

On Windows, `.\dev.ps1`. Development uses checkout-local `.data` and
`.env.local` with frontend 5173, Convex 4210, HTTP actions 4211 and sidecar
4212. It can run alongside regular start. Use `bun run desktop` to develop
the Electron shell with the regular workspace and a separate browser profile.
See [building Desktop](docs/desktop.md#build-and-release-checks).

Development mode also starts the local Convex dashboard when Docker is
available:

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
