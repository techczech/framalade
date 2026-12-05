# Framalade

Framalade is a plugin for Claude Code, ChatGPT (Work and Codex) and Cursor, plus a small local app that sits next to
the agent and helps the user make videos with it. The agent builds the video with whatever tool the project already
uses (Hyperframes, Remotion, Motion Canvas, ffmpeg, screen recordings) and talks to Framalade over MCP. It's one Node
server plus a React UI, with no account and no upload: projects are JSON files in `~/.framalade`. The package name is
`framalade`. The intended GitHub home is `techczech/framalade`, which is also the plugin's marketplace for Claude and ChatGPT.

## What it does

The core of the app, and what every change should be judged against:

- **Styles.** 30 built-in style presets with example videos. A style is a look, not a starting video: the user
  names one (or picks it on a page) and the agent builds that subject in the style's palette, textures, fonts, motion
  and pacing, bending them where needed. Nothing is selected ahead of time; a pick is saved on the project. The `guide` holds look rules that work for any subject; `example` says what the preview shows so agents
  don't copy that scene. Users can add their own.
- **Video review.** The agent renders an mp4 and opens it as a project. The user comments at a time, on a spot in the
  frame, on a range of the timeline or on the whole video, then presses **Finish review**. The agent gets every
  comment with its timestamp and a frame image (with the pin drawn on it), makes the next version, and the round
  repeats.
- **Storyboards.** The same review loop on a set of still panels, one per shot, before anything is animated.
- **Playbooks.** The method for one kind of video (a music video, a talking-head short, a product launch...): what the
 user brings, the steps, the tools it needs and the quality bar, as defaults the user's request overrides. Styles set
 the look; playbooks set how it's made. The user names one, or picks on a page (`/framalade playbook` → `open_picker`,
 then `wait_for_pick`). Each playbook is an agent skill
 folder plus a `playbook.json` with a creator, so outside creators can submit their own later.
- **Any video tool.** Framalade always reviews the rendered file. It doesn't care how the video was made.

**Styles vs playbooks.** A playbook is what you're making and how (inputs, steps, tools, length, story arc,
quality bar); a style is how it looks (palette, type, texture, motion, tempo), never a beat order or content rules.
Two checks for anything new: a style should make sense for a launch, an explainer and a talking-head short; a
playbook should still be the same playbook in three very different styles. If the steps or what the user brings
change, it's a new playbook; if only the look changes, it's a style. A playbook can list styles made for it
(`featuredStyles`: a note, ready `settings` for its template, and its own example video in `previews/<style id>/`);
any other style still works as its `styles` field says. `examples` adds more finished videos made with a playbook
that aren't a library style (another route or look), with their own `previews/<id>/`. Style names describe the look ("Midnight Glow"), not a kind
of video.

**A toolkit, not a process.** Framalade should feel like an extension of the user's agent: fast, flexible, with as few
prescribed steps as possible. Skills and playbooks give defaults, never gates: no question rounds before building, no
plans to approve, no mandatory storyboards or planning documents. The user's request always wins.

**Videos are mp4-only.** The review page always plays the rendered file. There used to be a beta live Hyperframes
player (`compositionDir`) that resolved clicks to DOM elements; it was removed because it could show something other
than the render. Don't bring back composition playback. A pinned comment's frame image has the pin drawn on it, which
is how the agent sees what was clicked. MCP tools still accept and ignore `compositionDir` from older skills. Style
presets ship their example as a Hyperframes project, as plain files agents can look at for techniques (not copy as a
starting point); the app itself doesn't run Hyperframes. Don't
present Framalade as a Hyperframes tool, and never tell agents to convert a project to another tool.

## The fork

Framalade is a fork of FrameJam by Moritz Kremb. The fork’s repository and documentation are at
https://github.com/techczech/framalade#readme. Hosted sharing is disabled, and the signed catalog requires an
explicit URL. Run `node scripts/framalade-rebrand.mjs` after an upstream merge, check its diff, then regenerate the
lockfile, Cursor rule and plugins.

## Commands

```bash
npm run dev         # API on :2440 (tsx watch) + Vite UI on :2441
npm test            # vitest
npm run typecheck
npm run lint        # oxlint; warnings are known, errors are not ok
npm run build       # tsc + vite + tsup → dist/
npm run sync:rule   # after editing skills/framalade/SKILL.md (a test fails if you forget)
npm run sync:plugin # same, for the plugin's copy of the skill and its manifests
claude plugin validate ./plugin --strict   # before a release that changes plugin/
```

Run typecheck, lint and tests before every commit.

