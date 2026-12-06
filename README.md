# app-atlas

Atlas is the workspace: one place that registers every **device** (laptop, Raspberry Pi, server, phone), every **connection** (an LLM provider, Google, Spotify, Tailscale, GitHub) and every **app** (Dot, Echo, Video Kit, Piano, the games), and lists every ground-truth place in a **registry**.

This is a **mock**: clickable screens over static sample data. Nothing is deployed, connected or read for real.

## Run

```
npx serve .
```

Then open the address it prints. Opening `index.html` directly in a browser works too (plain scripts, no build).

## Files

| File | What it is |
| --- | --- |
| `index.html` | the shell: rail, view, install dialog |
| `app.js` | the four views, the hash router, the mock install flow |
| `data.js` | the sample data: capabilities, connections, devices, apps, registry |
| `app.css` | Atlas's layout and its meaning layer on top of the palette |
| `tokens.css` | a copy of `fburgerdev/lib-ui/tokens.css`; replace it when lib-ui changes |
| `icon.svg` | the Atlas icon: a globe of three Moon rings with one Amber star at its centre |

## The model

- Apps declare **capabilities, not providers**: Dot requires `llm` and `git`, optionally `google`; Echo requires `music`. A capability is met when any connection that provides it is connected, so Claude or ChatGPT both meet `llm`.
- An app is **installed onto devices**. An app whose required capability has no working connection is shown as blocked.
- Colours (meaning layer in `app.css`): amber for the one thing that matters most on a screen, sea for met, lilac for optional, soft red only for danger, moon for headings.
