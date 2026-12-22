import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

import {
  buildJoinGraph,
  extractJson,
  mediaKindOf,
  normalizeDraft,
  scriptRuntime,
  scriptShots,
  shotFrames,
  shotPrompt,
  shotTimes,
} from '@latent/shared';
import type {
  AssembleScriptResult,
  ParamValues,
  RenderScriptRequest,
  RenderScriptResult,
  Script,
  WriteScriptRequest,
} from '@latent/shared';

import { llamaClient } from '../chat/turn.js';
import type { AppContext } from './context.js';
import { queueBatch } from './generate.js';

/**
 * The script writer: a film written as scenes and shots, rendered a shot at a
 * time, and joined into one.
 *
 * Every step is a separate request on purpose. Writing is minutes of a model's
 * time and worth looking at before a GPU spends an hour on it; rendering is
 * queueing, which the queue already knows how to show; joining only makes
 * sense once every clip exists. A single "make my film" button would be all
 * three at once with no way to stop between them.
 */
export function registerScriptRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/scripts', async () => ctx.store.listScripts());

  app.post<{ Body: { title?: string; idea?: string } }>('/api/scripts', async (request) => {
    const now = Date.now();
    const body = request.body ?? {};
    const script: Script = {
      id: randomUUID(),
      title: (body.title ?? '').trim() || 'Untitled film',
      logline: '',
      idea: (body.idea ?? '').trim(),
      style: '',
      negative: 'blurry, distorted, watermark, text, jitter, flicker',
      characters: [],
      scenes: [],
      workflowId: defaultVideoWorkflow(ctx),
      finalGenerationId: null,
      createdAt: now,
      updatedAt: now,
    };
    return ctx.store.saveScript(script);
  });

  app.get<{ Params: { id: string } }>('/api/scripts/:id', async (request, reply) => {
    const script = ctx.store.getScript(request.params.id);
    if (!script) return reply.code(404).send({ error: 'Script not found' });
    return script;
  });

  /**
   * The whole document, as edited.
   *
   * Whole rather than patched: the editor holds the script and sends it back,
   * and a patch language for "the third shot of the second scene" would be a
   * second way of describing the same tree. The id and the creation time are
   * the server's, whatever was sent.
   */
  app.put<{ Params: { id: string }; Body: Script }>('/api/scripts/:id', async (request, reply) => {
    const stored = ctx.store.getScript(request.params.id);
    if (!stored) return reply.code(404).send({ error: 'Script not found' });
    const body = request.body;
    if (!body || !Array.isArray(body.scenes) || !Array.isArray(body.characters)) {
      return reply.code(400).send({ error: 'That is not a script' });
    }
    return ctx.store.saveScript({ ...body, id: stored.id, createdAt: stored.createdAt });
  });

  app.delete<{ Params: { id: string } }>('/api/scripts/:id', async (request, reply) => {
    if (!ctx.store.deleteScript(request.params.id)) {
      return reply.code(404).send({ error: 'Script not found' });
    }
    return reply.code(204).send();
  });

  /** Have the model write it, rewrite it, or write its shots' prompts. */
  app.post<{ Params: { id: string }; Body: WriteScriptRequest }>(
    '/api/scripts/:id/write',
    async (request, reply) => {
      const script = ctx.store.getScript(request.params.id);
      if (!script) return reply.code(404).send({ error: 'Script not found' });
      const body = request.body ?? ({ mode: 'draft' } as WriteScriptRequest);

      const client = llamaClient(ctx);
      if (!client) {
        return reply.code(409).send({
          error: 'No model server is set up. Add one under Settings → Servers to write with it.',
        });
      }

      const instruction = (body.instruction ?? '').trim();
      if (body.mode === 'draft' && !instruction && !script.idea) {
        return reply.code(400).send({ error: 'Say what the film is about first.' });
      }

      try {
        const { answer } = await client.complete(
          WRITER_SYSTEM,
          body.mode === 'prompts'
            ? promptsRequest(script)
            : body.mode === 'revise'
              ? reviseRequest(script, instruction)
              : draftRequest(instruction || script.idea, body.targetSeconds),
        );
        const parsed = extractJson(answer);

        let next: Script;
        if (body.mode === 'prompts') {
          next = applyPrompts(script, parsed);
        } else {
          next = normalizeDraft(parsed, script, randomUUID);
          if (body.mode === 'draft' && instruction) next.idea = instruction;
        }
        return ctx.store.saveScript(next);
      } catch (cause) {
        return reply.code(502).send({
          error: cause instanceof Error ? cause.message : 'The model could not write that.',
        });
      } finally {
        await client.close();
      }
    },
  );

  /**
   * Queue a render for each shot that needs one.
   *
   * Exactly as the Generate screen would queue it — the workflow's own last
   * values, a fresh seed — with the prompt, the negative and the length taken
   * from the shot. Each run is remembered on its shot, which is how the board
   * knows what has a clip and what is still waiting.
   */
  app.post<{ Params: { id: string }; Body: RenderScriptRequest }>(
    '/api/scripts/:id/render',
    async (request, reply): Promise<RenderScriptResult | undefined> => {
      const script = ctx.store.getScript(request.params.id);
      if (!script) {
        reply.code(404).send({ error: 'Script not found' });
        return;
      }
      const body = request.body ?? {};
      const detail = script.workflowId ? ctx.store.getWorkflow(script.workflowId) : null;
      if (!detail) {
        reply.code(400).send({ error: 'Choose the video workflow the shots are rendered with.' });
        return;
      }

      const fields = detail.schema.fields.filter((field) => !field.hidden);
      const promptField = fields.find((field) => field.role === 'prompt');
      if (!promptField) {
        reply.code(400).send({ error: `“${detail.name}” has no prompt to write a shot into.` });
        return;
      }
      const negativeField = fields.find((field) => field.role === 'negative_prompt');
      const lengthField = fields.find((field) => field.role === 'length');
      const rateField = fields.find((field) => field.role === 'frame_rate');
      const secondsField = fields.find((field) => field.role === 'seconds');

      const wanted = new Set(body.shotIds ?? []);
      const timeline = shotTimes(script);
      const finished = new Set(
        timeline
          .map(({ shot }) => shot.generationId)
          .filter((id): id is string => Boolean(id))
          .filter((id) => {
            const status = ctx.store.getGeneration(id)?.status;
            return status === 'completed' || status === 'queued' || status === 'running';
          }),
      );

      let queued = 0;
      let error: string | undefined;
      for (const { shot, scene } of timeline) {
        if (wanted.size > 0 && !wanted.has(shot.id)) continue;
        if (!body.again && shot.generationId && finished.has(shot.generationId)) continue;

        const values: ParamValues = { ...detail.lastValues };
        values[promptField.id] = shotPrompt(script, scene, shot);
        if (negativeField && script.negative.trim()) values[negativeField.id] = script.negative;
        const fps = Number((rateField && (values[rateField.id] ?? rateField.defaultValue)) || 24);
        if (lengthField) values[lengthField.id] = shotFrames(shot.duration, fps, lengthField);
        if (secondsField) values[secondsField.id] = shot.duration;

        try {
          const result = await queueBatch(ctx, {
            workflowId: detail.id,
            values,
            randomizeSeeds: true,
            lockedSeedFields: [],
            batchCount: 1,
          });
          if ('notFound' in result) {
            error = 'That workflow is gone.';
            break;
          }
          const generationId = result.generationIds[0];
          if (generationId) {
            shot.generationId = generationId;
            queued += 1;
          }
          if (result.error) {
            error = result.error;
            break;
          }
        } catch (cause) {
          error = cause instanceof Error ? cause.message : 'Could not queue that shot.';
          break;
        }
      }

      // New clips make the joined film out of date.
      if (queued > 0) script.finalGenerationId = null;
      return { script: ctx.store.saveScript(script), queued, ...(error ? { error } : {}) };
    },
  );

  /**
   * Join the finished shots into one film, in script order, as a ComfyUI run.
   *
   * Each clip is copied into ComfyUI's input folder first — where a video
   * loader can see it — under a name that belongs to this script and this
   * place in it, so joining again replaces rather than piles up.
   */
  app.post<{ Params: { id: string } }>(
    '/api/scripts/:id/assemble',
    async (request, reply): Promise<AssembleScriptResult | undefined> => {
      const script = ctx.store.getScript(request.params.id);
      if (!script) {
        reply.code(404).send({ error: 'Script not found' });
        return;
      }
      const shots = scriptShots(script);
      if (shots.length === 0) return { script, error: 'There are no shots to join.' };

      const clips: { filename: string; subfolder: string; type: string }[] = [];
      for (const [index, shot] of shots.entries()) {
        const record = shot.generationId ? ctx.store.getGeneration(shot.generationId) : null;
        const clip = record?.images.find((image) => mediaKindOf(image.filename) === 'video');
        if (!record || record.status !== 'completed' || !clip) {
          return {
            script,
            error: `Shot ${index + 1} has no finished clip yet. Render it first.`,
          };
        }
        clips.push(clip);
      }

      const names: string[] = [];
      try {
        for (const [index, clip] of clips.entries()) {
          const response = await ctx.orchestrator.client.view({
            filename: clip.filename,
            subfolder: clip.subfolder,
            type: clip.type as 'output',
          });
          if (!response.ok) throw new Error(`ComfyUI could not hand back shot ${index + 1}.`);
          const bytes = Buffer.from(await response.arrayBuffer());
          const extension = clip.filename.split('.').pop() ?? 'mp4';
          const uploaded = await ctx.orchestrator.client.uploadImage(
            bytes,
            `latent-script-${script.id.slice(0, 8)}-${String(index + 1).padStart(3, '0')}.${extension}`,
            { type: 'input', overwrite: true, contentType: `video/${extension}` },
          );
          names.push(uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name);
        }
      } catch (cause) {
        return {
          script,
          error: cause instanceof Error ? cause.message : 'Could not copy the clips to ComfyUI.',
        };
      }

      const objectInfo = await ctx.orchestrator.objectInfo().catch(() => ({}));
      const built = buildJoinGraph(names, objectInfo, {
        prefix: `Latent/${slug(script.title)}`,
      });
      if ('error' in built) return { script, error: built.error };

      try {
        const result = await ctx.orchestrator.submit({
          graph: built.graph,
          workflowId: null,
          workflowName: 'Script writer',
          title: `${script.title} — ${shots.length} shots, ${Math.round(scriptRuntime(script))} s`,
          values: {},
          seeds: {},
        });
        script.finalGenerationId = result.generationId;
        return { script: ctx.store.saveScript(script) };
      } catch (cause) {
        return {
          script,
          error: cause instanceof Error ? cause.message : 'ComfyUI refused the join.',
        };
      }
    },
  );
}