The skill has a `Skill version: N` line. Raise N whenever the skill changes after a release: `npm version` records each
released skill's fingerprint in `skills/framalade/versions.json` and fails if a released version's text changed. The app
and the MCP server tell users when an installed copy of the skill is older than the one Framalade ships.

## Layout

- `src/server/cli.ts`: CLI (`install`, `start`, `serve`, `--stdio`). `src/server/install.ts`: what `framalade install` does
 (installs the plugin in each app and removes the setup from before plugins; from a source checkout it adds the MCP
 server and skill instead, so the apps run the checkout's build).
- `src/server/catalog*.ts`: the catalog of playbooks and styles (format and verification, public keys, download and
 cache, and `layerCopies`, which picks the bundled, catalog or user copy for every kind);
 `scripts/catalog.ts` builds and signs it (Moritz only). See `docs/catalog.md`.
- `plugin/`: the plugin, one folder for all three apps. Claude reads `.claude-plugin/plugin.json`; ChatGPT and Cursor
 read the portable `plugin.json` and `mcp.json`; all read `skills/` (`start`, `playbook`, `style`, so the commands are
 `/framalade:start` etc.). The manifests, `mcp.json` and `skills/start` are generated by `npm run sync:plugin` from
 `package.json` and the main skill; edit `skills/playbook`, `skills/style` and `README.md` there by hand. The MCP
 server is pinned to the npm version (`npx -y framalade@X.Y.Z --stdio`). The repo lists it in
 `.claude-plugin/marketplace.json` (Claude) and `.agents/plugins/marketplace.json` (ChatGPT). Cursor also loads plugins installed in Claude
 Code, so it only gets its own copy (`~/.cursor/plugins/local/framalade`, from the npm package) when Claude Code doesn't
 have Framalade; otherwise Cursor would list it twice.
- `src/core/`: code that runs anywhere, with no Node or filesystem imports (the web typecheck and `tests/core.test.ts`
 enforce it): types, playbook display helpers, feedback formatting, the MCP tools (`core/mcp.ts`, given a store and
 base URL) and the `Store` interface (`core/store.ts`: reviews, comments, picks, state, presets, playbooks).
 `src/server/mcp.ts` adds the local skill version; `src/server/app.ts`: HTTP routes. Both only use `Store`;
 `src/server/json-store.ts` is its JSON implementation in `~/.framalade`. Any new store must pass the contract suite
 in `tests/store-contract.ts`.
- `src/web/`: the UI. `src/web/components/setup-steps.tsx` has the setup prompt. The review screens read and write
 through a `ReviewDataSource` (`src/web/lib/data-source.ts`), never `/api` directly; `localDataSource` is the local
 server. `tests/web/` renders them with a fake one.
- `skills/framalade/SKILL.md`: the agent skill. `.cursor/rules/framalade.mdc` is generated from it.
- `playbooks/`: the built-in playbooks, one folder each: `playbook.json` (schema in `src/shared/types.ts`, checked by
 `validatePlaybook` in `src/shared/playbooks.ts`), `SKILL.md` (the method), optional `references/`, `scripts/`,
 `engine/` or `template/`, and `poster.jpg`. Like styles, a `preview.mp4` can live beside its playbook or in the public fork. Users' own playbooks go in `~/.framalade/playbooks/`. Every playbook has
 `minAppVersion` (the first app version that can use it). Playbooks also reach users through the signed catalog (see
 "The catalog" below).
- `presets/`: the 30 built-in styles (`style.json`, checked by `validateStyle` in `src/core/presets.ts`, plus
  `composition/` and `poster.jpg`). Their `preview.mp4` files aren't in the npm package; the app streams them from
  `https://raw.githubusercontent.com/techczech/framalade/main/presets/<id>/preview.mp4`, when it is absent locally. Every style
  has `version` and `minAppVersion` and also reaches users through the catalog.
- `videos/`: the landing video and other video projects. Ignored by git and kept only on the user's machine; never
  delete or rewrite them unless asked. `design/`: the design system. Neither is shipped.

## Synchronisation

- Run `npm run sync:rule` and `npm run sync:plugin` after changing the skill. The packaged plugin pins the CLI to
  the version in `package.json`.
- For local catalog tests use `npm run catalog -- --test-key --out <folder>`. See `docs/catalog.md` for catalog
  validation and opt-in settings.
- Update the README when CLI commands, MCP tools, environment variables or setup steps change.

## Writing

User-facing text (UI, README, docs, CLI output) is plain and short. Say "project" to users, not "review". Present
Framalade as a plugin for Claude, ChatGPT and Cursor; users understand that better than "MCP server".
