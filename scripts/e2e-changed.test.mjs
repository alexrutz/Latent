import { describe, expect, it } from 'vitest';

import { areasFor } from './e2e-changed.mjs';

describe('e2e:changed', () => {
  it('runs the areas a screen belongs to', () => {
    expect(areasFor(['web/src/screens/ChatScreen.tsx'])).toEqual({ all: false, areas: ['chat'] });
    expect(areasFor(['web/src/screens/GalleryScreen.tsx', 'server/src/routes/cut.ts'])).toEqual({
      all: false,
      areas: ['gallery', 'media'],
    });
  });

  it('runs a changed spec file by itself', () => {
    expect(areasFor(['e2e/modules.spec.ts'])).toEqual({ all: false, areas: ['modules'] });
  });

  it('runs nothing for docs and the ComfyUI nodes', () => {
    expect(areasFor(['README.md', 'comfyllama/comfyllama/nodes/refpicker.py'])).toEqual({
      all: false,
      areas: [],
    });
  });

  it('runs everything for shared code, the test support and code it cannot place', () => {
    expect(areasFor(['shared/src/paramSchema.ts']).all).toBe(true);
    expect(areasFor(['e2e/support/helpers.ts']).all).toBe(true);
    expect(areasFor(['server/src/orchestrator.ts']).all).toBe(true);
  });
});
