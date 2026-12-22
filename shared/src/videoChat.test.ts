import { describe, expect, it } from 'vitest';

import {
  bracketNames,
  changeSentences,
  emptyVideoChat,
  h3Labels,
  joinParts,
  lostMedia,
  nameMedia,
  numberSentences,
  openLines,
  planMark,
  splitPreamble,
  segmentsFor,
  textIsBehind,
  textParts,
  toH3Labels,
  unusedMedia,
  type VideoMedia,
} from './videoChat.js';

const medium = (kind: VideoMedia['kind'], name: string, soundName?: string): VideoMedia => ({
  id: name,
  kind,
  name,
  value: `input/${name}`,
  use: '',
  ...(soundName ? { soundName } : {}),
});

describe('what media are called', () => {
  it('counts each kind, and a soundtrack as a sound', () => {
    const media: VideoMedia[] = [];
    expect(nameMedia('image', false, media, '')).toEqual({ name: 'Picture 1' });
    expect(nameMedia('video', true, media, '')).toEqual({ name: 'Video 1', soundName: 'Audio 1' });
    media.push(medium('video', 'Video 1', 'Audio 1'));
    expect(nameMedia('audio', true, media, '')).toEqual({ name: 'Audio 2' });
  });

  it('never gives a name to a second file', () => {
    // Picture 2 was taken out, and the conversation still speaks of it.
    const media = [medium('image', 'Picture 1')];
    expect(nameMedia('image', false, media, 'The coat from Picture 2.').name).toBe('Picture 3');
  });

  it('puts in the numbers H3 counts with', () => {
    // Added after the sound, and still counted before it.
    const media = [
      medium('image', 'Picture 1'),
      medium('audio', 'Audio 1'),
      medium('image', 'Picture 3'),
      medium('video', 'Video 1', 'Audio 2'),
    ];
    expect(Object.fromEntries(h3Labels(media))).toEqual({
      'Picture 1': 'Picture 1',
      'Picture 3': 'Picture 2',
      'Video 1': 'Video 1',
      'Audio 2': 'Audio 1',
      'Audio 1': 'Audio 2',
    });
    const text = '<Picture 3> hears <Audio 1>, then <Audio 2>. <Picture 2> is gone.';
    expect(toH3Labels(text, media)).toBe(
      '<Picture 2> hears <Audio 2>, then <Audio 1>. <Picture 2> is gone.',
    );
    expect(lostMedia(text, media)).toEqual(['Picture 2']);
    // A clip counts as used when its sound is.
    expect(unusedMedia(text, media)).toEqual(['Picture 1']);
  });

  it('writes names the way a text needs them', () => {
    const media = [medium('image', 'Picture 1')];
    expect(bracketNames('Picture 1, <Picture 1> and Picture 12.', media)).toBe(
      '<Picture 1>, <Picture 1> and Picture 12.',
    );
  });
});

describe('the card', () => {
  it('knows what is open and when the text is behind it', () => {
    const video = emptyVideoChat();
    expect(openLines(video.plan)).toHaveLength(6);
    video.plan.happens = 'She makes tea.';
    video.plan.seconds = 20;
    expect(openLines(video.plan)).toEqual(['People', 'Place', 'Camera', 'Sound']);

    video.text = { text: 'x', seconds: 20, segments: 2, previous: null, from: planMark(video) };
    expect(textIsBehind(video)).toBe(false);
    video.plan.happens = 'She makes coffee.';
    expect(textIsBehind(video)).toBe(true);
  });

  it('keeps every segment within what H3 is made for', () => {
    const count = (seconds: number | null, segments: number | null = null) =>
      segmentsFor({ seconds, segments });
    expect([count(null), count(15), count(16), count(30), count(60), count(240)]).toEqual([
      1, 1, 2, 3, 5, 16,
    ]);
    expect(count(8, 3)).toBe(3);
  });
});

