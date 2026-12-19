# Framalade

Review videos your coding agent makes: point at the frame, select words in the transcript and rewrite them, and the agent gets every note.

Website: https://techczech.github.io/framalade/ · npm: [framalade](https://www.npmjs.com/package/framalade)

Framalade is a fork of [FrameJam](https://github.com/moritzkremb/framejam) by Moritz Kremb, released under the same MIT licence. Nearly all of it is his work. The name is a nod to his.

## What it adds to FrameJam

- **Edit the script while you watch.** The Transcript tab shows the whole script. Select words and type over them. Each change shows in place as tracked changes (old words struck through, new words marked), so you read every edit in context. Switch to **Clean** to read the new text on its own. Click a change to change it again, or type the original words back to undo it.
- **The agent gets the wording change.** Each edit reaches the agent with the time range, the words spoken now and the words that should replace them, alongside your comments on the picture.
- **Transcript navigation.** Each paragraph has a time you can click, the paragraph being spoken is marked, an **Outline** lists the sections (about 45 seconds each, named by their first words, so it follows pauses, not topics), and **Frames** shows a still at the start of each paragraph.
- **Captions under the video.** A slim band below the picture shows the line being said, with the current word marked, without making the video smaller. Click it to pause and type over a word or two; Enter or clicking away saves it as a wording change, Esc cancels. The × on the band hides captions (remembered); the captions button brings them back.
- **A transcript that follows the video.** The line being said stays in the middle of the panel. Scroll away to read and it stops; **Follow video** (or pressing play, or clicking a word) brings it back.
- **Transcript search.** A box at the top of the transcript highlights every match (case ignored, phrases match across words) and shows "n of N". Enter and Shift+Enter, or the arrows, step through matches; **Only matches** shows just the paragraphs that have one; Esc or × clears. While a search is on, playback doesn't scroll the panel.
- **What changed since the last round.** From the second version on, a **Changes** tab lists what changed since the version you last reviewed (pick another under **Changes since**): words added, cut or reworded, passages re-voiced with the same words, and the agent's notes on pictures. Your earlier comments show under the change that answers them, and the rest are listed apart. Click a change, use ‹ › in the player bar, or press `[` and `]` to jump to each one; marks under the filmstrip show where they are; **Play before** plays the older version at that moment. Agents pass `changes` to `add_version` for what the words don't show, and `get_changes` returns the same list.
- **Phone view for vertical videos.** A portrait video gets a **Phone** button: the video in a phone-shaped frame, with an optional outline of where YouTube Shorts or LinkedIn put their own buttons, title and caption. The rectangles are estimates in `src/web/lib/platform-safe-areas.ts`; neither platform publishes exact values, so check them against the real app and correct them there.
- **Clip picker.** `framalade clips clip-picks.json` (or the `open_clip_picker` tool, then `wait_for_clip_picks`) shows each proposed clip from a source video: play just that range, read the spoken text and context gaps, choose or edit the hook title, mark Build or Skip, then **Send picks**. The agent gets the chosen clips with the chosen titles. Pass `--video` (or `videoPath`) when `source_video` in the file is not a path that exists; a relative one is read from the file's folder.
- **A notice when no agent is listening.** Give a project a webhook (`notifyWebhook` on `open_review`, or `framalade notify <project> --webhook <url>`; `--clear` removes it). When you finish a round, Framalade POSTs `{ event, projectId, title, version, commentCount, reviewUrl, agentListening, at }` to it and saves the whole round (comments included) in `~/.framalade/reviews/<project id>/outbox/`. The page shows next to Finish review whether an agent is listening, and afterwards whether the webhook and outbox got the notice. The webhook address is kept in the data folder, never sent to the page and never in a repo.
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
