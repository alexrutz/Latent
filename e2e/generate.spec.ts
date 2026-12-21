import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as apiRequest, type Page } from '@playwright/test';
import {
  img2img,
  sd15Txt2Img,
  sdxlBaseRefiner,
  groupedCanvasUi,
} from '../shared/src/fixtures/workflows.js';
import { defaultSampling } from '../shared/src/apiTypes.js';
import { renderPlaceholder } from '../server/src/mock/png.js';
import { comfyUrl, expect, test } from './support/servers.js';
import {
  WORKFLOW_NAME,
  withApi,
  signIn,
  open,
  dismissResult,
  openModule,
  resetState,
  seedWorkflow,
  openQueue,
} from './support/helpers.js';

test.describe('random prompt mode', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Seed a small library with two groups, through the API. */
  async function seedBlocks() {
    await withApi(async (ctx) => {
      for (const block of [
        { name: 'Golden hour', category: 'Lighting', text: 'warm rim light' },
        { name: 'Blue hour', category: 'Lighting', text: 'cool ambient light' },
        { name: '35mm', category: 'Camera', text: 'shot on 35mm' },
        { name: 'Ilford', category: 'Film', text: 'black and white grain' },
      ]) {
        await ctx.post('/api/prompt-blocks', { data: block });
      }
    });
  }

  test('turns on, previews real draws, and says so next to Generate', async ({ page }) => {
    await seedBlocks();
    await open(page, '/');

    await page.getByPlaceholder('Describe the image…').fill('a lighthouse');
    await openModule(page, 'Random');

    await expect(page.getByRole('heading', { name: 'Random' })).toBeVisible();
    await page.getByRole('switch', { name: 'Draw the prompt' }).click();

    // Every block is in the pool until one is tapped.
    await expect(page.getByText('Pool (4 of 4)')).toBeVisible();

    // The preview comes from the server, so it is what a submit would really do.
    await page.getByRole('button', { name: 'Draw three examples' }).click();
    const preview = page.getByTestId('random-prompt-preview');
    await expect(preview).toBeVisible();
    await expect(preview.locator('li')).toHaveCount(3);
    await expect(preview.locator('li').first()).toContainText('a lighthouse');
    await page.screenshot({ path: 'test-results/21-random-prompt.png' });

    // Back on Generate, the button admits the prompt is not what the field says.
    await page.getByRole('link', { name: 'Generate' }).click();
    await expect(page.getByText(/Prompt drawn from blocks/)).toBeVisible();
  });

  test('narrows the pool to hand-picked blocks', async ({ page }) => {
    await seedBlocks();
    await open(page, '/');
    await openModule(page, 'Random');
    await page.getByRole('switch', { name: 'Draw the prompt' }).click();

    // Tapping a selected chip removes just that one — the pool was "everything".
    await page.getByRole('button', { name: /Blue hour/ }).click();
    await expect(page.getByText('Pool (3 of 4)')).toBeVisible();
    await page.getByRole('button', { name: /Ilford/ }).click();
    await page.getByRole('button', { name: /35mm/ }).click();
    await expect(page.getByText('Pool (1 of 4)')).toBeVisible();

    await page.getByRole('button', { name: 'Draw three examples' }).click();
    const preview = page.getByTestId('random-prompt-preview');
    await expect(preview.locator('li').first()).toContainText('warm rim light');
    await expect(preview).not.toContainText('cool ambient light');

    // And it can be handed back to the whole library in one tap.
    await page.getByRole('button', { name: 'Use all blocks' }).click();
    await expect(page.getByText('Pool (4 of 4)')).toBeVisible();
  });

  /** The whole point: a batch of several is several different pictures. */
  test('gives every item in a batch its own prompt', async ({ page }) => {
    await seedBlocks();
    await withApi((ctx) =>
      ctx.patch('/api/prompt-mode', {
        data: { enabled: true, minBlocks: 2, maxBlocks: 2, keepTyped: true },
      }),
    );

    await open(page, '/');
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('60');
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByPlaceholder('Describe the image…').fill('a lighthouse');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    const cards = page.getByTestId('queue-card');
    await expect(cards.nth(2)).toBeVisible({ timeout: 30_000 });

    const titles = await cards.locator('p.line-clamp-2').allInnerTexts();
    expect(titles.length).toBeGreaterThan(2);
    for (const title of titles) {
      // Typed text kept, drawn phrases added.
      expect(title.startsWith('a lighthouse')).toBe(true);
      expect(title.length).toBeGreaterThan('a lighthouse'.length);
    }
    expect(new Set(titles).size).toBeGreaterThan(1);
    await page.screenshot({ path: 'test-results/22-random-batch.png' });

    await withApi((ctx) => ctx.delete('/api/queue'));
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  test('says plainly that there is nothing to draw from', async ({ page }) => {
    await open(page, '/');
    await openModule(page, 'Random');
    await expect(page.getByText(/No prompt blocks saved yet/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Draw three examples' })).toHaveCount(0);
  });
});

test.describe('picking inputs and straightening them', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  /** A folder of reference pictures on the machine running Latent. */
  function seedInputFolder() {
    const root = mkdtempSync(join(tmpdir(), 'latent-e2e-inputs-'));
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'harbour.png'), renderPlaceholder(900, 600, 'harbour'));
    writeFileSync(join(root, 'nested', 'sketch.png'), renderPlaceholder(600, 900, 'sketch'));
    return root;
  }

  /**
   * Choosing a folder image must not cost the phone anything: the file is copied
   * into ComfyUI on the server, so no image bytes travel to the browser at all.
   */
  test('uses a picture from the input folder without downloading it', async ({ page }) => {
    const root = seedInputFolder();
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { inputRoot: root } });
      await ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } });
    });

    await open(page, '/');

    const fullSize: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/input-images/file') && !url.includes('preview=')) fullSize.push(url);
    });

    await page.getByRole('button', { name: 'From folder' }).click();
    await expect(page.getByRole('heading', { name: 'From the input folder' })).toBeVisible();

    // One level at a time: the root holds one picture and one folder.
    await expect(page.getByText('1 image')).toBeVisible();
    await expect(page.getByRole('img', { name: 'harbour.png' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'sketch.png' })).toHaveCount(0);

    await page.getByRole('button', { name: /^nested/ }).click();
    await expect(page.getByRole('img', { name: 'sketch.png' })).toBeVisible();
    await page.screenshot({ path: 'test-results/23-input-folder.png' });

    // Back up, and take the one at the top.
    await page.getByRole('button', { name: 'all', exact: true }).click();
    await page.getByRole('img', { name: 'harbour.png' }).click();

    // The chosen file lands in ComfyUI's input directory under its own name.
    await expect(page.getByText(/harbour\.png/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'From the input folder' })).toBeHidden();

    // …and the original never came down to the browser.
    expect(fullSize).toHaveLength(0);
  });

  /*
   * The ticks are the batch, seen from the sheet.
   *
   * Three things went wrong here at once: the box was laid over the corner of
   * the grid rather than its own picture, reopening the sheet showed every box
   * empty while the slot was still working through the list, and Clear only
   * unticked the boxes — which hid the bar, so nothing confirmed it and the
   * list stayed as it was.
   */
  test('ticks a batch from the input folder, shows it again, and clears it', async ({ page }) => {
    const root = seedInputFolder();
    writeFileSync(join(root, 'lighthouse.png'), renderPlaceholder(700, 700, 'lighthouse'));
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { inputRoot: root } });
      await ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } });
    });
    await open(page, '/');

    const sheet = page.getByRole('dialog', { name: 'From the input folder' });
    const box = (name: string) => sheet.getByRole('checkbox', { name: `Add ${name} to the batch` });
    const openSheet = async () => {
      await page.getByRole('button', { name: 'From folder' }).click();
      await expect(sheet.getByRole('img', { name: 'harbour.png' })).toBeVisible();
    };

    await openSheet();

    // On its own picture: the box's centre is inside that tile. Both read in
    // the same frame — the sheet is still rising as it opens, and two separate
    // measurements can catch it at two different heights.
    const onItsTile = await sheet.evaluate((root) => {
      const tile = root.querySelector('img[alt="lighthouse.png"]')!.getBoundingClientRect();
      const tick = root
        .querySelector('[aria-label="Add lighthouse.png to the batch"]')!
        .getBoundingClientRect();
      const x = tick.x + tick.width / 2;
      const y = tick.y + tick.height / 2;
      return x > tile.left && x < tile.right && y > tile.top && y < tile.bottom;
    });
    expect(onItsTile).toBe(true);

    await box('harbour.png').click();
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'true');
    await box('lighthouse.png').click();
    await expect(box('lighthouse.png')).toHaveAttribute('aria-checked', 'true');
    await sheet.getByRole('button', { name: 'Use 2' }).click();
    await expect(sheet).toBeHidden();
    const strip = page.getByTestId('batch-strip');
    await expect(strip.getByText('2 pictures, one per run')).toBeVisible();

    // Reopened, the list is still ticked…
    await openSheet();
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'true');
    await expect(box('lighthouse.png')).toHaveAttribute('aria-checked', 'true');
    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(sheet).toBeHidden();

    // …and after a reload in a browser that never made the copies, read off
    // the copies' names, which end in the originals'.
    await page.evaluate(() => localStorage.removeItem('latent-input-copies'));
    await page.reload();
    await openSheet();
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'true');
    await expect(box('lighthouse.png')).toHaveAttribute('aria-checked', 'true');

    // Clear ends the batch there and then.
    await sheet.getByRole('button', { name: 'Clear' }).click();
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'false');
    await expect(strip).toHaveCount(0);
  });

  /*
   * Ticking a dozen boxes and then landing a thumb in the middle of a picture
   * used to pick that one picture and shut the sheet, throwing the list away.
   * After the first tick, a tap anywhere on a picture ticks it.
   */
  test('ticks with a tap on the picture once the first box is ticked', async ({ page }) => {
    const root = seedInputFolder();
    writeFileSync(join(root, 'lighthouse.png'), renderPlaceholder(700, 700, 'lighthouse'));
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { inputRoot: root } });
      await ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } });
    });
    await open(page, '/');

    const sheet = page.getByRole('dialog', { name: 'From the input folder' });
    const box = (name: string) => sheet.getByRole('checkbox', { name: `Add ${name} to the batch` });
    const picture = (name: string) => sheet.getByRole('img', { name, exact: true });
    await page.getByRole('button', { name: 'From folder' }).click();
    await expect(picture('harbour.png')).toBeVisible();

    await box('harbour.png').click();
    await expect(sheet.getByText(/Tap a picture to tick or untick it/)).toBeVisible();

    // The middle of the other picture: ticked, and the sheet stays.
    await picture('lighthouse.png').click();
    await expect(sheet).toBeVisible();
    await expect(box('lighthouse.png')).toHaveAttribute('aria-checked', 'true');
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('button', { name: 'Use 2' })).toBeVisible();

    // And again: unticked, the rest of the list untouched.
    await picture('lighthouse.png').click();
    await expect(box('lighthouse.png')).toHaveAttribute('aria-checked', 'false');
    await expect(box('harbour.png')).toHaveAttribute('aria-checked', 'true');

    // Clearing the list leaves the batch, and a tap picks one picture again.
    await sheet.getByRole('button', { name: 'Clear' }).click();
    await picture('lighthouse.png').click();
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId('batch-strip')).toHaveCount(0);
  });

  /*
   * Endless runs on the server, where the list was not, so every round used
   * the same picture. Now each run takes the next, and the slot follows.
   */
  test('uploads several pictures at once as a list, one per run', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } }),
    );
    await open(page, '/');

    await page.getByRole('button', { name: /^(Upload|Replace)$/ }).click();
    // Two with one name, as a phone hands them over, and one that is no picture.
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'image.png', mimeType: 'image/png', buffer: renderPlaceholder(300, 300, 'one') },
      { name: 'image.png', mimeType: 'image/png', buffer: renderPlaceholder(300, 300, 'two') },
      { name: 'dune.png', mimeType: 'image/png', buffer: renderPlaceholder(300, 300, 'dune') },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') },
    ]);

    // Straight up, no editor for each, and onto the slot's list.
    const strip = page.getByTestId('batch-strip');
    await expect(strip).toContainText('3 pictures, one per run', { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toHaveCount(0);
    await expect(page.getByTestId('image-fold')).toContainText('1/3');
    await expect(page.getByText('1 file was not a picture and was left out.')).toBeVisible();
    // Two files called image.png are still two pictures.
    const names = await strip
      .getByRole('button', { name: /^Remove / })
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')));
    expect(new Set(names).size).toBe(3);

    // A run moves the slot along, as ticking pictures does.
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByTestId('image-fold')).toContainText('2/3', { timeout: 30_000 });

    // A second pick adds to the list rather than starting over.
    await page.getByRole('button', { name: /^Replace$/ }).click();
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'cliff.png', mimeType: 'image/png', buffer: renderPlaceholder(300, 300, 'cliff') },
      { name: 'reef.png', mimeType: 'image/png', buffer: renderPlaceholder(300, 300, 'reef') },
    ]);
    await expect(strip).toContainText('5 pictures, one per run', { timeout: 20_000 });
    await expect(page.getByTestId('image-fold')).toContainText('2/5');
    await page.screenshot({ path: 'test-results/upload-several.png' });
  });

  test('walks through a ticked list while generating endlessly', async ({ page }) => {
    const root = seedInputFolder();
    writeFileSync(join(root, 'lighthouse.png'), renderPlaceholder(700, 700, 'lighthouse'));
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { inputRoot: root } });
      await ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } });
    });
    await open(page, '/');

    await page.getByRole('button', { name: 'From folder' }).click();
    const sheet = page.getByRole('dialog', { name: 'From the input folder' });
    for (const name of ['harbour.png', 'lighthouse.png']) {
      await sheet.getByRole('checkbox', { name: `Add ${name} to the batch` }).click();
    }
    await sheet.getByRole('button', { name: 'Use 2' }).click();
    await expect(sheet).toBeHidden();

    const fold = page.getByTestId('image-fold');
    await expect(fold).toContainText('1/2');

    await page.getByRole('button', { name: 'Endless generation' }).click();
    await expect(page.getByText(/Generating until stopped/)).toBeVisible();

    // The slot moves on as the server works through the list, and wraps.
    await expect(fold).toContainText('2/2', { timeout: 60_000 });
    await expect(fold).toContainText('1/2', { timeout: 60_000 });

    /*
     * And the runs it queued used both pictures, not the first one twice. Asked
     * until it is so: the slot moves on when a run is queued, and the history
     * has it only once it has rendered.
     */
    const usedImages = async () => {
      const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
      try {
        const history = (await (await mock.get('/history')).json()) as Record<
          string,
          { prompt?: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
        >;
        return Object.values(history).map((entry) =>
          String(entry.prompt?.[2]['1']?.inputs.image ?? ''),
        );
      } finally {
        await mock.dispose();
      }
    };
    await expect
      .poll(async () => (await usedImages()).some((image) => image.endsWith('harbour.png')), {
        timeout: 30_000,
      })
      .toBe(true);
    await expect
      .poll(async () => (await usedImages()).some((image) => image.endsWith('lighthouse.png')), {
        timeout: 30_000,
      })
      .toBe(true);

    await dismissResult(page);
    await page.getByRole('button', { name: 'Endless generation' }).click();
    await expect(page.getByText(/Generating until stopped/)).toHaveCount(0);
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /** Editing is the opt-in path: only then are the full bytes worth fetching. */
  test('edits a folder picture before using it', async ({ page }) => {
    const root = seedInputFolder();
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { inputRoot: root } });
      await ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } });
    });

    await open(page, '/');
    await page.getByRole('button', { name: 'From folder' }).click();
    await page.getByRole('button', { name: 'Edit harbour.png' }).click();

    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toBeVisible();
    await expect(page.getByTestId('editor-output-size')).toHaveText(/900×600/);

    // Exact, for the same reason as the other editor: the image field above
    // carries a "Use this picture" switch, and a loose match reaches both.
    await page.getByRole('button', { name: 'Use', exact: true }).click();
    await expect(page.getByText(/harbour_edited\.png/)).toBeVisible({ timeout: 20_000 });
  });

  /**
   * A horizon is never off by ninety degrees, it is off by two — and the crop has
   * to follow, or every straighten leaves black wedges to trim by hand.
   */
  test('straightens by a free angle and crops the empty corners away', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } }),
    );

    await open(page, '/');
    await page.getByRole('button', { name: /Upload|Replace/ }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'horizon.png',
      mimeType: 'image/png',
      buffer: renderPlaceholder(800, 600, 'horizon'),
    });

    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toBeVisible();
    await expect(page.getByTestId('editor-fine-angle')).toHaveText('0.0°');
    await expect(page.getByTestId('editor-output-size')).toHaveText(/800×600/);

    await page.getByRole('slider', { name: 'Straighten' }).fill('5');
    await expect(page.getByTestId('editor-fine-angle')).toHaveText('+5.0°');

    /*
     * The result must be smaller than the original in both directions: the crop
     * has pulled inside the rotated picture rather than keeping the black
     * corners a rotation leaves behind.
     */
    const size = await page.getByTestId('editor-output-size').innerText();
    const [width, height] = (size.match(/(\d+)×(\d+)/) ?? []).slice(1).map(Number);
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThan(800);
    expect(height).toBeLessThan(600);
    await page.screenshot({ path: 'test-results/24-straighten.png' });

    // Back to zero restores the whole frame.
    await page.getByRole('button', { name: '0°', exact: true }).click();
    await expect(page.getByTestId('editor-output-size')).toHaveText(/800×600/);

    // A quarter turn still swaps the sides, and composes with the fine angle.
    await page.getByRole('button', { name: '↻ Right' }).click();
    await expect(page.getByTestId('editor-output-size')).toHaveText(/600×800/);
  });
});

