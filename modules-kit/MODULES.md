# Writing a Latent module

A **module** adds a screen to Latent: an entry under **More**, optionally a
button in the picture viewer, and a page that can read the gallery, queue
runs on the user's ComfyUI workflows, ask the connected LLM, open media and
keep its own data. It is a folder of plain web files that Latent loads from
the user's module folders. No build step, no Latent code to change.

This guide is everything needed to write one. The exact types of every call
are in `latent-sdk.d.ts`; two complete modules are in `examples/`.

---

## 1. The folder

```
my-module/
  latent-module.json   the manifest (required)
  index.html           the page (required; another name via "entry")
  app.js               your script (any files you like: js, css, images, fonts)
```

Put the folder (or a `.zip` of it) into one of the user's **module folders**.
Latent looks at them every few seconds: a new module appears under More by
itself, and an open module page **reloads whenever one of its files
changes**. Folders and files whose names start with `.` are ignored.

## 2. The manifest: `latent-module.json`

```json
{
  "id": "photo-tagger",
  "name": "Photo tagger",
  "version": "1.0.0",
  "description": "Tags pictures with the LLM and finds them by tag.",
  "icon": "🏷",
  "apiVersion": 1,
  "entry": "index.html",
  "permissions": ["gallery:read", "llm"],
  "contributes": {
    "more": true,
    "viewerActions": [{ "id": "tag", "label": "Tag", "kinds": ["image"] }]
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Lower-case letters, digits and dashes, at most 40, starting with a letter or digit. Unique among the user's modules. Its storage belongs to this id: keep it once chosen. |
| `name` | yes | Shown under More. Keep it short (≤ 40 characters). |
| `version` | yes | Any text, e.g. `"1.0.0"`. |
| `apiVersion` | yes | The module contract written for. Write `1`. |
| `description` | no | One or two sentences, shown in Settings → Modules. |
| `icon` | no | One character: a symbol or an emoji. |
| `entry` | no | The page to open, relative to the folder. Default `index.html`. Must be an `.html` file inside the folder. |
| `permissions` | no | What the module may do (below). Ask only for what it uses. |
| `contributes.more` | no | `false` to leave it out of the More list (e.g. a module only reached from the viewer). |
| `contributes.viewerActions` | no | Buttons in the picture viewer: `id` (as `id` above), `label` (button text), `kinds` (`"image"`, `"video"`, `"audio"`; all when left out). |

### Permissions

| Permission | Allows |
|---|---|
| `gallery:read` | `latent.gallery.list/get`, and the file a viewer action opens the module with |
| `gallery:write` | `latent.gallery.rate` |
| `generate` | `latent.workflows.list`, `latent.jobs.submit/get/wait` |
| `media:read` | `latent.media.pick`, `latent.files.sign` (files in the user's media folders) |
| `llm` | `latent.llm.ask` |

`latent.storage`, `latent.ui` and `latent.log` need no permission. A call
without its permission fails with an Error saying which permission to add.

## 3. The page

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Photo tagger</title>
    <script src="/modules/sdk/latent-sdk.js"></script>
  </head>
  <body>
    <div id="app">Loading…</div>
    <script src="app.js"></script>
  </body>
</html>
```

```js
(async function () {
  const context = await latent.ready(); // always first
  const page = await latent.gallery.list({ limit: 12 });
  document.getElementById('app').textContent = page.items.length + ' runs';
})();
```

### Rules the page runs under

1. **The page is sealed off from Latent.** It runs in a sandboxed frame with no
   origin of its own: no cookies, no `localStorage` worth keeping, no access
   to Latent's page. **Everything goes through `window.latent`.** Do not
   `fetch('/api/…')`: the page is not signed in, such calls fail.
2. **No internet.** The page may load only its own files and the file
   addresses Latent hands it. A library from a CDN does not load: **copy it
   into the module folder** and load it from there (`<script src="lib/x.js">`).
   Plain JavaScript and modern browser features need nothing.
3. **Relative paths.** Load your own files relatively (`app.js`, `img/logo.png`),
   never with a leading `/` — except the SDK, which is exactly
   `/modules/sdk/latent-sdk.js`.
4. **It looks like Latent by itself.** The SDK sets Latent's colours as CSS
   variables (`--color-ink`, `--color-surface`, `--color-surface-2`,
   `--color-line`, `--color-body`, `--color-muted`, `--color-accent`,
   `--color-accent-hi`, `--color-danger`, `--color-success`, `--color-warn`,
   `--font-sans`) and plain styles for `body`, `button`, `button.secondary`,
   `input`, `textarea`, `select`, `.card` and `.muted`. Put
   `data-latent-plain` on `<html>` to switch the plain styles off.
5. **Phones first.** Latent is mostly used on a phone: design for ~390 px
   wide, with room to tap, and let it widen on a desk.
6. **Ask before anything that cannot be undone** with `latent.ui.confirm()`,
   which Latent draws itself.

## 4. The SDK in short (`latent-sdk.d.ts` has the exact types)

