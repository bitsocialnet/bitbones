<div align="center">

<img src="docs/assets/readme-logo.png" alt="bitbones logo" width="128" height="128" />

# bitbones

A developer client for Bitsocial that shows the protocol data behind every view.

[Web app](https://bitbones.app) · [Desktop and Android](https://github.com/bitsocialnet/bitbones/releases/latest) · [Bitsocial](https://bitsocial.net) · [React hooks](https://github.com/bitsocialnet/bitsocial-react-hooks)

[![Release](https://img.shields.io/github/v/release/bitsocialnet/bitbones)](https://github.com/bitsocialnet/bitbones/releases/latest)
[![License](https://img.shields.io/badge/license-GPL--3.0--or--later-red.svg)](https://github.com/bitsocialnet/bitbones/blob/master/LICENSE)
[![Commitizen friendly](https://img.shields.io/badge/commitizen-friendly-brightgreen.svg)](http://commitizen.github.io/cz-cli/)

</div>

![bitbones default feed: the default communities with the age of their last update on the left, the hot feed in the middle with a protocol line under each post and one video expanded, and the inspector on the right showing the selected post's fields](docs/assets/readme-screenshot.png)

bitbones works like a browser's devtools for the [Bitsocial protocol](https://bitsocial.net). Every view is a thin wrapper over [`@bitsocial/bitsocial-react-hooks`](https://github.com/bitsocialnet/bitsocial-react-hooks) and shows the hook call and the protocol data behind it, so it is the fastest place to reproduce a bug, watch a community load, or try a hooks change against real communities.

## Download

> [!WARNING]
> **Hosting a community on desktop?** Stop all apps sharing the node and back up the entire PKC data directory **before installing or launching the update**. On Windows, running `Setup.exe` can launch the app automatically. Migration to database version 53 permanently removes invalid posts and edits, along with records that have duplicate signatures. [Databases older than version 52](https://github.com/pkcprotocol/pkc-js/releases/tag/v0.0.177) also lose old-format posts, all their replies, and affected edits and moderation records. The temporary migration backup is deleted after success. Databases older than version 37 need the extra step below.
>
> [Databases older than version 50](https://github.com/pkcprotocol/pkc-js/pull/640) also lose posts, replies, edits and moderation records signed for a different `.eth` name, along with their entire reply chains. Any bans imposed by those deleted moderation records end.
>
> The default directory is `~/Library/Application Support/pkc` on macOS, `%LOCALAPPDATA%\pkc\Data` on Windows, and `~/.local/share/pkc` on Linux (`$XDG_DATA_HOME/pkc` if configured). An account export does not include this data.

<details>
<summary>Extra step for databases older than version 37</summary>

Keep your backup untouched. Use [Bitsocial CLI 0.22.0](https://github.com/bitsocialnet/bitsocial-cli/tree/v0.22.0#bitsocial-community-start-addresses), which includes pkc-js 0.0.171, to start each affected community once. This puts the community online. With Node 22.24.0, run the following in a terminal, replacing the quoted path with the absolute path of the original PKC directory your desktop app uses (see the paths above).

```sh
npx --package=@bitsocial/bitsocial-cli@0.22.0 bitsocial daemon --pkcOptions.dataPath "/path/to/pkc"
```

In a second terminal, list the communities and check the `Started` column. For each affected community that is stopped, replace `ADDRESS` with its listed address and run the start command.

```sh
npx --package=@bitsocial/bitsocial-cli@0.22.0 bitsocial community list
npx --package=@bitsocial/bitsocial-cli@0.22.0 bitsocial community start ADDRESS
```

If any start fails or a community is missing, stop here and keep the backup. After all affected communities start successfully, press Ctrl+C in the daemon terminal and wait for shutdown. The updated app will open the upgraded directory at its usual path.

</details>

| Platform | Where | Notes |
| --- | --- | --- |
| Web | [bitbones.app](https://bitbones.app) | static client, content comes from peers |
| Web, latest `master` | [bitbones-master.vercel.app](https://bitbones-master.vercel.app) | rebuilt on every push to `master`, may include unreleased changes |
| Mac, Windows, Linux | [release page](https://github.com/bitsocialnet/bitbones/releases/latest) | runs a full peer-to-peer Bitsocial node and seeds automatically |
| Android | [release page](https://github.com/bitsocialnet/bitbones/releases/latest) | |

## What it shows

- **Three panes.** The left pane lists the communities behind the current feed, each with the age of its last update or its loading state, and the `useFeed` call that built the feed. On community and post pages it shows the community, its rules and its record (`publicKey`, `updatedAt`, `protocolVersion`, challenges, roles, client states). The right pane inspects whatever post or reply you click: its fields, which clients are working on it, and the raw JSON. With nothing clicked it shows the `useFeed` result.
- **Verbose mode** (topbar toggle, on by default) adds one line under each post and reply: short cid, protocol version, signature type, update age and votes.
- **Media** is collapsed behind `[+]` by default. The **expand media** toggle in the topbar expands or collapses everything at once and is remembered for new posts; a single `[+]`/`[−]` still overrides it.
- **`/stats`** tables `useCommunityStats` (active users, posts and replies per hour, day, week, month, year or all time) for the default list and your subscriptions, plus `useCommunitiesStates` and the client urls from `pkcOptions`.
- **`/log`** records the pkc-js and hooks debug logs (trace level excluded) and shows them in the app instead of the browser console, with filters and search. Recording is off by default, survives reloads until stopped, and redacts fields that look like secrets.
- **Themes** are one block of CSS variables each in [`src/themes.css`](src/themes.css): dark (the default), light, auto, classic (the original verdana look), none (browser defaults), term and contrast. Settings also takes custom CSS, applied after the theme.
- The status bar shows the active account, how many clients of each kind `pkcOptions` lists, and the pkc-js, hooks and bitbones versions.

## Switching default community lists

bitbones does not curate its own default communities. The feed reads whichever client's list you pick, straight from [bitsocialnet/lists](https://github.com/bitsocialnet/lists):

- **seedit** — [`seedit-default-subscriptions.json`](https://github.com/bitsocialnet/lists/blob/master/seedit-default-subscriptions.json), the exact communities new Seedit accounts subscribe to.
- **5chan** — [`5chan-directories/`](https://github.com/bitsocialnet/lists/tree/master/5chan-directories), resolved the way 5chan resolves it: one winning board per directory code, ranked by score, then by when it was added, then by address.

The switch sits at the top of the communities pane on the home feed (`/#/`) and shows both client marks, the active one lit. The selection persists in `localStorage` under `bitbonesDefaultList`. Both lists are also vendored into `src/data/` at build time by `yarn sync:lists`, so bitbones still has a feed when GitHub is unreachable.

seedit is the default because its list is 10 communities against 5chan's 64, and every extra community is another name resolution and page fetch on a cold peer-to-peer start.

## Development

```sh-session
nvm install
nvm use
corepack enable
yarn install
yarn start
```

| command | what it does |
| --- | --- |
| `yarn start` | vite dev server at https://bitbones.localhost through portless, or http://localhost:5173 with `PORTLESS=0` |
| `yarn build` | production build into `build/` |
| `yarn sync:lists` | refresh the vendored default community lists from bitsocialnet/lists |
| `yarn lint` | oxlint |
| `yarn type-check` | `tsc --noEmit` over `src/` |
| `yarn prettier` | oxfmt |
| `yarn knip` | unused/undeclared dependency check |
| `yarn electron:dev` | run the desktop app against the dev server |
| `yarn electron:make` | package the desktop app |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, code conventions, verification, and pull requests, [PRODUCT.md](PRODUCT.md) for product purpose, [DESIGN.md](DESIGN.md) for the design system, and [versioning and v1 readiness](docs/agent-playbooks/versioning.md) for release policy.

## Origins

bitbones is a port of an existing GPL bare-bones client onto the Bitsocial stack: `@bitsocial/bitsocial-react-hooks` for all protocol access, communities throughout, and the dependency stack brought up to the same versions 5chan and Seedit run. The first commit in this repository is the unmodified upstream source, so the entire port is reviewable as a single diff.

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