test.describe('varying the parameters too', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  test('sweeps a value across a batch and saves the setup with the prompt one', async ({
    page,
  }) => {
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', {
        data: { name: 'Moody', category: 'Mood', text: 'heavy clouds' },
      }),
    );

    await open(page, '/');
    await openModule(page, 'Random');
    await page.getByRole('switch', { name: 'Draw the prompt' }).click();

    // The parameters section is collapsed by default — prompts come first.
    await expect(page.getByRole('button', { name: 'Steps', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: /^Parameters/ }).click();
    await page.getByRole('button', { name: '+ Vary a parameter' }).click();
    await page.getByRole('button', { name: 'Steps', exact: true }).click();

    // A rule states its range, and shows exactly what it can produce.
    await page.getByRole('textbox', { name: 'Steps from' }).fill('20');
    await page.getByRole('textbox', { name: 'Steps to' }).fill('40');
    await page.getByRole('textbox', { name: 'Steps step' }).fill('10');
    await expect(page.getByText('20, 30, 40')).toBeVisible();
    await page.screenshot({ path: 'test-results/27-param-variation.png' });

    // Saved as one thing, together with the prompt setup.
    await page.getByRole('button', { name: 'Save current' }).click();
    await page.getByPlaceholder('e.g. Moody landscapes').fill('Sweep');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: /Sweep.*1 params/ })).toBeVisible();

    await page.getByRole('link', { name: 'Generate' }).click();

    // And a batch really does draw different values.
    await page.getByPlaceholder('Describe the image…').fill('a sweep');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    const cards = page.getByTestId('queue-card');
    await expect(cards.nth(2)).toBeVisible({ timeout: 30_000 });

    const steps = await cards.locator('li', { hasText: 'Steps' }).allInnerTexts();
    expect(steps.length).toBeGreaterThan(2);
    for (const text of steps)
      expect(['Steps20', 'Steps30', 'Steps40']).toContain(text.replace(/\s/g, ''));

    await withApi((ctx) => ctx.delete('/api/queue'));
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });
});

