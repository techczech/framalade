---
name: style
description: Let the user pick a Framalade style (a look, with an example video) on a page, then make the video in it.
metadata:
  internal: true
---

Follow the Framalade `start` skill. Open the Framalade pick page for styles only: call
`open_picker({ kinds: ["style"] })`, open the returned url in the browser if you have a browser tool and post it in
chat as a clickable link, then call `wait_for_pick`. Load the picked style with `get_preset` and build the video in
its look, using what the user said about the video, if anything.
