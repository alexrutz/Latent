import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { referencePromptWriter } from '@latent/shared/fixtures';
import type {
  ChatConversationDetail,
  ChatRun,
  ParamValues,
  VideoChat,
  WorkflowDetail,
} from '@latent/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from './app.js';
import { createMockComfy } from './mock/comfy.js';
import { createMockLlama } from './mock/llama.js';

/** Working out a video in the chat, against stand-ins for ComfyUI and the model. */

let comfy: ReturnType<typeof createMockComfy>;
let comfyUrl = '';
let llama: ReturnType<typeof createMockLlama>;
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let baseUrl = '';
let dataDir = '';
let cookie = '';
let workflowId = '';
let modelId = '';

const send = (path: string, method = 'GET', body?: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

async function ask<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await send(path, method, body);
  const answer = (await response.json()) as T;
  expect(response.ok, JSON.stringify(answer)).toBe(true);
  return answer;
}

/** How readily the model asks with a dialog; `always` is what a new install has. */
async function asking(level: string): Promise<void> {
  const { chat } = await ask<{ chat: { tools: object } }>('/api/settings');
  await ask('/api/settings', 'PATCH', {
    chat: { ...chat, tools: { ...chat.tools, ask_user: level } },
  });
}

/** A conversation about a video, and what can be done with it. */
async function start() {
  const { id } = await ask<{ id: string }>('/api/chat/conversations', 'POST', { kind: 'video' });
  const at = `/api/chat/conversations/${id}`;
  const read = () => ask<ChatConversationDetail & { run: ChatRun; video: VideoChat }>(at);
  const settled = async () => {
    for (let tries = 0; tries < 400; tries += 1) {
      const chat = await read();
      if (chat.run.phase === 'idle' || chat.run.phase === 'awaiting') return chat;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Still busy');
  };
  return {
    at,
    read,
    settled,
    add: (value: string) => ask<VideoChat>(`${at}/media`, 'POST', { value }),
    say: async (content: string) => {
      await ask(`${at}/say`, 'POST', { content });
      return settled();
    },
    write: async () => {
      await ask(`${at}/prompt`, 'POST', {});
      return settled();
    },
  };
}

interface Asked {
  messages: { role: string; content: string | { type: string; text?: string }[] }[];
  tools?: { function: { name: string } }[];
}
const asked = (back = 1) => llama.requests.at(-back) as unknown as Asked;
const words = (content: Asked['messages'][number]['content']) =>
  typeof content === 'string' ? content : content.map((part) => part.text ?? '').join('\n');

beforeAll(async () => {
  comfy = createMockComfy({ stepDelayMs: 2, logLevel: 'silent' });
  comfyUrl = await comfy.listen(0);
  llama = createMockLlama();
  dataDir = mkdtempSync(join(tmpdir(), 'latent-video-chat-'));
  ({ app } = await buildApp({
    comfyUrl,
    dbPath: join(dataDir, 'test.db'),
    dataDir,
    webDir: join(dataDir, 'no-web'),
    password: null,
    logLevel: 'silent',
  }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  baseUrl = `http://127.0.0.1:${address.port}`;
  const setup = await send('/api/auth/setup', 'POST', { password: 'test-password' });
  cookie = setup.headers.get('set-cookie')?.split(';')[0] ?? '';

  modelId = (
    await ask<{ id: string }>('/api/connections', 'POST', {
      name: 'model',
      kind: 'llama',
      url: await llama.listen(0),
    })
  ).id;
  await ask(`/api/connections/${modelId}/activate`, 'POST', {});
  // A question in words stays one, except where a test is about the dialog.
  await asking('eager');
  workflowId = (
    await ask<WorkflowDetail>('/api/workflows', 'POST', {
      name: 'Long video',
      graph: referencePromptWriter,
    })
  ).id;
}, 30_000);

afterAll(async () => {
  await app?.close();
  await comfy?.close();
  await llama?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const TWO = `=== SHARED ===
people: The woman from <Picture 1>.
=== SEGMENT 1 ===
She walks to the door. Her hand lifts.
=== SEGMENT 2 ===
The handle turns.`;

describe('working out a video', () => {
  it('shows the model the media by name, and puts what is decided on the card', async () => {
    const chat = await start();
    await chat.add('output/monday/woman.png');
    const { media } = await chat.add('output/dance.mp4');
    expect(media.map((one) => [one.name, one.soundName, one.fresh])).toEqual([
      ['Picture 1', undefined, true],
      ['Video 1', 'Audio 1', true],
    ]);
    expect((await send(`${chat.at}/media`, 'POST', { value: 'output/dance.mp4' })).status).toBe(
      400,
    );

    llama.script({
      content: 'A woman in red, and somebody dancing. Is Picture 1 the one who dances?',
      toolCall: {
        name: 'update_plan',
        arguments: { seconds: '20 seconds', media: [{ name: '<Picture 1>', use: 'her face' }] },
      },
    });
    // Nothing typed: the media are what there is to say.
    const { video, messages, run } = await chat.say('');
    expect(run.phase).toBe('idle');
    expect(messages[0]!.content).toBe('Picture 1, Video 1');
    expect(video.plan.seconds).toBe(20);
    expect(video.media.map((one) => [one.use, one.fresh])).toEqual([
      ['her face', undefined],
      ['', undefined],
    ]);

    const { messages: told, tools } = asked();
    expect(tools?.map((tool) => tool.function.name)).toEqual([
      'update_plan',
      'write_text',
      'ask_user',
    ]);
    // One system turn and one of theirs: the media, the state, what was said.
    expect(told.map((message) => message.role)).toEqual(['system', 'user']);
    const parts = told[1]!.content as { type: string; text?: string }[];
    expect(parts.filter((part) => part.type === 'image_url')).toHaveLength(7);
    expect(parts.filter((part) => part.type === 'input_audio')).toHaveLength(0);
    expect(words(parts)).toContain('Audio 1: you cannot hear it.');
    expect(words(parts)).toContain('Just added: Picture 1, Video 1.');
    expect(words(parts)).toContain('Length: (open)');
    expect(parts.at(-1)!.text).toMatch(/What they say now:\n\nPicture 1, Video 1$/);
  });

  it('asks for a reply when all that came was the card', async () => {
    const chat = await start();
    llama.script(
      { toolCall: { name: 'update_plan', arguments: { place: 'A kitchen at night.' } } },
      { content: 'A kitchen, then. Who is in it?' },
    );
    const { messages, video } = await chat.say('in a kitchen, at night');
    expect(video.plan.place).toBe('A kitchen at night.');
    expect(messages.map((message) => message.content)).toContain('On the card: Place');
    expect(messages.at(-1)!.content).toBe('A kitchen, then. Who is in it?');
    expect(asked().tools?.map((tool) => tool.function.name)).toEqual(['write_text', 'ask_user']);
    expect(words(asked().messages.at(-1)!.content)).toContain('- Place: A kitchen at night.');
  });

  it('brings up the dialog after the first idea', async () => {
    const chat = await start();
    const question = { question: 'Who is in it?', options: ['An old man', 'Two sisters'] };
    const ask_user = { name: 'ask_user', arguments: { questions: [question], reason: '' } };

    // The card and the question in one answer, as Muse gives it when it may.
    llama.script({
      reasoning: 'They want a kitchen. I should ask who is in it.',
      toolCalls: [{ name: 'update_plan', arguments: { place: 'A kitchen.' } }, ask_user],
    });
    const { run, messages, video } = await chat.say('something in a kitchen');
    expect(asked()).toMatchObject({ parallel_tool_calls: true, reasoning_format: 'auto' });
    expect(video.plan.place).toBe('A kitchen.');
    expect(run).toMatchObject({ phase: 'awaiting', awaiting: messages.at(-1)!.id });
    expect(messages.at(-1)).toMatchObject({
      content: '',
      thinking: 'They want a kitchen. I should ask who is in it.',
      toolCall: { tool: 'ask_user', questions: [question] },
    });

    // Asked in words instead, it is asked for the dialog; one refusal is enough.
    await asking('always');
    try {
      llama.script(
        {
          content: 'A kitchen, good. Who is in it?',
          toolCall: { name: 'update_plan', arguments: { sound: 'Rain.' } },
        },
        { toolCall: ask_user },
      );
      expect((await chat.say('and it rains')).run.phase).toBe('awaiting');
      expect(asked()).toMatchObject({ tool_choice: { function: { name: 'ask_user' } } });

      llama.script({ content: 'And the camera?' }, { content: 'What about the camera?' });
      const last = await chat.say('go on');
      expect(last.run.phase).toBe('idle');
      expect(last.messages.at(-1)!.content).toBe('And the camera?');
    } finally {
      await asking('eager');
    }
  });

  it('tells the model which lines were written by hand', async () => {
    const chat = await start();
    const video = await ask<VideoChat>(`${chat.at}/plan`, 'PATCH', {
      camera: 'From the doorway.',
      seconds: 40,
    });
    expect(video.plan).toMatchObject({ camera: 'From the doorway.', mine: ['camera', 'seconds'] });
    llama.script({ content: 'Good.' });
    await chat.say('that is where it stands');
    // Said again in other punctuation, a line is still theirs.
    llama.script({
      content: 'And the sound?',
      toolCall: { name: 'update_plan', arguments: { camera: 'from the doorway', sound: 'Rain.' } },
    });
    const { video: after, messages } = await chat.say('and it rains');
    expect(after.plan).toMatchObject({ camera: 'From the doorway.', mine: ['camera', 'seconds'] });
    expect(messages.at(-1)!.content).toBe('On the card: Sound');
    const state = words(asked().messages.at(-1)!.content);
    expect(state).toContain('- Camera: From the doorway. (written by them)');
    expect(state).toContain('- Length: 40 seconds, made in 4 segments (written by them)');
  });

  it('writes the text with the node’s own rules, and changes only what is asked', async () => {
    const chat = await start();
    await chat.add('output/monday/woman.png');
    await ask(`${chat.at}/plan`, 'PATCH', { happens: 'She opens the door.', seconds: 20 });

    // The first try is missing a segment, and is not kept.
    llama.script({ content: TWO.split('=== SEGMENT 2')[0]! });
    const failed = await chat.write();
    expect(failed.run.error).toContain('no segment 2');
    expect(failed.video.text).toBeNull();

    llama.script({ content: `\`\`\`\n${TWO}\n\`\`\`` });
    const written = await chat.write();
    expect(written.video.text).toMatchObject({ text: TWO, seconds: 20, segments: 2 });
    expect(written.messages.at(-1)).toMatchObject({ role: 'note' });
    const [system, question] = asked().messages;
    expect(words(system!.content)).toContain('=== SEGMENT 2 ===');
    expect(words(question!.content)).toContain('What happens: She opens the door.');
    expect(words(question!.content)).toContain('The references are: <Picture 1>.');
    expect(words(question!.content)).toContain('- <Picture 1> (woman.png)');
    expect(written.messages.at(-1)!.content).not.toContain('does not use');

    // H3 would get a picture that no word explains, so that is said.
    llama.script({ content: TWO.replace('<Picture 1>', 'a photo') });
    expect((await chat.write()).messages.at(-1)!.content).toContain('It does not use Picture 1.');
    await ask(`${chat.at}/text`, 'PUT', { text: TWO });

    llama.script(
      { toolCall: { name: 'write_text', arguments: { change: 'She hesitates at the door.' } } },
      { content: '[3] Her hand lifts, and stops.' },
    );
    const changed = await chat.say('let her hesitate before she opens it');
    expect(changed.video.text).toMatchObject({
      text: TWO.replace('Her hand lifts.', 'Her hand lifts, and stops.'),
      previous: TWO,
    });
    expect(words(asked().messages[1]!.content)).toContain('[3] Her hand lifts.');
    expect(changed.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: 'Changed the text in 1 place.',
    });

    // Asked for beside the text, a change needs nobody's judgement to get there.
    llama.script({ content: '[4] It stays shut.' });
    await ask(`${chat.at}/prompt`, 'POST', { change: 'The door stays shut.' });
    const shut = await chat.settled();
    expect(shut.video.text!.text).not.toContain('The handle turns.');
    expect(shut.messages.slice(-2).map((message) => [message.role, message.content])).toEqual([
      ['user', 'The door stays shut.'],
      ['assistant', 'Changed the text in 1 place.'],
    ]);

    // And the conversation goes on, with the text in front of the model.
    llama.script({ content: 'Shall we make it?' });
    await chat.say('nice');
    expect(words(asked().messages.at(-1)!.content)).toContain('Her hand lifts, and stops.');
  });

  it('keeps the reasoning beside the text and out of it, marked or not', async () => {
    const chat = await start();
    await ask(`${chat.at}/plan`, 'PATCH', { seconds: 20 });
    const aloud = 'First, === SHARED ===\n=== SHARED ===\npeople: a man? No.';
    llama.script(
      { reasoning: 'She needs a door.', content: TWO },
      // Only its end is marked, and then some that is not marked at all.
      { endedThinking: 'Which door?', content: `${aloud}\n\n${TWO}` },
    );
    for (const thinking of ['She needs a door.', `Which door?\n\n${aloud}`]) {
      const { video, messages } = await chat.write();
      expect(video.text!.text).toBe(TWO);
      expect(messages.at(-1)).toMatchObject({ role: 'note', thinking });
    }

    // The same when it was asked for in words, and in an ordinary reply.
    llama.script(
      { toolCall: { name: 'write_text', arguments: { change: 'Slower.' } } },
      { reasoning: 'Sentence three.', content: '[3] Her hand lifts, slowly.' },
      { endedThinking: 'They are done.', content: 'Shall we make it?' },
    );
    expect((await chat.say('slower')).messages.at(-1)).toMatchObject({
      role: 'tool',
      thinking: 'Sentence three.',
    });
    expect((await chat.say('good')).messages.at(-1)).toMatchObject({
      content: 'Shall we make it?',
      thinking: 'They are done.',
    });
  });

  it('generates with the media, the length and the text, and leaves the form alone', async () => {
    const chat = await start();
    await chat.add('output/monday/first.png');
    await chat.add('input/voice.wav');
    await chat.add('output/monday/second.png');
    await chat.add('output/dance.mp4');
    const [first] = (await chat.read()).video.media;
    await ask(`${chat.at}/media/${first!.id}`, 'DELETE');

    expect((await send(`${chat.at}/generate`, 'POST', {})).status).toBe(400);
    const text = 'integrated_multimodal_description: [Shot 1] <Picture 2> hears <Audio 1>.';
    await ask(`${chat.at}/plan`, 'PATCH', { happens: 'She listens.', seconds: 8 });
    await ask(`${chat.at}/text`, 'PUT', { text });
    // To be read beforehand just as H3 gets it, with H3's own numbers.
    const { prompts } = await ask<{ prompts: string[] }>(`${chat.at}/prompts`);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('<Picture 1> hears <Audio 2>.');
    await ask(`${chat.at}/generate`, 'POST', { workflowId });

    const { messages } = await chat.read();
    expect(messages.at(-1)).toMatchObject({ role: 'note', prompt: text });
    const history = await waitForHistory(messages.at(-1)!.generationId!);
    expect(history).toMatchObject({
      prompt: 'She listens.',
      // As H3 counts: what is left of the pictures, and the clip's sound first.
      finished_text: 'integrated_multimodal_description: [Shot 1] <Picture 1> hears <Audio 2>.',
      duration: 8,
      segments: 1,
      picture_1: 'output/monday/second.png',
      picture_2: '',
      video_1: 'output/dance.mp4',
      audio_1: 'input/voice.wav',
      first_frame_as_picture: false,
    });

    const { lastValues } = await ask<WorkflowDetail>(`/api/workflows/${workflowId}`);
    expect(lastValues['1.finished_text'] ?? '').toBe('');
    expect(lastValues['1.picture_1'] ?? '').toBe('');

    // Run again from the gallery, it is the same text, and still no model is asked.
    const { values } = await ask<{ values: ParamValues }>(
      `/api/gallery/${messages.at(-1)!.generationId!}`,
    );
    const { generationIds } = await ask<{ generationIds: string[] }>('/api/generate', 'POST', {
      workflowId,
      values,
      randomizeSeeds: true,
    });
    expect((await waitForHistory(generationIds[0]!)).finished_text).toBe(history.finished_text);

    // A picture the text still speaks of cannot simply go missing.
    await ask(`${chat.at}/text`, 'PUT', { text: 'Like <Picture 1>.' });
    const refused = await send(`${chat.at}/generate`, 'POST', {});
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('Picture 1') });
  });

  it('says what is wrong with a file, and goes on without one that is gone', async () => {
    const chat = await start();
    const refused = await send(`${chat.at}/media`, 'POST', { value: 'output/missing.png' });
    expect(await refused.json()).toEqual({ error: "'output/missing.png' is not a file." });
  });

  it('sends sound to a model that hears, and nothing to one that cannot see', async () => {
    const chat = await start();
    await chat.add('output/dance.mp4');
    for (const [options, sounds, pictures] of [
      [{ hears: true }, 1, 6],
      [{ refuseImages: true }, 0, 0],
    ] as const) {
      const other = createMockLlama(options);
      try {
        const { id } = await ask<{ id: string }>('/api/connections', 'POST', {
          name: JSON.stringify(options),
          kind: 'llama',
          url: await other.listen(0),
        });
        await ask(`/api/connections/${id}/activate`, 'POST', {});
        other.script({ content: 'What is in it?' });
        const { messages } = await chat.say('look');
        expect(messages.at(-1)!.content).toBe('What is in it?');
        const sent = JSON.stringify(other.requests.at(-1));
        expect(sent.split('"input_audio":').length - 1).toBe(sounds);
        expect(sent.split('"image_url":').length - 1).toBe(pictures);
      } finally {
        await other.close();
        await ask(`/api/connections/${modelId}/activate`, 'POST', {});
      }
    }
  });

  it('is a kind of conversation only until something is said', async () => {
    const { id } = await ask<{ id: string }>('/api/chat/conversations', 'POST');
    const at = `/api/chat/conversations/${id}`;
    expect((await send(`${at}/media`, 'POST', { value: 'output/a.png' })).status).toBe(404);
    await ask(`${at}/kind`, 'POST', { kind: 'video' });
    expect(await ask<ChatConversationDetail>(at)).toMatchObject({ kind: 'video', video: {} });
    llama.script({ content: 'Hello.' });
    await ask(`${at}/say`, 'POST', { content: 'hello' });
    expect((await send(`${at}/kind`, 'POST', { kind: 'picture' })).status).toBe(409);
  });
});

/** What the Prompt Writer was given, from ComfyUI's own record of the run. */
async function waitForHistory(generationId: string): Promise<Record<string, unknown>> {
  for (let tries = 0; tries < 400; tries += 1) {
    const { promptId } = await ask<{ promptId?: string }>(`/api/gallery/${generationId}`);
    const history = (await (await fetch(`${comfyUrl}/history`)).json()) as Record<
      string,
      { prompt: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
    >;
    const run = promptId ? history[promptId] : undefined;
    if (run) return run.prompt[2]['1']!.inputs;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('The run never finished');
}