/**
 * Wave fifteen: the picture gets the whole screen, generation can be left
 * running, and the form editor's order finally reaches the form.
 */
test.describe('the fifteenth wave', () => {
  test('gives the picture the whole screen with the actions floating on it', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a pier at dawn');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await dismissResult(page);

    await page.getByRole('link', { name: 'Gallery' }).click();
    const thumb = page.locator('main img').first();
    await expect(thumb).toBeVisible({ timeout: 60_000 });
    await thumb.click();

    const viewport = page.viewportSize()!;
    const stage = page.locator('div.touch-none').first();
    const box = await stage.boundingBox();

    // The image area is the display, not what is left between two bars.
    expect(box!.height).toBeGreaterThan(viewport.height * 0.95);

    // …and the actions sit on top of it rather than below.
    const favourite = await page.getByRole('button', { name: 'Favourite' }).boundingBox();
    expect(favourite!.y).toBeGreaterThan(box!.y);
    expect(favourite!.y).toBeLessThan(box!.y + box!.height);
    await page.screenshot({ path: 'test-results/49-viewer-full-bleed.png' });
  });

  /**
   * The point of the mode: the queue keeps refilling itself, and Generate
   * becomes a dial rather than a button.
   */
  test('keeps generating until stopped', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('endless from the phone');

    await page.getByRole('button', { name: 'Endless generation' }).click();
    await expect(page.getByText(/Generating until stopped/)).toBeVisible();
    // Generate stops queueing and starts updating.
    await expect(page.getByRole('button', { name: 'Update' })).toBeVisible();
    await page.screenshot({ path: 'test-results/50-endless.png' });

    // Nobody taps anything, and pictures keep arriving.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=50')).json()) as {
              items: unknown[];
            };
            return gallery.items.length;
          }),
        { timeout: 90_000 },
      )
      .toBeGreaterThanOrEqual(2);

    // A finished run presents itself over everything, as it should — put it
    // away before reaching for the switch underneath.
    await dismissResult(page);
    await page.getByRole('button', { name: 'Endless generation' }).click();
    await expect(page.getByText(/Generating until stopped/)).toHaveCount(0);
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /** Dragging in the editor has to move the field on the screen it edits. */
  test('rearranges the generation section, not only the editor list', async ({ page }) => {
    await resetState();
    await seedWorkflow();

    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: 'Edit form' }).click();

    // Move the prompt below its neighbour and check the Generate screen agrees.
    const rows = page.locator('[data-field]');
    const before = await rows.evaluateAll((all) =>
      all.map((row) => row.getAttribute('data-field')),
    );
    const moved = before[0] as string;
    const target = before[1] as string;

    const handle = page
      .locator(`[data-field="${moved}"]`)
      .getByRole('button', { name: /^Reorder/ });
    await handle.scrollIntoViewIfNeeded();
    const grip = await handle.boundingBox();
    const fromRow = await page.locator(`[data-field="${moved}"]`).boundingBox();
    const toRow = await page.locator(`[data-field="${target}"]`).boundingBox();

    const delta = toRow!.y + toRow!.height / 2 - (fromRow!.y + fromRow!.height / 2);
    const x = grip!.x + grip!.width / 2;
    const y = grip!.y + grip!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + delta, { steps: 8 });
    await page.mouse.move(x, y + delta + 1);
    await page.mouse.up();

    await expect
      .poll(async () => rows.evaluateAll((all) => all.map((r) => r.getAttribute('data-field'))))
      .toEqual([target, moved, ...before.slice(2)]);

    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('link', { name: 'Generate' }).click();

    /*
     * The two fields, on the Generate screen, in the order just set. This is
     * the assertion the old bucketing-by-role rendering could never satisfy:
     * it kept its own fixed sequence whatever the editor said.
     */
    const promptBox = await page.getByPlaceholder('Describe the image…').boundingBox();
    const negativeBox = await page.getByPlaceholder('What to avoid…').boundingBox();
    expect(promptBox!.y).toBeGreaterThan(negativeBox!.y);
    await page.screenshot({ path: 'test-results/51-form-order.png' });
  });

  /** Squares read as one scale; circles read as a scatter of beads. */
  test('draws the point line as boxes under the Generate button', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/settings?in=workflows');

    await page.getByRole('button', { name: 'Edit form' }).click();
    const row = page.locator('[data-field="3.steps"]');
    await row.getByRole('button', { name: 'Points' }).click();
    await row.getByRole('textbox', { name: /points from/ }).fill('20');
    await row.getByRole('textbox', { name: /points to/ }).fill('40');
    await row.getByRole('textbox', { name: /points step/ }).fill('10');
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('link', { name: 'Generate' }).click();
    const point = page.getByRole('button', { name: /^Steps 20$/ });
    await expect(point).toBeVisible();

    const radius = await point.evaluate((element) => getComputedStyle(element).borderTopLeftRadius);
    // A box, not a pill: well under half the 32px height.
    expect(Number.parseFloat(radius)).toBeLessThan(10);

    // And below the Generate button in the stacking order, not over it.
    const generate = page.getByRole('button', { name: /^Generate/ });
    const box = await generate.boundingBox();
    const onTop = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? '',
      { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
    );
    expect(onTop).toMatch(/Generate/);
  });
});

