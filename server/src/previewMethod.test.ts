import { describe, expect, it } from 'vitest';

import type { ApiWorkflow } from '@latent/shared';

import { previewMethodFor } from './orchestrator.js';

const withOverride: ApiWorkflow = {
  '12': {
    class_type: 'ModelPreviewOverrideKJ',
    inputs: { tiny_vae: 'taeh3_2d_kijai.safetensors' },
  },
};
const plain: ApiWorkflow = { '3': { class_type: 'KSampler', inputs: {} } };

describe('the preview method a run asks for', () => {
  /*
   * ComfyUI's own TAESD preview loads the first `taeh3*` file in vae_approx,
   * and Kijai's override decoder is one it cannot read: the sampler stopped
   * with "'NoneType' object has no attribute 'show_progress_bar'".
   */
  it('is the plain colour one beside KJNodes’ preview override', () => {
    expect(previewMethodFor(withOverride, 'taesd')).toBe('latent2rgb');
    expect(previewMethodFor(withOverride, 'auto')).toBe('latent2rgb');
  });

  it('is left alone otherwise, and when previews are off or left to ComfyUI', () => {
    expect(previewMethodFor(plain, 'taesd')).toBe('taesd');
    expect(previewMethodFor(withOverride, 'none')).toBe('none');
    expect(previewMethodFor(withOverride, 'default')).toBe('default');
  });
});
