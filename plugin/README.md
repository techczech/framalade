# Framalade

Framalade helps you make videos with your coding agent. Pick a style or a playbook, let the agent build the video with
any tool (Hyperframes, Remotion, Motion Canvas, ffmpeg or screen recordings), then review the render: click a moment
or a spot in the frame, say what to change, press **Finish review**, and the agent makes the next version.

Framalade is a fork of FrameJam by Moritz Kremb. Projects are saved on your computer in `~/.framalade`.

Install it in Claude Code:

```
/plugin install framalade --marketplace techczech/framalade
```

- The Styles and Playbooks pages load example videos from the Framalade repository on GitHub when the videos are
  absent from the local installation.
- The app checks the npm registry for updates at most every six hours. Set `FRAMALADE_NO_UPDATE_CHECK=1` to turn it off.
- Set `FRAMALADE_CATALOG_URL` to enable a signed catalog for style and playbook updates. Each download is verified
  against the signature and hashes before use. `FRAMALADE_NO_UPDATE_CHECK=1` also turns off catalog updates.
- If you press **Transcribe** before installing a speech model, the app downloads one from Hugging Face.
  Transcription runs on your computer.
- **Report a problem** opens GitHub Issues in a new tab.

This plugin adds the Framalade tools and three commands:

- `start`: make or review a video with Framalade
- `playbook`: pick the method for your kind of video on a page
- `style`: pick a look on a page

It needs Node 22 or newer and ffmpeg. Docs: https://github.com/techczech/framalade#readme