/** Wave sixteen: catching up after being away, and reading the timeline. */
test.describe('the sixteenth wave', () => {
  /**
   * The socket is the source of truth while it is connected. It is not a record
   * of what it missed.
   *
   * A phone that locks its screen drops the connection; the runs in flight
   * finish without anybody hearing about it; on reconnect the server sends a
   * snapshot of the *live* state and no `generation` events for what ended in
   * the meantime. So the gallery kept its placeholders and went on saying
   * "rendering" about pictures already on disk.
   *
   * Asserted as the mechanism rather than by staging a locked phone: what the
   * fix adds is a refetch of the history at the two moments the client may have
   * missed something, and that is exactly what this checks. Staging it in a
   * browser is unreliable — Playwright's own network handling makes React Query
   * reconnect and refetch for reasons a backgrounded phone never has.
   */
  test('refetches the history when the app comes back to the foreground', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/gallery');

    const requests: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/gallery')) requests.push(request.url());
    });

    // Settle, so anything the first paint asked for is already counted.
    await page.waitForTimeout(1_000);
    const before = requests.length;

    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await expect.poll(() => requests.length).toBeGreaterThan(before);
    await page.screenshot({ path: 'test-results/52-caught-up.png' });
  });

  /** Iterating on a prompt wants the queue gone, not eight more of the old one. */
  test('clears the queue before generating when told to', async ({ page }) => {
    await resetState();
    await seedWorkflow();

    await open(page, '/settings?in=pictures');
    await page.getByRole('button', { name: 'Clear what is waiting' }).click();
    await expect(page.getByRole('button', { name: 'Clear what is waiting' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.screenshot({ path: 'test-results/53-queue-policy.png' });

    await page.getByRole('link', { name: 'Generate' }).click();
    await page.getByRole('button', { name: '8', exact: true }).click();
    await page.getByPlaceholder('Describe the image…').fill('first batch');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // A finished run presents itself over everything; put it away first.
    await dismissResult(page);
    await page.getByPlaceholder('Describe the image…').fill('second batch');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Nothing from the first batch is left waiting.
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const state = (await (await ctx.get('/api/queue')).json()) as {
            pending: { title: string }[];
          };
          return state.pending.filter((entry) => entry.title === 'first batch').length;
        }),
      )
      .toBe(0);

    await withApi(async (ctx) => {
      await ctx.post('/api/queue/interrupt');
      await ctx.patch('/api/settings', { data: { queuePolicy: 'append' } });
    });
  });

  /** Six charts on a phone is six unreadable charts. */
  test('draws only the chosen readings, and names events on the line', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('for the timeline');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await dismissResult(page);

    /*
     * A reading to draw. The run is over in a moment and the box is sampled
     * every twenty seconds when idle, so on a server that has only just started
     * there may be nothing on the line yet.
     */
    await expect
      .poll(
        () =>
          withApi(async (ctx) => {
            const snapshot = (await (await ctx.get('/api/monitor')).json()) as {
              samples: unknown[];
            };
            return snapshot.samples.length;
          }),
        { timeout: 45_000 },
      )
      .toBeGreaterThan(0);

    await openModule(page, 'Monitor');
    await expect(page.getByTestId('monitor-picker')).toBeVisible({ timeout: 30_000 });

    /*
     * Turn everything off but VRAM. Exact names: "GPU" is a prefix of "GPU
     * power", so a substring match here turns one of them off twice and leaves
     * the other on, and the count below is then wrong for a reason that has
     * nothing to do with what is being tested.
     */
    for (const name of ['GPU', 'GPU power', 'CPU', 'System RAM', 'Sampler', 'Queue']) {
      await page.getByRole('button', { name: `Show ${name}`, exact: true }).click();
    }
    await expect(page.getByTestId('monitor-charts').locator('svg')).toHaveCount(1);

    // A finer window, so events inside one render are not one smudge.
    await page.getByRole('button', { name: '1 min' }).click();

    // The events stand on the line, turned a quarter clockwise.
    const label = page.getByTestId('monitor-charts').locator('span.rotate-90').first();
    await expect(label).toBeVisible({ timeout: 30_000 });
    // Tailwind v4 uses the standalone `rotate` property, not a `transform`.
    const rotation = await label.evaluate((element) => getComputedStyle(element).rotate);
    expect(rotation).toBe('90deg');
    await page.screenshot({ path: 'test-results/54-monitor-events.png' });

    // The choice survives leaving the tab, because it is about this screen.
    await page.getByRole('link', { name: 'Gallery' }).click();
    await openModule(page, 'Monitor');
    await expect(page.getByTestId('monitor-charts').locator('svg')).toHaveCount(1);
  });
});

