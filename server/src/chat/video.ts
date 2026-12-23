import { randomUUID } from 'node:crypto';

import {
  bracketNames,
  changeSentences,
  DEFAULT_VIDEO_SECONDS,
  lostMedia,
  MEDIA_LIMITS,
  nameMedia,
  numberSentences,
  openLines,
  orderedMedia,
  PLAN_LINES,
  planMark,
  segmentsFor,
  textIsBehind,
  splitPreamble,
  toH3Labels,
  unusedMedia,
  wordCount,
} from '@latent/shared';
import type {
  ApiWorkflow,
  ChatMessage,
  ChatStreamEvent,
  ParamValues,
  UpdatePlanCall,
  VideoChat,
  VideoMedia,
  VideoPlan,
  VideoText,
} from '@latent/shared';

import { ComfyError, type ChatLook, type ChatWriter } from '../comfy/client.js';
import { queueBatch } from '../routes/generate.js';
import type { AppContext } from '../routes/context.js';
import { TOOLS, type ContentPart, type LlamaClient, type VideoTurn } from './llama.js';

/**
 * Working out a video, step by step.
 *
 * A conversation about a video goes where the talk goes. What it settles is put
 * on a card, and what the card still lacks is what the model asks about. The
 * text comes last and is written in one go, from the card, with the very
 * instructions comfyllama's Prompt Writer uses. After that only the sentences
 * somebody wants changed are written again.
 */

const WRITER = 'ReferencePromptWriter';

/* ------------------------------------------------------------------ */
/* What the model is told                                              */
/* ------------------------------------------------------------------ */

const SYSTEM = `You help someone work out a video of a few seconds to a few minutes, step by step, before anything is generated. You are talking to them on a phone, so keep replies short: a few sentences, no headings, no lists. Talk to them in their language.

## How this goes

The talk is free. They may start with a feeling, a picture, or the last second of the video, and jump about. Follow them. Offer ideas of your own, disagree when something would not work, and be concrete: "she stops with the key half in the lock" is worth more than "a moment of tension".

Beside the conversation they see a card with six lines: what happens, people, place, camera, sound, length. Whenever something about one of them is decided, by them or because they liked an idea of yours, call \`update_plan\` with that line, complete and in their language, keeping what it already said and still holds. Only what is decided goes on the card, never what you merely suggest. Say your reply in words in the same answer as the call.

The state of the card comes with every message. Ask about what is still open, the most important thing first and one or two things at a time. After their first idea there is nearly always something to ask. If they leave something to you, decide it and put it on the card. Lines marked as written by them stay as they are unless they ask for a change.

## Reference media

They can add pictures, clips and sounds. Each has a name, such as Picture 1 or Video 1, and you always use that name. A clip is shown to you as some of its frames, in order. When one is new, say in a sentence what you see in it and ask what it is for: the person, the clothes, the place, the look, only the movement, the first frame, the voice? Once that is clear, put it on the card with \`update_plan\` under \`media\`. Never claim to have seen or heard what was not shown to you.

## What makes a good video here

One place, one activity, and people who are busy with it. Real life is slow: in ten seconds somebody fills a kettle, and no more. Small, specific movements look real; many events in a short time do not. If they want more than fits their length, say so, and offer a longer video or fewer events. The video is one continuous take of up to a few minutes. Unless they say otherwise, nobody speaks and there is no music.

## The text

The video is made from a long text, and writing it is a separate step. Never write it into the conversation. When they say it is time, in whatever words, call \`write_text\`. When the card has no open lines left, tell them that it can be written, and wait for their word. Once there is a text, and they want something about it changed, call \`write_text\` with \`change\`: exactly what should be different and where, in English. Only the sentences concerned are then written again. If the change also makes a line on the card wrong, mention that the card should change too.`;

/** Only where there is a tool to ask with. */
const ASKING = `

## Asking

Ask with \`ask_user\`, not in your reply: the question then comes with answers to tap. The answers are where your ideas go, two to four that are concrete and really different, such as "by the window, before sunrise" or "in the cellar under one bulb". Update the card and ask in the same answer when there is reason for both.`;

