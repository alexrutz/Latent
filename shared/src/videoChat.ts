import type { MediaKind } from './media.js';

/**
 * A conversation that works out a video.
 *
 * Three things beside the transcript, all kept on the server: the media it is
 * made from, a card of what has been decided so far, and the finished text. The
 * text is written the way comfyllama's Prompt Writer reads it, so a run started
 * from here uses it as it is and asks no model again.
 */

/** What a conversation is for. */
export type ChatKind = 'picture' | 'video';

export interface VideoMedia {
  id: string;
  kind: MediaKind;
  /** The file, as the Prompt Writer's slots hold it: `output/monday/a.png`. */
  value: string;
  /** What it is called here: "Picture 1", "Video 1", "Audio 1". */
  name: string;
  /** A clip's soundtrack is a sound of its own to H3, and has its own name. */
  soundName?: string;
  /** How long a clip or a sound is. */
  seconds?: number;
  /** What it is for, "her face and the red coat". Empty while that is open. */
  use: string;
  /** Set until the model has answered since it was added. */
  fresh?: boolean;
}

/** The lines of the card that are words. The length is a number of its own. */
export type PlanLine = 'people' | 'place' | 'camera' | 'sound' | 'happens';

export const PLAN_LINES: { key: PlanLine; label: string; hint: string }[] = [
  { key: 'happens', label: 'What happens', hint: 'She makes tea and looks out at the rain' },
  { key: 'people', label: 'People', hint: 'Who is in it, and what they look like' },
  { key: 'place', label: 'Place', hint: 'Where it is, and the light' },
  { key: 'camera', label: 'Camera', hint: 'From where, how close, how it moves' },
  { key: 'sound', label: 'Sound', hint: 'What is heard; speech or music, if any' },
];

export interface VideoPlan extends Record<PlanLine, string> {
  /** How long the video is to be, in seconds. `null` while that is open. */
  seconds: number | null;
  /** How many segments. `null` works it out from the length. */
  segments: number | null;
  /** The lines written by hand, which the model leaves alone unless told otherwise. */
  mine: (PlanLine | 'seconds')[];
}

export interface VideoText {
  text: string;
  /** What it was written for, which is what it is generated with. */
  seconds: number;
  segments: number;
  /** Frames neighbouring segments share, when the workflow says. */
  overlap?: number;
  /** The text before the last change, to compare with and go back to. */
  previous: string | null;
  /** The card and the media it was written from; see `textIsBehind`. */
  from: string;
}

export interface VideoChat {
  media: VideoMedia[];
  plan: VideoPlan;
  text: VideoText | null;
  /** The workflow it is generated with. Empty takes the first that can. */
  workflowId: string;
}

export const EMPTY_PLAN: VideoPlan = {
  people: '',
  place: '',
  camera: '',
  sound: '',
  happens: '',
  seconds: null,
  segments: null,
  mine: [],
};

export const emptyVideoChat = (): VideoChat => ({
  media: [],
  plan: { ...EMPTY_PLAN, mine: [] },
  text: null,
  workflowId: '',
});

/** How many of each kind H3 takes. */
export const MEDIA_LIMITS: Record<MediaKind, number> = { image: 9, video: 3, audio: 3 };
const NAMES: Record<MediaKind, string> = {
  image: 'Picture',
  video: 'Video',
  audio: 'Audio',
};

export const MAX_VIDEO_SECONDS = 240;
export const MAX_VIDEO_SEGMENTS = 16;
/** Used where the card leaves the length open. */
export const DEFAULT_VIDEO_SECONDS = 10;

/**
 * Names for a new medium that nothing in the conversation has had before.
 *
 * Not renumbered when one is taken out: "the coat from Picture 2" was said, and
 * has to go on meaning that picture. H3 counts without gaps, so its own numbers
 * are put in when a run starts; see `toH3Labels`.
 */
export function nameMedia(
  kind: MediaKind,
  hasSound: boolean,
  media: VideoMedia[],
  /** Everything said and written so far, where a name may live on. */
  said: string,
): Pick<VideoMedia, 'name' | 'soundName'> {
  const next = (word: string): string => {
    const taken = media.flatMap((one) => [one.name, one.soundName ?? '']).join('\n');
    const numbers = [...`${taken}\n${said}`.matchAll(new RegExp(`\\b${word} (\\d{1,2})\\b`, 'g'))];
    return `${word} ${Math.max(0, ...numbers.map((match) => Number(match[1]))) + 1}`;
  };
  return {
    name: next(NAMES[kind]),
    ...(kind === 'video' && hasSound ? { soundName: next(NAMES.audio) } : {}),
  };
}

/** The media in the order of the Prompt Writer's slots. */
export function orderedMedia(media: VideoMedia[]): VideoMedia[] {
  return (['image', 'video', 'audio'] as const).flatMap((kind) =>
    media.filter((one) => one.kind === kind),
  );
}