/** The newest visible workflow that ends in a video, if there is one. */
function defaultVideoWorkflow(ctx: AppContext): string | null {
  const visible = ctx.store.listWorkflows().filter((workflow) => workflow.visible);
  return (visible.find((workflow) => workflow.producesVideo) ?? null)?.id ?? null;
}

function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'film'
  );
}

/* ------------------------------------------------------------------ */
/* What the model is asked                                             */
/* ------------------------------------------------------------------ */

const FORMAT = `Answer with one JSON object and nothing else, in exactly this shape:
{
  "title": "short film title",
  "logline": "the film in one sentence",
  "style": "the visual look every shot shares: medium, lighting, palette, lens, film stock",
  "negative": "what every shot should avoid",
  "characters": [{ "name": "Mara", "look": "a woman in her thirties, short grey hair, yellow raincoat" }],
  "scenes": [
    {
      "heading": "EXT. HARBOUR – DAWN",
      "summary": "what this scene is for, one or two sentences",
      "mood": "calm | tense | joyful | melancholy | mysterious | epic | romantic | dark",
      "shots": [
        {
          "action": "what is seen happening, concretely, in the present tense",
          "size": "extreme_wide | wide | medium | close | extreme_close",
          "move": "static | pan | tilt | dolly_in | dolly_out | tracking | orbit | crane | handheld",
          "duration": 5,
          "intensity": 3,
          "dialogue": "",
          "prompt": "the full prompt for a text-to-video model for this one shot"
        }
      ]
    }
  ]
}`;