const PLAN_TOOL = {
  type: 'function',
  function: {
    name: 'update_plan',
    description:
      'Put what has been decided on the card. Only the lines that change; each one complete, ' +
      'as it replaces what the line said before.',
    parameters: {
      type: 'object',
      properties: {
        happens: {
          type: 'string',
          description: 'What happens, from the first second to the last.',
        },
        people: { type: 'string', description: 'Who is in it: looks, age, clothes.' },
        place: { type: 'string', description: 'Where it is, what is in it, and the light.' },
        camera: {
          type: 'string',
          description: 'From where it is filmed, how close, how it moves.',
        },
        sound: { type: 'string', description: 'What is heard. Spoken words, word for word.' },
        seconds: { type: 'number', description: 'How long the video is, in seconds.' },
        media: {
          type: 'array',
          description: 'What reference media are for, once that is clear.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Its name, such as "Picture 1".' },
              use: { type: 'string', description: 'What to take from it, in a few words.' },
            },
            required: ['name', 'use'],
          },
        },
      },
    },
  },
};

const WRITE_TOOL = {
  type: 'function',
  function: {
    name: 'write_text',
    description:
      'Have the text of the video written from the card, when they have said that it is time. ' +
      'With `change`, only what it names is changed in the text there is.',
    parameters: {
      type: 'object',
      properties: {
        change: {
          type: 'string',
          description:
            'What should be different and where, in English. Leave it out for a new text.',
        },
      },
    },
  },
};

const EDITOR = `You change the text a video is generated from. You get the text with a number in square brackets before every sentence, and what somebody wants different.

Change only that. Every sentence you do not name stays as it is, word for word. Look for all the places it touches: what somebody holds, where they stand, a sound that belongs to the movement. The text goes on being one continuous description: a new movement needs its beginning and its end, and what follows has to fit it. Keep the style and the level of detail of the sentences around it, in English, except for words that are spoken. Say what is there and never what is not: a thing named is a thing shown, so "she stops humming" becomes "her lips are closed and relaxed". A camera movement is written in the video model's words, such as "the camera pushes in with small amplitude at slow speed". Names such as <Picture 1> and <Subject 1> stay in angle brackets.`;

/**
 * After the text and the wish: said before them, a small model has forgotten it.
 * Without numbers in the examples, because it takes those for the answer.
 */
const EDIT_FORMAT = `Answer with nothing but the sentences that change, each on a line of its own, with the number it has in the text in front:
[number] The new sentence in place of the old one.

To add something, write the sentence it comes after under its number, and the new sentences behind it on the same line. To take a sentence out, write (delete) behind its number. Leave out every sentence that stays as it is.`;

const cardLine = (plan: VideoPlan, key: keyof VideoPlan, label: string, value: string): string =>
  `- ${label}: ${value || '(open)'}${value && plan.mine.includes(key as never) ? ' (written by them)' : ''}`;

function card(video: VideoChat): string {
  const { plan } = video;
  const count = segmentsFor(plan);
  return [
    ...PLAN_LINES.map((line) => cardLine(plan, line.key, line.label, plan[line.key].trim())),
    cardLine(
      plan,
      'seconds',
      'Length',
      plan.seconds === null
        ? ''
        : `${plan.seconds} seconds${count > 1 ? `, made in ${count} segments` : ''}`,
    ),
  ].join('\n');
}

function mediaList(video: VideoChat): string {
  return orderedMedia(video.media)
    .map((one) => {
      const about = [
        fileName(one),
        one.seconds ? `${one.seconds} seconds long` : '',
        one.soundName ? `its sound is ${one.soundName}` : '',
      ].filter(Boolean);
      return `- ${one.name} (${about.join(', ')}): ${one.use || 'what it is for is open'}`;
    })
    .join('\n');
}