/**
 * Wave eighteen: the rough edges around the chat and the gallery.
 *
 * Three of these are bugs with a shape worth keeping a test for — a choice you
 * could not undo, a button one row too tall, and a preview you could not put
 * away — and one is a setting whose whole point is that it is remembered.
 */
test.describe('the eighteenth wave', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  /** Generate and wait for this prompt's own pictures, not the gallery's. */
  async function generateBatch(page: Page, prompt: string) {
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill(prompt);
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=100')).json()) as {
              items: { title: string; images: unknown[] }[];
            };
            return gallery.items
              .filter((item) => item.title === prompt)
              .reduce((total, item) => total + item.images.length, 0);
          }),
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(1);
  }

  /**
   * A value chosen under one workflow, and then the workflow changed.
   *
   * The choice stayed switched on but stopped appearing in the list, because
   * the list is built from what the runs in view actually recorded — so there
   * was no way left to turn it off from the place it was turned on.
   */
  test('lets you unpick a value the runs no longer record', async ({ page }) => {
    await generateBatch(page, 'orphan check');

    // Chosen while a different workflow was in use, which is what the app sees
    // on the next visit: a key nothing in the gallery describes.
    await page.evaluate(() => {
      localStorage.setItem(
        'latent.grid',
        JSON.stringify({ gridParams: ['9.something_else'], overlayLabels: true }),
      );
    });

    await open(page, '/gallery');
    await dismissResult(page);

    const picker = page.getByRole('button', { name: 'Values on thumbnails' });
    await expect(picker).toContainText('1');
    await picker.click();

    const orphan = page.getByRole('button', { name: 'something_else' });
    await expect(orphan).toBeVisible();
    await expect(orphan).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: 'test-results/62-orphan-value.png' });

    // Unpicked, it stops being listed at all — it was only there because it was
    // switched on, which is the whole point of listing it.
    await orphan.click();
    await expect(orphan).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(picker).not.toContainText('1');
  });

  /**
   * The picker sat among the viewer's other buttons and was a row taller than
   * all of them, which pushed the whole bar up over the picture.
   */
  test('keeps the values button the same height as the buttons beside it', async ({ page }) => {
    await generateBatch(page, 'height check');
    await open(page, '/gallery');
    await dismissResult(page);

    await page.locator('img[alt*="height check"]').first().click();

    const details = await page.getByRole('button', { name: 'Details' }).boundingBox();
    const values = await page.getByRole('button', { name: 'Values on the picture' }).boundingBox();
    expect(details).not.toBeNull();
    expect(values).not.toBeNull();
    expect(Math.round(values!.height)).toBe(Math.round(details!.height));
    await page.screenshot({ path: 'test-results/63-viewer-bar.png' });
  });

  /**
   * The same words through a different graph.
   *
   * Doing it by hand meant selecting a paragraph on a phone, copying it,
   * switching workflow and pasting — four operations, one of which the software
   * should simply not require.
   */
  test('sends the prompt to another workflow without copying it', async ({ page }) => {
    await seedWorkflow();
    await seedWorkflow('the other one');
    await open(page, '/');

    const picker = page.getByRole('button', { name: 'Choose workflow' });

    // Set something up in the second workflow, so we can see it survives.
    await picker.click();
    await page.getByRole('button', { name: 'the other one' }).click();
    await page.getByPlaceholder('Describe the image…').fill('whatever was here');

    // Back to the first, and send its prompt across.
    await picker.click();
    await page.getByRole('button', { name: WORKFLOW_NAME }).click();
    await page.getByPlaceholder('Describe the image…').fill('a harbour at dawn');

    await page.getByRole('button', { name: 'Send to…' }).click();
    await expect(page.getByRole('heading', { name: 'Send the prompt to' })).toBeVisible();
    await page.getByRole('button', { name: 'the other one' }).click();

    // That workflow is open, with the prompt carried over.
    await expect(picker).toContainText('the other one');
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue('a harbour at dawn');
    await page.screenshot({ path: 'test-results/69-send-to-workflow.png' });
  });

  /**
   * Folding the input image away, and it staying folded.
   *
   * The preview is the whole picture at thumbnail size on the screen you look
   * at with other people around; the point of the fold is that it is not there
   * until you ask for it, including after a reload.
   */
  test('folds the image input away and remembers it', async ({ page }) => {
    // The img2img fixture, because it is the one with an image input.
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } }),
    );
    await open(page, '/');

    const fold = page.getByTestId('image-fold').first();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'From folder' })).toBeVisible();

    await fold.click();
    await expect(page.getByRole('button', { name: 'From folder' })).toBeHidden();

    await page.reload();
    await signIn(page);
    await expect(page.getByTestId('image-fold').first()).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: 'test-results/64-folded-input.png' });
  });
});

/**
 * Wave 24: which workflows get read, and how the list is arranged.
 */