const WRITER_SYSTEM = `You are a screenwriter and director writing films that will be generated shot by shot with a text-to-video model.

Each shot becomes one separate clip of a few seconds, rendered on its own with no memory of the others, and the clips are joined in order into the film. So:
- Every shot is one continuous camera take with one clear action. No cuts inside a shot.
- Durations are between 2 and 10 seconds; most shots are 3 to 6.
- "intensity" (1 to 5) is how much is at stake in that moment; together the shots should make a clear dramatic arc.
- Each shot's "prompt" must stand completely on its own: describe the subject, every character in it by appearance (never just by name), the action, the setting, the light, the camera size and movement, and the style. 40 to 90 words, concrete and visual, no story exposition, nothing the camera cannot see.
- Keep characters, wardrobe, places and the visual style consistent from shot to shot by repeating the same descriptions.
- Dialogue is optional and short; video models cannot render speech reliably, so the story must work visually.

${FORMAT}`;

function draftRequest(idea: string, targetSeconds?: number): string {
  const seconds = targetSeconds && targetSeconds > 0 ? Math.round(targetSeconds) : 60;
  return `Write a complete short film from this idea:

${idea}

Aim for about ${seconds} seconds in total — roughly ${Math.max(3, Math.round(seconds / 5))} shots across 2 to ${Math.max(2, Math.min(8, Math.round(seconds / 15)))} scenes. Give it a beginning, a turn and an ending.`;
}

