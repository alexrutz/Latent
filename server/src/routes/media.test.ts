import { describe, expect, it } from 'vitest';

import { isSafeSubfolder, uploadKindOf } from './media.js';

describe('what an upload is', () => {
  /*
   * Windows often files `.m4a` under `video/mp4`, so a voice memo arrived as a
   * video and was refused by the sound slot it was chosen for.
   */
  it('goes by the name when the name says, over a wrong type', () => {
    expect(uploadKindOf('video/mp4', 'Voice Memo 12.m4a')).toBe('audio');
    expect(uploadKindOf('application/octet-stream', 'take.wma')).toBe('audio');
    expect(uploadKindOf('', 'phone.3gp')).toBe('video');
  });

  it('lets the type decide a GIF, and a file whose name says nothing', () => {
    expect(uploadKindOf('image/gif', 'loop.gif')).toBe('image');
    expect(uploadKindOf('video/gif', 'loop.gif')).toBe('video');
    expect(uploadKindOf('audio/mpeg', 'download')).toBe('audio');
  });

  it('refuses what is not a picture, a clip or a sound', () => {
    expect(uploadKindOf('text/plain', 'notes.txt')).toBeNull();
    expect(uploadKindOf('', 'no-extension')).toBeNull();
  });
});

describe('which subfolders a file may be asked for in', () => {
  it('takes either separator: ComfyUI on Windows reports backslashes', () => {
    expect(isSafeSubfolder('')).toBe(true);
    expect(isSafeSubfolder('Latent/cut')).toBe(true);
    expect(isSafeSubfolder('Latent\\cut')).toBe(true);
    expect(isSafeSubfolder('video\\2026\\monday')).toBe(true);
    // A name with two dots in it is a name, not a way up.
    expect(isSafeSubfolder('v1..2')).toBe(true);
  });

  it('refuses anything that leads out of the folder', () => {
    for (const escape of ['..', '../secret', 'a/../../b', '..\\secret', 'a\\..\\..\\b']) {
      expect(isSafeSubfolder(escape), escape).toBe(false);
    }
    for (const absolute of ['/etc', '\\Windows', 'C:\\Windows', 'c:/Users', 'D:']) {
      expect(isSafeSubfolder(absolute), absolute).toBe(false);
    }
  });
});