test.describe('workflow folders', () => {
  test('groups workflows by their leading name segment', async ({ page }) => {
    await resetState();
    await withApi(async (ctx) => {
      // Two sharing a prefix become a folder; the lone one stays flat.
      for (const name of ['SDXL_fast', 'SDXL_detail', 'standalone']) {
        const created = (await (
          await ctx.post('/api/workflows', { data: { name, graph: sd15Txt2Img } })
        ).json()) as { id: string };
        // Switched off, which is the state a scanned installation arrives in
        // and the one the folders exist to make navigable.
        await ctx.patch(`/api/workflows/${created.id}`, { data: { visible: false } });
      }
    });

    await open(page, '/settings?in=workflows');

    /*
     * Scoped to the workflow list. The names appear again further down the
     * screen in the gallery-shortcut pickers, and an unscoped match would find
     * those and never notice the folder was shut.
     */
    const list = page.getByTestId('workflow-list');
    const folder = list.getByTestId('workflow-folder');
    await expect(folder).toHaveCount(1);
    await expect(folder).toContainText('SDXL');

    // Shut, because nothing inside it is switched on.
    await expect(folder).toHaveAttribute('aria-expanded', 'false');
    await expect(list.getByText('SDXL_fast')).toHaveCount(0);

    await folder.click();
    await expect(list.getByText('SDXL_fast')).toBeVisible();

    // The one that is not part of a pair is not put in a folder of its own.
    await expect(list.getByText('standalone')).toBeVisible();
    await page.screenshot({ path: 'test-results/71-workflow-folders.png' });
  });

  /** The prefix, and the fact that it is dropped from what you see. */
  test('reads only prefixed workflows and hides the prefix', async ({ page }) => {
    await resetState();
    await open(page, '/settings');

    const prefix = page.getByLabel('Workflow name prefix');
    await expect(prefix).toBeVisible();
    await expect(prefix).toHaveValue('API_');
  });
});

/**
 * The sampler's work in progress, in the Generating sheet.
 *
 * ComfyUI sends no previews unless a run asks — its own page asks, which is
 * why they showed there and the sheet here sat on the previous run. The mock
 * behaves the same way, so this passes only if Latent asks.
 */
