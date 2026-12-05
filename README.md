# Framalade

Review videos your coding agent makes: point at the frame, select words in the transcript and rewrite them, and the agent gets every note.

Framalade is a fork of [FrameJam](https://github.com/moritzkremb/framejam) by Moritz Kremb, released under the same MIT licence. Nearly all of it is his work. The name is a nod to his.

## What it adds to FrameJam

- **Edit the script while you watch.** The Transcript tab shows the whole script. Select words and type over them. Each change shows in place as tracked changes (old words struck through, new words marked), so you read every edit in context. Switch to **Clean** to read the new text on its own. Click a change to change it again, or type the original words back to undo it.
- **The agent gets the wording change.** Each edit reaches the agent with the time range, the words spoken now and the words that should replace them, alongside your comments on the picture.
- **Light and dark.** Follows your system setting, with a switch in the header.

## What it leaves out

FrameJam Cloud (share links, sign-in, cloud projects) belongs to the original author's hosted service and is switched off. The feedback form and newsletter sign-up are gone, and Framalade does not contact framejam.ai. Report problems on [GitHub issues](https://github.com/techczech/framalade/issues).

## Install

You need Node 22 or newer and ffmpeg (`brew install ffmpeg` on macOS). In a terminal:

```
npx -y framalade install
```

This sets up the plugin in Claude Code, ChatGPT (Codex) and Cursor where it finds them, and starts the app at `http://localhost:2440`. Start a new agent session, then ask for a video, for example *"make a 7-second launch teaser with Framalade and open it for review"*.

Projects are plain JSON files in `~/.framalade`. Framalade runs beside FrameJam without touching its data or port.

## How a round works

1. Your agent renders a video and opens it in Framalade.
2. You click the frame, drag across the timeline, or select words in the transcript and type over them.
3. Press **Finish review**. The agent gets every note with its timestamp, a frame image and any wording changes, and makes the next version.

For everything else (styles, playbooks, storyboards, MCP tools), FrameJam's own [documentation](https://www.framejam.ai/docs) applies; the commands start with `framalade` instead of `framejam`.

## Licence

MIT. Copyright (c) 2026 Moritz Kremb, and (c) 2026 Dominik Lukeš for the changes. See [LICENSE](LICENSE).