const fileName = (one: VideoMedia): string => one.value.split('/').pop() ?? one.value;

/** Everything beside the transcript, as it stands right now. */
export function videoState(video: VideoChat): string {
  const fresh = video.media.filter((one) => one.fresh).map((one) => one.name);
  const open = openLines(video.plan);
  const lines = ['[Not said by them: how things stand.]', 'The card:', card(video)];
  lines.push(
    video.media.length > 0 ? `Reference media:\n${mediaList(video)}` : 'No reference media.',
  );
  if (fresh.length > 0) {
    lines.push(`Just added: ${fresh.join(', ')}. Say what you see and ask what it is for.`);
  }
  const unused = video.media.filter((one) => !one.use && !one.fresh).map((one) => one.name);
  if (unused.length > 0) {
    lines.push(
      `Not on the card yet: what ${unused.join(' and ')} ${unused.length > 1 ? 'are' : 'is'} for. If they have said so, put it there under \`media\`.`,
    );
  }
  if (!video.text) {
    lines.push(
      open.length > 0
        ? `The text is not written yet. Still open: ${open.join(', ')}.`
        : 'The text is not written yet, and the card has no open lines.',
    );
  } else {
    lines.push(
      `The text is written:\n"""\n${video.text.text}\n"""`,
      'When they want something in the video to be different now, that has to be changed in this text: ' +
        'call `write_text` and say in `change` what should be different and where. Do it at once when it is clear, without asking back. The card alone changes nothing.',
    );
    if (textIsBehind(video)) {
      lines.push('The card has changed since the text was written, and the text does not know it.');
    }
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Showing it the media                                                */
/* ------------------------------------------------------------------ */

const PICTURE_SIZE = 768;
/** Smaller than a picture: a clip is several, and what matters is what moves. */
const FRAME_SIZE = 512;
const CLIP_FRAMES = 6;

/** Media as they were last looked at; they go with every turn and do not change. */
const looks = new Map<string, ChatLook>();
const LOOKS_KEPT = 24;

async function lookAt(ctx: AppContext, one: VideoMedia, sound: boolean): Promise<ChatLook> {
  const key = `${one.id}:${sound}`;
  const held = looks.get(key);
  if (held) return held;
  const seen = await ctx.orchestrator.client.chatLook({
    reference: one.value,
    frames: CLIP_FRAMES,
    size: one.kind === 'image' ? PICTURE_SIZE : FRAME_SIZE,
    ...(sound ? { sound: '1' } : {}),
  });
  looks.set(key, seen);
  while (looks.size > LOOKS_KEPT) looks.delete(looks.keys().next().value!);
  return seen;
}

/** The media as pieces of a message, each after its name. */
async function mediaParts(
  ctx: AppContext,
  client: LlamaClient,
  media: VideoMedia[],
): Promise<ContentPart[]> {
  if (media.length === 0) return [];
  const say = (text: string): ContentPart => ({ type: 'text', text });
  const hears =
    media.some((one) => one.kind === 'audio' || one.soundName) && (await client.hears());

  const parts: ContentPart[] = [say('The reference media, each after its name.')];
  for (const one of orderedMedia(media)) {
    const seen = await lookAt(ctx, one, hears).catch(() => null);
    if (!seen) {
      parts.push(say(`${one.name}: the file could not be opened, so you have not seen it.`));
      continue;
    }
    if (one.kind !== 'audio') {
      parts.push(say(one.kind === 'video' ? `${one.name}, frames in order:` : `${one.name}:`));
      parts.push(...seen.pictures.map((url) => ({ type: 'image_url', image_url: { url } })));
    }
    const sound = one.kind === 'audio' ? one.name : one.soundName;
    if (!sound) continue;
    if (seen.sound) {
      parts.push(say(`${sound}:`));
      parts.push({ type: 'input_audio', input_audio: { data: seen.sound, format: 'wav' } });
    } else {
      parts.push(say(`${sound}: you cannot hear it. Ask them what is in it.`));
    }
  }
  return parts;
}

/** The same without anything to look at, for a server that takes no pictures. */
export function withoutMedia(parts: ContentPart[]): ContentPart[] {
  return parts.length === 0
    ? []
    : [
        {
          type: 'text',
          text: 'There are reference media, but you cannot see or hear them. Say so, and ask what is in them.',
        },
      ];
}

export async function videoTurn(
  ctx: AppContext,
  client: LlamaClient,
  chatId: string,
  /** The card was just updated: a second go at it would be another round of the same. */
  withoutPlan: boolean,
): Promise<VideoTurn> {
  const video = ctx.store.getVideoChat(chatId);
  const asks =
    ctx.store.getSettings().chat.tools.ask_user === 'off'
      ? []
      : TOOLS.filter((tool) => tool.function.name === 'ask_user');
  return {
    system: SYSTEM + (asks.length > 0 ? ASKING : ''),
    tools: [...(withoutPlan ? [] : [PLAN_TOOL]), WRITE_TOOL, ...asks],
    media: await mediaParts(ctx, client, video.media),
    state: videoState(video),
  };
}

/** Whether two lines say the same: a model repeats them with a full stop, or without. */
const same = (one: string, other: string): boolean => {
  const bare = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return bare(one) === bare(other);
};

/**
 * Put on the card what the model says has been decided.
 *
 * Gives back the call with only what is new in it. A small model sends every
 * line again with one of them changed, and a line that was written by hand must
 * not stop being so because it was repeated.
 */
export function applyPlan<Call extends UpdatePlanCall>(
  ctx: AppContext,
  chatId: string,
  call: Call,
): Call {
  const news: Call = { ...call };
  ctx.store.updateVideoChat(chatId, (video) => {
    const plan = { ...video.plan };
    for (const { key } of PLAN_LINES) {
      const said = call[key];
      if (!said || same(said, plan[key])) {
        delete news[key];
        continue;
      }
      plan[key] = said;
      plan.mine = plan.mine.filter((line) => line !== key);
    }
    if (call.seconds && call.seconds !== plan.seconds) {
      plan.seconds = call.seconds;
      // A number of segments chosen for another length does not fit this one.
      plan.segments = null;
      plan.mine = plan.mine.filter((line) => line !== 'seconds');
    } else {
      delete news.seconds;
    }
    const uses = new Map(call.media?.map((one) => [one.name.toLowerCase(), one.use]));
    const media = video.media.map((one) => ({
      ...one,
      use: uses.get(one.name.toLowerCase()) ?? one.use,
    }));
    const said = media.filter((one, index) => !same(one.use, video.media[index]!.use));
    if (said.length > 0) news.media = said.map(({ name, use }) => ({ name, use }));
    else delete news.media;
    return { ...video, plan, media };
  });
  return news;
}

/** The same as a line in the transcript. */
export function onTheCard(call: UpdatePlanCall): string {
  const lines = [
    ...PLAN_LINES.filter((line) => call[line.key]).map((line) => line.label),
    ...(call.seconds ? ['Length'] : []),
    ...(call.media ?? []).map((one) => one.name),
  ];
  return lines.length > 0 ? `On the card: ${lines.join(', ')}` : 'The card stays as it is.';
}

/** The model has answered, so nothing is new to it any more. */
export function mediaSeen(ctx: AppContext, chatId: string): void {
  ctx.store.updateVideoChat(chatId, (video) => ({
    ...video,
    media: video.media.map(({ fresh: _fresh, ...one }) => one),
  }));
}

/* ------------------------------------------------------------------ */
/* Media in and out                                                    */
/* ------------------------------------------------------------------ */

/** What ComfyUI said, in words that say what to do about it. */
function comfyTrouble(error: unknown): string {
  if (error instanceof ComfyError && error.status === 405) return OUTDATED;
  if (error instanceof ComfyError && error.status) {
    const said = (error.detail as { error?: unknown } | undefined)?.error;
    // comfyllama's own 404 has a reason with it; one without is a missing route.
    if (typeof said === 'string' && said !== '') return said;
    return error.status === 404 ? OUTDATED : error.message;
  }
  return 'ComfyUI is not answering. Start it and try again.';
}

const OUTDATED =
  'comfyllama on the ComfyUI machine is missing or too old for this. Update it, then restart ComfyUI.';

export async function addMedia(
  ctx: AppContext,
  chatId: string,
  value: string,
): Promise<{ error?: string }> {
  let seen: ChatLook;
  try {
    seen = await ctx.orchestrator.client.chatLook({ reference: value, frames: 1, size: 64 });
  } catch (error) {
    return { error: comfyTrouble(error) };
  }

  const messages = ctx.store.getChat(chatId)?.messages ?? [];
  let error = '';
  ctx.store.updateVideoChat(chatId, (video) => {
    if (video.media.some((one) => one.value === value)) {
      error = 'That is already there.';
    } else if (
      video.media.filter((one) => one.kind === seen.kind).length >= MEDIA_LIMITS[seen.kind]
    ) {
      const what = { image: 'pictures', video: 'clips', audio: 'sounds' }[seen.kind];
      error = `H3 takes up to ${MEDIA_LIMITS[seen.kind]} ${what}. Take one out first.`;
    }
    if (error) return video;
    const said = [
      ...messages.map((message) => `${message.content}\n${JSON.stringify(message.toolCall ?? '')}`),
      ...PLAN_LINES.map((line) => video.plan[line.key]),
      video.text?.text ?? '',
    ].join('\n');
    return {
      ...video,
      media: [
        ...video.media,
        {
          id: randomUUID(),
          kind: seen.kind,
          value,
          ...nameMedia(seen.kind, seen.hasSound, video.media, said),
          ...(seen.seconds ? { seconds: seen.seconds } : {}),
          use: '',
          fresh: true,
        },
      ],
    };
  });
  return error ? { error } : {};
}

/* ------------------------------------------------------------------ */
/* The text                                                            */
/* ------------------------------------------------------------------ */

interface Target {
  workflowId: string;
  nodeId: string;
  graph: ApiWorkflow;
  values: ParamValues;
}

/** The workflows a video can be made with: those with a Prompt Writer. */
export function videoWorkflows(ctx: AppContext): { id: string; name: string }[] {
  return ctx.store.workflowsWithNode(WRITER);
}

function writerNode(graph: ApiWorkflow | undefined): string | null {
  return Object.entries(graph ?? {}).find(([, node]) => node.class_type === WRITER)?.[0] ?? null;
}

function targetOf(ctx: AppContext, wanted: string): Target | null {
  const able = videoWorkflows(ctx);
  const id = able.find((one) => one.id === wanted)?.id ?? able[0]?.id;
  const detail = id ? ctx.store.getWorkflow(id) : null;
  const nodeId = writerNode(detail?.graph);
  if (!detail || !nodeId) return null;
  return { workflowId: detail.id, nodeId, graph: detail.graph, values: detail.lastValues };
}

/** One of the Prompt Writer's settings, as the form has it or as it was saved. */
function setting(target: Target | null, input: string): unknown {
  if (!target) return undefined;
  const value =
    target.values[`${target.nodeId}.${input}`] ?? target.graph[target.nodeId]?.inputs?.[input];
  return Array.isArray(value) ? undefined : value;
}

/** What the Prompt Writer would tell a model, or what is missing in a text. */
function askWriter(
  ctx: AppContext,
  video: VideoChat,
  made: Pick<VideoText, 'seconds' | 'segments' | 'overlap'>,
  text?: string,
): Promise<ChatWriter> {
  const system = setting(targetOf(ctx, video.workflowId), 'system');
  return ctx.orchestrator.client.chatWriter({
    duration: made.seconds,
    segments: made.segments,
    ...(made.overlap === undefined ? {} : { overlap: made.overlap }),
    ...(typeof system === 'string' ? { system } : {}),
    references: orderedMedia(video.media).map((one) => ({
      label: `<${one.name}>`,
      ...(one.soundName ? { soundLabel: `<${one.soundName}>` } : {}),
    })),
    ...(text ? { text } : {}),
  });
}

/**
 * The prompts the video model is given for the text as it is, one per segment.
 *
 * For several segments the text is one running description, and comfyllama
 * makes the prompts from it. This is what they come to, in H3's own layout and
 * with the numbers H3 counts with.
 */
export async function finalPrompts(
  ctx: AppContext,
  chatId: string,
): Promise<{ prompts?: string[]; error?: string }> {
  const video = ctx.store.getVideoChat(chatId);
  if (!video.text) return { error: 'There is no text yet.' };
  try {
    const { prompts, missing } = await askWriter(
      ctx,
      video,
      video.text,
      toH3Labels(video.text.text, video.media),
    );
    if (missing.length > 0) return { error: `The text has no ${missing.join(' and ')}.` };
    return prompts ? { prompts } : { error: OUTDATED };
  } catch (error) {
    return { error: comfyTrouble(error) };
  }
}

/** Enough of a conversation to write from; the card has the rest. */
const SAID_LIMIT = 16_000;

function whatWasSaid(messages: ChatMessage[]): string {
  const said = messages
    .filter((message) => message.content.trim() !== '')
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => `${message.role === 'user' ? 'They' : 'You'}: ${message.content.trim()}`)
    .join('\n');
  return said.length > SAID_LIMIT ? `…${said.slice(-SAID_LIMIT)}` : said;
}

export interface WriteOptions {
  /** What to change in the text there is. Empty writes a new one. */
  change: string;
  signal: AbortSignal;
  emit: (event: ChatStreamEvent) => void;
}

/**
 * Write the text, or the part of it that is to be different.
 *
 * Gives back a sentence about what was done, and what the model thought on the
 * way. Throws with a sentence fit to show.
 */
export async function writeText(
  ctx: AppContext,
  client: LlamaClient,
  chatId: string,
  options: WriteOptions,
): Promise<{ summary: string; thinking: string }> {
  const chat = ctx.store.getChat(chatId);
  if (!chat) throw new Error('No such conversation');
  const video = ctx.store.getVideoChat(chatId);
  const media = (await mediaParts(ctx, client, video.media)).map((part) =>
    part.text ? { ...part, text: bracketNames(part.text, video.media) } : part,
  );
  const ask = async (system: string, asked: string[]) => {
    const question = bracketNames(asked.filter(Boolean).join('\n\n'), video.media);
    return withRetry(media, (parts) =>
      client.complete(
        system,
        parts.length > 0 ? [...parts, { type: 'text', text: question }] : question,
        {
          signal: options.signal,
          emit: options.emit,
        },
      ),
    );
  };

  /** What the Prompt Writer would miss in it. Unasked, it is the node that says so. */
  const lacks = (text: string, made: Pick<VideoText, 'seconds' | 'segments' | 'overlap'>) =>
    askWriter(ctx, video, made, text).catch(() => ({ missing: [] as string[] }));

  if (options.change && video.text) {
    const { text } = video.text;
    const { answer, thinking } = await ask(EDITOR, [
      `THE CARD\n${card(video)}`,
      video.media.length > 0 ? `REFERENCE MEDIA\n${mediaList(video)}` : '',
      `THE TEXT\n${numberSentences(text)}`,
      `WHAT SHOULD BE DIFFERENT\n${options.change}`,
      EDIT_FORMAT,
    ]);
    const done = changeSentences(text, answer);
    if (!done)
      throw new Error('The model named no sentence to change. Say again what should be different.');
    const { missing } = await lacks(done.text, video.text);
    if (missing.length > 0) {
      throw new Error(
        `That change would leave the text without ${missing.join(' and ')}. Nothing was changed.`,
      );
    }
    saveText(ctx, chatId, done.text, planMark(video));
    return {
      summary: `Changed the text in ${done.changes} place${done.changes === 1 ? '' : 's'}.`,
      thinking,
    };
  }

  const overlap = Number(setting(targetOf(ctx, video.workflowId), 'overlap') ?? Number.NaN);
  const made = {
    seconds: video.plan.seconds ?? DEFAULT_VIDEO_SECONDS,
    segments: segmentsFor(video.plan),
    ...(Number.isFinite(overlap) ? { overlap } : {}),
  };
  let writer: ChatWriter;
  try {
    writer = await askWriter(ctx, video, made);
  } catch (error) {
    throw new Error(comfyTrouble(error));
  }

  const said = whatWasSaid(chat.messages);
  const { answer, thinking } = await ask(writer.system, [
    'The idea has been worked out in a conversation. This is what was decided:',
    // Its own length is the wish; what the segments come to is in the facts.
    PLAN_LINES.filter((line) => video.plan[line.key].trim() !== '')
      .map((line) => `- ${line.label}: ${video.plan[line.key].trim()}`)
      .join('\n') || '- Nothing yet: choose something that fits the references.',
    video.media.length > 0
      ? `What each reference is for:\n${mediaList(video)}\nEvery one of them has to appear in the text by its label, in angle brackets, where what is taken from it is described.`
      : '',
    said
      ? `The conversation, for details that are not in the list. Where the two differ, the list is right:\n"""\n${said}\n"""`
      : '',
    writer.facts,
    'What was left open is yours to choose. Write in English, whatever language the conversation is in, except for words that are spoken or can be read.',
  ]);

  const { before, text: written } = splitPreamble(
    answer.replace(/^[ \t]*```[\w-]*[ \t]*$\n?/gm, ''),
    made.segments,
  );
  const text = bracketNames(written, video.media);
  const { missing } = await lacks(text || ' ', made);
  if (text === '' || missing.length > 0) {
    throw new Error(
      text === ''
        ? 'The model wrote nothing. Try again.'
        : `The model's text has no ${missing.join(' and no ').replace(/no the/g, 'no')}. Try again; if it breaks off every time, the model server's context is too small.`,
    );
  }
  ctx.store.updateVideoChat(chatId, (now) => ({
    ...now,
    // From what the model was shown: a card changed since then is ahead of it.
    text: { text, ...made, previous: now.text?.text ?? null, from: planMark(video) },
  }));
  const unused = unusedMedia(text, video.media);
  return {
    summary: `Wrote the text: ${wordCount(text)} words, ${writer.about}.${
      unused.length > 0 ? ` It does not use ${unused.join(' and ')}.` : ''
    }`,
    thinking: [thinking.trim(), before].filter(Boolean).join('\n\n'),
  };
}

/** Try with the media, and once more without if the server takes none. */
async function withRetry<Answer>(
  media: ContentPart[],
  ask: (parts: ContentPart[]) => Promise<Answer>,
): Promise<Answer> {
  try {
    return await ask(media);
  } catch (error) {
    if (media.length === 0 || !refusesMedia(error)) throw error;
    return ask([]);
  }
}

/** A model server's way of saying that its model has no eyes or ears. */
export function refusesMedia(error: unknown): boolean {
  return error instanceof Error && /image|audio|mmproj|multimodal|vision/i.test(error.message);
}

/** A text changed by hand or by the model, with the one before it kept. */
export function saveText(
  ctx: AppContext,
  chatId: string,
  text: string,
  /** The card it goes with now; without it, the one it was written from. */
  from?: string,
): VideoChat {
  return ctx.store.updateVideoChat(chatId, (video) => {
    const made = video.text ?? {
      seconds: video.plan.seconds ?? DEFAULT_VIDEO_SECONDS,
      segments: segmentsFor(video.plan),
      from: planMark(video),
    };
    if (text.trim() === '') return { ...video, text: null };
    if (video.text?.text === text) return video;
    // A length it was not written for is not put right by changing a sentence.
    const fits =
      made.segments === segmentsFor(video.plan) &&
      made.seconds === (video.plan.seconds ?? DEFAULT_VIDEO_SECONDS);
    return {
      ...video,
      text: {
        ...made,
        text,
        previous: video.text?.text ?? null,
        from: from && fits ? from : made.from,
      },
    };
  });
}

/* ------------------------------------------------------------------ */
/* Making it                                                           */
/* ------------------------------------------------------------------ */

const SLOT_NAMES = { image: 'picture', video: 'video', audio: 'audio' } as const;

/**
 * Queue the video: media, length, segments and text, in the workflow's own form.
 *
 * Everything else, the size and the sampling, is as the workflow was last run.
 * The form itself is left alone. It would otherwise come back filled with this
 * conversation's text, and the next idea typed into it would do nothing.
 */
export async function generateVideo(
  ctx: AppContext,
  chatId: string,
  wanted?: string,
): Promise<{ generationId?: string; error?: string }> {
  const video = ctx.store.getVideoChat(chatId);
  const { text } = video;
  if (!text) return { error: 'There is no text yet. Have it written first.' };

  const lost = lostMedia(text.text, video.media);
  if (lost.length > 0) {
    return {
      error: `The text speaks of ${lost.join(' and ')}, which you have taken out. Have the text changed, or add it again.`,
    };
  }

  const target = targetOf(ctx, wanted || video.workflowId);
  if (!target) {
    return {
      error: 'No workflow has a Prompt Writer in it. Import one that does under Workflows.',
    };
  }
  const known = await ctx.orchestrator.objectInfo().catch(() => null);
  if (!known) return { error: 'ComfyUI is not answering. Start it and try again.' };
  const inputs = known[WRITER]?.input;
  // An older node ignores what it does not know, and would ask its own model.
  if (!inputs?.optional?.finished_text) return { error: OUTDATED };

  const set: Record<string, string | number | boolean> = {
    // What the result is called in the gallery. The node reads the text.
    prompt: video.plan.happens.trim() || 'Worked out in the chat',
    finished_text: toH3Labels(text.text, video.media),
    duration: text.seconds,
    segments: text.segments,
    // The names were given without it, and a picture nobody chose would shift them.
    first_frame_as_picture: false,
    ...(text.overlap === undefined ? {} : { overlap: text.overlap }),
  };
  for (const kind of ['image', 'video', 'audio'] as const) {
    const files = video.media.filter((one) => one.kind === kind);
    for (let slot = 1; slot <= MEDIA_LIMITS[kind]; slot += 1) {
      set[`${SLOT_NAMES[kind]}_${slot}`] = files[slot - 1]?.value ?? '';
      set[`use_${SLOT_NAMES[kind]}_${slot}`] = true;
    }
  }

  const values: ParamValues = { ...target.values };
  for (const [input, value] of Object.entries(set)) values[`${target.nodeId}.${input}`] = value;

  try {
    const queued = await queueBatch(
      ctx,
      {
        workflowId: target.workflowId,
        values,
        randomizeSeeds: true,
        lockedSeedFields: [],
        batchCount: 1,
      },
      // Into the graph as well: a workflow imported before an input existed, or
      // with one of them wired up, has no field that could carry it.
      { inputs: { [target.nodeId]: set }, remember: false },
    );
    if ('notFound' in queued) return { error: 'That workflow is gone.' };
    const generationId = queued.generationIds[0];
    if (!generationId) return { error: queued.error ?? 'Could not queue that.' };
    ctx.store.insertChatMessage(chatId, {
      id: randomUUID(),
      role: 'note',
      content: `Generating the video: ${text.seconds} seconds${
        text.segments > 1 ? ` in ${text.segments} segments` : ''
      }`,
      generationId,
      prompt: text.text,
      createdAt: Date.now(),
    });
    return { generationId };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not queue that.' };
  }
}