function reviseRequest(script: Script, instruction: string): string {
  return `Here is the current script as JSON:

${JSON.stringify(forModel(script), null, 1)}

Revise it as follows: ${instruction || 'tighten it and make the arc clearer'}

Keep everything the instruction does not ask to change, including the order of scenes and shots where it can stay. Answer with the whole revised script.`;
}

function promptsRequest(script: Script): string {
  return `Here is a script as JSON:

${JSON.stringify(forModel(script), null, 1)}

Write the text-to-video "prompt" for every shot, following the rules for prompts. Do not change the story.

Answer with one JSON object and nothing else:
{ "shots": [ { "id": "the shot's id", "prompt": "..." } ] }`;
}

/** The script without the bookkeeping a model has no use for. */
function forModel(script: Script) {
  return {
    title: script.title,
    logline: script.logline,
    style: script.style,
    negative: script.negative,
    characters: script.characters.map(({ name, look }) => ({ name, look })),
    scenes: script.scenes.map((scene) => ({
      heading: scene.heading,
      summary: scene.summary,
      mood: scene.mood,
      shots: scene.shots.map((shot) => ({
        id: shot.id,
        action: shot.action,
        size: shot.size,
        move: shot.move,
        duration: shot.duration,
        intensity: shot.intensity,
        dialogue: shot.dialogue,
        prompt: shot.prompt,
      })),
    })),
  };
}

function applyPrompts(script: Script, parsed: unknown): Script {
  const list = (parsed as { shots?: { id?: unknown; prompt?: unknown }[] } | null)?.shots;
  if (!Array.isArray(list)) throw new Error('The model did not answer with prompts.');
  const byId = new Map<string, string>();
  for (const entry of list) {
    if (typeof entry?.id === 'string' && typeof entry.prompt === 'string' && entry.prompt.trim()) {
      byId.set(entry.id, entry.prompt.trim());
    }
  }
  // In order, as well, for a model that copied the ids wrongly.
  const ordered = list.map((entry) =>
    typeof entry?.prompt === 'string' ? entry.prompt.trim() : '',
  );
  let index = 0;
  for (const scene of script.scenes) {
    for (const shot of scene.shots) {
      const prompt = byId.get(shot.id) ?? ordered[index] ?? '';
      if (prompt && prompt !== shot.prompt) {
        shot.prompt = prompt;
        shot.generationId = null;
      }
      index += 1;
    }
  }
  script.finalGenerationId = null;
  return script;
}