const TEXT = `=== SHARED ===
people: A woman in a blue sweater. She is about thirty.
non_diegetic_music: N/A

=== SEGMENT 1 ===
The woman walks to the door. She says <d>[English] Hello. Anyone?</d> and waits. Her hand lifts…
=== SEGMENT 2 ===
The hand turns the handle.`;

describe('changing only what was asked', () => {
  it('numbers sentences, not dividers or section names', () => {
    expect(numberSentences(TEXT)).toBe(`=== SHARED ===
people: [1] A woman in a blue sweater. [2] She is about thirty.
non_diegetic_music: [3] N/A

=== SEGMENT 1 ===
[4] The woman walks to the door. [5] She says <d>[English] Hello. [6] Anyone?</d> [7] and waits. [8] Her hand lifts…
=== SEGMENT 2 ===
[9] The hand turns the handle.`);
  });

  it('leaves every other sentence as it was', () => {
    const done = changeSentences(
      TEXT,
      'Sure:\n[8] Her hand stops short of the handle.\nIt drops again.\n[2] (delete)\n[9] It gives.\n\nI changed three sentences.',
    );
    expect(done).toEqual({
      changes: 3,
      text: TEXT.replace(' She is about thirty.', '')
        .replace('The hand turns the handle.', 'It gives.')
        .replace('Her hand lifts…', 'Her hand stops short of the handle. It drops again.'),
    });
  });

  it('takes several under one number, and a range', () => {
    expect(changeSentences(TEXT, '[9] The hand turns the handle.\n[9] It gives.')?.text).toBe(
      `${TEXT} It gives.`,
    );
    for (const range of ['[4]-[8]', '[4-8]']) {
      expect(changeSentences(TEXT, `${range} She is at the door already.`)?.text).toContain(
        '=== SEGMENT 1 ===\nShe is at the door already.\n=== SEGMENT 2',
      );
    }
  });

  it('finds the one difference when the whole text comes back', () => {
    const whole = numberSentences(TEXT).replace('Her hand lifts…', 'Her hand stops.');
    expect(changeSentences(TEXT, whole)).toEqual({
      changes: 1,
      text: TEXT.replace('Her hand lifts…', 'Her hand stops.'),
    });
  });

  it('makes nothing of an answer that names no sentence there is', () => {
    for (const answer of [
      'I would let her hesitate.',
      '[40] No.',
      '[4]\n',
      numberSentences(TEXT),
    ]) {
      expect(changeSentences(TEXT, answer), answer).toBeNull();
    }
  });
});

describe('thinking aloud before the text', () => {
  it('is told apart from it, even when it tried a beginning', () => {
    const aloud = 'Let me see.\n=== SHARED ===\npeople: maybe a man?\nNo.';
    expect(splitPreamble(`${aloud}\n\n${TEXT}`, 2)).toEqual({ before: aloud, text: TEXT });
    const one = 'integrated_multimodal_description: [Shot 1] A fox.';
    expect(splitPreamble(`Fine.\n${one}`, 1)).toEqual({ before: 'Fine.', text: one });
    const six = `subject_definitions: <Subject 1>.\n\ndetailed_description: She walks.`;
    expect(splitPreamble(six, 1)).toEqual({ before: '', text: six });
    expect(splitPreamble('A fox runs.', 1)).toEqual({ before: '', text: 'A fox runs.' });
  });
});

describe('the parts of a text', () => {
  it('come apart and go together again', () => {
    const parts = textParts(TEXT);
    expect(parts.map((part) => part.title)).toEqual([
      'The same throughout',
      'Segment 1',
      'Segment 2',
    ]);
    expect(parts[2]!.body).toBe('The hand turns the handle.');
    expect(textParts(joinParts(parts))).toEqual(parts);
    expect(textParts('One plain prompt.\n\nTwo paragraphs.')).toEqual([
      { line: '', title: 'The text', body: 'One plain prompt.\n\nTwo paragraphs.' },
    ]);
  });
});
