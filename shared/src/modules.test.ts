import { describe, expect, it } from 'vitest';

import {
  checkManifest,
  checkSources,
  friendlyFieldNames,
  isApiScope,
  MODULE_API_VERSION,
  resolveInputs,
} from './modules.js';
import type { ParamField } from './paramTypes.js';

const files = new Set(['index.html', 'app.js', 'pages/other.html']);
const good = {
  id: 'photo-tagger',
  name: 'Photo tagger',
  version: '1.0.0',
  icon: '✎',
  apiVersion: 1,
  permissions: ['gallery:read', 'llm'],
  contributes: { viewerActions: [{ id: 'tag', label: 'Tag it', kinds: ['image'] }] },
};

describe('a module manifest', () => {
  it('reads a good one, filling in the defaults', () => {
    const { manifest, problems } = checkManifest(good, files);
    expect(problems).toEqual([]);
    expect(manifest).toMatchObject({
      id: 'photo-tagger',
      entry: 'index.html',
      permissions: ['gallery:read', 'llm'],
      contributes: { viewerActions: [{ id: 'tag', label: 'Tag it', kinds: ['image'] }] },
    });
  });

  it('says what is wrong in sentences that name the field', () => {
    const { manifest, problems } = checkManifest(
      {
        id: 'Photo Tagger',
        version: 1,
        apiVersion: MODULE_API_VERSION + 1,
        entry: 'missing.html',
        permissions: ['gallery:read', 'everything'],
      },
      files,
    );
    expect(manifest).toBeNull();
    const text = problems.map((problem) => problem.message).join('\n');
    expect(text).toMatch(/"id" has to be lower-case/);
    expect(text).toMatch(/"name" is missing/);
    expect(text).toMatch(/"version" is missing/);
    expect(text).toMatch(/only knows module contract 1/);
    expect(text).toMatch(/"entry" names "missing.html", but there is no such file/);
    expect(text).toMatch(/"everything", which is not one of/);
  });

  it('keeps the page inside the module folder', () => {
    for (const entry of ['../secret.html', '/etc/passwd', 'https://example.com/x.html']) {
      const { problems } = checkManifest({ ...good, entry }, files);
      expect(problems.some((problem) => /inside the module folder/.test(problem.message))).toBe(
        true,
      );
    }
    expect(checkManifest({ ...good, entry: 'app.js' }, files).problems[0]?.message).toMatch(
      /HTML page/,
    );
    expect(checkManifest({ ...good, entry: 'pages/other.html' }, files).manifest?.entry).toBe(
      'pages/other.html',
    );
  });

  it('warns but loads when a viewer action cannot read what it is handed', () => {
    const { manifest, problems } = checkManifest({ ...good, permissions: [] }, files);
    expect(manifest).not.toBeNull();
    expect(problems).toEqual([
      expect.objectContaining({ level: 'warning', message: expect.stringMatching(/gallery:read/) }),
    ]);
  });

  it('refuses something that is not an object at all', () => {
    expect(checkManifest([1, 2], files).problems[0]?.message).toMatch(/JSON object/);
  });
});

describe('what a module page does', () => {
  it('warns about the internet and about calling the API directly', () => {
    const problems = checkSources([
      { path: 'index.html', text: '<script src="https://cdn.example.com/react.js"></script>' },
      { path: 'app.js', text: 'import x from "https://esm.sh/x"; fetch("/api/gallery")' },
      { path: 'ok.js', text: 'latent.gallery.list()' },
    ]);
    expect(problems.map((problem) => problem.message)).toEqual([
      expect.stringMatching(/^index.html loads something from the internet/),
      expect.stringMatching(/^app.js loads something from the internet/),
      expect.stringMatching(/^app.js calls Latent's API directly/),
    ]);
  });
});

describe('workflow inputs under friendly names', () => {
  const field = (id: string, label: string, role: ParamField['role']) =>
    ({ id, label, role }) as ParamField;
  const fields = [
    field('6.text', 'Prompt', 'prompt'),
    field('7.text', 'Negative', 'negative_prompt'),
    field('3.seed', 'Seed', 'seed'),
    field('3.denoise', 'Denoise', 'denoise'),
    field('20.text', 'Prompt', 'prompt'),
    field('9.value', 'Grain strength (0 = off)', 'other'),
    field('10.value', 'Prompt', 'other'),
  ];

  it('names by role first, then by label, never twice', () => {
    expect([...friendlyFieldNames(fields).values()]).toEqual([
      'prompt',
      'negative_prompt',
      'seed',
      'denoise',
      'prompt_2',
      'grain_strength_0_off',
      'prompt_3',
    ]);
  });

  it('takes friendly names and raw ids, and lists what exists when one is wrong', () => {
    expect(resolveInputs(fields, { prompt: 'a cat', '3.seed': 5, prompt_2: 'b' })).toEqual({
      values: { '6.text': 'a cat', '3.seed': 5, '20.text': 'b' },
    });
    const wrong = resolveInputs(fields, { promt: 'typo' });
    expect('error' in wrong && wrong.error).toMatch(/no input called "promt". It has: prompt,/);
  });
});

describe('API key scopes', () => {
  it('know the module permissions and the developer scope', () => {
    expect(isApiScope('modules')).toBe(true);
    expect(isApiScope('generate')).toBe(true);
    expect(isApiScope('terminal')).toBe(false);
  });
});