```js
await latent.ready();                         // → context (see below)
latent.context();                             // the same, once ready

// gallery:read / gallery:write
await latent.gallery.list({ limit: 20, cursor }); // → { items: Run[], nextCursor }
await latent.gallery.get(runId);              // → Run
await latent.gallery.rate(runId, 4, fileIdOrName); // gallery:write

// generate
await latent.workflows.list();                // → Workflow[] with inputs by name
const { jobs } = await latent.jobs.submit({
  workflow: 'SDXL',                           // name or id
  inputs: { prompt: 'a fox in snow', steps: 8 },  // friendly names or raw ids
  count: 2,                                   // 1–16 runs
  seed: 'random',                             // or 'keep'
});
const done = await latent.jobs.wait(jobs[0], { onUpdate: (job) => {} }); // → Run

// media:read
const file = await latent.media.pick({ kind: 'image' }); // Latent's folder browser → {reference, url, thumbUrl} | null
await latent.files.sign(['output/monday/render.png']);   // → [{ url, thumbUrl, … }]

// llm
const text = await latent.llm.ask('Describe …', { system: 'You are …' });

// always
await latent.storage.set('settings', { size: 3 }); // any JSON; 1 MB each, 20 MB in all
await latent.storage.get('settings');         // → value, or null
await latent.storage.keys();
await latent.storage.remove('settings');
latent.ui.toast('Saved');
if (await latent.ui.confirm('Delete 3 notes?')) { … }
latent.ui.open('/gallery');                   // one of Latent's screens
latent.log('reached step 2', someObject);     // the module's log
```

**A Run** (what `gallery.get`, `jobs.get` and `jobs.wait` return):
`{ id, status, error, title, workflow, createdAt, completedAt, settings: [{label, value}], files: File[] }`.
`status` is `queued`, `running`, `completed`, `failed` or `cancelled`.

**A File**: `{ id?, name, kind: 'image'|'video'|'audio', root, path, rating?, url, thumbUrl }`.
Use `url` directly in `<img src>`, `<video src>`, `<audio src>` or `fetch()`;
it is signed and works for six hours. `thumbUrl` is a small picture (it needs
comfyllama on the ComfyUI machine; fall back to `url` on error).

**A Workflow**: `{ id, name, inputs: [{ name, id, label, role, type, default, options?, min?, max? }] }`.
Input names are the role where there is one (`prompt`, `negative_prompt`,
`seed`, `steps`, `cfg`, `width`, `height`, `sampler`, `scheduler`, `denoise`,
`batch_size`, `length`, `frame_rate`, `seconds`, `image`, …), otherwise the
label in snake_case; a second `prompt` is `prompt_2`. Inputs not given keep
the value last used in Latent's form. A wrong name fails with the list of
names the workflow has.

**The context** `ready()` resolves with:
`{ moduleId, version, apiVersion, action, run, file, theme }`. When the user
opened the module from a viewer action, `action` is that action's `id`, `run`
the run's id and `file` the file that was on screen; otherwise they are null.

**Errors**: every call returns a Promise that rejects with an `Error` whose
message says what is wrong. Uncaught errors, `console.warn`/`console.error`
and `latent.log()` all land in the module's log.

## 5. Developing with an API key (for an AI agent)

The user makes a key in **Settings → Modules → API keys** with at least
**Develop modules**; "Copy the setup for an AI" gives the address, the key
and the module folders in one paste. Send the key as
`Authorization: Bearer lat_…` to these addresses (and only these: a key
opens nothing else in Latent):

| Call | What it does |
|---|---|
| `GET /api/v1` | Who you are: scopes, API version |
| `GET /api/v1/kit` | The kit's files; `GET /api/v1/kit/MODULES.md`, `/api/v1/kit/latent-sdk.d.ts`, `/api/v1/kit/examples/…` |
| `GET /api/v1/modules` | The module folders and every module with its problems |
| `POST /api/v1/modules/check` `{"path": "<module folder or zip>"}` | Check a module now: manifest, files, warnings — each problem a sentence saying what to fix |
| `POST /api/v1/modules/reload` | Look at the folders again now (it also happens every few seconds) |
| `GET /api/v1/modules/<id>/log?since=<ms>` | What the module's page logged and threw while the user had it open |
| `GET /api/v1/workflows`, `POST /api/v1/jobs`, `GET /api/v1/jobs/<id>`, `GET /api/v1/gallery`, `POST /api/v1/llm` | The same as the SDK calls, for trying things out (each needs its scope on the key) |
| `GET/PUT/DELETE /api/v1/storage/<key>?module=<id>` | A module's storage (`PUT` body `{"value": …}`) |

### The loop

1. Write the folder into a module folder.
2. `POST /api/v1/modules/check` with its path. Fix every **error** (the
   module does not load until there are none); read the **warnings**.
3. Ask the user to open it under More (or check `GET /api/v1/modules` that
   it is `ok` and `enabled`).
4. Read `GET /api/v1/modules/<id>/log` for what went wrong on the page. Fix,
   save — an open page reloads itself.

### What usually goes wrong

| Symptom | Cause |
|---|---|
| Not under More | Not `ok` (see `problems` in `GET /api/v1/modules`), switched off in Settings, `contributes.more: false`, or not inside a module folder |
| Blank page | A script failed: read the log. Often a library from the internet (rule 2) or a path starting with `/` (rule 3) |
| "may not …" errors | A permission missing from `permissions` |
| `latent is not defined` | The SDK `<script>` is missing or comes after your script |
| Calls never answer | `await latent.ready()` was skipped, or the page was opened directly in a browser instead of inside Latent |

## 6. Checklist

- [ ] `latent-module.json` with `id`, `name`, `version`, `apiVersion: 1`, and only the permissions used
- [ ] `<script src="/modules/sdk/latent-sdk.js"></script>` before your own scripts
- [ ] `await latent.ready()` before any other call
- [ ] Every library inside the folder; own files loaded with relative paths
- [ ] Works at 390 px wide
- [ ] `latent.ui.confirm()` before anything that cannot be undone
- [ ] `POST /api/v1/modules/check` reports no errors
