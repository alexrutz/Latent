# Latent module kit

What is needed to write modules for Latent: screens that Latent loads from
module folders outside its own code.

- `MODULES.md` — the guide: folder, manifest, permissions, SDK, rules, the
  developer API and the write–check–fix loop. Written to be read by an AI.
- `latent-sdk.js` — the bridge a module page loads from
  `/modules/sdk/latent-sdk.js`. Served by Latent; do not copy it into modules.
- `latent-sdk.d.ts` — the exact types of `window.latent`.
- `examples/gallery-notes` — gallery reading, storage and a viewer action.
- `examples/prompt-batch` — workflows, jobs and the LLM.
- `openclaw-skill/latent-modules` — a skill for OpenClaw: copy the folder to
  `~/.openclaw/skills/latent-modules` (or `<workspace>/skills/`) and set it up
  as its SKILL.md says.

To try an example, copy its folder into a module folder (Settings → Modules
lists them; Latent's own is `../latent-modules` next to the Latent folder).