/** Each name used here, with the label H3 will know it by. */
export function h3Labels(media: VideoMedia[]): Map<string, string> {
  const labels = new Map<string, string>();
  const count = { image: 0, video: 0, audio: 0 };
  for (const one of orderedMedia(media)) {
    // A clip's soundtrack is counted before any sound on its own.
    if (one.soundName) labels.set(one.soundName, `Audio ${(count.audio += 1)}`);
    labels.set(one.name, `${NAMES[one.kind]} ${(count[one.kind] += 1)}`);
  }
  return labels;
}

const LABEL = /<((?:Picture|Video|Audio) \d+)>/g;

/** The text with H3's numbers in it. */
export function toH3Labels(text: string, media: VideoMedia[]): string {
  const labels = h3Labels(media);
  return text.replace(LABEL, (whole, name: string) =>
    labels.has(name) ? `<${labels.get(name)}>` : whole,
  );
}

/**
 * "Picture 1" as `<Picture 1>`, which is how a text has to say it.
 *
 * In the conversation nobody types brackets, and a model shown the bare name
 * writes it that way, or leaves it out: H3 then never learns who is meant.
 */
export function bracketNames(text: string, media: VideoMedia[]): string {
  const names = new Set(h3Labels(media).keys());
  return text.replace(/<?\b((?:Picture|Video|Audio) \d+)\b>?/g, (whole, name: string) =>
    names.has(name) ? `<${name}>` : whole,
  );
}

/** Media a text says nothing about, which H3 is then given without a word on them. */
export function unusedMedia(text: string, media: VideoMedia[]): string[] {
  return orderedMedia(media)
    .filter((one) => !text.includes(`<${one.name}>`))
    .filter((one) => !one.soundName || !text.includes(`<${one.soundName}>`))
    .map((one) => one.name);
}

/** Media the text speaks of that are not there any more. */
export function lostMedia(text: string, media: VideoMedia[]): string[] {
  const labels = h3Labels(media);
  const names = [...text.matchAll(LABEL)].map((match) => match[1]!);
  return [...new Set(names)].filter((name) => !labels.has(name));
}

/**
 * How many segments a video of this length is made of.
 *
 * One up to the fifteen seconds H3 is made for, and otherwise as few as keep
 * every one of them under it.
 */
export function segmentsFor(plan: Pick<VideoPlan, 'seconds' | 'segments'>): number {
  const seconds = plan.seconds ?? DEFAULT_VIDEO_SECONDS;
  const count = plan.segments ?? (seconds <= 15 ? 1 : Math.ceil(seconds / 13));
  return Math.max(1, Math.min(MAX_VIDEO_SEGMENTS, count));
}

/** The labels of the card's lines that nobody has decided yet. */
export function openLines(plan: VideoPlan): string[] {
  return [
    ...PLAN_LINES.filter((line) => plan[line.key].trim() === '').map((line) => line.label),
    ...(plan.seconds === null ? ['Length'] : []),
  ];
}

/** What a text is written from, as one string to compare later. */
export function planMark(video: Pick<VideoChat, 'plan' | 'media'>): string {
  const { plan } = video;
  return JSON.stringify([
    ...PLAN_LINES.map((line) => plan[line.key].trim()),
    plan.seconds,
    segmentsFor(plan),
    ...video.media.map((one) => [one.name, one.use.trim()]),
  ]);
}

/** Whether the card or the media have changed since the text was written. */
export function textIsBehind(video: VideoChat): boolean {
  return video.text !== null && video.text.from !== planMark(video);
}

/* ------------------------------------------------------------------ */
/* Reading and changing the text                                       */
/* ------------------------------------------------------------------ */

const DIVIDER = /^[ \t>*#`]*={2,}[^\n]*?(SHARED|SEGMENT[ \t]+(\d+))[^\n]*?={2,}[ \t*`]*$/i;

export interface TextPart {
  /** The dividing line as written; empty for what stands before the first. */
  line: string;
  title: string;
  body: string;
}

/** The text cut at its dividing lines, for reading and editing part by part. */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [{ line: '', title: 'The text', body: '' }];
  for (const line of text.split('\n')) {
    const match = DIVIDER.exec(line);
    if (match) {
      parts.push({
        line,
        title: match[2] ? `Segment ${match[2]}` : 'The same throughout',
        body: '',
      });
    } else {
      const last = parts[parts.length - 1]!;
      last.body += last.body === '' && last.line !== '' ? line : `\n${line}`;
    }
  }
  return parts
    .map((part) => ({ ...part, body: part.body.trim() }))
    .filter((part) => part.line !== '' || part.body !== '');
}

export function joinParts(parts: TextPart[]): string {
  return parts
    .map((part) => [part.line, part.body.trim()].filter((one) => one !== '').join('\n'))
    .join('\n\n');
}

/** A piece of the text: a numbered sentence, or what stands between two. */
interface Piece {
  text: string;
  number?: number;
}