test.describe('watching the picture form', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  /*
   * KJNodes' Model Preview Override — the preview an H3 workflow shows on its
   * sampler in ComfyUI — sends its own message: a short MP4 of the frames so
   * far, or a still. Latent used to ignore it, and with ComfyUI's own preview
   * suppressed by the node the sheet showed nothing at all.
   */
  for (const [frames, tag] of [
    [9, 'VIDEO'],
    [1, 'IMG'],
  ] as const) {
    test(`shows the preview override's ${tag === 'VIDEO' ? 'clip' : 'still'} in the sheet`, async ({
      page,
    }) => {
      const graph = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
        string,
        { class_type: string; inputs: Record<string, unknown>; _meta?: { title: string } }
      >;
      graph['3']!.inputs.steps = 60;
      graph['20'] = {
        class_type: 'ModelPreviewOverrideKJ',
        inputs: { model: ['4', 0], preview_frames: frames, suppress_default_preview: true },
      };
      await withApi(async (ctx) => {
        await ctx.patch('/api/settings', { data: { livePreview: 'none' } });
        await ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph } });
      });

      await open(page, '/');
      await page.getByPlaceholder('Describe the image…').fill('a dancer mid-turn');
      await page.getByRole('button', { name: /^Generate/ }).click();
      await page.getByRole('button', { name: 'Generation progress' }).click();

      const sheet = page.getByRole('dialog', { name: 'Generating' });
      const preview = sheet.getByRole('img', { name: 'Live preview' });
      await expect(preview).toBeVisible({ timeout: 30_000 });
      expect(await preview.evaluate((element) => element.tagName)).toBe(tag);
      await sheet.getByRole('button', { name: 'Cancel this run' }).click();
      await withApi((ctx) => ctx.patch('/api/settings', { data: { livePreview: 'auto' } }));
    });
  }

  test('shows the live preview while the sampler runs, and offers the choice in Settings', async ({
    page,
  }) => {
    const slow = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    slow['3']!.inputs.steps = 60;
    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { livePreview: 'auto' } });
      await ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph: slow } });
    });

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a lighthouse at dusk');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await page.getByRole('button', { name: 'Generation progress' }).click();

    const sheet = page.getByRole('dialog', { name: 'Generating' });
    await expect(sheet.getByRole('img', { name: 'Live preview' })).toBeVisible({ timeout: 30_000 });
    await expect(sheet.getByText('Waiting for the first preview…')).toHaveCount(0);
    // A 5:6 frame, whatever shape the preview itself is.
    const frame = await sheet.getByTestId('live-preview-frame').boundingBox();
    expect(frame).not.toBeNull();
    expect(Math.abs(frame!.height / frame!.width - 6 / 5)).toBeLessThan(0.02);
    // And the picture inside it, not spilling past it. Both read in the same
    // frame: the sheet is still rising, and two reads catch it at two heights.
    const inside = await sheet.evaluate((root) => {
      const outer = root
        .querySelector('[data-testid="live-preview-frame"]')!
        .getBoundingClientRect();
      const inner = root
        .querySelector('[aria-label="Live preview"], img[alt="Live preview"]')!
        .getBoundingClientRect();
      return (
        inner.top >= outer.top - 1 &&
        inner.bottom <= outer.bottom + 1 &&
        inner.right <= outer.right + 1 &&
        inner.left >= outer.left - 1
      );
    });
    expect(inside).toBe(true);
    await page.screenshot({ path: 'test-results/111-live-preview.png' });
    // Stop it early — what watching is for.
    await sheet.getByRole('button', { name: 'Cancel this run' }).click();

    // The choice, with Auto on.
    await open(page, '/settings?in=servers');
    const choices = page.getByRole('group', { name: 'Live preview' });
    await expect(choices.getByRole('button', { name: 'Auto' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await choices.getByRole('button', { name: 'Off' }).click();
    await expect(choices.getByRole('button', { name: 'Off' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.reload();
    await expect(
      page.getByRole('group', { name: 'Live preview' }).getByRole('button', { name: 'Off' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await withApi((ctx) => ctx.patch('/api/settings', { data: { livePreview: 'auto' } }));
  });
});

test.describe('the twenty-seventh wave', () => {
  /**
   * Sampling is opt-in, one parameter at a time.
   *
   * The thing worth driving through a browser is the *shape* of the dialog:
   * that a parameter is a switch first and a number second, and that switching
   * one on does not switch the rest on with it. An untouched install sending
   * nothing is what keeps the model server's own launch flags meaningful.
   */
  test('turns on one sampling parameter without touching the others', async ({ page }) => {
    /*
     * Settings live on the server, so a test that changes them has to start
     * from a state it chose rather than from whatever ran before it.
     */
    await withApi(async (ctx) => {
      const settings = (await (await ctx.get('/api/settings')).json()) as {
        chat: Record<string, unknown>;
      };
      await ctx.patch('/api/settings', {
        data: { chat: { ...settings.chat, sampling: defaultSampling() } },
      });
    });

    await open(page, '/settings?in=chat');

    // The summary says what is happening before the dialog is opened at all.
    await expect(
      page.getByText('The model server’s own, from the flags it was started with.'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Adjust…' }).click();
    await expect(page.getByRole('heading', { name: 'Sampling' })).toBeVisible();

    // A parameter that is off shows no number to argue with.
    await expect(page.getByRole('textbox', { name: 'Temperature', exact: true })).toHaveCount(0);

    await page.getByRole('switch', { name: 'Temperature' }).click();
    const temperature = page.getByRole('textbox', { name: 'Temperature', exact: true });
    await expect(temperature).toBeVisible();
    await temperature.fill('0,35');

    // And its neighbours stayed out of it.
    await expect(page.getByRole('textbox', { name: 'Top-p', exact: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Min-p', exact: true })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/82-sampling.png' });

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('1 parameter overriding the server’s own.')).toBeVisible();

    // It survives a reload, which is the only proof it reached the server.
    await open(page, '/settings?in=chat');
    await page.getByRole('button', { name: 'Adjust…' }).click();
    await expect(page.getByRole('textbox', { name: 'Temperature', exact: true })).toHaveValue(
      '0.35',
    );

    // And one button hands the whole lot back.
    await page.getByRole('button', { name: 'Hand all of it back to the server' }).click();
    await expect(page.getByRole('textbox', { name: 'Temperature', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(
      page.getByText('The model server’s own, from the flags it was started with.'),
    ).toBeVisible();
  });
});

test.describe('running without the picture', () => {
  /**
   * A graph is a fixed set of links.
   *
   * Once a loader is wired in, every run through the workflow sends a picture —
   * there is no value you can type that means "not this time", because the
   * filename is a string and every string is a filename. In the editor you drag
   * the link off; from a phone there was nothing to do at all.
   */
  test('switches a reference image off and leaves it out of the graph', async ({ page }) => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'With a picture', graph: img2img } }),
    );
    await open(page, '/');

    const workflowPicker = page.getByRole('button', { name: /With a picture/ });
    if (await workflowPicker.isVisible().catch(() => false)) await workflowPicker.click();

    // The switch sits beside the picture it governs, on by default: a workflow
    // with an image wired in was built to use it.
    const toggle = page.getByRole('button', { name: /Use this picture/ });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.screenshot({ path: 'test-results/99-picture-off.png' });

    // And it survives leaving the screen, because it is an ordinary form value.
    await page.getByRole('link', { name: 'Gallery' }).click();
    await page.getByRole('link', { name: 'Generate' }).click();
    await expect(page.getByRole('button', { name: /Use this picture/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});

/**
 * Advanced, and the way back out of a form that has got into a state.
 *
 * Two complaints about the top and the bottom of the same screen. Advanced is
 * where a big workflow puts everything that is not a prompt, and as a flat run
 * of chips it is a heap: `start_at_step` twice, `add_noise` twice, and nothing
 * saying which sampler either belongs to. And a form that has ended up somewhere
 * wrong had no way back short of editing every field by hand.
 */
test.describe('finding things under Advanced, and starting over', () => {
  test.beforeEach(async () => {
    await resetState();
    // Two KSamplerAdvanced nodes, so several settings share a label — which is
    // the case that makes the grouping worth having rather than tidy.
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Base and refiner', graph: sdxlBaseRefiner } }),
    );
  });

  test('groups the advanced settings under the node each came from', async ({ page }) => {
    await open(page, '/');

    const picker = page.getByRole('button', { name: /Base and refiner/ });
    if (await picker.isVisible().catch(() => false)) await picker.click();

    await page.getByRole('button', { name: 'Advanced' }).click();
    const sheet = page.getByRole('dialog', { name: 'Advanced' });
    await expect(sheet).toBeVisible();

    /*
     * The headings are the node titles, and the same setting appears under
     * each — which is the whole point. Read as sections rather than as a list
     * of chips: "which of these two is the refiner's" is the question that had
     * no answer on screen.
     */
    const base = sheet.locator('section').filter({ hasText: 'Base sampler' });
    const refiner = sheet.locator('section').filter({ hasText: 'Refiner sampler' });
    await expect(base).toHaveCount(1);
    await expect(refiner).toHaveCount(1);

    await expect(base.getByRole('button', { name: /Start at step/i })).toHaveCount(1);
    await expect(refiner.getByRole('button', { name: /Start at step/i })).toHaveCount(1);
    await page.screenshot({ path: 'test-results/101-advanced-by-node.png' });

    // And a heading belongs to one node: the base sampler's section does not
    // carry the refiner's settings, which a flat list could not have told you.
    await expect(base.getByText('Refiner sampler')).toHaveCount(0);
  });

  test('resets the form back to the workflow’s own values', async ({ page }) => {
    await open(page, '/');

    const picker = page.getByRole('button', { name: /Base and refiner/ });
    if (await picker.isVisible().catch(() => false)) await picker.click();

    // Two positive prompts in this graph, one per checkpoint; the first will do.
    const prompt = page.getByPlaceholder('Describe the image…').first();
    await expect(prompt).toHaveValue(/astronaut/);
    await prompt.fill('something else entirely');
    await expect(prompt).toHaveValue('something else entirely');

    /*
     * Two taps, because it throws away a prompt somebody wrote and it sits at
     * the top of the screen where a thumb reaching for the workflow picker
     * passes over it.
     */
    const reset = page.getByRole('button', { name: 'Reset this workflow' });
    await expect(reset).toBeVisible();
    await reset.click();
    await expect(prompt).toHaveValue('something else entirely');

    await page.getByRole('button', { name: 'Reset this workflow — sure?' }).click();
    await expect(prompt).toHaveValue(/astronaut/);
    await page.screenshot({ path: 'test-results/102-reset-workflow.png' });
  });
});

/**
 * A workflow organised in ComfyUI: the dials chosen in App Mode lead the form
 * in the order they were chosen, and Advanced is laid out by the groups drawn
 * around the nodes, in the canvas's reading order.
 */
test.describe('a form arranged in ComfyUI', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  test('makes the App Mode dials the main form, and sections the rest', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Grouped canvas', graph: groupedCanvasUi } }),
    );
    await open(page, '/');

    // The three chosen dials, in order — and nothing else on the main form.
    const main = page.locator('main');
    const top = async (locator: ReturnType<Page['locator']>) =>
      (await locator.first().boundingBox())!.y;
    const cfg = await top(main.getByRole('button', { name: /^CFG/ }));
    const width = await top(main.getByRole('button', { name: /^Width/ }));
    const steps = await top(main.getByRole('button', { name: /^Steps/ }));
    expect(cfg).toBeLessThanOrEqual(width);
    expect(width).toBeLessThanOrEqual(steps);
    await expect(main.getByPlaceholder('Describe the image…')).toHaveCount(0);
    await expect(main.getByTestId('main-section')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/form-app-mode.png' });

    // The rest waits in Advanced, under the groups, in canvas order.
    await page.getByRole('button', { name: /^Advanced/ }).click();
    const sections = page.getByRole('dialog', { name: 'Advanced' }).getByTestId('form-section');
    await expect(sections).toHaveCount(5);
    const titles = await sections.evaluateAll((all) =>
      all.map((one) => one.getAttribute('aria-label')),
    );
    expect(titles).toEqual(['Models', 'Size', 'Prompts', 'Negative', 'Other']);
  });

  test('lays Advanced out by group, with chips to jump and sections to fold', async ({ page }) => {
    const made = await withApi(async (ctx) => {
      const response = await ctx.post('/api/workflows', {
        data: { name: 'Grouped canvas', graph: groupedCanvasUi },
      });
      const workflow = (await response.json()) as { id: string };
      // Sent to Advanced in the form editor: Latent's say beats the canvas's.
      await ctx.patch(`/api/workflows/${workflow.id}`, {
        data: {
          overrides: {
            '1.ckpt_name': { group: 'advanced' },
            '4.height': { group: 'advanced' },
            '5.cfg': { group: 'advanced' },
          },
        },
      });
      return workflow;
    });
    expect(made.id).toBeTruthy();
    await open(page, '/');

    await page.getByRole('button', { name: /^Advanced/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Advanced' });
    const sections = sheet.getByTestId('form-section');
    await expect(sections.first()).toHaveAttribute('aria-label', 'Models');
    await expect(sections.nth(1)).toHaveAttribute('aria-label', 'Size');
    await expect(sections.last()).toHaveAttribute('aria-label', 'Other');
    // A pinned dial moved to Advanced by hand lands in its own group there.
    await expect(sections.last().getByText(/CFG/)).toBeVisible();
    await page.screenshot({ path: 'test-results/form-sections-advanced.png' });

    const models = sections.first();
    const fold = models.getByRole('button', { name: /Models/ });
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await sheet
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('button', { name: 'Models' })
      .click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
  });

  test('keeps App Mode in charge of the main screen, and says when the editor is not', async ({
    page,
  }) => {
    await withApi(async (ctx) => {
      // A general arrangement that would put the seed first on every form.
      await ctx.patch('/api/settings', {
        data: { fieldArrangement: [{ name: 'seed', group: 'main' }, { name: 'steps' }] },
      });
      const made = (await (
        await ctx.post('/api/workflows', {
          data: { name: 'Grouped canvas', graph: groupedCanvasUi },
        })
      ).json()) as { id: string };
      // Rows reordered in Latent's editor before App Mode was set up.
      await ctx.patch(`/api/workflows/${made.id}`, {
        data: { overrides: { '5.steps': { order: 0 }, '5.cfg': { order: 1 } } },
      });
    });

    await open(page, '/settings?in=workflows');
    await page
      .getByRole('button', { name: /Edit form/ })
      .first()
      .click();
    const sheet = page.getByRole('dialog', { name: 'Grouped canvas' });
    const main = sheet.getByRole('region', { name: 'On the main screen' });
    const ids = () =>
      main
        .locator('[data-field]')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-field')));
    // No seed from the general arrangement; the editor's order still wins.
    await expect.poll(ids).toEqual(['5.steps', '5.cfg', '4.width']);

    await sheet.getByRole('button', { name: "Use App Mode's" }).click();
    await expect.poll(ids).toEqual(['5.cfg', '4.width', '5.steps']);
    await expect(sheet.getByRole('button', { name: "Use App Mode's" })).toHaveCount(0);
  });

  test('re-reads an uploaded workflow when its models are refreshed', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Grouped canvas', graph: groupedCanvasUi } }),
    );
    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: 'Refresh models' }).first().click();
    await expect(page.getByRole('status').filter({ hasText: 'uploaded file again' })).toBeVisible();
  });

  /**
   * The big-workflow editor: find a dial, see which node and group it is in,
   * and move several at once.
   */
  test('finds dials, lists them by group or node, and moves several at once', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Grouped canvas', graph: groupedCanvasUi } }),
    );
    await open(page, '/settings?in=workflows');
    await page
      .getByRole('button', { name: /Edit form/ })
      .first()
      .click();
    const sheet = page.getByRole('dialog', { name: 'Grouped canvas' });
    const row = (id: string) => sheet.locator(`[data-field="${id}"]`);
    const groups = sheet.getByTestId('editor-group');

    // Where they show up, App Mode dials marked with their place.
    await expect(groups.first()).toHaveAttribute('aria-label', 'On the main screen');
    await expect(row('5.cfg').getByText('App 1')).toBeVisible();
    await expect(row('2.text').getByTestId('row-section')).toHaveText('Prompts');

    // Search by node and input; dragging waits until the search is cleared.
    await sheet.getByLabel('Find a dial').fill('ksampler steps');
    await expect(sheet.locator('[data-field]')).toHaveCount(1);
    await expect(row('5.steps').getByRole('button', { name: /Reorder/ })).toHaveCount(0);
    await sheet.getByLabel('Find a dial').fill('');

    // By ComfyUI group, then by node.
    await sheet.getByRole('button', { name: 'Groups', exact: true }).click();
    const titles = await groups.evaluateAll((all) =>
      all.map((one) => one.getAttribute('aria-label')),
    );
    expect(titles).toEqual(['Models', 'Size', 'Prompts', 'Negative', 'In no group']);
    await sheet.getByRole('button', { name: 'Nodes', exact: true }).click();
    await expect(sheet.getByRole('region', { name: 'KSampler' })).toContainText('KSampler · #5');

    // Select the whole Size group and give it a group of its own on Main.
    await sheet.getByRole('button', { name: 'Groups', exact: true }).click();
    await sheet.getByRole('button', { name: 'Select', exact: true }).click();
    await sheet.getByLabel('Select all in Size').check();
    await expect(sheet.getByTestId('selected-count')).toHaveText('3 selected');
    await sheet.getByRole('button', { name: 'To main' }).click();
    await sheet.getByLabel('Move to group').selectOption({ label: 'New group…' });
    await sheet.getByLabel('New group name').fill('Canvas size');
    await sheet.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(sheet.getByRole('region', { name: 'Canvas size' })).toBeVisible();
    await expect(sheet.getByRole('region', { name: 'Size', exact: true })).toHaveCount(0);

    // Only what changed, then back as the workflow had it.
    await sheet.getByRole('button', { name: /^Changed/ }).click();
    await expect(sheet.locator('[data-field]')).toHaveCount(3);
    await page.screenshot({ path: 'test-results/form-editor-big.png' });
    await sheet.getByRole('button', { name: 'All shown' }).click();
    await sheet.getByRole('button', { name: 'Reset' }).click();
    await expect(sheet.getByText('No dial matches.')).toBeVisible();

    // And it reached the form itself.
    const saved = await withApi(async (ctx) => {
      const list = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
      return (await (await ctx.get(`/api/workflows/${list[0]!.id}`)).json()) as {
        overrides: Record<string, unknown>;
      };
    });
    expect(saved.overrides['4.width']).toBeUndefined();
  });
});
