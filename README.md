# Latent

A mobile-optimised frontend for an existing ComfyUI instance.

ComfyUI's own interface is a desktop node graph — you cannot comfortably pan it,
tap its widgets, or watch a render while your phone is in your pocket. But
*using* a workflow you already built is simple: type a prompt, nudge a few
numbers, tap generate, look at the picture.

Latent is that. You import a workflow once, and it becomes a clean, thumb-sized
form. Nothing about your ComfyUI setup changes.

On a tablet it becomes a different layout rather than a bigger one — navigation
down the side, and the render on screen beside the form that made it. See
[On a tablet](#on-a-tablet).

<p align="center">
  <img src="docs/screenshots/generate.png" width="240" alt="The generate screen">
  <img src="docs/screenshots/progress.png" width="240" alt="Live progress">
  <img src="docs/screenshots/gallery.png" width="240" alt="The gallery">
</p>

## What it does

- **Any workflow you already have.** Point Latent at your ComfyUI folder and it
  reads the workflows saved in it — the ones you marked, by default those whose
  file name starts with `API_`, since an installation that has been used holds
  every experiment anybody ever saved — the editor's own files, not just an
  *Export (API)*. For each one it works out which inputs are editable and builds
  a form: prompt, seed, steps, CFG, sampler, dimensions, model pickers. Model and
  sampler lists come from your server, so they are always the files you actually
  have installed.
- **Remote instances, including vast.ai.** Save any number of connections and
  switch between them. Bearer or basic tokens, and self-signed certificates, are
  all handled — see [Connecting to vast.ai](#connecting-to-vastai).
- **Live progress, with numbers.** A persistent bar shows the live preview, the
  sampler's step rate and **how much longer it has to go**, follows you between
  tabs, and **becomes the finished picture when the run ends** rather than
  vanishing — one tap from the result, and never in front of what you were
  typing. A tap opens the full timing breakdown without covering the app.
- **A queue you can actually manage.** Every waiting job lists the settings it
  was submitted with — including its seed — so you can tell eight variations of
  one prompt apart and cancel the one you regret. One switch expands them all
  for a side-by-side comparison.
- **Gallery.** Every result, with the exact settings that produced it. Swipe
  through the whole gallery, pinch to zoom, tap to close, save to your camera
  roll, re-run, or send a result straight to img2img or an upscale pass. Listed
  by day, with today and yesterday open and everything older folded down to a
  sample of itself — so a year of work is something you skim rather than scroll.
  Favourites are cut the same way. See [In the gallery](#in-the-gallery).
- **It covers itself when you leave.** Lock the phone, switch apps or tab away
  and everything above the tab bar goes behind a cover; a tap on it, or on a
  tab, brings you back. Not a lock — the app is still signed in — but the screen
  that is about to be a thumbnail in an app switcher is no longer your prompt and
  the pictures it made. See [When you are not looking at
  it](#when-you-are-not-looking-at-it).
- **A batch is a list of pictures, not a mode.** Tick the twelve photographs you
  want run through the same graph and the image slot works through them one per
  render, wrapping at the end. Picking one picture is a list of one, and behaves
  exactly as it always did. See [A list of pictures, one per
  run](#a-list-of-pictures-one-per-run).
- **It can run ComfyUI and llama-server for you.** Latent stays up; they fall
  over. **More → Supervisor** starts them, watches them, shows their output and
  brings them back when they crash — with their command lines built from a form
  rather than typed. See [The Supervisor](#the-supervisor).
- **Sound, too.** A workflow ending in music or speech — MiniMax-Music3, a Qwen
  TTS graph, whatever you run — is queued, played, rated, kept and favourited
  like everything else. The picker says which workflows make sound, the length
  in seconds gets a control of its own, and a track plays in the viewer with its
  own card rather than a thumbnail that never arrives. See [Audio
  workflows](#audio-workflows).
- **Video, not just pictures.** A workflow ending in a clip — LTX-2.5,
  MiniMax-H3, Wan, whatever you run, in whatever quantisation loads on your card
  — is queued, watched, rated, kept and favourited exactly like a render that
  draws a still. The picker says which workflows make video, the frame count and
  frame rate get controls of their own, and clips play in the viewer and stream
  in pieces so a phone is not asked to download one before it starts. See
  [Video workflows](#video-workflows).
- **Divided into days, sorted how you like.** The grid is cut at midnight and
  each day folds away when you tap its divider, so a few days back is a tap
  rather than a minute of scrolling. Order by newest, oldest, or the best
  picture in each run.
- **Values on the pictures.** Pick which settings to draw over the thumbnails —
  `St20 Cf8`, small enough to fit — so a sweep can be compared at a glance
  without opening anything. The full-size viewer has its own separate choice.
- **Ratings that outlive the GPU.** Rating an image copies it onto the machine
  running Latent — **encrypted**, so it survives the rented instance being
  destroyed without leaving your pictures readable on disk.
- **Keep, delete, and a cleanup that runs itself.** Keeping stores a picture
  without passing judgement on it; anything nobody rated, kept or favourited is
  deleted after a period you choose, so the gallery stays worth scrolling.
- **A mode that finishes the picture on its own.** Switch it on and the model's
  own prompts and rewrites are accepted for you, render after render, until one
  clears the perfectionism threshold — with a round limit, a stop, and a strip
  saying which round it is on. See [Letting it carry on by
  itself](#letting-it-carry-on-by-itself).
- **The model looks at what it made.** With a multimodal model server, the
  finished picture goes back to the chat with the prompt beside it: it says how
  much of the prompt actually came through and — below a perfectionism threshold
  you set, next to the other tool settings — either proposes a rewritten prompt
  to fix what did not, or asks you which way to go when the fix is a matter of
  taste. The proposal waits folded away rather than covering the picture, and
  carrying on talking refuses it. See [The model sees what it
  made](#the-model-sees-what-it-made). The last couple of renders stay in the
  conversation, so “make the sky darker” lands on the picture rather than on its
  own description of it.
- **A mode that just shows you things.** Switch on wandering and the model makes
  picture after picture out of a few of your notes, until you stop it — and it
  keeps going while you are looking at something else. Which notes, and how they
  are spread, is yours to set in detail: headings that must be in every picture,
  headings left out of it, at most one thing from any of them, and how long
  before a note may come round again. Tapping a picture opens the viewer; ✦ in
  its corner opens the prompt and the notes behind it. See
  [Wandering](#wandering).
- **Somewhere to start when you do not know what to make.** Write down what you
  like — concepts, aesthetics, places, films — under headings you make up or
  under none, and the chat draws on it to fill in whatever you left open. How far
  it reaches runs from off to house style, and at every step what you actually
  asked for wins. Notes you have settled on can be **pinned** past the scale, so
  they apply even to a picture you have described — wherever they are relevant to
  it, and nowhere else. **Encrypted with your password**, because it is never on
  screen and is a fairly complete description of you. See [What you
  like](#what-you-like).
- **Favourites.** Keep an image together with the settings that made it, rate
  those separately, and generate more like it in one tap. Opening one gives the
  gallery's own viewer — the same rating, keep, save, reuse and details actions,
  and a swipe through the rest of the run it came from.
- **A grid that fits the pictures.** Adjustable column count; a tile is the
  shape of its picture — 2:3, 4:3, 16:9 and anything between 2:1 and 1:2 — so
  nothing is cropped to a square, with a per-image override. Only thumbnails are
  ever downloaded.
- **Import an existing output folder.** Point Latent at a ComfyUI output
  directory and walk it a folder at a time — a day, a project, a model — with
  image counts on each. Import a picture, a selection, or a whole folder tree in
  one tap, and **imported pictures keep the settings ComfyUI wrote into them**,
  so "reuse these settings" works on work made long before Latent existed.
- **LoRA editor.** `<lora:name:0.8>` tags become compact rows with a strength
  slider and a picker, instead of something you type by hand on a phone keyboard.
- **Parameter presets.** Save a whole set of settings per workflow and re-apply
  it in one tap.
- **Saveable form layouts.** Arrange a workflow's form once — what shows, what
  it's called, what goes under Advanced — save it under a name, and switch
  between arrangements later.
- **Prompt blocks.** Save the phrases you reuse and assemble a prompt by tapping
  chips instead of typing paragraphs on a phone keyboard. Tapping a chip again
  takes that phrase back out. They have a **Blocks** tab of their own for making,
  grouping and ordering them — laid out two to a row, because a library worth
  having is longer than one screen.
- **A form you build.** Drag fields into the order you want, give each one half a
  row or a whole one, rename or hide anything — per workflow, saved under a name.
- **Parameter studies.** Sweep a workflow's settings across hundreds of
  pictures, rate them blind by tapping the top, middle or bottom of each one,
  and get a statistical read-out of which settings actually mattered. The
  pictures stay in the module rather than filling the gallery.
- **A monitor.** VRAM, GPU, CPU and sampler speed over time, with the queue's own
  events marked on the same axis, so "why did that take so long" has an answer.
- **Text outputs.** Whatever the graph printed rather than drew — an expanded
  wildcard, a generated caption — kept with the run and shown with the picture.
- **Privacy blur.** Every image in the app, heavily out of focus, in one tap.
- **Random prompt mode.** Let the app draw the prompt from your blocks instead —
  from the whole library or a pool you narrow by hand. Every queued run gets its
  own draw, so a batch of eight is eight different pictures. It has its own
  **Random** tab, because it is a screenful you arrange once and come back to.
- **A model to talk to.** Point Latent at a local `llama-server` and the **Chat**
  tab becomes the place you work out what to make: describe a picture in prose,
  argue about it, show it a photo you like, answer the odd question it stops to
  ask, and *then* ask for a prompt. Every tool it wants to use is a dialog you
  approve or refuse, and how readily it reaches for each one is yours to set.
  **Generate** on that dialog queues the prompt without leaving the
  conversation, and the picture arrives in it.
- **Parameter sweeps.** Give any numeric setting a range and an interval; each
  run draws one of the resulting values. Saved together with the prompt setup as
  one named thing, because that is how it is used.
- **Point lines.** Any numeric field can be a row of pre-set values instead of a
  sheet with a slider and a keyboard — set the range and interval once, then
  changing Steps from 20 to 40 is a single tap.
- **Edit a photo before it uploads.** Crop to an aspect ratio, rotate by quarter
  turns or a free angle, mirror and downscale on the device, so an img2img input
  is the right shape before the bytes are sent anywhere.
- **An input folder.** ComfyUI's own `input` directory — reference shots,
  sketches and masks — picked straight from the image input and copied
  server-side, so the file never travels to your phone and back.
- **Queue.** See what is waiting, remove single jobs, clear the lot.
- **Installable.** Add it to your home screen and it runs full-screen like an app.
- **Password protected.** The first person to open a new install chooses the
  password.
- **Settings in five pages.** *Servers*, *Workflows*, *Chat*, *Pictures* and
  *System* — grouped by the errand you came to do rather than in the order they
  were written, so none of them is more than a screen or two. The page you are
  on is in the address, so a link can point straight at one.
- **Settings that outlive the project folder.** Everything you arrange is
  mirrored to two files one directory above the checkout, and the database and
  image archive live there too — so a clean reinstall keeps your gallery, your
  layouts, your presets and your prompt library.
- **System prompts, collected.** The instructions a workflow buries inside a node
  live in one named list instead, and fill any text input of the same name.
- **Optional terminal** for maintaining the host, off unless you enable it.

## Requirements

- Node.js 20.11 or newer
- A running ComfyUI instance the Latent server can reach
- Optional: a `llama-server` (llama.cpp) the Latent server can reach, for the
  [Chat](#chatting-with-a-model) tab

## Quick start

```bash
git clone https://github.com/alexrutz/Latent.git
cd Latent
npm install
npm run build

COMFY_URL=http://127.0.0.1:8188 npm start
```

`npm start` runs Latent under a small launcher that starts it again after an
update or a crash (see [Updating from inside Latent](#updating-from-inside-latent)); on
Windows, `start-latent.cmd` does the same with a double-click.

Then open `http://<your-computer's-LAN-ip>:6173` on your phone, **choose a
password when it asks**, and add it to your home screen.

### Configuration

All optional, set as environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `COMFY_URL` | `http://127.0.0.1:8188` | Seeds the first connection on a fresh install |
| `PORT` | `6173` | Port Latent serves on |
| `HOST` | `0.0.0.0` | Bind address (`0.0.0.0` so your phone can reach it) |
| `LATENT_PASSWORD` | *unset* | Fixes the password, skipping the first-run prompt |
| `LATENT_DATA_DIR` | `../latent-data` | SQLite database and the image archive |
| `LATENT_STATE_DIR` | `..` | Where the portable settings files are written |
| `LATENT_TERMINAL` | *unset* | Set to `1` to enable the built-in shell |
| `LATENT_UPDATE` | `1` | Set to `0` to remove the in-app update button |
| `LOG_LEVEL` | `info` | `trace`…`silent` |

After the first run, connections are managed in the app — `COMFY_URL` only
matters for the very first boot.

### The password

Latent always requires one. On a fresh install the first person to open it
chooses the password, and that window closes permanently once they do.

**That means whoever reaches the address first gets the server.** Do it
immediately, or set `LATENT_PASSWORD` and skip the window entirely — which is
the right choice for anything unattended or reachable from outside your network.

### Signing in from something else

The web app is served by the same process it talks to, so it holds an
`httpOnly` cookie and can assume the two agree about everything. Anything
else — a native app, a script, a shortcut — has no cookie jar worth keeping in
sync and no guarantee it is the same age as the server it reached. Two things
exist for that case.

**Ask what you have reached.** `GET /api/app` needs no credential and answers
with the name of the software, the version of the HTTP contract this build
speaks, and how to sign in:

```json
{
  "app": "latent",
  "api": { "version": 1 },
  "auth": {
    "schemes": ["cookie", "bearer"],
    "login": "/api/auth/login",
    "setupRequired": false,
    "tokenLifetime": "until the password changes"
  }
}
```

It deliberately says nothing about the machine — no ComfyUI address, no device
list, nothing about what is stored. That is all behind `/api/status`, which
wants the password. This is the one route a stranger can reach, so what it does
*not* say is the point.

The version is bumped when something a client depends on changes in a way that
would break one written against the previous number: a route removed, a field
that stops being sent, a meaning that changes under an unchanged name. Adding a
route or a field is not a bump — a client that has never heard of it carries on
working, which is the whole reason to distinguish the two.

**Ask for a token.** `POST /api/auth/login` with `issueToken: true` returns one
alongside the cookie:

```
POST /api/auth/login
{ "password": "…", "issueToken": true }

→ { "ok": true, "token": "…" }
```

Send it as `Authorization: Bearer <token>` on every request after that,
including the WebSocket handshake for live progress. It works on every route the
cookie works on, and on no others.

**Only when asked**, which is the reason for the flag. The cookie is `httpOnly`
precisely so that script on the page cannot read it, and returning the same
secret in the body to every caller would hand it straight back to the thing it
was arranged to be hidden from. The web app never asks; a client that has to
hold the credential itself says so.

There is no refresh and no expiry to track. The token is derived from the stored
password hash, so it stays good until the password changes and then stops
working everywhere at once — cookies included. A client that gets a `401` signs
in again, and that is the whole of the lifecycle.

**It is a way in, not a level of access.** A bearer token can do exactly what a
cookie can and nothing more. [What you like](#what-you-like) still wants the
password a second time on top of either, because that screen is locked
separately and being signed in was never enough for it.

## Connecting to vast.ai

vast.ai puts ComfyUI behind a proxy that requires a token, and — if the instance
was started with `ENABLE_HTTPS=true` — a self-signed certificate.

**When renting the instance, set `WEB_PASSWORD` to something you choose.** That
value replaces the auto-generated `OPEN_BUTTON_TOKEN`, which you otherwise
cannot read without SSHing into the box.

Then in Latent, **Settings → Servers → Connections → Add**:

| Field | Value |
| --- | --- |
| Address | The host and port the instance portal shows for ComfyUI |
| Authentication | **Token** (sent as `Authorization: Bearer …`) |
| Token | Your `WEB_PASSWORD` |
| Allow self-signed certificate | On, if the address is `https://` |

Hit **Test** first — it distinguishes "wrong address" from "wrong token" from
"self-signed certificate", rather than just failing. Then **Save**, and
**Use this** to switch to it.

Basic auth works too (`vastai` / your token) if you prefer it.

> Allowing a self-signed certificate means Latent stops verifying *who* it is
> talking to on that connection. It is per-connection and off by default. It is
> also the only way to reach a vast.ai instance using its own certificate.

### Docker

```bash
docker compose up -d
```

`docker-compose.yml` assumes ComfyUI runs on the host; adjust `COMFY_URL` if not.

## One folder, and the workflows in it

Latent asks for **one path**: where ComfyUI is installed. A stock install keeps
everything in known places under it, so the rest follows —

```
<ComfyUI>/output                    pictures to import
<ComfyUI>/input                     pictures to feed into workflows
<ComfyUI>/user/default/workflows    every workflow you have ever saved
```

Enter it under **Settings → Servers → ComfyUI folder** and tap **Read workflows**. That
converts the editor's own save format on the way in: the positional widget lists
those files use are walked against `/object_info`, so `20` is understood to be
`steps` without anybody re-exporting anything.

**Only the marked ones are read.** An installation that has been used for a
while holds every experiment anybody ever saved, and importing all of them makes
a list nobody can find anything in. So a file has to start with a prefix —
`API_` unless you change it, next to the folder setting — and the prefix is
dropped from the name afterwards, since it marks the file on disk and repeating
it on every row would waste the width. Clear the setting to read everything.

Marking a workflow costs one rename in the editor and is something you do once.
The alternative is scrolling past thirty experiments every time.

They still arrive **switched off**, because "worth having on the phone" and
"worth being in the picker right now" are different questions — each has a
switch in Settings, and only the ones you turn on appear when you generate.

The list groups itself. Workflows are named after the file they came from, so a
real subfolder shows up as `portraits/closeup` and a naming scheme as
`SDXL_fast`; both are treated as folders you can fold shut. A folder of one is
not a folder — those stay in the flat list.

An *Export (API)* file still imports one at a time through **Settings → Workflows → Import**,
and so does an editor file if you would rather pick it by hand.

If a workflow uses a node this ComfyUI does not have, or has nothing in it that
saves an image, the import says exactly that instead of failing later at submit
time.

### If the form isn't quite right

Latent identifies fields by node class and input name. That covers the usual
workflows, but no heuristic handles every custom node — anything it doesn't
recognise goes to **Advanced** rather than being dropped. Use
**Settings → Workflows → Edit form** to show, hide, rename or promote any field. Those
edits are stored separately from the derived form, so **Refresh models** (which
re-reads node definitions after you install something new) never overwrites them.

**Advanced is grouped by node**, with the node's title as the heading. A chip
carries its own label, but a label is only half the name: `denoise`, `strength`
and `end_at_step` mean nothing until you know which node they belong to, and a
graph with two samplers has the same word twice with nothing telling them apart.
Where two nodes share a title the heading carries the node id as well — only
where it clashes, since `#7` on every heading in a graph with no clashes would
be noise. The groups appear in the order their first field does, so dragging a
field in the editor still moves it, and moving one past the last field of its
node moves its whole group.

**Reset**, under the connection light at the top of Generate, is the way back
out of a form that has got into a state. It does two things that are really one
thought — put this workflow back the way it comes: the values go to the graph's
own defaults (not the last run's, which is history rather than the workflow),
seeds are unlocked, the batch count goes back to one, and the schema is re-read
from ComfyUI, so a model installed since or a custom node that was missing turns
up in the dropdowns without a trip to Settings. It asks twice, because it throws
away a prompt somebody wrote and it sits where a thumb reaching for the workflow
picker passes over it. The values reset even if ComfyUI cannot be reached — that
half is local, and an unreachable server must not be the reason a form stays
stuck.

Rearranging a form on a phone is fiddly enough that you should only do it once.
**Save current** at the top of that sheet stores the arrangement under a name,
and tapping a saved layout puts it back — so one workflow can have a stripped
"just the prompt" layout and a full one, and you switch rather than re-edit.
Deleting a layout only forgets the arrangement; it never changes the form you
are looking at.

### Building the form

**Settings → Workflows → Edit form** is a layout tool, not a list of switches:

- **Drag the handle** on any field to reorder it. The order here is the order on
  the Generate screen.
- **Half a row or a whole one.** The form is two columns of chips; a field set to
  full takes the width of both. A sampler name needs the room its longest option
  does, while four short numbers read better side by side — which is why it is a
  per-field choice rather than a rule.
- **Rename, hide, or move to Advanced.** A rename saves as you type: it used to
  save on blur, which on a phone meant closing the sheet threw it away.

### Sliders, or a line of points

Every numeric field has two ways of being edited, chosen per field under
**Settings → Workflows → Edit form**:

- **Slider** — the chip opens a sheet with a slider and a keyboard. Right for a
  value that could be anything.
- **Points** — a row of pre-set values on the form itself. Set the range and the
  interval (`20 to 50, step 10` gives `20 30 40 50`, listed under the fields so
  there is nothing to work out), and from then on changing the value is one tap.

The second exists because of how these values are actually used: nobody sweeps
Steps continuously, they cycle between the same handful of numbers, and three
taps plus a keyboard to get from 20 to 30 is three taps too many. A value that
arrives from a preset, a reused result or a random draw and lands between two
points highlights the nearest one and says **off the line**, rather than quietly
rounding itself.

Everything that stays a chip is laid out in **two even columns**, so a sampler
block reads as a list you can scan down instead of a wrapped heap of
differently-sized bubbles.

### One arrangement for every workflow

The form editor arranges *a* workflow, which is the right tool for the one that
needs something unusual and the wrong one for everything else. The same handful
of fields turn up in every workflow anybody writes — steps, cfg, the sampler,
the size, a duration — and an opinion about them is an opinion about all of
them. "Duration matters, keep it under Advanced and half a row wide" is one
sentence, and it used to have to be repeated per workflow and repeated again for
every workflow imported afterwards.

**Settings → Workflows → Arrange all** is that sentence, once. Two areas side by
side where there is room:

- **The pool** — every distinct field across the workflows you have switched on,
  most widespread first, because the ones worth an opinion are the ones that
  keep turning up. It says how many workflows have each, so `duration · in 4
  workflows` is a fact rather than a guess. In as many columns as the width
  allows: forty short names one to a row is a screen and a half of scrolling
  past empty space.
- **The arrangement** — what you have placed, in the order it will take, each
  with where it goes, how wide it is, whether it is shown at all, and — for
  numbers — whether it is edited with a slider or a line of points, with the
  range spelled out. Where, width and shown sit **abreast on one line**, so an
  arranged field is two rows rather than five and a dozen of them can be read
  without scrolling. The range has to be stated rather than derived: the same
  `steps` is 1–150 in one workflow and 1–10000 in another, and a line built
  from either would be wrong in the other. Stating it is also what makes one
  line of points mean the same thing everywhere, which is the point of
  arranging it generally at all. The choice is offered only where every
  workflow agrees the field is a number.

It is keyed by the field's **input name** — `steps`, `duration`, `cfg` — which
is what the same field is called wherever it appears, whatever node it hangs off
and whatever id that node was given. Two different nodes that both take a
`duration` are, for this purpose, the same field: that is the assumption the
feature is, and the reason it is useful.

**Nothing here is a requirement.** A workflow without the field ignores the
entry for it. A workflow with its own setting keeps it — the arrangement is
applied *underneath* the per-workflow overrides, so nothing arranged generally
can quietly undo work done by hand. Every attribute has a third state,
**Leave it**, which is not the same as either answer: without it, arranging one
attribute of a field would take over the other two from every workflow that had
settled them itself — drawn as a dash beside the two real answers, which is what
fits in a third of a phone's width and still reads as "leave it to the workflow"
to anything that speaks the labels rather than the pixels.

**Gaps close.** An arrangement written against every workflow will always be
missing pieces in any one of them, and what must not happen is a hole where the
absent field would have been. Half-width fields are laid out by merging
*adjacent* ones into a row, so a workflow missing the second half of a pair has
the next half-width field move up into the space.

The order is the one exception to "the workflow wins" being invisible. Dragging
anything in the per-workflow editor writes a position for every field in that
group, and those beat the arrangement — so a workflow you have dragged in
ignores the general order. The editor says so when it happens, with the one
button that hands it back.

## The models you have, and the words they want

A LoRA does a fraction of what it can without its trigger words. Those words are
on the page you downloaded it from — which is not open, on a phone, at the moment
you are writing a prompt — so in practice they get typed from memory or not at
all, and the LoRA quietly underperforms in a way that looks like the LoRA being
disappointing.

**More → Models** is a library of what is installed, each row carrying the words
it needs. It is deliberately not a gallery of cards: the thing that is actually
tedious is smaller than choosing between files, and the screen is shaped around
removing it.

It covers **LoRAs, checkpoints and diffusion models** — the unet-only weights
Flux and WAN ship as, which people have as many opinions about as their LoRAs.
There is deliberately no separate *UNET* category: ComfyUI aliases that key to
the same folder entry as `diffusion_models`, so offering both listed the same
files twice under two names.

**Three sources, ranked rather than merged.**

1. **Yours**, typed here, and always right — you wrote them after using the thing.
2. **The creator's**, from Civitai, looked up by the file's SHA256.
3. **The file's own header.** A `.safetensors` file begins with a JSON header,
   and the kohya trainers that produce most LoRAs write what they trained on
   into it — `ss_tag_frequency` is literally the tag list with counts. It costs
   one seek, works with no network at all, and is what everything falls back to.

Ranked, because a merge produces a fragment nobody wrote: two creator words plus
thirty training tags is not a prompt, it is a word cloud. One source wins, the
others stay visible, and each row says which one it is using — "from the creator"
and "trained on" are different degrees of confidence and you should be able to
see which you are trusting.

**One tap uses it.** *Add to the form* puts `<lora:name:0.8>` in the workflow's
LoRA field *and* the trigger words in its prompt, on top of whatever is already
set up rather than replacing it. Words already in the prompt are not repeated,
matched on whole words — so "cat" is not found inside "delicate". That pair of
edits, in two different fields, is the work this screen exists to remove.

**What a lookup actually brings back.** Two requests, and the split is not where
you would guess. The by-hash endpoint identifies the *version* — trigger words,
base model, changelog, and the creator's example pictures. The thing people
actually read, the explanation of what the model is for and what weight it
likes, hangs off the **model** one level up, so that is fetched too. A library
with only the first would have been missing the paragraph the creator wrote to
explain their own model. The second request is allowed to fail: the trigger
words are already in hand by then, and losing the prose is a smaller library
rather than a failed lookup.

All of it is shown **above** the fields you can type in, because the question
somebody opens a model to answer is "what is this and what can it do". The
example pictures come with the prompts behind them where the creator left the
metadata on — "what can this do" is the picture, "how do I get that" is the
prompt — and the first one sits behind that model's row in the list, because an
image is the fastest answer to "which one is this" that exists.

**The pictures come through Latent**, never from Civitai directly: the phone may
have no route to the internet while the server does, and a page fetching from a
third-party CDN tells that CDN which models somebody has installed. The proxy
takes only an allowlisted image host — without that it would be a machine that
fetches whatever anybody names, from inside the network Latent runs in.

**Civitai is a button, not a background job.** It needs the file's hash, and
hashing a 7 GB checkpoint is tens of seconds of pure I/O on the ComfyUI machine.
So it is asked for per model, the hash is kept afterwards, and a lookup that
fails still keeps the hash — that is the expensive half and it does not change.
A file trained at home is simply not there, which the screen says plainly rather
than reporting as a failure.

**Or look up the lot.** One button walks everything not yet fetched, one at a
time, with the count on screen and a stop. Sequential rather than parallel
because the far end rate-limits and the hashing is disk-bound on one machine —
eight at once would be eight times the seeking for the same throughput — and on
the client rather than in one long request because watching it stop at 12 of 40
is information, where a request that times out is not.

The reading happens in **comfyllama**, on the machine with the files, for the
same reason as the folder browser: Latent is routinely somewhere else. Without
it the library still lists what `/object_info` names, and says why there is
nothing behind the names — a screen showing nothing at all would be worse.

**A stored lookup is completed on the way out of the database.** A note written
before a field existed simply does not have it, and reading `tags.length` off a
row like that threw during render — which took the whole app down to a black
rectangle, because React unmounts the tree when nothing catches it. The blob is
normalised field by field on read now, so an old row comes back looking like a
new one. And every screen sits inside a boundary: the next bug of that shape
costs a screen and a "This screen stopped" message with the tabs still working,
rather than the app.

## Where your data lives

**Everything is outside the project directory**, which is the one you delete
when you want a clean reinstall:

```
../latent-data/            the database, and the encrypted image archive
../latent-settings.json    every arrangement: app settings, connections,
                           per-workflow form layouts and presets, the
                           variation setups
../latent-prompt-blocks.json   the prompt library, on its own
```

An install made when the database lived in `./data` moves itself the first time
it starts, so there is nothing to do about it.

The database stays the source of truth at runtime; the two JSON files are
mirrored from it whenever it changes, and read back on boot into whatever the
database does not already have. The point is the clean start: delete the project
folder, clone it again, import the same workflow — and the form you built, the
layouts you named and the phrases you saved are all still there. Workflows are
matched by **name**, because the id is generated at import time and a re-imported
workflow is a different row.

Two files rather than one because they are used differently: the prompt library
is worth copying to another machine or keeping in version control on its own,
while the rest is this installation's configuration.

Restoring is additive and never overwrites: anything already in the database
wins, so a stale file cannot undo work. Set `LATENT_STATE_DIR` to put them
somewhere else.

**Both files are encrypted**, with AES-256-GCM under a key derived from your app
password — they hold connection secrets and your whole prompt library, and they
sit in a directory chosen precisely because it does not get deleted. They are
readable only after somebody signs in, which has one consequence worth stating
plainly: wiping the database and then choosing a *different* password on the way
back up leaves them undecryptable. Latent refuses to overwrite a file it could
not read, and says so in the log, rather than quietly destroying what it holds.
Changing the password rewrites both files under the new key.

**Unlocking after a restart.** The archive key is derived from the password and
only ever held in memory, so restarting the Latent server takes it. The *session*
survives — the cookie is signed against the stored password hash, so it keeps
verifying — which leaves the app signed in, generating perfectly well, and unable
to import or keep an image. When that happens a bar appears across the top and
Settings → System → Session offers **Unlock the archive**; both ask for the same password
you sign in with, and anything that fails because the archive is shut opens the
same dialog on the spot. Signing out is not needed and never was the point.
Setting `LATENT_PASSWORD` skips all of this: the archive is unsealed at boot.

## What the graph printed

Not every output is a picture. A **"preview as text"** node — `PreviewAny`,
`ShowText` and the rest — is how a workflow tells you what it decided: the prompt
after a wildcard expanded, a caption a vision model wrote, a size a node
computed. Latent records those with the run and shows them under the picture in
the viewer, and on the Monitor's timeline as they arrive.

Any output field that is not one of the known binary payloads counts, whatever
the node called it, because there is no convention here and a list of node types
would be out of date within a month.

## The monitor

A tab with two halves that only make sense together: what the machine was doing,
and what it was doing it for. VRAM, system RAM, sampler speed and queue depth
over time, with the queue's own events — queued, started, each node, finished,
failed, connection lost — marked on the same axis and listed underneath.

**Choose what is on screen.** Six charts on a phone are six unreadable charts,
so the chips above them switch each reading on and off — VRAM for a model that
will not fit, sampler speed for one that has gone slow. The choice is kept on
the device, because it is about this screen rather than about the installation.

**With one or two charts, the events stand on the line.** Each one is named at
its own tick, turned a quarter clockwise so a label takes a few pixels of width
rather than a few dozen — which is what lets several inside one render sit next
to each other instead of overprinting. With more charts than that there is no
room for it and the ticks are enough to line the curves up against each other.
The window is adjustable down to a minute for the same reason: half a dozen
events inside one render are one smudge at half an hour to the screen.

**GPU and CPU load are not part of ComfyUI.** Core ComfyUI reports VRAM and RAM
through `/system_stats` and nothing else, so those two charts say "not reported"
rather than drawing a flat line at zero. Install the widely used **Crystools**
extension on the ComfyUI box and Latent picks up its broadcasts over the socket
it already holds — no extra configuration, and no polling of a second endpoint.

**GPU power is what makes utilisation mean anything.** "GPU at 100%" says only
that the scheduler had work resident every sampling interval, which a kernel
stalled on memory satisfies exactly as well as one doing arithmetic — so a
bandwidth-bound run and a compute-bound one read the same. The watts separate
them: a 450 W card sitting at 160 W is waiting for VRAM, and the same card at
430 W is working. The chart is drawn against the card's own power limit rather
than against the peak in the window, so the headroom above the curve is on
screen; auto-scaling it would draw an idling card as a full chart, which is the
exact mistake the reading exists to correct.

That figure comes from **comfyllama**, because it has to be read on the machine
with the GPU in it. Latent is routinely somewhere else — a NAS at home talking
to a rented box — and `nvidia-smi` run there would report the wrong card, or
none, with no way to tell which had happened. comfyllama asks NVML through
`pynvml` (which torch's CUDA builds already depend on), falls back to
`nvidia-smi` where the bindings are missing but the driver is not, and reports
nothing at all on anything else. An absent reading is a fact the chart can
state; a zero is a lie it would draw.

Readings are taken every two seconds while something is running and every twenty
when the box is idle, and kept **in memory**: this is the recent past, the window
in which you are still asking why something just happened, and writing a row
every two seconds to answer that is a poor trade against an SD card. Switching
connection clears it, because a different endpoint is a different machine.

## On a phone, a tablet, and at a desk

Three layouts, and each step adds something the one before it could not have.

**A phone** shows one thing at a time, which is not a compromise — it is the
shape of the device. Navigation is a bar along the bottom, because the bottom of
a phone is the part a thumb reaches; the four modules you set up once live
behind *More*, because six tabs is as many as a phone's width can label legibly.

**A tablet** (600 points in *both* directions — a width test alone calls a phone
in landscape a tablet) turns the bar into a rail down the left, where all ten
destinations fit and the scarce axis, height, is given back to the pictures. Past
900 points there is room for a second pane *of the screen you are on*: the render
beside the form that made it, the chat's pictures beside the conversation. That
is the whole argument for the tablet layout — on a phone, changing one word of a
prompt and seeing what it did is Generate → a bar → a viewer → back → back, and
the previous attempt is never on screen at the same time as the words that made
it.

**A desk** (1280 × 700) is where the app changes shape rather than proportions.
Three things happen:

- **The rail is named.** Icon and label side by side at a size you read without
  meaning to, in two groups with headings — *Every day*, *Set up once* — instead
  of a rule standing in for the sentence.
- **The bench appears**, down the right, and it belongs to no screen. What is
  running, with its preview frame and its ETA and a Stop; what is queued; and
  what came out, newest first across every workflow. This is the answer to what
  a large screen is actually for. Everything this app does orbits one loop —
  queue something, watch it, look at what came out — and on a phone that loop is
  three tabs, walked in order. Here you can read the model library, edit a block
  or hold a conversation with the run you started ten minutes ago still in front
  of you. Nothing in it is new: it is the live bar's progress, the queue's list
  and the gallery's newest, reading the same state those tabs read. `[` puts it
  away, and it stays away — that is a decision about the room you have, not
  about the thing you are doing, so it is remembered per machine rather than
  synced from your phone.
- **A record opens beside its list, not over it.** The model library is a list
  you compare across, and covering it to show one row is what a modal is for on
  a device that can only show one thing. At a desk the detail is a pane and the
  row it belongs to is ringed in the list. `DetailPane` is the one component
  that knows which of the two it should be, so the screens that adopt it cannot
  drift apart — **Models** and **Blocks** do, and **Settings** puts its five
  pages down the side instead of across the top, which is the arrangement every
  settings window has had for thirty years.
- **The viewer stands its controls beside the picture.** Ten forty-pixel cells
  in a strip along the bottom of a 1600-point window is a phone's answer scaled
  up: the labels are unreadable, the row is marooned in the middle of a black
  field, and everything worth knowing is behind a button marked *Details*. In
  the column there is room to name each action, and the prompt, the workflow,
  how long it took and every parameter are simply *there*. The picture keeps
  everything else — and is fetched at the size of the stage rather than the
  window, so the panel costs no bandwidth.
- **The pointer gets an answer.** Every control said what a press looked like,
  because the app was written for a device with no pointer; a surface where
  nothing responds to the mouse reads as a picture of an interface. Thumbnails
  are the exception that proves the rule: they get a ring at the edge rather
  than a tint, because tinting a photograph in an app built for judging
  photographs is exactly the wrong answer.
- **The gallery starts on six columns** rather than a tablet's four. It has a
  sidebar and a panel beside it and still more width than a tablet has in total.
- **The monitor is the one screen that wants the width itself**, and the only
  one where the reading cap comes off. A chart's width *is* how much time is on
  screen at once, which is the opposite of a settings row. Not all the way — past
  about a hundred rems the labels on the line are further apart than they are
  informative.

### Dragging a picture in

The gesture a desktop has and a phone does not, and its absence is the kind of
gap you find by *trying*: the reference is in a folder open beside the browser,
you drag it across, and nothing happens.

**Drop it on the field that wants it.** On the field rather than on the page,
because a workflow can have two image inputs and a page-level drop would have to
guess which one — and dropping on the thing is the gesture anyway. The field
says it is a target before you let go, since a drag with no feedback is a drag
people abort.

**Or paste it into the chat**, which is where a picture most often arrives at a
desk: you crop something, or a chat client hands you one, and the alternative is
saving it to disk purely so a file picker has something to point at. The chat is
also one whole drop target — it has exactly one place a picture can go, so
"onto the app" and "onto the thing that wants it" are the same gesture there.
Pasting *text* while writing stays text; only an image on the clipboard is
intercepted.

Everything dropped or pasted goes through the same road a file chosen from the
picker takes — into the editor first, then the upload. A dropped photograph is
as likely to be the wrong way up as a browsed one, and a second route to the
same place is a second thing to keep right.

**A file dropped anywhere else is refused.** A browser's default for that is to
*navigate to it*, so missing an image field by twenty pixels would replace the
app with a PNG in a tab and take the form you had set up with it.

**What does not change is the reading width.** A stack of settings rows is
capped at 46rem however much monitor there is, because a row a foot wide is a
label at one end and its switch at the other. Filling the space is not the same
as using it — which is why the space left over goes to the bench and to a detail
pane rather than to stretching a form.

### The keyboard

Not only at a desk — a tablet with a keyboard attached is a machine with a
keyboard — but it is what a desk is for.

| Key | What it does |
| --- | --- |
| `⌘↵` / `Ctrl+↵` | Generate, from anywhere on the form |
| `/` | Jump to the prompt |
| `[` | Show or hide the bench |
| `g` then a letter | Go to a screen — `g l` gallery, `g m` models, `g c` chat, `g g` generate… |
| `?` | The list of all of them |
| `Esc` | Close whatever is in front |

Three rules they obey, and the third is the one that matters. **Nothing fires
while you are typing** — a prompt with the word "gallery" in it must not
navigate five times on the way in — with one deliberate exception, `⌘↵`, which
exists precisely for the moment your hands are still on the keys. **Nothing
claims a key the browser already means**, so tab, space and the arrows stay
where they are. And **every binding has a visible way to do the same thing**:
these are a faster route to buttons, never the only route to a behaviour. An app
you can only fully use once you have read a list of shortcuts is an app that
does not work on the phone it was written for.

## Coming back to the app

The socket is the source of truth **while it is connected**. It is not a record
of what it missed, and that distinction was a real fault: a phone that locks its
screen drops the connection, the runs in flight finish without anybody hearing
about it, and on reconnect the server sends a snapshot of the *live* state — the
job, the queue — with no events for work that ended in the meantime. The gallery
kept its placeholders and went on saying "rendering" about pictures already on
disk, until some other screen happened to refetch it.

Reconnecting and becoming visible are exactly the two moments the client may
have missed something, so both now refetch the history.

## When you are not looking at it

Lock the phone, switch apps, tab away, turn the laptop round — and the app puts
itself away behind a cover. Everything above the tab bar goes; the tab bar
itself stays, which is what makes it feel like part of the app rather than a
crash, because the way back in is the navigation that was always there.

Coming back is one tap. **Tapping the cover** puts you back exactly where you
were. **Tapping a tab** lifts it and takes you there — including the tab you
were already on, where the usual scroll-to-top is deliberately suppressed:
"take me back to what I was doing" should not throw away where you were in it.

There is no password on it. This is not protecting the account — that is what
signing in is for — it is protecting the glance: the screen that is about to be
a thumbnail in an app switcher, or a window somebody else is now standing in
front of, with a prompt you wrote and the pictures it made on it.

Three signals raise it, because no one of them catches every way of leaving. The
page becoming hidden is the phone locking and the tab going to the background.
The window losing focus is the desktop case that misses entirely — the window is
still perfectly visible, you have just clicked on something else — and it fires
*earlier* when an app is switched away from, which on iOS is the difference
between the cover being in the app switcher's snapshot and not. And `pagehide`
covers the tab being closed, where the last frame drawn is the one a restored
session starts on.

Nothing lowers it automatically. If returning to the app were enough the cover
would be gone by the time you looked at the screen you had just unlocked, which
is exactly the frame it exists for.

It is on by default and switched off under Settings → Pictures → Display, beside
the blur. The two sit together because they answer the same worry at different
moments: the blur is for while you are looking — handing somebody the phone to
show them one thing — and this is for once you are not.

The cover is armed as soon as there is a session, before the setting that
governs it has arrived. It is on by default, so assuming it during the moment
the fetch takes is assuming the truth for nearly everybody; assuming the other
way would leave the app uncovered for exactly the first second after it is
opened. If the setting turns out to be off, the cover comes down and stays down.

## Keeping images when the instance goes away

A gallery entry normally just points at a file in ComfyUI's output directory. If
that ComfyUI is a rented GPU, the directory stops existing the moment you end the
rental — and every image you liked goes with it.

**Rating an image copies it onto the machine running Latent.** From then on the
gallery serves it from there, so it keeps working with the instance destroyed.
The gallery's **Rated** and **★ 4+** filters show what you have kept, and
Settings reports how much disk the archive is using and can drop copies of
anything unrated.

This is why it matters where Latent runs: put it on a machine that stays up (a
PC, a NAS, a small always-on box), and point it at whatever GPU you are renting
today.

Files are content-addressed, so the same picture is stored once however many
times it is rated or imported. One consequence is worth stating: after a clean
start the archive survives but its master key does not, so files already there
were encrypted under a key the new install has never seen. Latent checks that it
can actually *read* a file before treating it as already stored, and rewrites it
if not — otherwise re-importing a picture would record a row pointing at bytes
nobody can ever decrypt.

### The archive is encrypted

Those copies then sit on a disk indefinitely, so they are encrypted:

- A random 256-bit master key encrypts every file with AES-256-GCM.
- That master key is itself wrapped with a key derived from your password
  (scrypt). The password is never stored.
- The master key only ever exists **in memory**, and only after somebody signs
  in. Restart the server and the archive is sealed again until the next login.

So a stolen disk, a backup, or someone sitting at the machine gets nothing but
ciphertext. Changing your password re-wraps the master key, which takes
milliseconds — no image is ever re-encrypted.

**Videos and sounds are the exception**, and deliberately so: see [Video
workflows](#video-workflows) and [Audio workflows](#audio-workflows) for why a
clip and a track are stored as themselves.

**Your notes about what you like** are encrypted with the same master key —
see [What you like](#what-you-like). They are text rather than files, so they
live in the database, but the words in them are ciphertext exactly as the
pictures are.

**Metadata stays readable.** Prompts, seeds and settings remain in the database
in the clear, which is what lets the server sort and filter by rating without
decrypting everything first — and what means the settings behind an image are
still there years later.

> **If you forget the password, the images are gone.** There is no recovery key
> and no back door; that is what makes the encryption worth anything. The
> database, and the settings in it, survive — the pictures do not.

## Video workflows

A workflow whose last node writes a video rather than a picture works
everywhere a normal one does. Latent reads the save node when the workflow is
imported, so it knows before anything has run: the workflow picker marks those
entries **video**, and the form puts the two settings that only a video has —
**Frames** and **Frames per second** — on the main screen beside width and
height rather than in the advanced list, because the frame count is the length
of the clip and most of the render time.

Nothing about the models is special-cased. What the graph loads is up to the
graph: the published weights for these models are tens of gigabytes that nobody
runs on one consumer card, so what people actually load is a GGUF or fp8 repack
through `UnetLoaderGGUF` or `Load Diffusion Model` — and those are model
pickers like any other, filled from your own server's file list.

**Which save nodes are recognised.** Core's `SaveVideo` and `SaveWEBM`, the
animated-image savers, and VideoHelperSuite's `Video Combine`. That matters
because the node packs disagree about how they report a finished file — core
files an `.mp4` under `images`, VideoHelperSuite files everything under `gifs` —
and reading only one of those is how a run finishes successfully and leaves an
empty gallery row.

**Watching them.** A clip opens in the same viewer as a picture, with the
browser's own controls; swiping the area around it still moves to the next
output and the actions underneath are the ones that make sense — rate,
favourite, save, reuse the settings, delete. img2img and upscaling are shown
disabled, because those nodes read one frame from a picture and handing them a
clip fails inside ComfyUI with an error about nothing you did.

**How fast it plays.** A video model renders a fixed number of frames and the
container is written at whatever rate the workflow chose, so a clip meant to run
for five seconds often plays at half speed — the frames are all there, the
header is simply wrong. The cell that says `1×` changes that, and opens the
other speeds above itself. It takes **Keep**'s place on a clip, because Keep is
the one action on that row a video does not need — rating or favouriting it
protects it from the cleanup just as well, and both are a thumb's width away.
Still pictures keep Keep.

**Thumbnails.** Latent's own image renderer cannot open an mp4 — there is no
ffmpeg here and no reason to add one — so a video has no still until something
makes one. Rather than let the grid load whole clips to show tiles, a video
appears as a plate with a ▶ on it until the first time you open it; the browser
that plays it hands one frame back, and from then on it has a thumbnail like
everything else, with its length on the badge.

**Streaming.** Clips are served in byte ranges, both from ComfyUI and from the
local archive, so playback starts at once and dragging the scrubber fetches the
part you asked for rather than the whole file.

**Storage.** Rating or keeping a video copies it onto the machine running Latent
exactly like a picture — and stores it **unencrypted**, which is the one
deliberate exception to [the encrypted archive](#the-archive-is-encrypted). The
encryption is whole-file AES-GCM, which cannot be read from the middle, and a
video is watched by asking for the middle; encrypting it would mean holding an
entire clip in memory to answer every seek. Posters, prompts and settings are
handled as they always were, and every still image stays encrypted.

## Audio workflows

A workflow whose last node writes a sound rather than a picture works the same
way, and for the same reason: everything between the prompt and the save node is
a graph like any other. Latent reads the save node at import, so the picker
marks those entries **sound**, and the form puts **Seconds** — how long the
track runs, which is the audio equivalent of a video's frame count — on the main
screen rather than in the advanced list.

The models are not special-cased any more than the video ones are.
[MiniMax-Music3](https://huggingface.co/MiniMaxAI/MiniMax-Music3) for music,
[Qwen3-TTS](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) for
speech, or anything else your ComfyUI can load — in whatever quantisation fits
your card. For a speech graph the prompt field is the words to say, which is
what makes everything built around prompts work for it without knowing anything
about speech.

**Which save nodes are recognised.** Core's `SaveAudio`, `SaveAudioMP3`,
`SaveAudioOpus` and `PreviewAudio`, and the packs that suffix those names. They
file their result under an `audio` key, which nothing was reading before — the
symptom is a run that finishes successfully and leaves an empty gallery row.

**Listening to them.** A track opens in the same viewer as everything else, as
a card with the prompt and the browser's own player. The actions underneath are
the ones that make sense — rate, keep, favourite, save, reuse the settings,
delete — and img2img and upscaling are disabled, because those read a still
picture.

**Tiles.** A sound has no frame, so its tile is a card with a ♪ and the length
on it rather than a thumbnail that never arrives. Nothing invents a picture for
it, and nothing waits for one. The length itself comes from the browser the
first time you play it — the one thing here that can read the file — exactly as
a video's poster does.

**Streaming and storage.** Served in byte ranges like a clip, so a scrubber
works, and stored **unencrypted** for the same reason: whole-file AES-GCM cannot
be read from the middle, and seeking is asking for the middle. See [the
encrypted archive](#the-archive-is-encrypted), whose one exception this shares.

## An input folder

`<ComfyUI>/input`, found from the folder you already entered. Its contents
appear behind **From folder** next to any image input — reference shots,
sketches, masks, anything a workflow should read rather than produce.

Tapping a picture copies it into ComfyUI's input directory **server-side**. The
bytes go from the Latent machine straight to ComfyUI; nothing travels to the
phone, which is what makes picking a 12 MP photo cost one small request instead
of a download and a re-upload. The grid itself only ever loads generated
thumbnails.

**Folders are the categories.** The picker walks the tree one level at a time,
with a count on each folder and a breadcrumb back out — a reference library is
sketches and masks and photographs of one subject, and the folders they are
already in on disk are the categorisation. Typing in the filter searches the
whole tree instead, because "where is the one called sketch-3" is a different
question from "what is in here".

**Edit** on a picture is the opt-in path: only then is the original pulled down,
so you can crop or straighten it first. The result is uploaded like any other
edited photo.

The folder is strictly read-only — Latent never writes to it — and, like the
import folder, a path is refused the moment it tries to escape the configured
root.

**The image input folds away.** Its preview is the whole picture at thumbnail
size, sitting on the screen you look at with other people around, so the label
is a fold: tap it and only the filename is left. The choice is remembered per
input, and survives a reload.

### A list of pictures, one per run

The thing people actually want from an "img2img batch" is not a mode. It is
this: the twelve photographs you are about to run the same graph over, ticked
once, and then Generate pressed twelve times without going back to the picker in
between.

So there is no mode. **Every image slot holds a list**, and picking one picture
is a list of one. After each run the slot advances to the next entry and wraps
at the end — which for a list of one is the same picture again, exactly as it
always was. Nothing about the ordinary case changes, and the unusual one is a
second tick.

Every picture in the browser has a tick box in its corner. Tapping the picture
picks it and shuts the sheet, as it always did; tapping the box adds it to the
list and leaves the sheet open, so ticking six is six taps in one place. A bar
appears at the bottom once the first box is ticked — and only then — saying how
many are ticked and offering **Use N**. The order they were ticked in is the
order the renders happen in.

Underneath the image field, the list is drawn as a strip with the one on deck
ringed. Tapping another jumps to it, which is what you want when a run went
wrong and you would like that photograph again rather than eleven more presses
of Generate to come back round. Jumping does not reorder anything: the next run
is still the one after whatever you landed on. The × on a tile drops it from the
list.

The slot moves on **after** the run, not before it, so what is on screen is
always the picture the last Generate used, right up until it succeeds. Advancing
first would show a picture that has not been rendered yet, and a failed queue
would have skipped one.

Where you are in the list is not stored anywhere — it is simply which picture the
slot is holding. So the state cannot drift out of step with what you can see, a
reload resumes where it left off, and picking something by hand mid-way through
just starts the list again from its beginning.

**Queue this many** and a picture list are different questions — "make me four
of this" and "make me one of each of these" — and asking both at once means four
runs that each need their own picture. With a list running, Generate queues that
many runs and walks the slot forward between them, and says so in a line under
the control. A workflow with two image slots advances both together, so a
subject and its mask stay paired.

## Importing an existing output folder

**A folder at a time.** `<ComfyUI>/output` is routinely tens of thousands of
files in dozens of dated folders, and a flat list of all of them is something
nobody can find anything in. Settings → Pictures → *Import from a folder* walks the tree
one level at a time, with the image count on each folder, and imports
a single picture, a selection, or a whole folder and everything under it in one
request — the expansion happens on the server, so a phone never sends ten
thousand paths.

**Clips come too.** `.mp4`, `.webm`, `.mkv` and friends are listed and imported
alongside the pictures, streamed straight to disk rather than read into memory,
and stored as themselves — see [Video workflows](#video-workflows). They carry
no settings: the metadata ComfyUI hides in a PNG has no equivalent in an mp4.

**Imported pictures remember how they were made.** ComfyUI writes the graph it
ran into every PNG it saves. Latent reads it back, matches it against the
workflows you have imported here — by node id *and* class, so a graph that
merely numbers its nodes the same way is not mistaken for yours — and stores the
settings with the picture. "Reuse settings" then works on work made long before
Latent existed. Pictures with no metadata, or from a workflow you do not have,
come in as before.


**Settings → Pictures → Import from a folder.** Give it a path, and Latent walks it
recursively, lists every image, and marks the ones already in your library.
Select what you want and import — the files are copied into the same encrypted
archive as generated work and can be rated, favourited and browsed identically.

The path is read from the machine running Latent. If ComfyUI is on a remote
vast.ai instance, its outputs are not on this filesystem: point this at a local
ComfyUI, a network mount, or a synced folder. A Windows install talking to a
ComfyUI inside WSL2 is the same situation in miniature — use the `\\wsl$\…` path
(or a drive mapped to it) so the files really are reachable from where Latent
runs.

Imported files exist **only** in Latent's archive; ComfyUI has never heard of
them. Everything that reads an image — the grid, the viewer, "send to img2img" —
therefore serves them from the archive directly, and says so plainly if the
archive is locked or was encrypted under a different password, rather than
showing a broken tile.

## Always-on prompt blocks

Under the prompt field, **Always append** picks blocks that go on the end of
every prompt. A quality tail or a house style is not part of *this* picture's
description — it is part of every request you make, and re-tapping it each time
is exactly the tedium the block library exists to remove. It is applied on the
server at submit time, so it lands on a drawn prompt as surely as a typed one,
and text that is already there is never doubled.

## Watching the picture form

Tap the progress bar while a run is going and the **Generating** sheet shows the
sampler's work in progress, step by step, as ComfyUI's KSampler node does — so a
run heading the wrong way can be stopped with **Cancel this run** instead of
waited out.

ComfyUI sends no previews unless it was started with `--preview-method` or the
run asks for them; its own web page asks, from its settings. Latent asks on
every run, as **Settings → Servers → Live preview** says:

| Choice | ComfyUI's name | What you see |
| --- | --- | --- |
| **Auto** (default) | `auto` | Sharp where ComfyUI has the small preview decoder for the model in `models/vae_approx`, rough colours where it does not |
| **Sharp** | `taesd` | Close to the finished picture; needs that decoder |
| **Rough** | `latent2rgb` | Blurry colours, at no cost, with nothing installed |
| **Off** | `none` | No preview: the sheet shows the previous run until this one is done |
| **ComfyUI's** | `default` | Whatever ComfyUI was started with |

A ComfyUI too old to take the choice per run ignores it, and behaves as it was
started.

## What Generate does about the queue

**Settings → Pictures → Generating.** Three choices, because which one is right depends
entirely on how you are working:

| | |
| --- | --- |
| **Add to the queue** | Everything already waiting runs first. |
| **Clear what is waiting** | The picture being rendered finishes; the rest is dropped. |
| **Start over** | Stops the render in progress too. |

Building a batch up to compare later wants the first. Iterating on a prompt
wants one of the others: eight renders of wording you have just changed your
mind about are eight renders of nothing, and waiting out a picture you already
know is wrong is the reason for the third.

Endless generation ignores this — there Generate queues nothing at all, it hands
over the settings for the next run.

## Endless generation

The ∞ next to Generate keeps the queue fed until you switch it off. With the
prompt drawn from blocks and parameters varied per run, every picture is a
different one, and this is the difference between watching that happen and
tapping Generate eight times.

While it is on, **Generate becomes Update**: it queues nothing and hands over
what is on screen, and the *next* run — the one after whatever is already in
flight — uses it. Change the prompt, watch the change arrive a picture later,
change it again. Queueing as well would put a batch in front of the change.

It runs on the server, and it has to: a phone locks its screen inside a minute,
the browser suspends the tab, and a loop in the client would stop with it —
leaving the GPU you are renting idle for exactly as long as you were not looking
at it. Only one batch is ever queued at a time, which is what makes a settings
change take effect on the next picture rather than in ten minutes. A run that
fails twice in a row switches the mode off and says why, rather than filling the
gallery with failures at one every two seconds.

## Telling Latent what a node is

Latent works out which input is the prompt, which is the LoRA field and which is
a plain setting by looking at node classes, input names and wiring. For a stock
workflow that is right. For a custom node nobody anticipated it cannot be, and
no amount of heuristic will change that — so a workflow can simply **say**:

| Node title | What it means |
| --- | --- |
| `Prompt` | This is the description of the picture. |
| `Negative prompt` | This is what to avoid. |
| `Lora Input` | This field holds `<lora:…>` tags. |
| `<name> [thinking]` | A text output carrying a model's reasoning. |
| `<name> [answer]` | A text output carrying its answer. |

A title beats every inference below it. `rewrite prompt [thinking]` and
`rewrite prompt [answer]` are two outputs of one step, and the gallery labels
them as such instead of listing two anonymous paragraphs. Everything else keeps
being guessed at, exactly as before — the convention is for the cases guessing
gets wrong.

**Send the prompt to another workflow.** *Send to…* under the prompt field
lists your other switched-on workflows; picking one opens it with the prompt
already there. The same words are worth trying through the fast draft graph and
the slow one, and doing that by hand meant selecting a paragraph on a phone,
copying it, switching workflow and pasting. Only the prompt travels — that
workflow's own settings are left exactly as you had them.

**LoRA tags belong to the LoRA field.** They are no longer offered under the
prompt: putting them there wrote them somewhere the workflow may never read, and
made two controls responsible for one value.

## Random prompt mode

Once you have a library of prompt blocks, the interesting thing to do with it is
not picking four by hand — it is letting the app pick four, over and over, and
seeing what comes out.

Open the **Random** tab and turn it on. From then on every queued run draws
its own prompt. It is a tab rather than a sheet under the prompt field: pool,
per-group limits, parameter ranges and saved setups add up to a screenful, and
something you arrange once and then leave alone deserves a place you can find
rather than a button you have to remember is there. Settings:

- **Blocks per prompt** — *at least* and *at most*, drawn between each time so
  the length varies too. Both offer **all** as well as a number: *at most all*
  puts no ceiling on it beyond the pool and the group limits, and *at least all*
  makes the draw take everything it is allowed to.
- **Which prompt fields** — shown whenever a workflow has more than one text
  input Latent reads as a prompt, with a switch each. The role heuristics are
  right for a stock workflow and cannot be right for every custom node, and a
  drawn landscape landing in a LoRA loader's trigger words is not a small
  mistake — so what the draw will touch is listed rather than assumed. (A LoRA
  loader's own text is never treated as a prompt in the first place.)
- **Keep what I typed** (on by default) — the draw is *added* to your prompt, so
  "photo of a lighthouse" stays the subject and the blocks supply the treatment.
  Off, the prompt is built purely from blocks.
- **One block per group** (on by default) — the groups you already gave your
  blocks become the constraint that keeps a random prompt coherent. Two lighting
  blocks in one prompt fight each other; this stops that happening. It is only
  the starting point, though: **each group has its own limit** next to its name
  in the pool — `1`, `2`, `3` or `any`. Exactly one block should say *where* the
  picture is, or it is set in two countries at once; three describing the
  *atmosphere* stack up perfectly well. Blocks with no group at all are unlimited
  unless you say otherwise.
- **Pool** — every block by default. Tap any chip to narrow it, and "Use all
  blocks" to go back. An empty pool is stored as "no pool", so blocks you add
  later are included automatically.

**Draw three examples** asks the *server* for sample draws through the same code
path a real submit uses, so a preview can never disagree with what you get. With
"keep what I typed" on it draws on top of whatever is in the prompt field on the
Generate screen, and says so — a preview against an empty prompt would be a
fiction now that the two live on different tabs.

Two things worth knowing:

- **The draw happens on the server, once per queued item.** Rolling in the browser
  would send one prompt eight times, which is the opposite of the point — and it
  means you can queue eight and lock your phone.
- **The drawn prompt is what gets recorded.** The queue, the gallery and the
  generation history all show the prompt that actually ran, so a result you liked
  can be reproduced. What is stored as the workflow's *last used* values stays the
  text you typed, so the form never reopens full of random phrases.

If the pool is empty — no blocks saved, or narrowed to nothing — your typed
prompt is submitted unchanged rather than blank.

### Sweeping parameters too

Under **Parameters** in the same tab, give any numeric setting a **range and an
interval**. `20 to 40, step 10` means each run draws one of `20, 30, 40` — the
candidates are listed under the rule, so there is never a question of what a rule
will actually do.

Discrete on purpose. A continuous range would produce 7.318294 and make two runs
impossible to compare; a small set of values is something you can hold in your
head. Rules are clamped to the node's own limits, integer fields stay integral,
and a rule naming a field the current workflow does not have is skipped rather
than submitted blindly.

The section sits below the prompt controls and starts collapsed, because the
prompt is what decides whether a picture is interesting.

### Saving a whole setup

**Save current** keeps the blocks, the pool, the group limits *and* the parameter
ranges under one name. They are one way of working — "moody landscapes, high step
count" is a different setup from "portraits, fast drafts" — so switching between
them is one tap rather than eight.

Loading a setup deliberately does **not** switch variation on or off. That is a
statement about what to vary, not about whether you want it right now.

## Chatting with a model

Deciding *what* to generate is most of the work, and it is the part a phone
keyboard is worst at. The **Chat** tab connects Latent to a local
[llama.cpp](https://github.com/ggml-org/llama.cpp) server — `llama-server`, or
anything else speaking its OpenAI-compatible API — so you can describe what you
are after in prose, be talked out of it, and end up with a prompt.

Add it under **Settings → Servers → Connections** — the same list ComfyUI's own address
lives in, with the same dialog — as a **Model server**, and press Test; it
reports the models it found. Nothing else is required: no key, no account, and
the conversation never leaves your network. Several can be kept and switched
between, the way ComfyUI's are.

**Unless the model is on a rented box**, in which case it is behind the same
proxy the GPU is behind, and that proxy wants a password — which is exactly why
it is a connection like any other. The dialog offers the same three modes a
[ComfyUI connection](#connecting-to-vastai) does: a **bearer token**, **basic
auth** as `user:token` (vast.ai answers to both, and wants `vastai` as the
name), or **none**, plus the same switch for a certificate nothing signed.

**Sampling is the server's until you say otherwise.** `llama-server` is started
with the flags the model it is running wants, and an untouched Latent sends
nothing that would override them — the request is bare.

Settings → *Chat* → **Sampling** opens the full set anyway, because sometimes
you do know better: nineteen parameters, grouped, **each with its own switch**.
That is the important part. A box has to hold some number, and whatever number
that is would be silently overriding a better one — which is exactly the failure
this used to have. A switch can say *not mine to decide*, and every one of them
starts there. Only what is switched on goes on the wire.

| Group | What it is for |
| --- | --- |
| Which words it picks from | `temperature`, `top_k`, `top_p`, `min_p`, `typical_p` — the shortlist each next word comes out of |
| Saying the same thing twice | `repeat_penalty`, `repeat_last_n`, `presence_penalty`, `frequency_penalty` |
| DRY | `dry_multiplier`, `dry_base`, `dry_allowed_length`, `dry_penalty_last_n` — penalises a repeated *sequence* rather than a repeated word |
| XTC | `xtc_probability`, `xtc_threshold` — drops likely candidates on purpose, for prose that reads less like a model |
| Mirostat | `mirostat`, `mirostat_tau`, `mirostat_eta` — steers to a fixed surprise instead of using a shortlist at all |
| Repeatability | `seed` |

Grouped that way because the groups are alternatives rather than a list: turning
Mirostat on makes the shortlist above it irrelevant, and DRY and the repeat
penalty are two answers to the same complaint. The names are llama.cpp's own and
go on the wire unchanged — its OpenAI-compatible endpoint takes both the standard
names and its own extensions, which is why `presence_penalty` and `min_p` sit
side by side. Values are clamped where the request is built, not only at the
slider, because settings are JSON and get edited by hand. **Hand all of it back
to the server** switches the lot off again.

**The workflows use it too.** If a graph contains a
[comfyllama](https://github.com/alexrutz/comfyllama) *Connect to llama-server*
node, its address, auth mode and token are filled in from this connection when
the job is submitted. Those nodes hold the address as a widget, so it is baked
into the workflow — fine until the server is a rented box, whose address changes
every time one is started, and following that by hand means opening every
workflow that mentions it. The substitution happens in the copy being submitted:
the stored workflow keeps whatever it said, and the token never reaches a file
that holds widget values in plain text. Generate shows such a field as *from the
model server “…”* rather than as a box that is about to be overwritten. With no
model server chosen, the workflow's own address is used and the field stays
yours to edit.

**The preset-chat node keeps its names.** comfyllama's *Chat with Prompt
Presets* carries six system prompts in one node and switches between them with
an `active` dropdown — but what the slots are called, and how many of them
exist, are decided by the node's own values rather than by its definition. In
ComfyUI a small web extension rewrites the dropdown; Latent never loads
extensions, so it does the same reshaping from the values it already has. The
picker offers the slot names as they have been typed, the slots above
`slot_count` are left off the form rather than shown as twelve dead text boxes,
and each system prompt is headed by its own slot's name — which means a
[saved system prompt](#system-prompts-out-of-the-workflows) called *Rewrite*
fills the slot called *Rewrite*, through the same name matching every other
text field uses. A
picker left on a slot that has since been renamed or put out of reach is settled
back to `passthrough` on the way to the graph, because the alternative is a node
that raises an error after the job has been queued.

**Running a preset, or not.** The node has a `use_model` switch: on, it runs the
preset the picker names; off, the prompt goes straight through and nothing on
the LLM side of the graph runs at all. Latent follows it — with the model off
there is no preset to pick, so the picker goes, and the switch that brings it
back never does.

That switch replaced a `passthrough` entry sitting at the top of the picker,
among six system prompts it was not one of. A workflow exported before the
switch existed has no other way to say it, so for *that* one the entry is still
offered; a workflow that carries the switch gets a picker holding presets only.

Each slot's `model_N` box is hidden and shown with the rest of its slot, but it
is deliberately *not* headed by the slot's name: it is a text field like the
system prompt, and naming it the same thing would let a saved system prompt
called *Rewrite* land in the *Rewrite* slot's model box. The name matching
cannot tell the two apart, and which of them should win is obvious.

**Image controls only when there is an image.** Every comfyllama chat node now
takes an optional picture, with a size and a quality beside it. Those two are
widgets, so an "export (API)" writes them out whether or not anything is wired
to `image` — and on a text-only chat node they are settings that cannot change
the result. Latent hides them until something is connected.

**A combo of numbers stays a picker.** comfyllama's *Empty Latent (Aspect
Ratio)* declares `divisible_by` as `[8, 16, 32, 64]` — numbers, not strings —
and expects a number back. `aspect_ratio` and `megapixels` are read as the size
of the picture, so they sit with width and height on the form and on a gallery
card.

**And they go when a picture decides instead.** That node can take its size from
a connected image rather than from its widgets — `from_image` set to *aspect
ratio* borrows the shape and keeps your megapixel budget, *resolution* takes the
picture's own size outright. Whichever it takes stops being something the form
can decide, so the ratio goes in both modes and the megapixel budget goes only
under *resolution*, where it is not consulted. The mode itself is never hidden:
it is what brings the others back, and hiding the only control that undoes a
state is how a form traps somebody in it.

That is the third instance of the same rule — the image encoding controls, the
sampler's two halves, and now this. A form that offers a setting which cannot
affect the result is worse than one that offers nothing.

**Thinking is on by default.** Reasoning models are what this is worth doing
with, and a model that thinks before answering gives noticeably better prompts.
It arrives folded up under a *Thinking* line you can open, because the answer is
what you asked for and the working out is not — and it is deliberately left out
of what gets sent back on the next turn, which is both what the model expects
and what keeps a long conversation from filling the context with its own
deliberation. Turn it off in Settings if your model does not do it.

There is no agreed way for a model to mark its reasoning. The clean path is a
`reasoning_content` field of its own, which most builds use. The rest inline it
in the answer, and Latent reads the ones that turn up: `<think>` from
DeepSeek-R1 and everything that copied it, `<|channel>thought` from Gemma 4 —
whose template is meant to keep that channel out of the visible output and in
llama.cpp routinely does not — plus `<thought>` and `<reasoning>`. Tags arrive
split across frames, so a partial one is held back rather than leaked into the
reply.

**Markdown is rendered**, because models write it whether or not you ask them
to and a reply full of asterisks looks broken. A deliberate subset — headings,
lists, quotes, code, the inline marks, links — parsed to elements rather than to
HTML, so there is nothing for a model's output to inject into.

**The instructions are a system prompt like any other.** Settings → Chat picks
one out of the collection described below, or *Latent's own* — the default
wording, which explains the tools and how modern image models actually read a
prompt.

**Pick the model** when the server has more than one. A plain `llama-server` has
one loaded and its name is decoration; in router mode it fronts several and
choosing is the point, so Settings lists what `/v1/models` reports.
*Whatever is loaded* stays available and is the right answer for a single-model
server.

**It is meant to be slow to conclude.** Deciding what the picture *is* — what is
in it, what it feels like, how it is framed, what it is for — is most of the
work, and a model that answers "a lighthouse at dusk" with a finished prompt has
ended that conversation before it started. So building a prompt waits until you
ask for it in so many words: *give me a prompt*, *erstelle mir einen prompt*,
*generate it now*. Until then it talks, disagrees, and asks.

**Show it a picture.** If the model is multimodal — most worth running are —
the ⊕ button attaches a photo from the device and you can ask what is in it,
what makes it work, or for a prompt that would produce something like it.
Images are downscaled to 1024px in the browser before they are sent, because a
12-megapixel phone photo is minutes of prefill for no gain.

### Working out a video

A new chat asks what it is for: **Picture** or **Video**. A chat about a video
works towards a long text for [comfyllama's Prompt Writer](comfyllama/README.md#writing-the-prompts-too),
together with you and with your own media in front of the model.

1. **＋ adds media**: pictures, clips and sounds from the phone or from any of
   ComfyUI's folders, the output folder included. Each gets a name, "Picture 1"
   or "Video 1", and you and the model both use it. The model sees pictures as
   they are and six frames of each clip. Sounds go to a model that can hear, and
   by name to one that cannot. Names are never given twice; H3's own numbers are
   put into the text when a run starts.
2. **The card** at the top has six lines: what happens, people, place, camera,
   sound and length, and beside each medium what it is for. The talk goes
   wherever you like. The model puts what is decided on the card and asks about
   what is still open. Tap a line to write it yourself; it is marked as yours and
   the model leaves it alone unless you ask for a change. Up to 15 seconds is one
   segment, and a longer video gets as many as it needs; both numbers are yours
   to set.
3. **✦ has the text written** from the card, or say so in the chat. It is written
   with the Prompt Writer's own instructions, the ones in your workflow if you
   changed them. Read it and correct it in place under *Read*. Ask for something
   different in the chat, "let her hesitate before she opens the door", and only
   the sentences it concerns are written again. *Read* has a box for that too,
   which goes straight to the text; use it when a small model only talks about the
   change. It also shows what the last change did and takes it back.
   A longer video's text is one running description, with headings of its own;
   *The prompts H3 gets* shows what is made of it for each segment, in H3's layout.
4. **Generate** sends media, length, segments and text to a workflow with a
   Prompt Writer in it. The node uses the text as it is and asks no model again.
   Everything else, such as the size, is as that workflow was last run, and its
   form stays as you left it. The result appears in the chat.
   *Reseed* in the gallery runs the same text again, and *Reuse* brings it into the
   form as *Used instead of the prompt*; empty that field to have the LLM write from the prompt.

This needs a comfyllama that has the Prompt Writer's `finished_text`; Latent says
so when the one on the ComfyUI machine is too old. The model server and ComfyUI
share the graphics card as they do for the node, so the text is written before
the run rather than during it.

### Tools are dialogs, not actions

The model does not get to do things to your installation quietly. When it wants
to use a tool the reply stops, the conversation behind it goes out of focus, and
**one dialog per call** floats over it showing exactly what would happen. You
accept or you refuse, and refusing is an ordinary turn in the conversation —
the model is told, and you carry on refining.

**A dialog can be put aside** with **Put aside** in its own strip along the top,
and comes back from a line above the composer. It has a row to itself rather
than a corner: it used to float over the row holding Reject and Generate, close
enough to Generate that folding the dialog away and queueing a render were one
slip apart. Deciding is often not the next thing you want to do:
the answer is in the gallery, or five messages up, and both are behind the very
thing asking. Folding it away leaves the call exactly as it was — the model is
still waiting, nothing has been accepted or refused — and the transcript
becomes readable again in the meantime.

**Nothing is said about a picture until there is one.** Accepting a prompt used
to be followed immediately by the model's next turn, which meant it described,
and often proposed changing, a render that was still being sampled. Now that
turn waits for the run to finish, with a line in the transcript saying so. Both
hold while you are elsewhere in the app; the conversation lives outside the
screen that shows it.

### The model sees what it made

That turn used to be the model talking about a render it had never seen —
confidently, because that is what these models do. Most model servers worth
running are multimodal, so **the finished picture is handed back to it**, with
the prompt beside it, and the reply becomes a judgement it is in a position to
make: what came through, what did not.

**You see it first; the model gets it second.** The order is deliberate and
enforced: the render appears in the transcript, and only once it is actually on
screen is it handed to the model. A finished run is not the same as a visible
picture — there is a refetch and a download in between — and against a fast
model the judgement of a picture used to arrive before the picture did.

**The picture comes first, the proposal waits.** A rewrite is not thrown over
the render the moment it appears: it arrives folded away on a line above the
composer, so you see the result, read what the model made of it, and open the
proposal when you are ready. Saying something else instead is an answer —
the proposal is refused, the model is told, and the conversation carries on with
what you said rather than with a decision nobody made.

**When it is not sure, it asks.** A picture can miss for several reasons at
once, and which of them to chase is a matter of taste; guessing produces a
confident rewrite of the wrong thing. **Ask rather than guess** in Settings →
Chat sets how readily it stops instead — from never through *when it cannot
tell* and *when unsure* to *always first* — and what arrives is the ordinary
question dialog, with two to four concrete ways to close the gap. Answering it
keeps the review open: the turn after your answer is still about that picture,
with the same rewrite on offer.

**And it stays in front of it.** The picture is not shown once and taken away:
the last couple of renders go back with every turn, in the place they happened.
That is what makes the next sentence work — *make the sky darker*, *keep this
one but move the boat* — because otherwise the model is changing its own
description of a picture it saw two turns ago, and every change after that
compounds the description rather than the result. **Pictures it keeps in view**
in Settings → Chat sets how many: none, the last one, up to the last four. Two
by default, because each one is prefill on every turn from then on and a long
session should not spend its time re-reading its own back catalogue.

On by default, and switchable off in Settings → Chat for a text-only server or
when the extra wait per picture is not worth it. A server that cannot take an
image is not an error either: the turn is asked again without any pictures,
which is exactly what it was before this existed.

**How picky it is, is yours to set.** Under the same tool settings — because it
is the same kind of decision, how much the model does on its own — a line of
points runs from **Never** through *plainly wrong*, *something missing*,
*noticeably off* and *any part off* to **not exact**. Below the threshold you
choose, the model proposes a rewritten prompt; above it, it says how it went and
stops there. Each step is a sentence *and* a score out of ten the picture has to
beat, because a number alone is not something a model applies consistently and a
sentence alone leaves "too far apart" to be decided fresh every time.

A rewrite arrives as an ordinary tool dialog — the same editing, the same
workflow picker, the same **Generate** — headed by what the last attempt scored
and what it got wrong. Accepting it renders again, and that picture is checked
in its turn, so "not quite, try again" is a loop you drive one tap at a time.
Refusing is a normal turn in the conversation.

### Letting it carry on by itself

That loop is already complete apart from the tap. **Carry on by itself**, in
Settings → Chat or under the **∞** in the chat header, is that tap made
automatic: the model's own prompts and rewrites are accepted for you and the
next render starts, again and again, **until a picture clears the perfectionism
threshold you set above**. The stopping rule is not a new judgement — it is the
threshold that was already there, so raising it makes the run try harder and
lowering it makes it settle sooner.

Off by default, because every round is a render nobody watched being started.

**It engages wherever the loop happens to be.** Switching it on mid-conversation
is not a preference for next time: if a proposal is sitting on the table waiting
for you, that proposal is taken and the run carries on from there. Pressing it
again on a run that stopped at the round limit is fresh permission and picks it
back up. This used to be the mode's worst fault — whether it engaged depended on
whether the switch happened to be on at the moment you last spoke, so it
sometimes iterated and sometimes waited to be tapped, with a strip above the
composer announcing a run that carried on by itself either way.

While a run is going, a strip above the composer says which round it is on and
stops it on a tap. It ends by itself in four ways:

- **It cleared the mark.** The model was shown the render, marked it against the
  prompt, and did not reach for a rewrite. That is the run finishing.
- **The round limit.** Two to twelve renders, four by default — a model
  convinced its prompt is nearly right will rewrite it indefinitely, and nobody
  is watching. The last proposal is left waiting rather than thrown away.
- **You decided something.** Accepting, refusing or folding away a proposal
  yourself hands the run back to you; so does **Stop** on the reply.
- **You said something.** Which also releases a stopped run and starts the count
  again, because a run is what happens between two things you say.

It asks you nothing while it runs — the question tool is withheld and the model
is told plainly that nobody is answering, so it decides for itself or says the
picture is good. Switching the mode on switches the check on with it, since a
run with nothing looking at the pictures has no way to end.

What is shown is a copy scaled to 768 pixels, not the original: prefilling an
image costs real time on a local model, and a 4000² output is minutes of it for
nothing a vision encoder can use. From a batch it is the first picture — the
transcript still shows the whole run — and from a video workflow it is the
poster frame, once something has captured one.

The **✦** button next to Send offers two ways to press it, as two icons in a
small strip above it:

- **✦ Generate now** — a prompt from what you have been discussing, queued or
  shown first depending on the setting. What the button always did.
- **⟳ Fresh prompt, then generate** — throws the current prompt away and asks
  for *a different composition of the same idea*: another subject, another
  angle, another way in. It generates straight away, without a dialog.

The second is for a conversation that has converged. Ask for another prompt
normally and you get the last one with two words moved, because the last one is
sitting in the history being treated as the thing to improve; this one tells the
model to start over, and refuses the proposal on screen first so it knows the
last attempt was thrown away rather than accepted.

Whichever you press, the button spins until there is an answer. Against a local
model the gap before the first frame is a second or two, and a button that
visibly does nothing in it reads as a tap that missed — which is how you end up
queueing two prompts.

**Build a prompt** is the one this module exists for. Ask for a prompt from what
you have been discussing and you get it in an editable box — with **Reject** and
**Generate** at the very top, and the settings it would run with listed small
underneath: workflow, steps, CFG, sampler, size, batch. Reject just continues the
conversation.

Generate submits it through exactly the path the Generate screen uses. By
default with exactly the values that screen is holding, so there is no second
set of settings to keep in sync — but Settings can give the chat **a workflow
and values of its own** instead, for when the chat is where a session starts and
Generate is merely where you left something else set up.

**The dialog also lists your switched-on workflows**, so this one prompt can go
through a different graph without a trip to Settings. The same description is
worth trying through the fast draft workflow and the slow one; the choice
applies to that dialog only, and the default stays whatever Settings says.

**You stay in the conversation, and the picture arrives in it.** Being sent to
the Generate screen threw away the thread at the moment it had paid off. The run
appears where you asked for it, and while it renders you get **the same bar the
rest of the app shows**: the live preview frame it is up to, how much longer,
which node is running, the step count and the queue behind it. Its size is a
step on a five-point scale in Settings, centred in the conversation. Tapping a
finished picture opens **the gallery's own viewer** — the same rating, keep,
favourite, save, reuse and details actions — because the picture you have just
asked for is the one you are most likely to want to keep, and going to the
gallery to do it loses the conversation it came out of. The viewer holds **every
picture in the conversation**, in the order they were made, so a swipe is the
previous attempt rather than the end of a batch of one.

The size is a share of the *width*, not of the window's height. Height sounds
tidier and is not: the chat window gets shorter when the keyboard opens, so one
setting meant two different sizes depending on whether you were typing.

**Every prompt stays reachable.** A build-prompt call does not become a line of
history once it is decided — it stays in the transcript as something you can
press, showing the prompt it carried. Pressing it reopens the dialog with
**Generate again** at the top: the same words, a different workflow or a
different sampler, one tap. Wanting the same picture with one thing changed is
the commonest thing there is, and the alternative was a trip to the gallery to
find the result and press *reuse* — which loses the conversation the prompt came
out of.

**Carry on from here**, at the bottom of that dialog, winds the conversation
back to that prompt and drops everything said after it. Useful when a
conversation went somewhere that turned out to be wrong and the good idea is
four messages up. It is a real delete rather than a marker: a hidden tail the
model could still see would make the conversation behave in ways the transcript
does not explain.

**What you were typing survives leaving the tab.** Switching to the gallery to
check something *about* the message you are writing should not cost you the
message.

**Stop** sits next to Send while a reply is arriving. Small models get stuck —
the same paragraph three times, a list that never ends — and without it the only
way out is to wait for the token limit. What the model had already said is kept:
the first paragraph is usually the good one, and leaving the conversation with a
question and no answer is a state most chat templates then refuse to continue
from. Leaving the tab does the same thing, for the same reason.

**Ask a question** is the cheap one that makes the rest work. When a decision
would change the picture and the conversation does not imply it — portrait or
landscape, photograph or illustration — the model stops and asks, with two to
four ready answers and a box for the one it did not think of. Skipping tells it
to decide for itself.

Several questions come in one call, so they are laid out to be answered in one
go: the answers **wrap onto as many lines as they need** rather than being cut
off with an ellipsis — an answer worth tapping is often a phrase, not a word —
and the box for your own answer is **folded behind the last chip** until you
reach for it, which is the difference between four questions on a phone screen
and seven.

**Edit the prompt blocks** is the other. Writing a block library by hand is the
tedious part of [random prompt mode](#random-prompt-mode), so the model can
propose them: a list arrives with a checkbox each, an **Edit** on every row, and
a count on the accept button. What gets written is the list *as you edited it* —
not what was proposed — and anything you unchecked is never touched. It adds,
changes and removes, so "these four are near-duplicates" is a thing it can fix.

Changing and removing need the model to know what is already there, so **the
library goes into the system prompt** whenever this tool is switched on —
grouped the way the library screen groups it, with the wording of each block, so
the model can tell a genuinely new fragment from a fourth phrasing of one you
already have. A block is named rather than addressed: the model says "Vague
mood, under Mood", the server matches that against the real library before you
are shown anything, and the row you see carries the block's own text rather than
the model's description of it. A name matching two blocks is left unresolved
instead of guessed at — a wrong deletion has no undo — and a row that matches
nothing says so on its face and cannot be accepted.

**Saved conversations** are a side effect rather than a feature: every chat is
kept, listed by its first line, and renameable — but the model has no memory
across them, and the point of the module is the prompt at the end, not the
transcript.

**Propose a rewrite** is the fourth, and the one you never set a pace for: it is
offered on exactly one turn — the one where the model has just been shown the
picture its prompt produced — so "how readily does it reach for this" is not a
question that arises. What it *is* governed by is the threshold above.

### How much a prompt spells out

The same picture can be described in a sentence or in a paragraph, and which is
right is not a fact about prompting — it is a fact about what you are doing. A
sparse prompt leaves the model room and varies wildly between seeds; an
elaborate one pins the picture down, which is what you want once you know
exactly what you are after.

Settings → Chat → **How much a prompt spells out** runs from **Sparse** through
*plain*, *balanced* and *detailed* to **Elaborate**. It is instructions rather
than a length limit — "two sentences" is a rule a model follows by truncating
the wrong half — so what changes is how much of the scene the prompt settles and
how much is left to the sampler. It is a section of the system prompt, which
means it applies to instructions you wrote yourself as well as to Latent's own,
and none of the levels reintroduce the keyword pile the rest of the prompt
spends its length arguing against.

### Wandering

The other endless mode, and the opposite of the one above: it never converges
on anything. **❋** in the chat header starts it, and from then on it makes a
picture, then another, then another, until you stop it. Each one is built from
**a few of your notes drawn at random** — not by asking the model to pick, which
gets you the same three every time, but drawn on the server before the model is
asked anything.

Nothing is proposed and nothing is judged. There is no dialog to accept, no
comment on how it went, no threshold to clear; the transcript is a column of
pictures with a counter and a **Stop** above the composer. It is for the evening
when you would rather be shown things than decide any.

Three things are settable, under Settings → Chat → **Wandering**:

| | |
| --- | --- |
| **Notes in each picture** | **One from each heading** by default, then one to six. The first setting is not a number at all: it means *no ceiling* — take as many as the rules allow, which under the default cap of one per heading is one note from each. The fixed numbers are a ceiling rather than a promise — see *what it draws from* below. One is a variation on a theme; six is a collage where every picture contains everything and they all start to rhyme. |
| **What it draws from** | Which notes are eligible and how they are spread. Its own sheet, because it is the setting this mode lives or dies by; see [Choosing what it draws from](#choosing-what-it-draws-from). |
| **Rendered with** | Whatever the chat uses, or a workflow of its own — worth setting, because the graph you iterate with is often the slow one and a run that goes all evening wants the fast one. |
| **Sampling for these** | The chat's, or its own. |

That last one exists because this is not a conversation: nobody is reading the
words, the same few notes come round again, and a model at its careful settings
writes the same prompt from them every time. Choosing *its own* opens the same
sampling dialog the chat has, with its own copy of every parameter, and starts
you at a warm temperature rather than handing back an identical copy of what you
just rejected.

**Tapping a picture opens the viewer**, the same one the gallery uses, over
every picture in the conversation — so a swipe is the one before it, which in a
wandering run is exactly the last thing you were shown. **✦ in the corner opens
what made it**: the prompt, the settings, and the button to run it again,
because "what was that one?" is the only question an endless stream raises and
in this mode the prompt is never written above the picture.

**It keeps going while you are elsewhere.** The loop runs on the server, so
switching to the gallery — or to another app, or closing the tab — does not stop
it; the pictures are simply there when you come back, and the counter above the
composer has kept counting. A restart does not stop it either: where a run has
got to is written down, and a fresh process picks it up. See
[How it works](#how-it-works) for why none of that could be true while the loop
lived in the browser.

**Only those notes, and nothing else about you.** The section of the system
prompt that normally lists everything you like is left out of these turns
entirely. Having both at once was the mode asking for three things and being
handed the whole profile underneath, which is how every round ended up
containing everything.

**Every round starts from nothing.** A wandering turn goes to the model with the
system prompt and its own drawn notes, and no transcript at all — none of the
prompts the run has already written. It used to be sent all of them, and that is
a different mode than the one intended: a model handed twenty variations on a
theme continues the theme, so round twenty was really about round nineteen, and
the notes it was supposedly drawn from were a footnote under a page of its own
work. The quality falls off and the pictures get wilder in a direction nobody
chose. There was an instruction telling it not to do that, which is asking a
model to overlook the largest thing in front of it.

Nothing is forgotten by starting fresh. The round is written into the
conversation like any other, so it is on screen, in the gallery, and behind ✦.
And the **draw** still reads the run's history — it is the server that picks the
notes, and it deliberately avoids the ones the last couple of rounds used. It is
the model that starts each round with a clean slate, not Latent.

Which is also where the variety now comes from: different notes each round, and
the **sampling** below. Two rounds that draw the same notes at a cold
temperature will land close together — that is the honest trade for rounds that
do not drift, and it is what *Its own* sampling and **Before a note may come
round again** are for.

**And it says what each picture was drawn from.** The notes are never written
above a picture as it arrives — being shown things is the point, and a caption
listing your own taste back at you is not being shown anything — but ✦ in the
corner opens the prompt *and* the handful of notes behind it. The mode used to
say nothing at all about this, which held right up until a picture came out well
and there was no way to find out why.

What is stored on the message is the notes' **ids**, not their words. A chat
message goes into the database in the clear and these notes are encrypted on
purpose; writing the text there would have put the profile in plaintext one
round at a time. The words are put back from the vault when the conversation is
read, so a locked server simply has none to give.

Saying anything in the chat stops the run — you have taken over, which is what
the composer is for.

### Choosing what it draws from

A flat shuffle of every note you have switched on is the obvious way to run this
mode, and it is not good enough for a list anyone has actually kept. Notes are
not interchangeable: a heading called *Format* holds things that belong in every
picture, one called *Films* holds a dozen near-synonyms of which you want
exactly one, and one called *Ideas for later* is not something you want turning
up tonight at all. Nothing but you knows which is which, so Settings → Chat →
Wandering → **Set up…** is where you say.

**Each heading is one of three things.**

| | |
| --- | --- |
| **Sometimes** | The default. Its notes join the pool and may or may not come up. |
| **Always** | Guaranteed a place in every round, however few notes are being drawn. This is the one the mode needed most: the heading that decides what kind of picture this is at all should not be left to a coin toss. |
| **Never** | Out of wandering — *without* being switched off for the chat, which is the difference between "not tonight" and "not any more". |

**And each has a cap**, the **≤** beside it, on top of a general one. The
general cap is **one by default**, so a round takes at most one thing from each
heading — which is what stops it being four ways of saying the same thing
because one heading happened to win the shuffle four times. A heading can
override it in either direction, and *No limit* puts the flat shuffle back.

Together with **Notes in each picture** left at *one from each heading*, that
default is the whole shape of the mode out of the box: your headings are the
things you actually curated, so a picture built from one of each is a picture
made of your list rather than of whichever corner of it came up. Notes filed
under no heading count as one heading between them for this — the unsorted pile
contributes one note, not all of them.

**The caps are hard.** A round would rather come up short than break one: three
notes wanted, a cap of one, and two headings in play means two notes, not two
notes plus a repeat to make up the number. Quietly doubling up is exactly the
fault the rule was set to prevent — so the sheet tells you, in a line at the
bottom, how many a round can actually reach under the rules as they stand.

Three more, for the cases headings do not cover:

| | |
| --- | --- |
| **Notes under no heading** | In the draw or left out. They have no heading to switch off, so they get their own switch — for a profile where the loose notes are the unsorted inbox and the filed ones the considered list. |
| **Pinned notes** | *In the draw* (the default — a pin means "this holds even when I have asked for something specific", and here nobody has asked for anything, so it buys nothing), *always in* (the other reading: a pinned note is part of everything you make), or *left out*. |
| **Before a note may come round again** | Off, or one to five rounds. The fault of a long run is not repeated pictures, it is repeated notes: a short list will show you the same one twice within a minute and by the fourth picture it reads as the model being stuck. Dropped the moment it would leave nothing to draw — "don't repeat yourself" cannot mean "stop". |

That last one reads the previous rounds back out of the conversation rather than
remembering them in memory, so it survives a restart — which is the machine it
matters on.

**Half of the sheet asks for your password and half does not,** which is the
same line drawn everywhere else: *at most one from a heading* is a fact about
the draw and says nothing about you, while choosing between headings means
reading what they are called, and what they are called is part of the profile.
So the general rules are open and the list of headings is behind the door.
Deleting a heading takes its rule with it, so the summary on the settings screen
never counts a heading that has not existed for weeks.

### What you like

The hardest part of making pictures is deciding what to make, and "give me an
idea" is a question nothing can answer well without knowing who is asking. The
♥ button in the chat header — next to the chat list, because it answers the same
question — opens a page for writing that down: concepts, aesthetics, places,
films, whatever you keep coming back to.

Notes can be filed under headings you make up, and they can sit under no heading
at all; being made to file everything is how a list like this ends up empty.
Everything has its own switch, and switching a heading off silences everything
under it, so changing your mind for an evening is a tap rather than a deletion.

**Headings arrive folded**, showing their name, how many of their notes are
switched on, and that switch — so a dozen fit on a phone screen and you can see
the shape of the list rather than one card of it. Opening one shows the notes
under it and the three things you occasionally do to a heading: rename it in
place, move it up or down, delete it. Notes themselves are edited by tapping the
words; "nearly right" is a note's normal state, and retyping it as a new one was
the workaround that removes.

**It asks for your password, even though you are signed in.** Everything else in
the app is pictures and settings — what a phone left on a table shows to whoever
picks it up, which is a risk people accept. This is a written description of
you, so the door asks again, and nothing behind it appears until it has been
answered: not the notes, not how many there are. Closing the page hands the pass
back, and so does signing out; it expires on its own after fifteen minutes. The
check is the server's, not the screen's — the routes behind it refuse a session
that has not given the password, so it is a lock rather than a page that looks
locked.

**It is encrypted with your password**, like the archive and for the same
reason: it is never on screen, so nobody would notice it sitting readable in a
database file or a backup. The model reads it — that is what it is for — but
only while somebody is signed in, and it never leaves the machines you already
trust with the pictures. What stays in the clear is the shape of the list: the
order, the switches, and which heading a note is under, so the page still works
before you have signed in.

Settings → Chat → **How much it draws on them** runs from **Off** through
*sparingly*, *hints* and *guiding* to **house style**, and every step is a
statement about empty space rather than about authority:

| | |
| --- | --- |
| **Off** | The model is never told any of it. |
| **Sparingly** | Only when you have said nothing at all — "surprise me". |
| **Hints** | A vague idea gets coloured by it; a clear one is left alone. |
| **Guiding** | Shapes what it offers first, wherever that does not contradict you. |
| **House style** | Everything starts from it unless you say otherwise. |

The default is *hints*. The rule every level shares, and one the model is told
at each of them: **what you actually asked for wins.** The notes fill in what
you left open; they never overrule what you said. The model is also told never
to read the list back to you — you wrote it, and it shows in what it suggests
rather than in what it says.

**Some notes are not starting points.** A format you always want, a thing you
never want in a picture, a treatment you have settled on — those matter most in
exactly the case the scale silences them, which is when you *have* said what you
want. Tapping **Only when it fits** on a note pins it: it then applies whatever
the scale says, even to a picture you have already described.

A pin is bounded by relevance instead, and the model is told so in as many
words: apply it where it bears on the picture in hand, and where it has no part
in what is being made — a note about colour in a line drawing, one about framing
in a question about wording — leave it out entirely rather than bending the
picture to give it something to do. Pinned notes are listed once, as rules,
rather than again among the rest.

The pin and the switch are different things. The switch says whether a note is
in play at all, so switching one off — or switching off the heading over it —
still silences a pinned note. **Off** on the scale is the master switch: nothing
is sent, pinned notes included.

### How eagerly it reaches for each one

Under Settings → Chat, every tool has its own line of points, from **Off**
through *only when asked*, *when invited*, *once decided*, *when it fits*, to
**freely**. Separately per tool, because they are not the same interruption — a
question mid-conversation is welcome at the moment a finished prompt would
derail things. Building a prompt and editing blocks start at *only when asked*;
questions start at *once decided*.

Six steps rather than three, because the useful distinctions are at the quiet
end: "only if I say so" and "if I say go on" are different instructions, and so
are "once we have decided" and "when it looks like the next step".

Five of the six are sentences added to the model's instructions, which a small
model can talk itself out of. **Off is the one that is a guarantee**: the tool
is not in the request at all, so there is nothing to talk itself into.

### The instructions

Replaceable, and worth reading before you replace them. Latent's own say two
things.

The first is about pace: work the idea out together, and do not rush to a
finished prompt.

The second is how to write one. The keyword pile — `masterpiece, 8k, highly
detailed, trending on artstation` — is a habit from CLIP-era text encoders.
Current models put a language model in front of the image model, so grammar and
spatial relationships survive: "a red chair *behind* a blue table" puts the
chair behind the table, and a flowing paragraph beats a comma-separated heap.
[Krea 2's own guidance](https://github.com/krea-ai/krea-2/blob/main/docs/prompting.md)
says as much, and adds the details worth having: long prompts are fine when
every clause is doing work, too many style adjectives muddy rather than
strengthen, whatever should appear as text in the picture goes in quotation
marks, and the medium you asked for is never quietly swapped for another. The
default prompt says all of that, plus: keep faith with what was actually asked
for, and do not invent specifics nobody wanted.

**The prompt is always in English**, whatever language you are talking in. Image
models are trained overwhelmingly on English captions and understand it far
better than anything else, so a German prompt is a worse picture rather than a
more authentic one. Only the prompt — the conversation stays in your language,
and text that should appear *in* the picture stays in whatever language you
asked for.

To use your own, write one under **Settings → System prompts** and pick it in
Settings → Chat; **Start from Latent's own** fills the box with this wording so
you can read it or edit it rather than starting from nothing. The pace settings
above apply either way — they belong to the app, not to the wording, so
replacing the instructions does not silently lose them.

## System prompts, out of the workflows

Workflows grow instructions. A captioner node carries a paragraph telling it how
to describe a picture; an Ollama node carries the rules by which it rewrites a
prompt. Inside the graph that text is invisible from here, impossible to reuse,
and changeable only by opening ComfyUI, editing the node and exporting the
workflow again.

**Settings → System prompts** is where they live instead. Each one has a name
and a body, and the name is the whole mechanism: any text input in any workflow
called the same thing is filled from it when the job is submitted — matched
against the field's label, its node's title, or its raw input name, in that
order, ignoring case. Five workflows needing the same house rules stop carrying
five copies of them.

The Generate form shows such a field as *from the system prompt “House rules”*
rather than offering a box whose contents are about to be replaced. Substitution
happens server-side at submit time, so it holds for every route into a
generation — the form, the chat, endless mode — and editing the wording changes
what the next run does without anything being re-saved.

An empty prompt is skipped rather than blanking the field: "I have not written
this yet" leaves the workflow's own text alone. Names are unique, because two
prompts called *Caption* is not a convenience but a question nobody can answer.
And the chat's own instructions are simply one of these entries, which is why
they moved out of the chat settings.

## Parameter studies

Everything else in Latent is built around making *a* picture. The **Study**
module, behind the ⋯ tab, does the opposite: it makes hundreds on purpose, all
nearly the same, and the pictures are not the output — the answer to *which of
these settings actually matters* is.

It runs in two phases, deliberately apart. Generating is a long unattended
stretch the machine does on its own; rating is a short attentive one you do with
your thumb. Doing them together would mean forming an opinion about a parameter
while still choosing its values, which is how you confirm what you already
believed rather than find anything out.

### Setting one up

Pick a workflow, then add the parameters to vary. Anything the form can edit is
a candidate: numbers get a range, and combo fields — checkpoints, samplers,
schedulers — vary over the options your server advertises, so nothing has to be
typed by hand.

**Numbers get bounds plus either a count or a step.** Both give a finite set of
values on purpose. A continuous draw produces 7.318294 and 7.318301 as two
separate "levels" with one observation each, and no statistic can say anything
about that. The values a setting will actually take are listed under it, because
a range and a sample count are two numbers that do not obviously mean
"10, 20, 30, 40, 50" — and getting that wrong is a study of the wrong thing,
discovered after it has finished rendering.

**Four shapes to draw with.** *Uniform* spreads evenly. *Normal* clusters around
a value you choose, for "mostly 25, occasionally 10 or 60". *Triangular* is the
same idea with a hard edge. *Log-uniform* earns its place on anything spanning
orders of magnitude: a flat draw over 4–100 steps spends nine tenths of its
shots above 12, where the pictures have stopped differing.

**Latin hypercube is the default**, and it is not a technicality. Simple random
sampling needs more shots than anyone wants to render before it covers a range
— with 40 shots you routinely get a hole where nothing was tried and a clump
where four near-identical values were. Latin hypercube cuts each range into as
many strata as there are shots, takes exactly one from each, and shuffles which
shot gets which — with the shuffle drawn *per parameter*, so the columns come
out close to uncorrelated. Same number of pictures, much better coverage. Simple
random is there for when you want it.

**Grade what each parameter costs to change.** This is the one setting that
decides whether a study takes an afternoon or a weekend. Changing the checkpoint
between two shots means loading a multi-gigabyte file and pushing the last one
out of VRAM; changing the step count costs nothing. So the plan is ordered with
the dearest parameters outermost — every shot on the first model, then every
shot on the second — and 200 shots over four checkpoints load four checkpoints
rather than two hundred. The setup screen shows how often each one will change
before you commit.

Parameters left at *Free* are deliberately **not** sorted on. Their drawn order
is random, and keeping it that way means a study you stop at 60% is still a fair
sample of them — the price of blocking the expensive ones, paid where it costs
least.

### Running it

The plan is drawn once and stored shot by shot, so it survives the phone
locking, the browser closing and the box rebooting. Pause it on Tuesday, resume
on Thursday, and it continues the same run rather than starting over. The
rendering happens on the server for the same reason endless generation does: a
phone suspends its tabs within a minute, and a loop in the browser would stop
with them.

The queue is kept two deep. One would waste the seconds between a picture
finishing and the next prompt arriving — over a thousand shots, an hour — and a
deep queue would mean a pause that takes ten minutes to take effect.

**Seeds are held fixed** unless you add the seed as a parameter yourself. A
study asks what one setting does; re-rolling the seed every shot answers what
the *seed* does, and its effect is larger than most of what is being measured,
so it would swamp every correlation the second phase computes.

The moment the last shot lands, the study turns itself over to rating. A study
that finished overnight should not be sitting there saying "running" because
nobody pressed a button.

### Rating

One picture at a time, full screen. **Tap the top third for good, the middle for
middling, the bottom for poor.** Three zones because three is what you can hit
without looking and without deliberating — and deliberating is what makes a
hundred ratings take an hour instead of five minutes. The zones are on the
picture rather than under it so your thumb never leaves the thing being judged,
and the one you hit flashes, because otherwise a mis-tap is invisible until the
statistics come out wrong.

**The pictures arrive in random order**, and that is a methodological
requirement rather than a flourish. The plan runs in cost order, so the frames
come out grouped by checkpoint and by resolution; rating them in that order
means judging forty pictures from one model in a row, and by the tenth you have
recalibrated to it. What you would be measuring is drift in your own eye.

**The settings are hidden while you judge.** Knowing this one is at 40 steps is
exactly the knowledge that stops you looking at the picture.

### The read-out

Ratings are ordinal — three levels, enormous numbers of ties — which rules out
the obvious tools. A Pearson correlation over three-valued data is meaningless,
and a t-test between "sd15" and "flux" is not a thing. So:

- **Numeric parameters** get **Spearman's rank correlation**, tie-corrected,
  with a p-value from the t approximation. Positive means more of it rated
  better.
- **Categorical parameters** get **Kruskal–Wallis**, also tie-corrected, which
  answers "do these checkpoints all perform the same" without having to invent
  an ordering for them.

The corrections are not optional at this shape of data. Spearman's shortcut
formula gives 0.9 where the tie-corrected value is 0.9487, and Kruskal–Wallis
without its correction reports 3.86 for two groups that do not overlap at all.

Under each verdict is the **mean rating at every value tried**, with how many
shots went into it. The correlation says "more is better"; this says how much
better, and at which value it stops helping — which is the thing you actually
change a setting from. Parameters are ranked by effect, so the one worth turning
is at the top, and a parameter that did nothing is still listed, because knowing
CFG made no difference is a result.

Under a dozen ratings the read-out says so rather than pretending otherwise.

### Where the pictures go

A study is hundreds of frames that differ by one setting, which is exactly the
pile the gallery's cleanup and its day sections exist to prevent — so they are
kept out of it entirely and live only in the module. Use a workflow that writes
to its own output folder and they stay out of the way on disk too.

Every so often one of them is genuinely good. **Keep** on the rating screen is
the door out: the run stops being a study run and becomes an ordinary one, so it
appears in the gallery and the favourites with its bytes archived, and survives
the study being deleted. Deleting a study takes its remaining pictures with it.

## The Supervisor

Latent is a small server that reads a database and proxies HTTP, and it runs for
weeks. ComfyUI and llama-server are large programs holding a GPU, and they do
not: a model one gigabyte too big, a custom node that throws on import, a driver
that goes away mid-render. That asymmetry is the whole argument for this module.
**The stable process gets the button that starts the unstable ones**, and the
switch that starts them again by itself.

The hierarchy is a convenience rather than a claim — ComfyUI is a powerful
program in its own right and so is llama-server, and neither knows Latent
exists. It is under **More → Supervisor**.

Each service is four things:

- **A root directory.** Where the binaries are. For ComfyUI Portable that is the
  folder holding `python_embeded` and `ComfyUI` — `ComfyUI_windows_portable`, not
  the `ComfyUI` inside it. For llama.cpp it is wherever `llama-server` lives, or
  the build directory above `bin`.
- **How to start it.** Automatic by default, which tries each known launcher in
  turn and takes the first whose file is actually there — the portable build's
  embedded Python, a venv, a system Python; an unzipped llama.cpp release, a
  CMake build. Naming one by hand is for the cases where that is ambiguous, or
  where the folder is on a machine this one cannot see.
- **Arguments, as a form.** Both services are configured entirely on the command
  line and both have a hundred flags, and typing one out is how you find out at
  2am that `--lowvram` has one dash. So the arguments are declared — name, type,
  default, one sentence on what it does — and the command is built from what you
  set. The common handful is what the form opens on; **show all** is the rest.
  There is a free-text field at the end for anything the catalogue does not
  cover, which is where a flag added to ComfyUI last week goes.
- **What to do when it stops.**

**Nothing is passed unless you set it.** The defaults are shown *beside* each
control rather than filled into it, because a form pre-filled with every default
produces a command line stating thirty things the program would have done anyway
— and then the two that matter are invisible in the middle of it.

**Except where the answer is always the same one.** A handful of llama-server's
arguments are a switch rather than a box: speculative decoding (`--spec-type`,
preset to `draft-mtp`), the slot count (`-np`, 1), fitting to device memory
(`-fit`, *off* — llama.cpp's own default is on, and off is what you want once
you have tuned the numbers yourself), sleeping when idle
(`--sleep-idle-seconds`, 1) and log verbosity (`-lv`, 4). For those the
interesting question is *whether*, not *what*, and a text box makes you answer
the boring half by hand. The value stays editable underneath — the preset
decides where it starts, not where it stays.

**The model files are listed, not typed.** The ▾ beside the model file, the
multimodal projector and the MTP head reads every `.gguf` in the service's root
and one folder below it, with its size beside it so two quantisations of the
same model can be told apart. `Qwen3-VL-30B-A3B-Instruct-UD-Q5_K_XL.gguf` is a
real filename, and typing it from memory on a phone is the most tedious thing
about setting a model server up — on a desktop you type three letters and press
tab, which is exactly why every model ends up in one folder beside the
executable. Typing a path still works, for a model kept somewhere else.

The **MTP head** goes in the draft-model field, which is labelled as both.
llama.cpp has no `--mtp-head`: multi-token prediction is one of the speculation
*types*, and the weights it drafts with load through `--spec-draft-model`. The
field says so rather than leaving you to work it out.

**The command is shown in full**, above the arguments, exactly as it will be
run. A manager that hides the command it produces is a manager you cannot debug,
and it is the one place you can see that `--listen` got `0.0.0.0` and that the
model path with the space in it arrived in one piece. If the root holds none of
the expected binaries, that is what the box says instead.

**Restarting is the point.** On by default: a crash mid-queue is otherwise a
walk to another machine. The pause between attempts grows, and after five
launches that never stayed up it gives up and says so — a command line that does
not work fails in under a second, and a supervisor without that would run it a
hundred times a minute for as long as nobody was looking. A process that stayed
up for half an hour and then died is a crash and gets an immediate retry; one
that died at once is a configuration error and gets counted. "Flake" is not a
diagnosis a supervisor is allowed to reach on its own.

**Starting with Latent is off by default**, which sounds inconsistent with the
above and is not. Bringing back something that was running is restoring the
state you had; starting something you never started is a decision, and a
supervisor that launched processes on a machine because it happened to be
installed there would be a nasty surprise. Turn it on once you trust the command.

**The log** is a tap away on each card, and the first line of it is the command
that was actually run. Latent's own lines — what it started, what it exited
with, when it will try again — are marked apart from the process's own output.
It follows the bottom and stops following the moment you scroll up, because
reading the line that explains a crash while the view keeps jumping past it is
the one thing a log viewer must not do. Polled rather than streamed: a service
that has crashed is exactly the case where a stream would have gone away.

Stopping is `SIGTERM` first — both of these write things on the way down — and
`SIGKILL` after eight seconds, because a process that ignores a term signal
would otherwise hold the port and stop the restart working. Removing a service
stops it first: there is no "remove but leave it running", because there is no
way back from it. Latent stops everything it started when it shuts down, so
there is never a GPU held by something with no parent to stop it.

**comfyllama is brought up to date before ComfyUI starts.** ComfyUI loads
comfyllama from its own `custom_nodes`, so a change to the copy in this repo
reached it only when somebody copied it across. Every time the Supervisor starts
a ComfyUI service — by hand, at boot, or after a crash — it first makes
`<ComfyUI folder>/custom_nodes/comfyllama` the same as Latent's, the one moment
it can change with nothing running it. The ComfyUI folder is the one under
**Settings → Servers** (the one with `main.py`), or worked out from the
service's root, the Windows portable layout included.

- Only files that changed are written; tests and Python caches are not copied.
- A copy Latent made carries a `.latent-managed` file, and files Latent no
  longer has are removed from it. A copy put there by hand is taken over on the
  first start without anything being deleted.
- A `custom_nodes/comfyllama` that is a **link** to this repo's copy is already
  current and left alone; one that is its **own git clone** is left alone too,
  with a line in the log saying to update it with `git pull` (or delete it and
  let Latent keep a copy there).
- What happened is the first line of the service's log. If comfyllama's
  `requirements.txt` changed it says so, with the `pip install -r` to run with
  ComfyUI's Python — Latent does not install Python packages itself.
- A failed copy never stops ComfyUI starting. `LATENT_SYNC_COMFYLLAMA=0` turns
  the whole thing off.

**More of these are expected.** A service is a definition in a list rather than
a branch in the code — `shared/src/supervisor.ts` — and the screen builds its
whole form from what the server sends, so adding one is adding a definition and
nothing else. The process manager, the routes and the screen mention neither
ComfyUI nor llama.cpp by name.

Everything here can start a process on the machine Latent is installed on, which
is worth being plain about rather than burying. It is the same class of power
the update routes already have — they run `git` and `npm` — and it sits behind
the same session check as everything else. What it is not is arbitrary: the
executable is never sent by the client. It is derived from the service's kind,
which has to be one of the definitions Latent ships with, and from the root
directory you typed. Nothing goes through a shell, so a semicolon in a field is
a character in an argument rather than a second command.

## Getting around

Six tabs across the bottom — Generate, Gallery, Favourites, **Chat**, Queue,
Settings — with Chat fourth of the seven positions, which is the middle, and its
mark inside a ring so it is findable without reading anything. It is the middle
because it is the easiest place on a phone to hit one-handed and because it is
increasingly where a session starts.

Blocks, Random, Monitor and Study sit behind the **⋯** tab, which opens a small
menu above the bar. They are screens you *set up* and then leave alone for weeks;
spending an eighth of the bar's width on each of them permanently, and shrinking
the labels on the ones you use every minute to pay for it, was the wrong trade.
(On a tablet there is no menu — the rail lists all ten. See
[On a tablet](#on-a-tablet).)

**Tapping the tab you are already on goes back to the top**, the way every other
phone app behaves. Without it a long gallery scroll is a one-way trip.

**No rule above it, and it cannot be dragged.** The line separating the bar from
the content was left from when the bar was properly translucent; it read as a
line drawn across the bottom of every screen, and in the gallery it cut the last
row of pictures off. And a drag starting on the bar used to be handed to the
document, which slid the whole interface up and left a band of background where
it had been — the bar is not a scrollable surface and now says so, and the
document no longer overscrolls. `overflow: clip` rather than `hidden` on the
page, so `html` and `body` do not quietly become scroll containers and break
every sticky header in the app.

**The bar gets out of the way of the keyboard.** It sits at the bottom of a
full-height column, so an on-screen keyboard used to push it up and park it
between what you were writing and the keys you were writing it with. There is no
event for "the keyboard is up", so it is inferred from `visualViewport` — the
part of the page you can actually see — and the bar hides while that is short.
Nothing on it is reachable mid-sentence anyway.

## On a tablet

A tablet is not a big phone. It is held in two hands or stood on a table,
nothing about its bottom edge is privileged, and it has room to show two things
at once — which changes what the app should be, not just how big it should be.
So on a screen that size the layout is a different one. Nothing is configured
and nothing is detected at startup: it is two media queries, so rotating the
thing re-lays it out, and so does dragging a split-screen divider.

**The line is drawn on the shorter side.** A screen counts as a tablet when it
is at least 600 points in *both* directions. A width test alone calls a phone in
landscape a tablet — a Pro Max is 932 points across that way — and hands 430
points of height to a layout built on having plenty of it. Six hundred is the
gap: the widest phone is 430 across its short side and the narrowest tablet is
600, so nothing real is near the threshold.

**Navigation runs down the left, with every module on it.** Ten destinations,
labels you read rather than shapes you learn the position of, and no **⋯** menu
— Blocks, Random, Monitor and Study were only ever behind one because six
labelled tabs is as many as a phone's width carries. A rule separates the four
you set up and leave alone from the six you use daily, which is the same
distinction the menu was making, at no cost. It also gives back the sixty points
of height the bottom bar was taking, and height is the scarce axis on a
nine-inch screen turned sideways.

**Generate puts the render beside the form.** This is the argument for the whole
thing. On a phone, changing one word of a prompt and seeing what it did is
Generate → a bar → a viewer → back → back, and the previous attempt is never on
screen at the same time as the words that made it. Here the form keeps a column
of its own and the rest of the width is the picture: the live preview while it
samples, with the progress, the elapsed time and the ETA under it; the finished
render when it lands; and this workflow's recent output as a strip along the
bottom, any of which opens the gallery's own viewer. The form does not stretch
to fill half a screen — it is a column of labelled rows whose ideal width is
about a phone's — so what it does not need goes to the render.

**The chat gets a contact sheet.** The transcript is held to a readable column
and every picture the conversation has made collects in a panel beside it, in
the order it was made, each one a way into the viewer. That is worth most in a
[wandering](#wandering) run, which is nothing but one picture after another with
a few words in between — the wrong shape for a transcript and the right one for
a grid.

**Sheets become panels.** A bottom sheet is a phone shape: it arrives from the
edge your hand is at and spans the full width because there is no width to
spare. On a tablet the same content is centred, capped, and clear of every edge,
with a lift instead of a slide and no grab handle — that handle means "push me
back down", which is a small lie in the middle of a screen.

**Nothing is stretched to a hundred and forty characters a line.** Settings, the
queue, the blocks, the monitor and the studies all sit in a column that stops
growing once it is wide enough to read. Filling the space is not the same as
using it: a row whose label is at one edge and whose switch is at the other is
worse than one you can take in at a glance. The same goes for the smaller
things — the gallery's filter pills, the favourites' thumbnail switch, and the
viewer's action row, which becomes one row of ten instead of two rows of five
and hands the second row back to the picture.

**The grid opens on four columns rather than two,** and can be set as high as
eight. Two columns of a nine-inch screen is two postcards and a scroll for the
third — the same picture count as a phone, on twice the glass. Like the rest of
the grid settings this is per device, so a phone and a tablet signed in to the
same server each keep their own.

**Upright, it is a tablet but not a wide one.** A 9.7-inch screen in portrait is
768 points across, and a form beside a picture there is 340 points each — which
is narrower than the phone the form was drawn for. So the second pane is only
for the wider layout, at 900 points and up, and portrait keeps the rail, the
panels and the proportions with a single column. In practice that means the
9.7-inch tablet has one layout upright and the other on its side, which is the
distinction already in your hands.

## In the gallery

**Cut into days, and folded by default.** A month of heavy use is thousands of
tiles, and "the ones from Tuesday" was a minute of scrolling. The grid is
divided at midnight, and the divider *is* the control — tapping the line between
two days folds that day away. A separate chevron would be a second thing to aim
at on a phone, and the boundary between two days is already what you are
thinking about when you want one of them gone.

**Today and yesterday are open; everything older is not.** A rule rather than
stored state, because it is the answer that stays right without anybody
maintaining it — a day that was "today" when you folded it is not today
tomorrow, and the old default of "open until you fold it" cost one tap per day
forever. "This week" was the obvious alternative and is wrong on a Monday, where
it means six days of open grid before the first fold. What *is* remembered is
disagreement: the days you deliberately opened although the rule would have
folded them, and vice versa. Kept on the device — that is a fact about this
screen and this phone, not about the pictures — and agreeing with the rule again
forgets rather than records, so nothing stale is left to override it.

**A folded day still shows what it was.** Not blank: every n-th picture, so the
strip is a sample of that evening rather than a date you have to open to
identify. Twenty by default in the gallery, and the setting is under Settings →
Pictures → *Folded days*. Sampled per *picture* rather than per run, which is the
part that matters — a day of a hundred batches of four is four hundred pictures,
and sampling the runs would show you four near-identical seeds at a time where
sampling the pictures gives a strip that actually changes.

**Anything rated is always in it**, at whatever position it holds. A sample that
can leave out the one five-star picture of the week is a sample nobody would
trust enough to leave folded, and that trust is the whole feature. A run still
in flight survives a fold for the same reason: it is the thing you are waiting
for. The heading counts the whole day and says how much of it is showing, so
folding can never make a day look smaller than it is.

What a folded day shows is in the viewer's swipe list and what it hides is not.
Either rule on its own would be wrong: leaving a folded day out entirely would
make its strip untappable, and putting all of it in would mean swiping out of
the sample into four hundred pictures you had put away.

The favourites tab is cut the same way, on the same rule, with its own stride —
five by default, because a day of favouriting is a handful by definition and one
in twenty of a handful is one picture, which says nothing.

**A tile is the shape of its picture.** A grid of squares crops a third off a
2:3 portrait, and a gallery of generated pictures is mostly not square — the
ratio was chosen on purpose when the picture was made. So the rows are a twelfth
of a column tall rather than a whole cell, which is what lets a tile be 2:3 or
4:3 rather than only 1:1, 2:1 or 1:2.

The shape is decided a **row at a time**, and that is the part that makes it
work. A row with two tile heights in it leaves a hole under the shorter one —
which is the reason galleries square everything off in the first place. So a row
of pictures that agree on a shape is drawn at that shape, flush on both edges,
and a row that disagrees is squared. Nearly agreeing counts: 3:2 and 4:3 are the
same sort of picture and share a shape between them, a portrait and a landscape
are not and do not. Either way every tile in a row is the same height by
construction, so nothing is ever ragged.

Holding a tile offers the shapes by name — 2:1, 16:9, 3:2, 4:3, 1:1, 3:4, 2:3,
9:16, 1:2, plus **Wide** and **Big** for a picture worth featuring. A shape
chosen by hand is used exactly, and sets its row's height so the row stays
flush. **Uniform tiles** in the grid-layout sheet turns the whole thing off and
squares everything, which is what it always did.

The sizes come from the pictures themselves, and the browser learns them by
loading one. That measurement is kept locally as well as reported, so the run
you just made is the right shape immediately rather than after the next refresh.

**Sorting.** The ⇅ button holds the order — **newest**, **oldest**, or **best
rated** — and the workflow filter, rather than three more chips across a row
that already has none to spare. Oldest is not the mirror of newest in
usefulness; it is how you find where a project started.

Best-rated orders each *run* by its best picture rather than its average: an
average buries a five-star image under the three near-misses it came out of the
batch with. That order deliberately crosses days, so the day headings disappear
while it is on — heading such a list with dates would be a lie.

The pagination is the part of this that could quietly break. The gallery pages
by keyset rather than offset, because the queue drains underneath it and an
offset would skip or repeat rows as it does. A cursor is only meaningful in the
direction its ordering runs, so the comparison flips with the sort and the
cursor carries the rating alongside the time.

**The blur.** The ◍ button — **always the last one in the top row**, on the
gallery and in the chat, so it is in the same corner wherever you are when
somebody sits down beside you — and the same switch under Settings → Display,
puts every image in the app heavily out of focus: the grid, the viewer, the live
preview, the queue's thumbnails, the pictures in a conversation. It is one attribute on the
root element rather than something each component opts into, because a privacy
feature that only covers what somebody remembered to wire up is not one. Kept on
the device, applied before the first paint, so a reload does not flash the
pictures back.

**Keep, or delete.** A rating is an opinion, and being made to pass one on every
picture you want to survive the cleanup is the wrong price — so **Keep** makes
the same promise a rating does (copied into the local archive, never swept)
while saying nothing about quality. **Delete** takes two taps and removes the
picture and its local copy; when it was the last one in a run, the run goes too.

**The cleanup.** Settings → *Saved images* sets how long an unkept run survives.
Anything rated, kept or favourited stays, and one of those anywhere in a run
keeps the whole run — deleting three of four frames from a batch would throw
away the comparison that made the fourth worth keeping. Imported folders are
never touched: that is somebody's existing library, not scratch space.

**The picture gets the whole screen.** The header and the action bar float over
it rather than taking their height out of the middle — a viewer that letterboxes
the image between two black strips is showing you less of the thing you opened.
The bar is translucent with the picture behind it blurred, so the composition
stays readable underneath while the labels on top stay legible.

**Details open when you tap them.** The parameter list cuts each value to a
line — a prompt is both the value you most want to read here and the one least
likely to fit — and tapping a row shows the whole thing, tapping again puts it
back.

**The actions are two short rows** of icon-led cells rather than a stack of
full-width buttons. Ten actions belong on that screen and none of them is worth
a row of its own: the picture is what you opened, and a footer taller than the
image is the wrong trade. Each cell keeps a label under the glyph, and the two
that have a state — Favourite and Keep — say which one they are in rather than
only showing it.

**Values drawn over the picture.** The ⓘ button chooses what appears on the
image itself, two choices to a row, and the selection order is the order on
screen. Anything a node *printed* is a choice like any other, which is how a
model's caption or its reasoning gets shown — and because that can be a
paragraph rather than a number, the strip is capped in height and scrolls
instead of covering the picture it describes.

**A zoom stays put.** Two different things used to throw it away. The list grows
underneath the viewer while a queue drains, and the viewer reset on that — the
*index* of the picture had changed, not the picture; it is keyed on the
picture's own identity now. And a pan is a pan: a drag fell through to the tap
handler, where a single tap means "zoom back out", so moving a zoomed picture
scheduled its own reset a fifth of a second later. A gesture that travelled is
no longer read as a tap.

**Swiping crosses runs.** The viewer holds every picture in the gallery as one
flat list, so a flick keeps going past the end of a batch instead of stopping
dead at a boundary that means nothing while you are browsing.

**Opening a picture fetches a picture-sized copy, not the file.** A phone screen
is about two megapixels; a recent output is sixteen, and an upscaled one is
rather more. The rest is downloaded, decoded, held as a bitmap and thrown away —
which is most of the wait when you tap a thumbnail, and most of the memory,
while the machine behind it is often still rendering. So the viewer asks for the
whole picture scaled into the screen, and **zooming asks for the rectangle you
are looking at, scaled the same way**: detail arrives without the frame it came
from ever being sent. Until a crop arrives the stretched copy underneath is what
you see, which is blurry rather than blank.

The rectangle is named as *fractions* of the picture rather than in pixels. The
browser is looking at a copy and has no idea how big the file is — asking it to
work in the file's pixels means trusting a number it cannot check, and a crop in
the wrong coordinate space is a picture that jumps somewhere else as you zoom.
The server multiplies by the size it just decoded, one line after decoding it.

Two decoded pictures are held server-side, so panning around one costs nothing
after the first fetch, and the decoding is serialised with the thumbnails' —
several hundred milliseconds of straight-line JavaScript that nothing else can
run during, spread out rather than run in a batch that stalls the ComfyUI socket.

Gallery → *Grid layout* → **Viewer resolution** sets how much of the screen's
own resolution to render at, in steps: `0.5×`, `0.75×`, `1×`, `1.5×`, `2×`, and
**The file**. `1×` is the default and is exactly what the screen can resolve.

A scale rather than a switch, because both ends are real answers and so is the
middle. Below one is for a slow line, where a picture that arrives beats a sharp
one that does not. Above one is not the waste it sounds like: it is what makes
the first moments of a zoom sharp, before the crop for it has been fetched. And
**The file** is the one step that is not a box at all — it fetches the picture
whole, for inspecting pixels rather than looking at a picture. The cap on a
single edge still applies, so a large step on a large screen quietly stops
rather than asking for something absurd.

**A tap closes it** — the gesture everyone tries first. Zoomed in, the first tap
zooms back out instead, because closing on a stray tap while inspecting detail
would be maddening. Double tap still toggles zoom; the single tap waits out the
double-tap window before acting.

**Nothing in front of the picture.** ⛶ in the header takes *every* control away
— the close button, the counter, the action rows, the comparison tabs — and
leaves the image alone on a black screen. Some pictures put the thing you are
looking at exactly where a button is: a face behind the close, a horizon under
the action row. No arrangement avoids that on every image, so the answer is to
be able to clear the screen.

A tap brings them back. That is the only way back, since the button that would
undo it went with everything else — which is also why it is the right gesture:
standing in for a missing control is what a tap does in every photo viewer, so
it is the one people try first. Hiding them survives a swipe to the next
picture, because it is a decision about how you want to look at things rather
than about one image.

**Before and after, in one frame.** A picture made by an edit workflow opens
with two tabs flush against the edges of the screen — one across, one down.
Drag either one and the picture the edit was made from appears behind the seam:
everything on one side is before, everything on the other is after, and moving
the seam sweeps the difference under your thumb. Tap a tab for all of it,
tap again to put it back. Two of them, one per axis, because an edit does not
change a picture evenly — a new coat is somewhere in the middle, a replaced sky
is along the top, and only one of those can be dragged through by a vertical
seam.

The tabs sit *on the edge of the window*, not on the image. Inset by even a few
pixels they float over the picture and take a bite out of the one thing this
screen exists to show; against the edge they read as furniture belonging to the
frame, and on a phone the edge is where a thumb already rests. They are small
for the same reason.

**And a fade, for the change no seam will find.** The slider in the header runs
from the result at one end to the original at the other, laying the two over
each other in between. A seam answers "what changed *here*"; superimposing the
two answers "did anything move at all" — a shift of a few pixels that no seam
crosses is obvious the instant one picture is laid over the other. It takes the
counter's place while it is on offer, because which of forty pictures you are on
is not the question you are asking at that moment.

All three are independent. The fade is painted over both wipe bands, so inside a
band you still see the original whole and everywhere else you see as much of it
as the slider asks for.

Which edge each tab rests on is under **Grid layout → Before/after handles**.
It is a question about the hand holding the phone rather than about the picture:
a right thumb reaches the right edge and a left one does not.

The handles appear only when the workflow said which of its inputs was the
original, and it says so in a node's title: `Input Image [Reference]` is the
picture being edited, and `Input Image [Context]` is the other kind — a pose to
follow, a style to borrow. From the graph the two are indistinguishable, both
`LoadImage` nodes feeding the same sampler, so guessing would put a pose
reference under a portrait and label it "before". An untagged workflow simply
gets no handles.

Which input was the origin is settled when the job is queued and stored with the
run, for the same reason the parameter summary is: the workflow can be re-titled
or deleted long before you open the result. The picture itself is not copied —
it stays in ComfyUI's input directory — so when that instance is torn down the
handles go quietly rather than dragging a blank across the screen.

**Values on the pictures.** The ⓘ button in the gallery header chooses what is
drawn over each *thumbnail*; the one in the viewer's action row chooses what is
drawn over the *full-size* picture. Two selections, because a thumbnail fits two
or three numbers and the viewer fits more.

Labels are abbreviated to two letters and lengthened only as far as needed to
stay distinct within the set on screen — so `Seed` and `Sequence` become `Se` and
`Seq`, while `Steps` and `Sampler` are just `St` and `Sa`. Turn **Short labels**
off for bare numbers.

The values come from what each run recorded when it was queued, so they describe
what actually ran even after the workflow has changed.

**Nothing behind the buttons.** The action row in the viewer floats straight
over the picture with no bar under it. It started as a translucent strip with a
blur behind it, then a strip without the blur, and the honest end of that line
is nothing at all: every version was a band across the bottom of the picture
that existed to make the buttons legible, when the buttons carry their own
backgrounds and do that themselves.

**A choice can always be undone where it was made.** The list is built from what
the runs in view actually recorded, so switching workflow used to make a value
you had picked vanish from it while staying switched on — selected, invisible,
and impossible to turn off. Those now stay listed, dimmed and labelled as
belonging to something else, and **Show none** is reachable whether or not the
list has anything in it.

## Timings and the queue

**The result waits in the bar unless you were watching it.** When a run ends the
bar turns into the finished picture — thumbnail, title, one tap to the full
sheet with its rating and actions. It does not open by itself, because the
commonest thing to be doing when a render lands is typing the next prompt, and a
sheet arriving over the keyboard for a picture you were not waiting to look at is
something to dismiss rather than something to see.

If the progress sheet was open — you *were* watching — it simply becomes the
result sheet, which is what makes the rule feel like one rule rather than two
behaviours. During a batch the *last* picture stays on screen until the next has
a preview frame of its own, so a batch of eight is something you can watch rather
than an empty box between renders.

**A lost connection resolves itself.** ComfyUI going away mid-queue used to leave
this app describing a machine that no longer existed: a queue badge that never
cleared, and gallery placeholders for pictures that were never going to arrive.
On reconnect, the queue and the history are compared against what Latent still
believes is running — anything that finished while it was not listening is
recovered with its images, anything that vanished is marked as lost, and the
placeholders go with it. If the box stays unreachable, the same thing happens
after half a minute rather than waiting for it to come back.

On the Generate screen the progress bar and the **Generate** button share one
row: they are two things you look at together, and stacked they cost two rows of
a phone screen that the form needs. Tapping the bar opens the same detail sheet —
preview, progress, full statistics — that the full-width bar opens everywhere
else. The bar only exists while something is running, so an idle screen still
gives the button the whole width.

The step rate and the time remaining are measured **on the server**, where the
progress events actually arrive. That matters for two reasons: every device shows
the same numbers, and a phone that locks its screen mid-render and comes back
gets the real elapsed time instead of restarting a stopwatch from zero.

The per-step average deliberately ignores the first step of each sampler pass —
on a cold instance that one step includes loading the model and warming up CUDA,
which is easily twenty seconds and would poison the estimate for the whole run.
The average also resets when a new node starts sampling, because a two-sampler
workflow runs at two different speeds and one figure would be wrong for both.

The remaining time is for the **current sampler pass**, not the whole graph:
that is the part whose length is knowable. When several jobs are waiting and a
previous run has finished, the stats panel also estimates when the queue as a
whole will drain, assuming the rest take as long as the last one did.

In the queue, each job carries a snapshot of the values it was submitted with,
recorded at submit time rather than looked up later — so the listing keeps
describing what actually ran even after the workflow's form is re-arranged or the
workflow itself is deleted.

**Cancelled runs leave no trace in the gallery.** Clearing a queue of eight used
to leave eight "cancelled" tombstones at the top of your pictures. A cancel that
landed mid-batch still keeps whatever images it managed to produce — those are
real results.

## Editing a photo

Picking any image input — from the camera roll or the input folder's **Edit** —
opens the same editor: crop to a ratio, rotate in quarter turns, mirror, and
**straighten** by any angle up to 45° either way.

A free angle leaves empty wedges at the corners, so the crop box automatically
starts at the largest rectangle that fits *inside* the rotated picture. That is
what makes straightening a one-slider job rather than a slider plus a manual
trim. Anything still outside the crop is filled black rather than left
transparent: a transparent PNG becomes an alpha mask inside ComfyUI, which is not
what anyone means by "straighten".

**Pinch to zoom**, or tap − and +. There is no separate zoom to keep in step
with anything: keeping less of the picture *is* looking at it more closely, so
zooming shrinks the crop box about its own centre and the result is exactly what
the box encloses.

Output is capped at 2048px on the longest edge, and **Original** skips the canvas
entirely when the picture was already right.

## Nodes that name their own choices

Some custom nodes publish a dropdown with **nothing in it** and fill the list in
from the browser, using a JavaScript extension of their own. The Ollama nodes do
this for their model picker. Latent is not that browser, so the list arrived
empty and the picker reported, quite correctly and quite uselessly, that nothing
matched.

An empty dropdown is now treated as what it is — a value the node names for
itself, not a choice with no options. It can always be typed, and for an Ollama
node Latent also asks Ollama directly, at the address on that node's own `url`
widget. A workflow saying `127.0.0.1` means "the Ollama next to ComfyUI", so
when ComfyUI is somewhere else that host is substituted; if nothing answers, the
field says so and stays typeable.

## The llama.cpp nodes, in this repo

`comfyllama/` is a copy of [comfyllama](https://github.com/alexrutz/comfyllama)
— llama.cpp nodes for ComfyUI — kept here rather than referenced, because the
two are changed together often enough that a submodule was two commits and a
pointer update for what should be one edit. Copy the folder into
`ComfyUI/custom_nodes/` and it is a normal custom-node install; nothing in it
depends on Latent, and Latent runs perfectly well without it.

What the nodes are for is in `comfyllama/README.md`. What matters from this
side is that Latent already knows about three of them:

- **`LlamaServerConnect`** has its address, token and model filled in from the
  connection Latent is already using for chat, so a workflow that asks a model
  for something on the way through does not carry a second copy of your setup.
  See `shared/src/modelServer.ts`.
- **`LlamaServerPresetChat`** carries six system prompts and switches between
  them by name. Those names live in *values*, not in the node definition, so a
  form built from `/object_info` alone would offer `Preset 1…6` and choosing one
  would fail. `shared/src/presetChat.ts` reshapes the form against the values in
  hand and settles the choice on the way to the graph.
- **`EmptyLatentByAspectRatio`** gives a ratio and a megapixel budget instead of
  a width and a height, and its `divisible_by` is a combo whose options are
  numbers rather than strings. It also takes an optional picture to borrow a
  shape or a size from — `from_image` says which.

  **It works for clips too.** A video in ComfyUI *is* an `IMAGE` batch, so its
  length is the first axis of the very tensor the width and height come from —
  which makes fetching a duration the same gesture as fetching a resolution, and
  wanted at the same moment. Connect a clip and the node reports its frame count
  on a `frames` output and its length on a `seconds` output, alongside the width
  and height it already gave. Not a fourth `from_image` mode: a duration is not
  an alternative to a resolution, and making it one would mean choosing between
  the length and the size of the very same clip. With nothing connected the
  `length` widget decides, and `frame_rate` is only there to turn frames into
  seconds.

  The latent itself stays a still, deliberately. Reporting a clip's length is
  not the same as building a video latent: every video model in ComfyUI wants a
  differently shaped tensor, and guessing wrong produces a latent that fails
  deep inside a sampler rather than here. The numbers come out on their own
  outputs, to be wired into whichever node actually wants them.

Every chat node also takes an optional picture, clip and sound, each with its
own switch in front of it — see [Pictures, clips and
sound](#pictures-clips-and-sound).

**Sampler Settings** reaches temperature, top_p and top_k two ways: three fields
with a switch each, or one `intensity` slider that sets all three across ranges
you give it. In ComfyUI a web extension keeps the two halves in step live — move
the slider and the fields follow, type a temperature and the slider snaps to it.
There is no extension here, and a two-way binding in a form that submits values
rather than editing a graph would be a second copy of the arithmetic to keep
honest. So Latent shows whichever half is deciding, which the node itself is
quite clear about: with the slider on it computes all three and the fields
cannot affect the result, so they go; with it off they are the whole story and
the slider and its six bounds are inert, so those go. The switch between them is
never hidden. The slider still works from a phone — the node does the same
arithmetic when it runs, so it does not depend on the extension being loaded.

**MiniMax H3 Reference Picker** is one node holding all fifteen references —
nine pictures, three videos with their soundtracks, three sounds — each a path
you pick with the folder browser, each with its own output to wire into
ComfyUI's own **MiniMax H3 Reference to Video** node. The alternative is a
loader node per reference, fifteen of them trailing wires across the canvas
before any of the interesting settings.

Each slot is named for what it is and which one it is — **Picture 1**, **Video
2**, **Audio 3** — and the browser behind it is filtered to what that slot can
actually load. That sounds like a detail and was the whole feature: every slot
used to be labelled "Picture from a folder", all fifteen of them, so you could
not tell which one you were filling, and the picture browser you kept landing in
looked like a browser that could only ever find pictures.

**No Get Video Components in between.** That node exists to take ComfyUI's
`VIDEO` object apart into frames, a soundtrack and a frame rate, because the
stock H3 node's video sockets are `IMAGE` and its audio sockets are `AUDIO` —
neither of them a `VIDEO`. The picker already hands out exactly those:
`video_N` is the frame batch and `video_N_audio` is the soundtrack beside it,
both decoded in the node. The wire goes straight from a slot to the socket, and
putting a Get Video Components between them would be asking it to split
something that was never joined.

What the picker does that Get Video Components does not is **resample**. H3 was
trained at 24fps; the stock node trims frame counts but cannot know that a 60fps
clip is playing at two and a half times speed, so `video_fps` is applied on the
way out.

**Nothing on a comfyllama node disappears.** Four rules used to hide controls
that could not affect the result given the state of the node beside them — a
chat node's image quality with no picture wired, a reference slot's tag with
nothing in it, the aspect ratio of a latent taking its shape from a picture, the
sampler fields the intensity slider had taken over. Every one of them was true,
and together they were unusable: controls appeared and vanished as you touched
the thing next to them, so the form was a different shape every time you looked
at it and there was no learning where anything was. A setting that does nothing
for the moment is a much smaller problem than a form you cannot build a habit
around.

**Arranging the form from a desktop.** Latent is a web app, so open it on a PC
and the form editor works there with a mouse — the drag handles use pointer
events, which cover mouse and touch alike. On a wide window the editor puts a
**phone-shaped preview beside it**, live as you drag: the order, which fields
share a row, which take the whole width, and what sits behind *Advanced*.

The preview and the real form share one function, `planFormRuns` in
`shared/src/formRuns.ts`. That arrangement used to live inline in the generate
screen; a preview with its own copy of it would drift, and a preview that is
almost right is worse than none — the whole reason to look at one is to avoid
picking the phone up.

### Pictures, clips and sound

Every chat node takes an `image`, a `video` and an `audio` input, because the
models worth running through them are fully multimodal — they watch and listen
as readily as they look — and a chat node that only ever took a still was the
narrowest part of the pack.

Each has its own switch, and off is **lazy**: the branch that would have
produced the clip is not run at all, so switching one off makes the run shorter
rather than only the message.

A clip arrives as an `IMAGE` batch, which is what *Get Video Components* and the
reference picker both produce — so the difference between `video` and `image` is
not the type but the count. **`video_frames` decides how many are actually
sent**, spread evenly across the clip with the first and last always included.
Fifteen seconds at 24fps is 360 frames, and a model asked to look at 360
pictures will either refuse or spend a minute of context on a shot that barely
moves; the first *n* would be worse still, because the opening second of a clip
is the part that says least about it.

Sound is sent as a WAV, written with the standard library rather than a new
dependency: llama-server decodes with miniaudio, which takes mp3, wav and flac,
and wav is the one of those that can be written without an encoder. Stereo stays
stereo — the channel axis is interleaved on the way out, and folding it the
wrong way turns a stereo clip into a mono one at twice the length.

Any of this needs a model that can take it, and llama-server started with the
matching `--mmproj`.

### Running without the picture

A graph is a fixed set of links, so once an image loader is wired into a
workflow every run through it sends a picture — there is no value you can type
that means "not this time", because the loader's filename is a string and every
string is a filename. In the editor you would drag the link off; from a phone
there was nothing to do at all, so a reference image, once chosen, was
permanent.

Every picture a workflow loads now gets a **Use this picture** switch beside it.
Switched off, the *link* is removed on the way to ComfyUI: the node that would
have read the picture sees an input that is simply not there, which is exactly
what it would see if nothing had ever been connected, and the loader — now
feeding nothing — is unreachable, so ComfyUI never runs it.

The link is removed rather than the node deleted. A deleted node leaves every
link that pointed at it dangling, and ComfyUI answers that with a validation
error about a node id nobody recognises.

If the picture is *required* where it lands — `VAEEncode.pixels`, say — the
switch is refused with a sentence naming the node that needs it, rather than
letting ComfyUI answer with an error about an input and not about the switch
that caused it. The switch is a normal form field, so it can be renamed,
rearranged or hidden in the form editor like any other, and it is saved in
presets and drafts. Absent means on: a preset from before this existed keeps
sending the picture it was built around.

### Bypassing a node

Under **Advanced** on the Generate screen, **Workflow** shows the workflow in
the order it runs: a column per step, left to right — loaders first, the save
last — so scrolling sideways follows the run along. A column holds that step's
nodes top to bottom, each saying what it reads from; tap one to see where every
input comes from and what every value is set to (they are changed on the form,
not here). What the opened node reads and feeds are outlined in their own
columns.

Every node has a **Bypass** button on its card. Bypassed, it turns purple and is
left out of the run, and whatever it fed is handed what *it* was fed, by
ComfyUI's own rule for which input stands in for which output — the same
position if the type fits, then the first input of that type — so the result is
what the same bypass in the editor renders: a LoRA loader's model and clip go
straight on, an upscale's picture goes straight to the save. The Workflow row
counts what is bypassed, **Clear** brings it all back, and the node's settings
fade on the main screen and in Advanced.

A picture from **Load Image (Folder Browser)** has its own **Bypass** beside
Replace and Browse folders. It takes the **VAE Encode** that picture feeds with
it — and anything between the two, a resize or a crop — since an encode left
with no picture is a graph ComfyUI rejects.

Some bypasses leave the graph unable to run, in the editor as here — skipping
the VAE decode leaves the save with no picture. That is said as soon as the node
is bypassed, naming it, and Generate refuses rather than sending ComfyUI a graph
it would reject. Bypasses are kept with the rest of the form: in the draft, and
in presets.

A workflow imported from the editor keeps the nodes that were bypassed there,
with their switch on, instead of losing them: ComfyUI's own API export rewires
around a bypassed node and drops it, which made the bypass permanent. An
editor-format workflow imported before this needs re-importing to get those
nodes back.

**Load Image (Folder Browser)** uses the *same* control as any other image
input — the folded header, the square preview, the filename, **Replace** and a
second button beside it — with one difference: that second button says **Browse
folders** and opens comfyllama's browser instead of the input-folder list. Same
field, different folder behind it; two components alike in all but one dialog is
how the two of them drift apart.

The folder it opens is the point. The stock list is ComfyUI's **input**
directory, where photos sent from the phone land. This one starts at **output**,
because the commonest thing anybody wants is to feed a finished render back in,
and it carries a path — `output/monday/render_0007.png` — shown under the
filename, because the same name exists under several roots.

**Your favourites, as another category.** A **★ Favourites** chip stands beside
`output`, `input` and `temp` — always, whether or not there is anything in it —
and what it lists is the gallery's favourites. The ones from the ★ tab of the
app: the pictures you keep because you want more like them.

This used to be a second, private list you built *inside* this dialog by
starring file paths, which was asking for the same curation twice with worse
tools. You already keep the pictures worth coming back to, you curate that list
every day from the viewer, and wanting one again is most of what a reference
slot is for. So the star on every row is gone and the category shows the list
you already have.

A favourite is a row in Latent's database and the node takes a path on the
ComfyUI machine, so picking one resolves it. Two answers, and which you get
depends on where the picture still is. Nearly always it is a render from this
instance still sitting in its output folder, and then the reference is just
that — nothing is copied, and the node opens the file that was already there.
Checked rather than assumed: the whole point of favouriting is to outlive the
folder. Anything else — a picture imported from a folder, one whose original was
swept up, one from a rented box that no longer exists — is sent over from
Latent's own copy and lands in `input`, named by content hash so picking it
twice reuses one file rather than filling the directory with copies of it.

A slot only offers what it can load: a favourited clip does not appear in a
picture slot, and the category says how many it is holding back rather than
dropping them without a word.

**Several at once.** Every picture in the browser has a tick box in its corner,
and ticking builds a *list* instead of picking one. See [A list of pictures, one
per run](#a-list-of-pictures-one-per-run) — the sheet is unchanged until the
first box is ticked, so picking one picture is still tapping one picture. The
input-folder dialog next door has the same tick boxes, because which of them you
get depends only on which kind of image node the workflow uses, and a feature
that works in one and not the other reads as broken rather than absent.

*Replace* still uploads from the camera roll, editor and all. The upload lands
in ComfyUI's input directory, which the browser also serves, so it is stored as
`input/<name>` — one kind of value in the field rather than two that look alike
and resolve differently. The workflow is *not* marked img2img-capable by this
field, though: the picture it names lives on the far machine.

Latent proxies the browse routes rather than scanning the output folder itself,
which it could easily do — it already reads the input folder off disk. Which
folders may be read is decided on the ComfyUI machine, by the environment it was
started with, and the node refuses anything outside them. A second
implementation here would be a second answer to that question, and the way it
would fail is by offering a picture that then declines to load. It holds a path — `output/monday/render_0007.png` — and a ComfyUI web
extension turns that field into a file browser over the folders the server
allows: subfolders, thumbnails, search, sorting. In Latent it is a text field,
because the browser is a dialog inside ComfyUI's graph editor and there is
nothing to mirror. Which folders it may read is an environment variable
(`COMFYLLAMA_IMAGE_ROOTS`) rather than a widget, so it is not a value that
travels inside a shared workflow — `comfyllama/README.md` has the reasoning.

The node definitions and the fixture Latent's tests build forms from are checked
against each other by `shared/src/fixtures/comfyllama.test.ts`, which asks the
vendored Python what it actually declares. Two copies of a definition drift, and
this one would drift silently — the tests would go on passing against a node
nobody has any more. It skips itself where there is no Python, so `npm test`
still runs on a machine that only has Node.

### Updating it

It is a plain copy, so replacing it is a plain copy:

```bash
git clone https://github.com/alexrutz/comfyllama /tmp/comfyllama
rm -rf comfyllama && mkdir comfyllama
(cd /tmp/comfyllama && tar -c --exclude=.git .) | tar -x -C comfyllama
npm test   # the fixture check says whether anything Latent depends on moved
```

Changes made here go back the other way by copying the folder into a checkout of
comfyllama and committing there. Latent's own tooling is kept out of it —
`eslint.config.js`, `.prettierignore` and `.dockerignore` all exclude it, since
it lives by ComfyUI's conventions rather than this repo's, and its own tests are
Python:

```bash
cd comfyllama && python3 -m unittest discover -s tests
```

## Updating from inside Latent

**Settings → Software** says which commit is running, checks the remote for
newer ones, and installs them — from a phone, without an SSH session.

Pressing *Install* asks for the password again (being signed in is not enough to
replace the running code) and then runs four steps, streaming their output:

```
git fetch  <remote> <branch>
git reset --hard <upstream>
npm install --include=dev
npm run build
```

Then it offers a restart — and that restart is not optional. The server matches
URLs against the files it found in `web/dist` when it started, so once the build
has written new hashed bundles it still serves the page but not the script the
page asks for. Anything loading Latent fresh gets a blank screen until the
process is replaced. The tab that ran the update keeps working throughout, which
is why the screen asks you to leave it open.

**It resets rather than re-cloning.** Deleting the project directory and cloning
it again is the obvious design and is the one thing this deliberately does not
do: the server's own working directory *is* that directory, so deleting it
leaves the updater with nowhere to stand and no way to clone back into it — and
a clone that fails halfway leaves a machine with no Latent on it at all, which
is a poor thing to discover from a phone. A reset reaches the same commit,
never removes the directory it is standing in, and can be undone.

**A failed update goes back.** If the install or the build fails, the checkout is
reset to the commit it started from and rebuilt, and the screen shows the
command that failed so you can finish it by hand if you want to. Nothing offers
a restart after a failure: the rollback leaves exactly the code that is already
running.

**Your data is never in the way.** The database, the image archive and the
settings files all live *outside* the project directory by default
(`LATENT_DATA_DIR`, `LATENT_STATE_DIR`) — decided long before there was a
button, for this exact reason.

It refuses, with a reason, when it cannot do the job safely:

| Situation | What it says |
| --- | --- |
| Uncommitted changes in the tree | Refuses — a reset would destroy them; commit or stash first |
| Not a git checkout (a Docker image, an unpacked tarball) | Refuses, and points at `docker compose pull` |
| Detached HEAD, or a branch tracking no remote | Refuses — there is nowhere to update *towards* |
| Local commits the remote does not have | Installs, but warns that the reset makes them unreachable |

**The restart is checked, not assumed.** A process that exits cannot start
itself again, so before offering a restart Latent looks for something that will
bring it back — its own launcher, pm2, systemd, or a container — and where there
is nothing, it says so plainly and the button reads *Stop Latent anyway*.

**`npm start` runs Latent under its launcher** (`scripts/launcher.mjs`), so the
Restart button after an update works on any machine, Windows included, with
nothing else installed. On Windows, double-click **`start-latent.cmd`** (or point
a shortcut at it) for the same. The launcher runs Latent as a child process and:

- starts it again at once when it asks to be — the Restart button, which exits
  with code 75;
- starts it again after a crash, waiting 1 s, then 2, 4 … up to 30 s while it
  keeps crashing on start, so a port in use or a broken build does not spin;
- stops with it when it is stopped — Ctrl+C, closing the window, or `kill`,
  passed on so Latent closes its database cleanly first.

`npm run start:direct` runs Latent without it. Under pm2, systemd or Docker the
launcher is not needed (the Docker image runs the server directly); exit code
75 is non-zero, so `Restart=on-failure` and Docker's restart policies bring it
back too. A launcher that was itself updated keeps running its old copy until
it is next started — it changes rarely, and only the server it starts matters.

Unlike the terminal this is on by default. The terminal runs whatever you type;
this runs `git` and `npm` against the remote the checkout already points at and
cannot be aimed anywhere else from outside — anyone who could push to that
remote already owned the machine the next time you updated by hand. Set
`LATENT_UPDATE=0` to remove the routes anyway.

## The terminal

Set `LATENT_TERMINAL=1` and Settings gains a shell on the machine running
Latent, with a soft key row for Esc, Tab, Ctrl and the arrows that a phone
keyboard does not have.

It is exactly what it sounds like: **anyone who knows the password gets a shell
on that machine.** It is off unless you turn it on, and it is not registered as a
route at all when disabled.

## How it works

```
phone ──HTTPS/WSS──▶ Latent server ──HTTP/WS──▶ ComfyUI
                          │
                          └─ SQLite: workflows, forms, generation history
```

The browser never talks to ComfyUI directly. The server holds **one** WebSocket
to ComfyUI and submits every prompt under that connection's client id, then fans
events out to whichever devices are connected.

That indirection is the point. Phones drop sockets constantly — screen lock, app
switch, moving between wifi and cellular. Because the server owns the connection,
a job keeps running and keeps being recorded regardless, and a reconnecting phone
receives a full snapshot and is instantly correct. It also means several devices
stay in sync, and that ComfyUI needs no CORS configuration and need not be
exposed to the network at all.

**The chat works the same way, and for the same reason.** A conversation here is
rarely one request: a prompt is proposed, accepted, rendered, judged, and often
rewritten — and a wandering run does that indefinitely. All of that used to be a
sequence the *browser* drove, one call at a time, and a browser is the one part
of this system you cannot rely on to still be there in ten seconds. A
backgrounded tab is frozen: its open streams are cut, its timers slow to a crawl,
and the step between two `await`s never runs. So a run stopped the moment you
looked at something else, and could stop mid-step — a proposal accepted with no
render started, which is a state most chat templates then refuse to continue
from at all.

So the loop is the server's. A client sends an **intent** — say this, ask for a
prompt, accept that, start wandering, stop — and has no further part in it. What
a conversation is doing is a state machine with its state written down at every
transition (`chat_runs`), so it survives a restart as well as a tab switch, and
so two devices watching one conversation cannot disagree about what is going on.
Each open conversation has **one long-lived event stream** that opens with the
present tense rather than replaying a request, which is what makes arriving
late, reconnecting, and waking from a freeze all the same path.

One thing still waits for a browser, deliberately: the turn that judges a render
holds until the picture is actually on your screen, because a verdict that
arrives before the picture is a verdict on nothing. It is a courtesy with a
deadline — twenty seconds — and it is skipped outright when nobody is watching.

| Where it lives | What it is |
| --- | --- |
| `server/src/chat/engine.ts` | The loop: one runner per conversation, a persisted state machine, and the event bus clients subscribe to |
| `server/src/chat/turn.ts` | One turn — what it is for, what it carries, what it stores. No HTTP in it |
| `server/src/chat/queue.ts` | Queueing an accepted prompt, in the same act that records the decision |
| `server/src/chat/video.ts` | A conversation about a video: what the model is told, its media, the card, writing and changing the text, and the run |
| `server/src/chat/blocks.ts` | The block library as the model sees it, and how a proposal is matched back to it |
| `server/src/routes/chat.ts` | The intents, and the event stream. Nothing else |
| `web/src/state/chat.ts` | A view: the transcript, what the server says is happening, and the half-written message |

## Development

```bash
npm run dev:mock   # mock ComfyUI + server + Vite, all wired together
```

`dev:mock` runs a **mock ComfyUI** (`server/src/mock/`) that implements the real
route contract and event sequence and returns generated placeholder images. The
whole app — import, generate, live progress with previews, gallery, queue,
uploads — works against it with no GPU. Use `npm run dev` instead to develop
against a real ComfyUI.

```bash
npm test           # unit + server integration tests (Vitest)
npm run test:e2e   # browser tests (Playwright, iPhone and iPad viewports)
npm run e2e:changed  # only the browser tests a change can reach
npm run typecheck
npm run build
```

`npm run test:e2e` needs `npm run build` first — it serves the production bundle
from the real server, so a stale `dist/` means you are testing the last change
rather than this one. If your environment ships a pre-installed browser that
doesn't match Playwright's expected build, point at it:
`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:e2e`.

Two projects. **iPhone 14** runs everything about behaviour; **iPad** is 1024×768
and runs only the tests named `@tablet`, which are the ones about the
[tablet layout](#on-a-tablet). The split is deliberate: the rest of the suite is
about what the app does rather than how it is arranged, and running four hundred
assertions twice to prove a button still exists buys nothing.
Use `--project=iPad` to run just those.

**Side by side.** Each Playwright worker starts its own Latent, mock ComfyUI and
mock llama-server, on its own ports (Latent on 6173, 6183, 6193 …) and with its
own data folder (`data/e2e-w0`, `data/e2e-w1` …), so tests never share state
and run three at a time by default — about four and a half minutes for the
whole suite on four cores, rather than eleven. `E2E_WORKERS=1` runs them one
after another. Each worker signs in once and hands the session to every page;
the login screen itself has a test of its own.

**By area.** The suite is split into `e2e/<area>.spec.ts` — `shell`, `gallery`,
`generate`, `references`, `media`, `chat`, `studies`, `script-writer`,
`modules`, `supervisor`, `layouts` — with what they share in `e2e/support/`.
`npm run e2e:changed` looks at what differs from `origin/main` (committed or
not) and runs only the areas those files reach; anything it cannot place,
shared code included, runs the whole suite. `-- --list` says what it would run,
and a different base goes first: `npm run e2e:changed -- HEAD~3`. It is for the
loop while working and before a push; run the whole suite every so often, and
after any change that `e2e:changed` answers with the whole suite anyway.

### Layout

| Path | What lives there |
| --- | --- |
| `shared/` | Types, the form-building engine (`paramSchema.ts`), LoRA tag parsing, the queue's parameter summaries and both random draws (`randomPrompt.ts`, `randomParams.ts`) — pure, no I/O |
| `server/` | Fastify proxy, ComfyUI client, live event hub, SQLite store, archive, terminal |
| `server/src/monitor.ts` | The resource and event history behind the Monitor tab |
| `server/src/chat/llama.ts` | The llama.cpp client: streaming, reasoning tags, tool schemas, and the instructions and pace policy |
| `shared/src/markdown.ts` | The Markdown subset a chat reply is rendered from |
| `server/src/chat/engine.ts` | The conversation loop: a persisted state machine per chat, so a run survives a tab switch and a restart |
| `server/src/chat/turn.ts` | One turn against the model — what it is for, what it carries, what it stores |
| `server/src/chat/queue.ts` | Queueing an accepted prompt and recording the decision as one act |
| `server/src/chat/blocks.ts` | The block library in the system prompt, and matching a proposed change to a real block |
| `server/src/routes/chat.ts` | The intents a client can send, and the event stream it watches |
| `web/src/state/chat.ts` | The conversation as this device sees it — a view over the engine, with no loop of its own |
| `shared/src/systemPrompts.ts` | Matching a named system prompt to the workflow field it belongs in |
| `shared/src/modelServer.ts` | Putting the model server in use into a workflow's llama-server nodes |
| `shared/src/presetChat.ts` | Reshaping the preset-chat node's form against its own slot names |
| `server/src/statefile.ts` | Mirrors the arrangement to the files above the project |
| `server/src/sweeper.ts` | Deletes runs nobody kept, once they are old enough |
| `shared/src/promptMatch.ts` | Matches an image's embedded graph to a stored workflow |
| `server/src/vault.ts` | Archive encryption: master key, wrapping, unlock on sign-in |
| `server/src/taste.ts` | The notes about what you like, sealed and unsealed with the same key |
| `server/src/images/` | A dependency-free PNG decoder/resizer, and the thumbnail cache the gallery is served from |
| `server/src/mock/` | The mock ComfyUI — and a scriptable stand-in for `llama-server` — used for development and tests |
| `web/src/state/layout.ts` | Where a tablet and a desk begin, for the layout decisions CSS cannot make — the `tablet:`, `wide:` and `desk:` variants in `index.css` are the same three queries |
| `web/src/components/SideRail.tsx` | The tablet's navigation, and the four modules a phone hides behind a menu — named and grouped once there is width for it |
| `web/src/components/GenerateWorkbench.tsx` | The render, beside the form that made it |
| `web/src/components/Dock.tsx` | The bench: what is running, what is queued and what came out, in view on every screen at a desk |
| `web/src/state/hotkeys.ts` | The keyboard bindings, and the rule that keeps them out of the way while you type |
| `web/src/state/dropFiles.ts` | Dropping and pasting a picture in, and the refusal that stops a stray drop replacing the app |
| `web/src/components/ui.tsx` | `DetailPane` — one record, as a sheet where there is no room and a pane where there is |
| `web/` | React + Vite PWA |
| `e2e/` | Playwright tests |
| `comfyllama/` | The ComfyUI custom nodes, vendored so the two can change together — see [its own README](comfyllama/README.md) |
| `ios/` | A small native front end, talking to the same API over a bearer token — see [its own README](ios/README.md). Written here but never compiled |

Schema changes go in `server/src/db.ts` as a new entry in `MIGRATIONS` — never by
editing one that has shipped.

**The e2e suite retries once, and says when it did.** A hundred and seventy-five
tests drive three servers in one container for nine minutes, and about one run in
three had a single `await` miss its timeout — a different test each time, always
a wait rather than an assertion about a value, and every one of them passing on
its own and in its own describe. That is the shape of contention, not of a bug.
Playwright reports a test that needed the retry as **flaky** rather than passed,
with its own count at the end of the run, so nothing is hidden: a genuine break
still fails twice and still fails the run.

## Limitations

- **No queue reordering.** ComfyUI's API can delete and clear queue entries but
  cannot reorder them, so neither can Latent.
- **No graph editing.** Latent runs workflows; it does not author them. Build
  them in ComfyUI and import.
- **Thumbnails are made by Latent, not by ComfyUI.** ComfyUI's `/view?preview=`
  re-encodes a file and moves not one pixel — a 4000×4000 output comes back
  4000×4000, which is 64 MB of bitmap once a browser has decoded it and over a
  gigabyte for a gallery page. So the original is fetched once, downscaled to
  384 px here, and the result is kept in memory for every tile after the first.
- **Connection tokens are stored in plain text** in the local SQLite database.
  Encrypting them with a key sitting next to that database would be theatre;
  treat the data directory as sensitive.
- **The terminal needs `node-pty`**, an optional native module. If it could not
  be built for your platform, the terminal reports that instead of opening;
  nothing else is affected.
- **Thumbnails are generated for PNG only.** ComfyUI writes PNG by default, so
  this covers nearly everything; a workflow that saves JPEG or WebP is served at
  full size, and a gallery of very large ones will be heavy on the browser. This
  avoids a large native image library for what is otherwise a small job.
- **Lose the password, lose the archived images.** Deliberately — see above.

## Licence

MIT