const SECTION = /^[ \t]*[a-z][a-z_]+:[ \t]*/;
const SENTENCE = /\S[^]*?(?:[.!?…]+(?:<\/d>|["')\]”])*(?=\s|$)|$)/g;

function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let number = 0;
  text.split('\n').forEach((line, index) => {
    if (index > 0) out.push({ text: '\n' });
    if (DIVIDER.test(line)) {
      out.push({ text: line });
      return;
    }
    // A section's name is not part of what anybody wants changed.
    const from = SECTION.exec(line)?.[0].length ?? 0;
    let at = from;
    if (from > 0) out.push({ text: line.slice(0, from) });
    for (const match of line.slice(from).matchAll(SENTENCE)) {
      const start = from + match.index;
      if (start > at) out.push({ text: line.slice(at, start) });
      number += 1;
      out.push({ text: match[0], number });
      at = start + match[0].length;
    }
    if (at < line.length) out.push({ text: line.slice(at) });
  });
  return out;
}

/**
 * The text with a number before every sentence.
 *
 * What a model is shown when it is asked to change something. Asked for the
 * whole text again it rewrites all of it; asked to quote what it changes, a
 * small one misquotes. A number it can copy.
 */
export function numberSentences(text: string): string {
  return pieces(text)
    .map((piece) => (piece.number ? `[${piece.number}] ${piece.text}` : piece.text))
    .join('');
}

const NUMBERED =
  /\[(\d+)\](?:[ \t]*(?:-|–|—|to)[ \t]*\[(\d+)\])?[ \t]*|\[(\d+)[ \t]*[-–—][ \t]*(\d+)\][ \t]*/g;
const TAKEN_OUT = /^\W*(delete|remove)d?\W*$/i;

/**
 * Put a model's changes into the text, and leave every other sentence as it is.
 *
 * The answer is the sentences that change, each behind its number as it was
 * shown: `[8] Her hand stops.` Several sentences behind one number are how
 * something is added, and `[8] (delete)` takes one out. A model that writes out
 * the whole text again changes only what is really different. `null` when
 * nothing is.
 */
export function changeSentences(
  text: string,
  answer: string,
): { text: string; changes: number } | null {
  const parts = pieces(text);
  const at = new Map<number, Piece>();
  for (const piece of parts) if (piece.number) at.set(piece.number, piece);

  const said = new Map<number, string>();
  const marks = [...answer.matchAll(NUMBERED)];
  marks.forEach((mark, index) => {
    const first = Number(mark[1] ?? mark[3]);
    const last = Number(mark[2] ?? mark[4] ?? first);
    const body = answer.slice(mark.index + mark[0].length, marks[index + 1]?.index);
    // Up to an empty line, a dividing line or a section's name: what follows is
    // the frame of the text, or the model talking about what it did.
    const words: string[] = [];
    for (const line of body.split('\n')) {
      if (words.length > 0 && (line.trim() === '' || SECTION.test(line))) break;
      if (DIVIDER.test(line) || /^[ \t]*```/.test(line)) break;
      if (line.trim() !== '') words.push(line.trim());
    }
    const sentence = words.join(' ');
    if (sentence === '' || !at.has(first) || !at.has(last) || last < first) return;
    said.set(first, said.has(first) ? `${said.get(first)} ${sentence}` : sentence);
    for (let number = first + 1; number <= last; number += 1) said.set(number, '(delete)');
  });

  let changes = 0;
  for (const [number, words] of said) {
    const piece = at.get(number)!;
    const next = TAKEN_OUT.test(words) ? '' : words;
    if (next === piece.text) continue;
    piece.text = next;
    changes += 1;
  }
  if (changes === 0) return null;
  return {
    // What a sentence taken out leaves behind: two spaces, or one at an end.
    text: parts
      .map((piece) => piece.text)
      .join('')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+$/gm, ''),
    changes,
  };
}

/** Where a text begins that is one plain prompt: H3's sections, the first it has. */
const OPENINGS = [
  /^[ \t>*#`]*subject_definitions[ \t*`]*:/gim,
  /^[ \t>*#`]*(?:integrated_multimodal|detailed)_description[ \t*`]*:/gim,
];
const SHARED_LINE = /^[ \t>*#`]*={2,}[ \t]*SHARED\b[^\n]*$/gim;

/**
 * What a model wrote before the text itself, apart from the text.
 *
 * Some think aloud without marking it. The last beginning counts, as thinking
 * aloud may well try one out first.
 */
export function splitPreamble(answer: string, segments: number): { before: string; text: string } {
  for (const opening of segments > 1 ? [SHARED_LINE] : OPENINGS) {
    const at = [...answer.matchAll(opening)].at(-1)?.index;
    if (at === undefined) continue;
    return { before: answer.slice(0, at).trim(), text: answer.slice(at).trim() };
  }
  return { before: '', text: answer.trim() };
}

/** How many words, for saying how long the text is. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => /\w/.test(word)).length;
}
