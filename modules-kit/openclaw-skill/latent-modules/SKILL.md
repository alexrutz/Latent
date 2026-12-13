---
name: latent-modules
description: Write, check and fix modules for Latent (a ComfyUI front end): web pages it loads from the user's module folders.
metadata: { "openclaw": { "emoji": "🧩", "requires": { "env": ["LATENT_URL", "LATENT_API_KEY"] }, "primaryEnv": "LATENT_API_KEY" } }
---

# Latent modules

Use this skill when the user asks for a new screen, tool or feature **in
Latent**, or to fix one of its modules. A module is a folder with a
`latent-module.json` and a web page; Latent loads it from the user's module
folders and shows it under More.

## Setup (the user does this once)

In Latent: **Settings → Modules → API keys**, make a key with "Develop
modules" (and whatever the modules will use), then "Copy the setup for an
AI". Put the values in `~/.openclaw/openclaw.json`:

```json
{ "skills": { "entries": { "latent-modules": {
  "apiKey": "lat_…",
  "env": { "LATENT_URL": "http://192.168.1.20:6173", "LATENT_MODULES_DIR": "D:\\AI\\latent-modules" }
} } } }
```

`LATENT_MODULES_DIR` is the folder to write modules into: one of the module
folders listed in that setup text. If it is not set, ask the user which one.

## Before writing anything

Read the guide **from the user's Latent**, so it matches their version:

```bash
curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/kit/MODULES.md"
curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/kit/latent-sdk.d.ts"
curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/kit"   # lists the examples
```

Follow it exactly. The rules that matter most: everything goes through
`window.latent` (never `fetch('/api/…')`); no files from the internet —
copy libraries into the module folder; ask only for the permissions used.

To see what the user has to work with:

```bash
curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/workflows"
curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/modules"
```

## The loop

1. Write the module as a folder `$LATENT_MODULES_DIR/<id>/` (the folder name
   should match the manifest `id`).
2. Check it:
   ```bash
   curl -s -X POST -H "Authorization: Bearer $LATENT_API_KEY" -H "content-type: application/json" \
     -d "{\"path\": \"$LATENT_MODULES_DIR/<id>\"}" "$LATENT_URL/api/v1/modules/check"
   ```
   `ok: true` means it loads. Fix every problem with `"level": "error"`; each
   message says what to change. Consider the warnings.
3. Tell the user it is under **More → <name>** and ask them to try it.
4. Read what the page logged and threw while they used it:
   ```bash
   curl -s -H "Authorization: Bearer $LATENT_API_KEY" "$LATENT_URL/api/v1/modules/<id>/log"
   ```
   Fix and save: an open module page reloads by itself when its files change.

## Do not

- Do not write anywhere but the module's own folder.
- Do not put the API key into a module's files: module pages never need it.
- Do not ask for permissions the module does not use.
- Do not change or delete another module unless the user asked for it.
