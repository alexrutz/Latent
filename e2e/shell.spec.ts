import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as apiRequest, type Page } from '@playwright/test';
import {
  img2img,
  sd15Txt2Img,
  sd15Txt2ImgUi,
  subgraphVideoUi,
  subgraphSwitchesUi,
  sd15WithLoraInput,
  uiFormatWorkflow,
  withTextPreview,
} from '../shared/src/fixtures/workflows.js';
import { renderPlaceholder } from '../server/src/mock/png.js';
import { baseUrl, comfyUrl, dataDir, expect, test } from './support/servers.js';
import {
  WORKFLOW_NAME,
  PASSWORD,
  withApi,
  open,
  dismissResult,
  openModule,
  resetState,
  seedWorkflow,
  openQueue,
  importViaUi,
} from './support/helpers.js';

/**
 * The login screen.
 *
 * Every other test starts signed in — the worker signs in once and hands the
 * cookie to each page — so this is the one place the screen itself is used.
 */
test.describe('signing in', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('asks for the password, and lets you in with it', async ({ page }) => {
    await page.goto('/');
    const password = page.getByPlaceholder('Password');
    await expect(password).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('nav')).toHaveCount(0);

    await password.fill('not the password');
    await page.getByRole('button', { name: 'Unlock' }).click();
    // Said, and the field emptied for another go.
    await expect(page.getByRole('alert')).toHaveText('Incorrect password');
    await expect(password).toHaveValue('');

    await password.fill(PASSWORD);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(password).toBeHidden();
    await expect(page.locator('nav').first()).toBeVisible();
  });
});

test.describe('Latent on a phone', () => {
  test('tells a new user what to do before anything is imported', async ({ page }) => {
    await resetState();
    await open(page, '/');
    await expect(page.getByText('No workflows yet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open settings' })).toBeVisible();
  });

  test('imports a workflow, generates an image and shows it in the gallery', async ({ page }) => {
    await resetState();

    await importViaUi(page, WORKFLOW_NAME, sd15Txt2Img);
    await expect(page.getByRole('button', { name: 'Edit form' })).toBeVisible();

    // The form is built from the imported graph plus the live object_info.
    await page.getByRole('link', { name: 'Generate' }).click();
    const prompt = page.getByPlaceholder('Describe the image…');
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveValue('beautiful scenery nature glass bottle landscape');

    await expect(page.getByRole('button', { name: /Steps/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sampler/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Model/ })).toBeVisible();
    await expect(page.getByPlaceholder('What to avoid…')).toHaveValue('text, watermark');

    await prompt.fill('a red fox asleep in deep snow, soft morning light');

    // ComfyUI is reachable, so the button must be live — this catches the
    // upstream socket being stuck in backoff while the server is fine.
    const generateButton = page.getByRole('button', { name: /^Generate/ });
    await expect(generateButton).toBeEnabled();
    await expect(page.getByText('ComfyUI is unreachable')).toHaveCount(0);

    await page.screenshot({ path: 'test-results/01-generate.png' });

    await generateButton.click();

    // Live progress must appear without a reload.
    await expect(page.getByText(/a red fox asleep/).first()).toBeVisible();
    await expect(page.getByText(/%/).first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: 'test-results/02-progress.png' });

    // The result opens itself the moment the queue drains; put it away again.
    await dismissResult(page);

    // …and the finished image must land in the gallery.
    await page.getByRole('link', { name: 'Gallery' }).click();
    const thumb = page.locator('img[alt*="red fox"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await page.screenshot({ path: 'test-results/03-gallery.png' });

    // Opening a result offers the actions that make it reusable.
    await thumb.click();
    await expect(page.getByRole('button', { name: 'Reuse' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upscale' })).toBeVisible();
    await page.screenshot({ path: 'test-results/04-viewer.png' });

    // The details drawer records exactly what produced the image.
    await page.getByRole('button', { name: 'Details' }).click();
    await expect(
      page.getByText('a red fox asleep in deep snow, soft morning light').first(),
    ).toBeVisible();
    await expect(page.getByText('3.seed')).toBeVisible();
    await page.screenshot({ path: 'test-results/05-details.png' });
  });

  test('says what is wrong with a graph that produces no image', async ({ page }) => {
    await importViaUi(page, 'no-output', uiFormatWorkflow);
    await expect(page.getByText(/output node/)).toBeVisible();
  });

  /*
   * A workflow as current ComfyUI builds them: subgraphs, a titled Primitive
   * as a setting, a starting picture an rgthree Relay takes its crop along
   * with, a Power LoRA stack. All of it used to be refused at import as "nodes
   * this ComfyUI does not have" — the subgraphs and rgthree's editor-only nodes.
   */
  test('imports a workflow built from subgraphs and runs it', async ({ page }) => {
    await resetState();
    await importViaUi(page, 'subgraphs', subgraphVideoUi);
    await expect(page.getByRole('button', { name: 'Edit form' })).toBeVisible();

    await open(page, '/');
    // The titled Primitive is a setting on the form, under its own title.
    await expect(page.getByText('Denoise strength', { exact: true })).toBeVisible();

    // The starting picture arrives bypassed, as the editor had it.
    const bypass = page.getByRole('button', { name: 'Bypass', exact: true }).first();
    await expect(bypass).toHaveAttribute('aria-pressed', 'true');
    await bypass.click();
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
    await page.screenshot({ path: 'test-results/subgraph-form.png' });
    await page.getByRole('button', { name: /^Generate/ }).click();

    type Prompt = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    const sent = async (): Promise<Prompt | null> => {
      const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
      const history = (await (await mock.get('/history')).json()) as Record<
        string,
        { prompt?: [number, string, Prompt] }
      >;
      return (
        Object.values(history)
          .map((entry) => entry.prompt?.[2])
          .find((prompt): prompt is Prompt => Boolean(prompt?.['10:101'])) ?? null
      );
    };
    await expect.poll(async () => Boolean(await sent()), { timeout: 40_000 }).toBe(true);
    const prompt = (await sent())!;

    // The subgraphs opened up, wired through to the outside.
    expect(prompt['10:101']!.inputs.denoise).toEqual(['2', 0]);
    expect(prompt['10:100:200']!.inputs.text).toBe('a lighthouse at dusk');
    // The picture back on took its crop with it: the Relay's follower runs.
    expect(prompt['4']!.class_type).toBe('ImageScale');
    expect(prompt['10:102']!.inputs.pixels).toEqual(['4', 0]);
    // No editor-only node reaches ComfyUI, and the LoRA rows do.
    expect(Object.values(prompt).map((node) => node.class_type)).not.toContain(
      'Mute / Bypass Relay (rgthree)',
    );
    expect((prompt['21']!.inputs.lora_1 as { lora: string }).lora).toBe(
      'motion_booster.safetensors',
    );
  });

  /*
   * The gallery is pictures: a failed run is listed on the Queue screen, with
   * its whole error, rather than as a "Failed" tile cut off mid-sentence.
   */
  test('keeps a failed run out of the gallery and lists it under the queue', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await withApi((ctx) => ctx.delete('/api/generations/failed'));

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a ballroom [fail]');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await page.getByRole('button', { name: 'Show what went wrong' }).click({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Dismiss' }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.getByText('a ballroom [fail]')).toHaveCount(0);
    await expect(page.getByText('Failed', { exact: true })).toHaveCount(0);

    await openQueue(page);
    const failed = page.getByRole('region', { name: 'Failed runs' });
    await expect(failed.getByText('a ballroom [fail]')).toBeVisible();
    await expect(
      failed.getByText('LlamaServerConnect: Could not reach llama-server at 127.0.0.1:8093'),
    ).toBeVisible();
    await page.screenshot({ path: 'test-results/queue-failed.png' });

    await failed.getByRole('button', { name: 'Forget all' }).click();
    await expect(failed).toHaveCount(0);
  });

  /*
   * A workflow's own switch panel — AusBoss's Workflow Switches, the whole
   * interface of the MiniMax H3 Image workflow — as switches on the form, and
   * doing on the way to ComfyUI what flipping them in the editor does.
   */
  test('turns a workflow’s switch panel into switches that do what they say', async ({ page }) => {
    await resetState();
    await importViaUi(page, 'switches', subgraphSwitchesUi);
    await expect(page.getByRole('button', { name: 'Edit form' })).toBeVisible();

    await open(page, '/');
    await expect(page.getByText('Edit a picture', { exact: true })).toBeVisible();
    // The choice shows what was saved.
    await expect(page.getByRole('button', { name: /Strength\s*Strong/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/switches-form.png' });

    const edit = page.getByRole('button', { name: /Edit a picture/ });
    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^Generate/ }).click();

    type Prompt = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    const sent = async (): Promise<Prompt | null> => {
      const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
      const history = (await (await mock.get('/history')).json()) as Record<
        string,
        { prompt?: [number, string, Prompt] }
      >;
      return (
        Object.values(history)
          .map((entry) => entry.prompt?.[2])
          .find(
            (prompt): prompt is Prompt => prompt?.['10:100:200']?.inputs.text === 'make it snow',
          ) ?? null
      );
    };
    await expect.poll(async () => Boolean(await sent()), { timeout: 40_000 }).toBe(true);
    const prompt = (await sent())!;
    // The picture the switch brings back runs, and the panel never reaches ComfyUI.
    expect(prompt['3']!.class_type).toBe('LoadImage');
    expect(Object.values(prompt).map((node) => node.class_type)).not.toContain(
      'Latent.WorkflowSwitches',
    );
  });

  /*
   * Everything generated, gone in one go — behind the password, saying what it
   * is about to take, and leaving the favourites unless told otherwise.
   */
  test('deletes all generated media from Settings, with the password', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a run to wipe');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect
      .poll(
        async () =>
          withApi(
            async (ctx) =>
              ((await (await ctx.get('/api/gallery')).json()) as { items: unknown[] }).items.length,
          ),
        { timeout: 40_000 },
      )
      .toBeGreaterThan(0);

    await open(page, '/settings?in=pictures');
    await page.getByRole('button', { name: 'Delete all media…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Delete all media' });
    await expect(sheet.getByText(/from 1 run\b/)).toBeVisible();
    await expect(sheet.getByRole('switch', { name: 'Keep favourites' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.screenshot({ path: 'test-results/wipe-sheet.png' });

    await sheet.getByLabel('Password').fill('not the password');
    await sheet.getByRole('button', { name: 'Delete everything' }).click();
    await expect(sheet.getByText('That is not the password.')).toBeVisible();

    await sheet.getByLabel('Password').fill(PASSWORD);
    await sheet.getByRole('button', { name: 'Delete everything' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText(/^Deleted \d+ pictures? from 1 run/)).toBeVisible();

    const left = await withApi(
      async (ctx) => ((await (await ctx.get('/api/gallery')).json()) as { items: unknown[] }).items,
    );
    expect(left).toHaveLength(0);
  });

  /*
   * Imported pictures were left alone with no way to include them, and with
   * nothing else in the gallery the button said there was nothing to delete.
   */
  test('deletes imported pictures too when told to, and not their files', async ({ page }) => {
    await resetState();
    const folder = mkdtempSync(join(tmpdir(), 'latent-import-'));
    const original = join(folder, 'holiday.png');
    writeFileSync(original, renderPlaceholder(64, 64, 'holiday'));
    const listed = () =>
      withApi(
        async (ctx) =>
          ((await (await ctx.get('/api/gallery')).json()) as { items: unknown[] }).items.length,
      );
    try {
      await withApi(async (ctx) => {
        // Stopped runs of earlier tests: not in the gallery, but there to delete.
        await ctx.post('/api/media/wipe', { data: { password: PASSWORD, imported: true } });
        await ctx.patch('/api/settings', { data: { importRoot: folder } });
        await ctx.post('/api/import', { data: { paths: ['holiday.png'] } });
      });
      expect(await listed()).toBe(1);

      await open(page, '/settings?in=pictures');
      await page.getByRole('button', { name: 'Delete all media…' }).click();
      const sheet = page.getByRole('dialog', { name: 'Delete all media' });
      await sheet.getByLabel('Password').fill(PASSWORD);
      await expect(sheet.getByText('Nothing that was generated here is left.')).toBeVisible();
      await expect(sheet.getByRole('button', { name: 'Nothing to delete' })).toBeDisabled();
      await sheet.getByRole('switch', { name: 'Also delete imported pictures' }).click();
      await page.screenshot({ path: 'test-results/141-wipe-imported.png' });
      await sheet.getByRole('button', { name: 'Delete everything' }).click();
      await expect(page.getByText('Deleted 1 imported picture.')).toBeVisible();
      expect(await listed()).toBe(0);
      expect(existsSync(original)).toBe(true);
    } finally {
      await withApi((ctx) => ctx.patch('/api/settings', { data: { importRoot: null } }));
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('queues a batch and can clear it', async ({ page }) => {
    await resetState();
    await seedWorkflow();

    await open(page, '/');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    await expect(page.getByText(/in line/).first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: 'test-results/06-queue.png' });

    await page.getByRole('button', { name: /^Clear/ }).click();
    await expect(page.getByText(/in line/)).toHaveCount(0, { timeout: 20_000 });

    // Leave nothing running for the next test.
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  test('is installable as a PWA', async ({ page }) => {
    const manifest = await page.request.get(`${baseUrl()}/manifest.webmanifest`);
    expect(manifest.ok()).toBe(true);

    const parsed = (await manifest.json()) as { name: string; display: string; icons: unknown[] };
    expect(parsed.name).toBe('Latent');
    expect(parsed.display).toBe('standalone');
    expect(parsed.icons.length).toBeGreaterThan(0);

    // The icons the manifest promises must actually be served.
    expect((await page.request.get(`${baseUrl()}/icon-192.png`)).ok()).toBe(true);
  });

  test('never scrolls sideways on a phone viewport', async ({ page }) => {
    await seedWorkflow('overflow check');

    for (const path of ['/', '/gallery', '/queue', '/settings']) {
      await open(page, path);
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('the phone-specific fixes', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /**
   * German (and most non-English) phone keypads have a comma on the decimal key
   * and no period at all, so `<input type="number">` made CFG literally
   * impossible to set.
   */
  test('accepts a comma as the decimal separator', async ({ page }) => {
    await open(page, '/');

    await page.getByRole('button', { name: /CFG/ }).click();
    const field = page.getByRole('textbox', { name: 'CFG' });
    await field.fill('7,5');
    await field.blur();
    await expect(field).toHaveValue('7.5');

    // And it reaches the server as a real number, not a string.
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: /CFG.*7\.5/ })).toBeVisible();
  });

  test('gives sliders a usable range, with the full one a tap away', async ({ page }) => {
    await open(page, '/');
    await page.getByRole('button', { name: /Steps/ }).click();

    // The practical range, not object_info's 1–10000.
    const slider = page.getByRole('slider', { name: 'Steps slider' });
    await expect(slider).toHaveAttribute('max', '60');
    await expect(page.getByText('1 – 60')).toBeVisible();

    await page.getByRole('button', { name: /Full range/ }).click();
    await expect(slider).toHaveAttribute('max', '10000');

    // The typed value is still honoured beyond the soft range.
    const field = page.getByRole('textbox', { name: 'Steps' });
    await field.fill('120');
    await field.blur();
    await expect(field).toHaveValue('120');
  });

  test('keeps the finished image reachable instead of closing', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a result that stays put');
    await page.getByRole('button', { name: /^Generate/ }).click();

    /*
     * The run ending used to unmount this bar, which dumped you back on the
     * form at the exact moment the picture became available. It stays — one
     * tap from the picture rather than in front of it, which is the rule the
     * twenty-sixth wave covers.
     */
    await page.getByRole('button', { name: 'Show the finished picture' }).click({
      timeout: 60_000,
    });
    await expect(page.getByRole('button', { name: 'Open gallery' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole('group', { name: 'Rating' })).toBeVisible();
    await page.screenshot({ path: 'test-results/07-result.png' });

    // Rating it stores a local copy, which is what survives the instance dying.
    await page.getByRole('button', { name: '5 stars' }).click();
    await expect(page.getByText('Saved to this device')).toBeVisible();
  });

  /*
   * The finished picture lands in the frame its preview was watched in. A tall
   * render used to take the Result sheet's whole width at its own shape, so the
   * moment sampling ended the picture grew past the box it had been in.
   */
  test('shows a tall result inside the same 5:6 frame as its preview', async ({ page }) => {
    const tall = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    tall['5']!.inputs.width = 512;
    tall['5']!.inputs.height = 1024;
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph: tall } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a tall lighthouse');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await page.getByRole('button', { name: 'Show the finished picture' }).click({
      timeout: 60_000,
    });

    const sheet = page.getByRole('dialog', { name: 'Result' });
    const frame = (await sheet.getByTestId('result-frame').boundingBox())!;
    expect(Math.abs(frame.height / frame.width - 6 / 5)).toBeLessThan(0.02);
    const picture = sheet.getByRole('img', { name: 'a tall lighthouse' });
    await expect(picture).toBeVisible();
    // Fitted whole: the full height of the frame, narrower than it.
    await expect
      .poll(async () => {
        const box = (await picture.evaluate((element) => {
          const image = element as HTMLImageElement;
          const rect = image.getBoundingClientRect();
          // object-contain: what is drawn, not the element's box.
          const scale = Math.min(
            rect.width / image.naturalWidth,
            rect.height / image.naturalHeight,
          );
          return {
            drawnHeight: image.naturalHeight * scale,
            drawnWidth: image.naturalWidth * scale,
          };
        })) as { drawnHeight: number; drawnWidth: number };
        return box.drawnHeight <= frame.height + 1 && box.drawnWidth < frame.width;
      })
      .toBe(true);
    const element = (await picture.boundingBox())!;
    expect(element.y + element.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
    await page.screenshot({ path: 'test-results/07-result-tall.png' });
  });

  test('saves and re-applies a preset in one tap', async ({ page }) => {
    await open(page, '/');

    // Change two things, then save them together.
    await page.getByPlaceholder('Describe the image…').fill('preset prompt');
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('42');
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('button', { name: /Save these settings|\+ Save/ }).click();
    await page.getByPlaceholder('e.g. Fast draft').fill('My look');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // Change them back.
    await page.getByPlaceholder('Describe the image…').fill('something else entirely');
    await expect(page.getByRole('button', { name: /Steps.*42/ })).toBeVisible();

    // One tap restores the whole set.
    await page.getByRole('button', { name: 'My look' }).click();
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue('preset prompt');
    await page.screenshot({ path: 'test-results/08-presets.png' });
  });

  /**
   * LoRA tags belong to the field that exists to hold them.
   *
   * They used to be offered under the prompt as well, which put them somewhere
   * the workflow may not read and made two controls responsible for one value.
   */
  test('edits LoRA tags in the LoRA field, and nowhere else', async ({ page }) => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'with loras', graph: sd15WithLoraInput } }),
    );

    await open(page, '/');

    // Not under the prompt.
    await expect(page.getByPlaceholder('Describe the image…')).toBeVisible();
    await expect(page.getByRole('button', { name: '+ Add a LoRA' })).toHaveCount(0);

    // The node titled `Lora Input` is the LoRA field, whatever its class.
    await expect(page.getByText('pixel_art_xl', { exact: true })).toBeVisible();

    // Adjusting the strength rewrites the tag it holds.
    const strength = page.getByRole('textbox', { name: 'pixel_art_xl.safetensors strength' });
    await strength.fill('0,45');
    await strength.blur();
    await expect(page.getByText('<lora:pixel_art_xl.safetensors:0.45>')).toBeVisible();

    await page.screenshot({ path: 'test-results/09-loras.png' });

    await page.getByRole('button', { name: 'Remove pixel_art_xl.safetensors' }).click();
    await expect(page.getByRole('button', { name: 'No LoRAs — tap to add one' })).toBeVisible();
  });

  test('lists connections and offers vast.ai-shaped authentication', async ({ page }) => {
    await open(page, '/settings');

    await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();
    await expect(page.getByText('in use')).toBeVisible();

    // Both kinds of server live in this one section now, so the button says
    // which one it adds.
    await page.getByRole('button', { name: 'Add a ComfyUI connection' }).click();
    await expect(page.getByPlaceholder('https://12.34.56.78:8188')).toBeVisible();
    await expect(page.getByText(/Authorization: Bearer/)).toBeVisible();

    // The token field explains where the value comes from on vast.ai.
    await page.getByRole('button', { name: 'Token', exact: true }).click();
    await expect(page.getByText(/WEB_PASSWORD/)).toBeVisible();
    await page.screenshot({ path: 'test-results/10-connections.png' });
  });
});

test.describe('the phone ergonomics pass', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Save a prompt block through the API, so the test can get on with toggling. */
  async function seedBlock(name: string, text: string) {
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', { data: { name, text, group: 'Lighting' } }),
    );
  }

  /**
   * The library of models, and the one thing it exists to make quick.
   *
   * A LoRA does a fraction of what it can without its trigger words, and those
   * words are on a web page rather than anywhere near the prompt box — so in
   * practice they are typed from memory or not at all. The test worth having is
   * therefore not "the list renders": it is that one button puts the LoRA tag
   * in the LoRA field *and* its words in the prompt, because doing that by hand
   * on a phone is the whole cost this screen removes.
   */
  test('lists what is installed and puts a LoRA into the form with its words', async ({ page }) => {
    // A workflow with somewhere for the tag to go — the default one has no
    // LoRA field, and then only the words would land.
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'with loras', graph: sd15WithLoraInput } }),
    );

    await open(page, '/');
    await openModule(page, 'Models');

    // Read out of the file itself, on the machine that has it.
    const row = page.locator('[data-model="detail_tweaker_xl.safetensors"]');
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText('trained on');
    await expect(row).toContainText('a lighthouse');
    await page.screenshot({ path: 'test-results/59-models.png' });

    // A file whose header says nothing still appears, with a name to write
    // against — which is most of the value, and the case that would be easiest
    // to drop.
    await expect(page.locator('[data-model="pixel_art_xl.safetensors"]')).toBeVisible();

    // Yours win over everything the file or the creator says.
    await row.getByRole('button').first().click();
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Trigger words').fill('storm light, my own phrasing');
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row).toContainText('yours', { timeout: 20_000 });

    /*
     * And the button this screen is for, from the sheet that is still open —
     * saving keeps it open, and the words it adds have to be the ones just
     * saved rather than the ones the sheet was opened with.
     */
    await sheet.getByRole('button', { name: 'Add to the form' }).click();

    await page.getByRole('link', { name: 'Generate' }).click();
    const prompt = page.getByPlaceholder('Describe the image…');
    await expect(prompt).toHaveValue(/storm light/);
    await expect(prompt).toHaveValue(/my own phrasing/);

    /*
     * The tag lands in the LoRA field, not in the prompt beside the words —
     * and it carries the extension, because that is what ComfyUI's `lora_name`
     * resolves and what every tag already in the field looks like.
     */
    await expect(prompt).not.toHaveValue(/<lora:/);
    // The editor shows a tidied name, so the full one is checked through the
    // control it labels — which is the value that actually reaches ComfyUI.
    await expect(
      page.getByRole('textbox', { name: 'detail_tweaker_xl.safetensors strength' }),
    ).toBeVisible();
  });

  /**
   * The module is a source of information first.
   *
   * What a model *is* — the creator's explanation, the pictures they chose, the
   * prompts behind them — is the reason to open it, and it is the half that
   * needed a second request to a second endpoint to get at. The test that
   * matters is that all of it reaches the screen, and that the picture arrives
   * through Latent rather than from a CDN the phone talks to directly.
   */
  test('gathers what the creator wrote, and shows it above everything typed', async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await openModule(page, 'Models');

    const row = page.locator('[data-model="detail_tweaker_xl.safetensors"]');
    await expect(row).toBeVisible({ timeout: 30_000 });

    // Nothing is fetched on its own — hashing a checkpoint is not free.
    await expect(page.getByText('not looked up yet')).toBeVisible();

    await row.getByRole('button').first().click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Look up' }).click();

    /*
     * The model-level description, which is the field creators actually write
     * the usage notes in and which lives on the *other* endpoint.
     */
    await expect(sheet.getByText('Works best at 0.7.')).toBeVisible({ timeout: 30_000 });
    // The version's own notes are kept, and kept apart.
    await expect(sheet.getByText('Fixed the hands.')).toBeVisible();
    await expect(sheet.getByText('somebody', { exact: false })).toBeVisible();

    // An example, and the prompt behind it — which is what turns a mood board
    // into something you can act on.
    await sheet.getByRole('button', { name: 'Example 1' }).click();
    await expect(page.getByText('a lighthouse in a storm, dusk')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    /*
     * And back in the list, the picture sits behind the row — fetched through
     * Latent, never from the CDN, because the phone talks to Latent and to
     * nothing else.
     */
    const behind = row.locator('img');
    await expect(behind).toHaveAttribute('src', /\/api\/models\/example\?url=/);
    await page.screenshot({ path: 'test-results/60-model-info.png' });
  });

  /**
   * One arrangement, applied to every workflow that has the field.
   *
   * The per-workflow editor answers "how should this form read"; this answers
   * "where does `steps` go, in everything" — a question that previously had to
   * be answered once per workflow, and again for every workflow imported after.
   *
   * The two halves worth proving are that an opinion reaches a workflow that
   * was never opened, and that "no opinion" is a state you can get back to.
   */
  test('arranges a field once, for every workflow that has it', async ({ page }) => {
    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: /^Arrange all/ }).click();

    const sheet = page.getByRole('dialog', { name: 'General arrangement' });
    await expect(sheet).toBeVisible();

    // The pool is every field across the workflows in use, and says where each
    // one turns up — which is what makes it worth an opinion.
    const steps = sheet.getByRole('button', { name: 'Arrange Steps' });
    await expect(steps).toContainText('in 1 workflow');
    await steps.click();

    // Placed, and now carrying an opinion: under Advanced, a whole row wide.
    const row = sheet.locator('[data-arranged="steps"]');
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Steps Advanced' }).click();
    await row.getByRole('button', { name: 'Steps Full row' }).click();
    await page.screenshot({ path: 'test-results/58-arrangement.png' });

    await page.getByRole('button', { name: 'Done' }).click();

    /*
     * The workflow's own form editor was never opened, and Steps has moved.
     * Read there rather than on the Generate screen because this is where the
     * two groups are named, so "it went to Advanced" is a visible fact rather
     * than an inference from something no longer being on screen.
     */
    await page.getByRole('button', { name: 'Edit form' }).click();
    const editor = page.getByRole('dialog');
    const advanced = editor.locator('div').filter({ hasText: /^Under Advanced/ });
    await expect(advanced.locator('[data-field="3.steps"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Done' }).click();

    // And "leave it to the workflow" is somewhere you can get back to.
    await page.getByRole('button', { name: /^Arrange all/ }).click();
    await sheet
      .locator('[data-arranged="steps"]')
      .getByRole('button', { name: 'Steps Where: leave it to the workflow' })
      .click();
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('button', { name: 'Edit form' }).click();
    const main = page
      .getByRole('dialog')
      .locator('div')
      .filter({ hasText: /^On the main screen/ });
    await expect(main.locator('[data-field="3.steps"]')).toHaveCount(1);
  });

  /**
   * A block belongs in a prompt once or not at all, so the chip is a switch.
   * Before this, a mis-tap could only be undone by editing the text by hand —
   * exactly the typing the builder exists to avoid.
   */
  test('takes a prompt block back out when its chip is tapped again', async ({ page }) => {
    await seedBlock('Golden hour', 'warm rim light, long shadows');
    await open(page, '/');

    await page.getByPlaceholder('Describe the image…').fill('a lighthouse');
    await page.getByRole('button', { name: '+ Prompt blocks' }).click();

    const chip = page.getByRole('button', { name: /Golden hour/ });
    await expect(chip).toHaveAttribute('aria-pressed', 'false');

    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');

    // Tapping a second time must not append a duplicate — it must remove it.
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue('a lighthouse');
  });

  /**
   * The sampler settings used to live in a sideways-scrolling row, so CFG and
   * the scheduler were off-screen and effectively undiscoverable.
   */
  test('shows every sampler value at once instead of a sideways row', async ({ page }) => {
    await open(page, '/');

    const chips = page.getByRole('button', { name: /^(Steps|CFG|Sampler|Scheduler|Denoise)/ });
    // The form is drawn a moment after the page, and `count` does not wait.
    await expect(chips.nth(2)).toBeVisible();
    const count = await chips.count();

    const rows = new Set<number>();
    for (let index = 0; index < count; index += 1) {
      const chip = chips.nth(index);
      // Nothing may need a scroll — horizontal or vertical — to be seen.
      await expect(chip).toBeInViewport();
      const box = await chip.boundingBox();
      expect(box).not.toBeNull();
      rows.add(Math.round((box as { y: number }).y));
    }

    // Wrapped, not scrolled: more than one row means they were laid out to fit.
    expect(rows.size).toBeGreaterThan(1);
    await page.screenshot({ path: 'test-results/14-sampler-chips.png' });
  });

  /**
   * Fitting is not the same as being readable. Wrapping put chips of every width
   * wherever they landed, which is a heap; equal columns are a list.
   */
  test('lines the sampler chips up in even columns', async ({ page }) => {
    await open(page, '/');

    const chips = page.getByRole('button', { name: /^(Steps|CFG|Sampler|Scheduler|Denoise)/ });
    // `count()` does not wait, and the form arrives after the tab bar does.
    await chips.first().waitFor({ state: 'visible', timeout: 20_000 });

    const boxes = [];
    for (let index = 0; index < (await chips.count()); index += 1) {
      const box = await chips.nth(index).boundingBox();
      expect(box).not.toBeNull();
      boxes.push(box as { x: number; y: number; width: number });
    }
    expect(boxes.length).toBeGreaterThanOrEqual(4);

    // Two columns, every chip the same width as its neighbours.
    const widths = new Set(boxes.map((box) => Math.round(box.width)));
    expect(widths.size).toBe(1);
    const columns = new Set(boxes.map((box) => Math.round(box.x)));
    expect(columns.size).toBe(2);
    // And the second chip is beside the first, not under it.
    expect(Math.round(boxes[0]!.y)).toBe(Math.round(boxes[1]!.y));
  });

  /**
   * Changing Steps from 20 to 30 used to be a tap, a sheet, a keyboard and a
   * Done. For a value you cycle between the same handful of numbers, that is
   * three taps too many — so a field can be a line of pre-set points instead.
   */
  test('turns a number into a line of points you tap', async ({ page }) => {
    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: 'Edit form' }).click();

    const row = page.locator('[data-field="3.steps"]');
    await row.getByRole('button', { name: 'Points' }).click();
    await row.getByRole('textbox', { name: /points from/ }).fill('20');
    await row.getByRole('textbox', { name: /points to/ }).fill('50');
    await row.getByRole('textbox', { name: /points step/ }).fill('10');

    // The settings say exactly what the line will offer, rather than three
    // numbers you have to do the arithmetic on.
    await expect(row.getByText('20, 30, 40, 50')).toBeVisible();
    await page.screenshot({ path: 'test-results/28-point-settings.png' });

    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('link', { name: 'Generate' }).click();

    // On the form the values are on screen, and one tap picks one — no sheet.
    const line = page.getByRole('group', { name: 'Steps' });
    await expect(line).toBeVisible();
    await expect(line.getByRole('button')).toHaveCount(4);
    // Four points and nothing else — the chip that opened a sheet is gone.
    await expect(page.getByRole('button', { name: /^Steps/ })).toHaveCount(4);

    await line.getByRole('button', { name: 'Steps 40' }).click();
    await expect(line.getByRole('button', { name: 'Steps 40' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.screenshot({ path: 'test-results/29-point-line.png' });

    // And that is the value the render is actually given.
    await page.getByPlaceholder('Describe the image…').fill('forty steps please');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    const card = page.getByTestId('queue-card').first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.locator('li', { hasText: 'Steps' })).toContainText('40');

    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /**
   * Progress and Generate are looked at together, so they cost one row rather
   * than two — on a phone the difference is a settings row of form.
   */
  test('shares one row between the progress bar and Generate', async ({ page }) => {
    await open(page, '/');

    const button = page.getByRole('button', { name: /^Generate/ });
    const idle = await button.boundingBox();

    await page.getByPlaceholder('Describe the image…').fill('side by side');
    await button.click();

    const bar = page.getByRole('button', { name: 'Generation progress' });
    await expect(bar).toBeVisible({ timeout: 30_000 });

    const queue = page.getByRole('button', { name: /^(\+\d|Queued)/ });
    const barBox = (await bar.boundingBox()) as { y: number; height: number; x: number };
    const queueBox = (await queue.boundingBox()) as { y: number; x: number };

    // Beside, not above: same row, bar on the left.
    expect(Math.abs(barBox.y - queueBox.y)).toBeLessThan(8);
    expect(barBox.x).toBeLessThan(queueBox.x);
    // And the pair is no taller than the button was on its own.
    expect(barBox.height).toBeLessThanOrEqual((idle as { height: number }).height + 2);
    await page.screenshot({ path: 'test-results/30-generate-row.png' });

    // The full bar is not also on screen — that would be the two rows again.
    await expect(page.getByText(/elapsed/)).toHaveCount(0);

    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /**
   * Rearranging a form is fiddly on a phone, so having done it once you should
   * be able to keep the arrangement and come back to it.
   */
  test('saves a settings layout and restores it in one tap', async ({ page }) => {
    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: 'Edit form' }).click();

    /** The editor card for a field, keyed by the id the schema gave it. */
    const row = (id: string) => page.locator(`[data-field="${id}"]`);

    // Push Steps out of the way, then keep that arrangement under a name.
    await row('3.steps').getByRole('button', { name: '→ Advanced' }).click();
    await expect(row('3.steps').getByRole('button', { name: '→ Main' })).toBeVisible();

    await page.getByRole('button', { name: 'Save current' }).click();
    await page.getByPlaceholder('e.g. Quick draft').fill('Sparse');
    // Scoped to the sheet: the Settings page behind it has its own Save buttons.
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
    // Scoped to the layout: the Connections list below has an "in use" badge too.
    await expect(page.getByRole('button', { name: /Sparse.*in use/ })).toBeVisible();

    // Undo it by hand, so activating the layout has something to restore.
    await row('3.steps').getByRole('button', { name: '→ Main' }).click();
    await expect(row('3.steps').getByRole('button', { name: '→ Advanced' })).toBeVisible();

    // Anchored: the chat settings on this screen have a "Sparse" step of their
    // own on the prompt-detail scale, whose label merely ends with the word.
    await page.getByRole('button', { name: /^Sparse/ }).click();
    await expect(row('3.steps').getByRole('button', { name: '→ Main' })).toBeVisible();
    await page.screenshot({ path: 'test-results/15-layouts.png' });

    // And the arrangement is what the Generate screen actually renders.
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('link', { name: 'Generate' }).click();
    await expect(page.getByRole('button', { name: /^Steps/ })).toHaveCount(0);
  });

  /**
   * A camera-roll photo is the wrong shape, the wrong way up and far too big.
   * Fixing that before the upload saves a round trip and a wasted render.
   */
  test('crops a photo before it is uploaded', async ({ page }) => {
    // Only the img2img workflow, so it is the one the screen opens on.
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } }),
    );

    await open(page, '/');
    // The fixture already names an input image, so the button says "Replace".
    await page.getByRole('button', { name: /Upload|Replace/ }).click();

    await page.locator('input[type="file"]').setInputFiles({
      name: 'holiday.png',
      mimeType: 'image/png',
      buffer: renderPlaceholder(600, 400, 'holiday'),
    });

    // The editor opens instead of uploading straight away.
    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toBeVisible();
    await expect(page.getByTestId('editor-output-size')).toHaveText(/600×400/);

    // A square crop of a 3:2 photo is 400×400, centred.
    await page.getByRole('button', { name: '1:1', exact: true }).click();
    await expect(page.getByTestId('editor-output-size')).toHaveText(/400×400/);
    await page.screenshot({ path: 'test-results/16-image-editor.png' });

    // Exact: the image field above now carries a "Use this picture" switch, and
    // a loose match reaches both.
    await page.getByRole('button', { name: 'Use', exact: true }).click();

    // The edited file lands in ComfyUI's input directory under its own name.
    await expect(page.getByText(/holiday_edited\.png/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toBeHidden();
  });

  /**
   * The bug the user hit: imported files carry `type: 'import'`, which
   * `/api/view` rejected outright, so an imported folder rendered as a grid of
   * broken tiles. Assert the bytes actually arrive and the browser decodes them.
   */
  test('renders images imported from a folder', async ({ page }) => {
    const root = mkdtempSync(join(tmpdir(), 'latent-e2e-import-'));
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'seaside.png'), renderPlaceholder(800, 600, 'seaside'));
    writeFileSync(join(root, 'nested', 'mountain.png'), renderPlaceholder(600, 800, 'mountain'));

    await withApi(async (ctx) => {
      await ctx.patch('/api/settings', { data: { importRoot: root } });
      await ctx.post('/api/import', {
        data: { paths: ['seaside.png', 'nested/mountain.png'], rating: 5 },
      });
    });

    await open(page, '/gallery');

    const thumb = page.locator('img[alt="seaside.png"]').first();
    await expect(thumb).toBeVisible({ timeout: 20_000 });

    // Visible is not enough: a broken image is still "visible" with a zero
    // intrinsic width, which is precisely what the bug looked like.
    await expect
      .poll(() => thumb.evaluate((image: HTMLImageElement) => image.naturalWidth), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    await expect(page.locator('img[alt="nested/mountain.png"]').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/17-imported.png' });

    // Full size works too, so the viewer is not a broken image either.
    await thumb.click();
    const full = page.locator('img[alt="seaside.png"]').last();
    await expect
      .poll(() => full.evaluate((image: HTMLImageElement) => image.naturalWidth), {
        timeout: 20_000,
      })
      .toBe(800);
    await expect(page.getByText('Stored on this device')).toBeVisible();
  });
});

test.describe('knowing what is happening', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /**
   * "How much longer?" is the only question a progress bar is asked, and the bar
   * did not answer it. The numbers are measured server-side, so they survive a
   * reconnect instead of restarting from zero.
   */
  test('shows time left and a step rate while running, with detail on tap', async ({ page }) => {
    await open(page, '/');

    // Enough steps that the mock's step delay adds up to a measurable rate.
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('40');
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByPlaceholder('Describe the image…').fill('how long will this take');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // On Generate the bar shares its row with the button, so it answers in the
    // shortest form there is: how far along, and how much longer.
    await expect(page.getByText(/left/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Generation progress' })).toContainText('%');

    // Every other tab has the room for the full bar, rate and all.
    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.getByText(/steps\/s|s\/step/).first()).toBeVisible();
    await expect(page.getByText(/elapsed/)).toBeVisible();

    // Detail is one tap away and does not cover the app.
    await expect(page.getByTestId('job-stats')).toHaveCount(0);
    await page.getByRole('button', { name: 'Stats' }).click();

    const stats = page.getByTestId('job-stats');
    await expect(stats).toBeVisible();
    await expect(stats).toContainText('Remaining');
    await expect(stats).toContainText('Per step');
    await expect(stats).toContainText('Nodes done');
    await page.screenshot({ path: 'test-results/18-live-stats.png' });

    // Still reachable — the panel must not have pushed the tab bar off screen.
    await expect(page.getByRole('link', { name: 'Gallery' })).toBeInViewport();

    await page.getByRole('button', { name: 'Hide stats' }).click();
    await expect(page.getByTestId('job-stats')).toHaveCount(0);

    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /**
   * Queueing eight variations of one prompt is normal, and then the queue has to
   * let you find the one you regret.
   */
  test("shows each queued job's settings so the right one can be removed", async ({ page }) => {
    await open(page, '/');

    // Slow enough that the queue does not drain while the test is reading it.
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('60');
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByPlaceholder('Describe the image…').fill('one of several');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    const cards = page.getByTestId('queue-card');
    await expect(cards.nth(1)).toBeVisible({ timeout: 30_000 });

    // The identifying values are on the card without any interaction — including
    // the seed, which in a batch is the only thing that differs.
    const first = cards.first();
    await expect(first).toContainText('Steps');
    await expect(first).toContainText('Seed');
    await expect(first).not.toContainText('Denoise');

    // One switch opens every card, because the point is comparing them.
    await page.getByRole('switch', { name: 'All settings' }).click();
    await expect(first).toContainText('Denoise');
    await page.screenshot({ path: 'test-results/19-queue-params.png' });

    // And a single job can be dropped without touching the others. Take the last
    // one: it is furthest from running, so it cannot finish on its own mid-test.
    const target = cards.last();
    const promptId = await target.getAttribute('data-prompt-id');
    expect(promptId).toBeTruthy();

    await target.getByRole('button', { name: 'Remove' }).click();
    await expect(page.locator(`[data-prompt-id="${promptId}"]`)).toHaveCount(0, {
      timeout: 20_000,
    });
    // The others are still queued — this removed one job, not the batch.
    await expect(cards.first()).toBeVisible();

    await withApi((ctx) => ctx.delete('/api/queue'));
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /** Clearing a queue used to fill the gallery with tombstones. */
  test('does not leave cancelled runs in the gallery', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('cancel me');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openQueue(page);
    await expect(page.getByText(/in line/).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /^Clear/ }).click();
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));

    await page.getByRole('link', { name: 'Gallery' }).click();
    // Give the gallery a moment to settle before asserting an absence.
    await page.waitForTimeout(1500);
    await expect(page.getByText('Cancelled')).toHaveCount(0);
  });

  /** Generate is the one button always pressed; it must never need a scroll. */
  test('keeps the Generate button on screen however long the form is', async ({ page }) => {
    await open(page, '/');

    const generate = page.getByRole('button', { name: /^Generate/ });
    await expect(generate).toBeInViewport();

    // Scroll the form to the top and it is still there.
    await page.locator('main').evaluate((element) => element.scrollTo(0, 0));
    await expect(generate).toBeInViewport();

    // …and to the bottom.
    await page.locator('main').evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(generate).toBeInViewport();
    await page.screenshot({ path: 'test-results/20-pinned-generate.png' });
  });

  /** Accidental pinch-zoom left the app scrolled sideways with no tab bar. */
  test('is not zoomable', async ({ page }) => {
    await open(page, '/');

    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toContain('user-scalable=no');
    expect(viewport).toContain('maximum-scale=1');

    // The CSS half, which is what engines honouring touch-action actually obey.
    const touchAction = await page.evaluate(
      () => getComputedStyle(document.documentElement).touchAction,
    );
    expect(touchAction).toBe('pan-x pan-y');
  });
});

/**
 * The things that were quietly wrong.
 *
 * Each of these was reported from a phone rather than found in a test, which is
 * the point of writing them down here: the next change should not be able to put
 * any of them back.
 */
test.describe('the fixes wave ten asked for', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /**
   * Leaving the tab unmounts the form; rebuilding it from the workflow's last
   * *submitted* values looked exactly like the app reverting settings on its own.
   */
  test('keeps what is set up while you go and look at something else', async ({ page }) => {
    await open(page, '/');

    await page.getByPlaceholder('Describe the image…').fill('a value that must survive');
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('37');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: '4', exact: true }).click();

    // The round trip that used to lose it.
    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.getByRole('heading', { name: 'Gallery' })).toBeVisible();
    await page.getByRole('link', { name: 'Generate' }).click();

    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue(
      'a value that must survive',
    );
    await expect(page.getByRole('button', { name: /^Steps/ })).toContainText('37');
    await expect(page.getByRole('button', { name: /^Generate ×4/ })).toBeVisible();
  });

  /**
   * The knob is absolutely positioned; with no `left` it sat at the button's
   * centred static position and the translate carried it off the right end.
   */
  test('draws the switch knob inside its own track', async ({ page }) => {
    await open(page, '/settings?in=pictures');

    const track = page.getByRole('switch', { name: 'Blur every image' });
    const knob = track.locator('span');

    for (const state of ['off', 'on']) {
      const outer = await track.boundingBox();
      const inner = await knob.boundingBox();
      expect(outer, `track missing while ${state}`).not.toBeNull();
      expect(inner, `knob missing while ${state}`).not.toBeNull();

      const box = outer as { x: number; width: number };
      const dot = inner as { x: number; width: number };
      expect(dot.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(dot.x + dot.width).toBeLessThanOrEqual(box.x + box.width + 1);

      if (state === 'off') await track.click();
    }
  });

  /** Every phone app does this, and a long gallery is a one-way trip without it. */
  test('goes back to the top when the active tab is tapped again', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('something to scroll past');
    await page.getByRole('button', { name: '8', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.locator('main img').nth(5)).toBeVisible({ timeout: 90_000 });

    const scroller = page.locator('main');
    // A page that cannot scroll would pass the assertions below without
    // proving anything.
    expect(await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(50);

    await scroller.evaluate((element) => element.scrollTo({ top: 400 }));
    await expect.poll(async () => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect.poll(async () => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  });

  /** For looking at the queue on a train. */
  test('blurs every picture when asked, and keeps it blurred', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('something to blur');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();
    await dismissResult(page);

    const thumb = page.locator('main img').first();
    await expect(thumb).toBeVisible({ timeout: 60_000 });
    await expect(thumb).toHaveCSS('filter', 'none');

    await page.getByRole('button', { name: 'Blur every image' }).click();
    await expect(thumb).not.toHaveCSS('filter', 'none');
    await page.screenshot({ path: 'test-results/31-blur.png' });

    // A reload must not flash the pictures back.
    await page.reload();
    await expect(page.locator('main img').first()).not.toHaveCSS('filter', 'none');
  });

  /** Blocks are built up over time, which is not something to do mid-prompt. */
  test('manages prompt blocks in their own tab', async ({ page }) => {
    await open(page, '/blocks');

    await page.getByRole('button', { name: 'New block' }).click();
    await page.getByRole('textbox', { name: 'Block name' }).fill('Golden hour');
    // `getByLabel`, not `getByRole('textbox')`: an input with a `list` is a
    // combobox as far as the accessibility tree is concerned.
    await page.getByLabel('Block group').fill('Lighting');
    await page.getByRole('textbox', { name: 'Block text' }).fill('warm rim light');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.getByText('LIGHTING')).toBeVisible();
    await expect(page.getByText('warm rim light')).toBeVisible();
    await page.screenshot({ path: 'test-results/32-blocks.png' });

    // And it is usable where prompts are actually written.
    await page.getByRole('link', { name: 'Generate' }).click();
    await page.getByRole('button', { name: '+ Prompt blocks' }).click();
    await expect(page.getByRole('button', { name: /Golden hour/ })).toBeVisible();
  });

  /**
   * Reordering by dragging, and a width per field — the two things that make the
   * editor a layout tool rather than a list of switches.
   */
  test('rearranges the form by dragging, and the Generate screen follows', async ({ page }) => {
    await open(page, '/settings?in=workflows');
    await page.getByRole('button', { name: 'Edit form' }).click();

    // Width first: a full row is the layout choice the two-column grid needs.
    await page
      .locator('[data-field="3.steps"]')
      .getByRole('button', { name: /Steps Full row/ })
      .click();

    // Then the order. The two rows have to be on screen together for a drag to
    // be possible at all, so this moves a field past its neighbour.
    const fields = page.locator('[data-field]');
    const before = await fields.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute('data-field')),
    );
    const moved = before[2] as string;
    const above = before[1] as string;

    const handle = page
      .locator(`[data-field="${moved}"]`)
      .getByRole('button', { name: /^Reorder/ });
    const destination = page.locator(`[data-field="${above}"]`);
    await handle.scrollIntoViewIfNeeded();

    const grip = await handle.boundingBox();
    const fromRow = await page.locator(`[data-field="${moved}"]`).boundingBox();
    const toRow = await destination.boundingBox();
    expect(grip).not.toBeNull();
    expect(fromRow).not.toBeNull();
    expect(toRow).not.toBeNull();

    /*
     * What decides the new position is where the *dragged row's* centre ends
     * up, not the pointer — so the pointer travels exactly the distance
     * between the two rows' centres. Aiming at the target row's edge instead
     * depends on how tall the rows happen to be, which is not a thing this
     * test is about.
     */
    const delta = toRow!.y + toRow!.height / 2 - (fromRow!.y + fromRow!.height / 2);
    const x = grip!.x + grip!.width / 2;
    const y = grip!.y + grip!.height / 2;

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + delta, { steps: 8 });
    await page.mouse.move(x, y + delta - 1);
    await page.mouse.up();

    await expect
      .poll(async () => fields.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-field'))))
      .toEqual([before[0], moved, above, ...before.slice(3)]);
    await page.screenshot({ path: 'test-results/33-form-layout.png' });

    // The width, meanwhile, is what the Generate screen renders.
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('link', { name: 'Generate' }).click();

    const stepsBox = await page.getByRole('button', { name: /^Steps/ }).boundingBox();
    const modelBox = await page.getByRole('button', { name: /^Model/ }).boundingBox();
    // Full row: as wide as the form, not half of it.
    expect(stepsBox!.width).toBeGreaterThan(modelBox!.width * 1.6);
  });

  /**
   * A "preview as text" node is how a graph reports what it decided. Outputs
   * without images were being dropped, which made exactly that invisible.
   */
  test('shows what a preview-as-text node printed', async ({ page }) => {
    // The only workflow, so the screen opens on it rather than needing a switch.
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'talks back', graph: withTextPreview } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('tell me what you did');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();
    await dismissResult(page);
    await page.locator('main img').first().click({ timeout: 60_000 });

    // Chosen like any other value: a node that writes text is offered by name.
    await page.getByRole('button', { name: 'Values on the picture' }).click();
    await page.getByRole('button', { name: 'What ran', exact: true }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    const overlay = page.locator('div.z-60').getByTestId('param-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay).toContainText('steps=');
    await page.screenshot({ path: 'test-results/34-text-output.png' });
  });

  /** VRAM on its own is decoration; VRAM with "this is where it started" is not. */
  test('charts the hardware next to the queue events', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('watched from the monitor');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await openModule(page, 'Monitor');
    await expect(page.getByTestId('monitor-charts')).toBeVisible({ timeout: 30_000 });
    // The chart's own label, not the picker chip that switches it on.
    await expect(page.getByTestId('monitor-charts').getByText('VRAM')).toBeVisible();

    const events = page.getByTestId('monitor-events');
    await expect(events).toContainText('watched from the monitor', { timeout: 60_000 });
    await page.screenshot({ path: 'test-results/35-monitor.png' });

    // What core ComfyUI does not report is said, not drawn as a flat zero.
    await expect(page.getByText(/Not reported/).first()).toBeVisible();

    /*
     * And the reading that makes utilisation mean anything: watts against the
     * card's own limit. Utilisation alone cannot tell a kernel stalled on
     * memory from one doing arithmetic — both sit at 100% — so the pair is
     * what is worth charting, and it comes from the machine with the GPU.
     */
    await expect(page.getByTestId('monitor-charts').getByText('GPU power')).toBeVisible();
    await expect(page.getByText(/\d+ W of 450 W/)).toBeVisible({ timeout: 30_000 });
  });
});

/**
 * Wave twelve: one folder instead of three, the workflows already saved in it,
 * and the compactness the prompt library needs once it is more than a handful
 * of blocks.
 */
test.describe('the twelfth wave', () => {
  /**
   * The whole point of asking for the installation directory: everything that
   * used to be a separate question is now found from it.
   */
  test('reads the workflows out of a ComfyUI folder and lets you choose which appear', async ({
    page,
  }) => {
    await resetState();

    // A stock installation, as far as anything here is concerned.
    const root = mkdtempSync(join(tmpdir(), 'latent-e2e-comfy-'));
    const workflows = join(root, 'user', 'default', 'workflows');
    mkdirSync(workflows, { recursive: true });
    /*
     * Saved by the editor, not exported — which is what is actually on disk —
     * and carrying the prefix, since the scan only reads marked files. The
     * name inside is `from-the-editor`, with the marker stripped.
     */
    writeFileSync(join(workflows, 'API_from-the-editor.json'), JSON.stringify(sd15Txt2ImgUi));

    try {
      await open(page, '/settings');
      await page.getByLabel('ComfyUI folder').fill(root);
      await page.getByRole('button', { name: 'Save' }).first().click();
      await page.getByRole('button', { name: 'Read workflows' }).click();

      // The folder is set up under Servers; what it read is listed under
      // Workflows, one page along.
      await page.getByRole('button', { name: 'Workflows', exact: true }).click();

      // First: the same name is also in the two shortcut dropdowns.
      await expect(page.getByText('from-the-editor').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('1 of 1 shown')).toHaveCount(0);
      await expect(page.getByText('0 of 1 shown')).toBeVisible();
      await page.screenshot({ path: 'test-results/40-workflow-scan.png' });

      // Switched off on arrival, so the generate picker stays short.
      await page.getByRole('link', { name: 'Generate' }).click();
      await expect(page.getByText('No workflows switched on')).toBeVisible();

      await page.getByRole('link', { name: 'Settings' }).click();
      await page.getByRole('button', { name: 'Workflows', exact: true }).click();
      await page
        .getByRole('switch', { name: /Show from-the-editor in the generate picker/ })
        .click();
      await expect(page.getByText('1 of 1 shown')).toBeVisible();

      // And now it is a workflow you can actually run, converted from the
      // editor's positional widget list on the way in.
      await page.getByRole('link', { name: 'Generate' }).click();
      await expect(page.getByPlaceholder('Describe the image…')).toBeVisible();
      await expect(page.getByRole('button', { name: /Steps.*20/ })).toBeVisible();
    } finally {
      rmSync(root, { recursive: true, force: true });
      await resetState();
    }
  });

  /**
   * Updating Latent from inside Latent.
   *
   * The e2e server runs from the checkout, so this section reads the real
   * repository. Everything asserted here is true of any checkout — that it says
   * which commit is running, and that it will not install anything without the
   * password — because the alternative is a test that passes or fails depending
   * on what the working tree happened to look like when it ran.
   *
   * Nothing here presses through to an actual install: that would `git reset
   * --hard` the tree the suite is running from. `server/src/update.test.ts`
   * covers the run itself, with git and npm scripted.
   */
  test('says which version is running, and asks for the password before replacing it', async ({
    page,
  }) => {
    await open(page, '/settings?in=system');

    // Scoped to its own section: half these words appear on the queue controls
    // further up the same page.
    const software = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Software' }) });
    await expect(software).toBeVisible();

    // A commit, short-form. Not which one — that changes with every commit —
    // only that the screen says what is running rather than nothing.
    await expect(software.getByText(/^[0-9a-f]{7,40}$/)).toBeVisible();
    await expect(software.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
    // Built from the commit it is on, so no talk of an unbuilt checkout.
    await expect(software.getByText(/still running the build of/)).toHaveCount(0);

    // Either label, depending on whether the checkout happens to be behind.
    await software.getByRole('button', { name: /Install (update|anyway)/ }).click();

    // The door, before anything is offered to press.
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('button', { name: 'Install now' })).toHaveCount(0);
    await sheet.getByLabel('Password').fill('not the password');
    await sheet.getByRole('button', { name: 'Continue' }).click();
    await expect(sheet.getByText('That is not the password.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Install now' })).toHaveCount(0);
  });

  /** Settings must not slide sideways out of the display. */
  test('does not pan sideways', async ({ page }) => {
    await open(page, '/settings');
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  });

  /**
   * Five pages, and the one you are on is in the address.
   *
   * The point of the split is that each page holds only its own errand, so the
   * test worth having is the negative one: opening Servers must not also render
   * the workflow list, the chat's opinions and the sign-out button below it.
   */
  test('splits into pages, and says in the URL which one is open', async ({ page }) => {
    await open(page, '/settings');

    const workflows = page.getByRole('heading', { name: 'Workflows' });
    const session = page.getByRole('heading', { name: 'Session' });

    await expect(page.getByRole('heading', { name: 'Connections' })).toBeVisible();
    await expect(workflows).toHaveCount(0);
    await expect(session).toHaveCount(0);

    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await expect(workflows).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Connections' })).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('in')).toBe('workflows');

    // And the address is the way in, not just the record of where you went.
    await open(page, '/settings?in=system');
    await expect(session).toBeVisible();
    await expect(workflows).toHaveCount(0);
  });

  /**
   * The page goes back to the top edge once the keyboard has gone.
   *
   * A phone keyboard scrolls the document to lift the focused input clear of
   * the keys — the document, not the app's own scrolling element, and hidden
   * overflow does not stop it. Dismissing the keyboard by saving the form does
   * not undo that, which used to leave the tab bar stranded in the middle of
   * the screen with no way to scroll it back down.
   *
   * A real keyboard cannot be summoned here, so this does to the document
   * exactly what one does to it, and checks that letting go puts it back.
   */
  test('puts the page back after the keyboard has gone', async ({ page }) => {
    await open(page, '/settings');

    const shifted = await page.evaluate(() => {
      document.documentElement.style.height = '200vh';
      window.scrollTo(0, 120);
      return window.scrollY;
    });
    expect(shifted).toBeGreaterThan(0);

    await page.evaluate(() => window.dispatchEvent(new Event('focusout')));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });

  /**
   * "Blocks per prompt" with no ceiling.
   *
   * Zero is the stored value, but nobody would type it, so there is a chip
   * that says what it means.
   */
  test('offers an unlimited number of blocks per prompt', async ({ page }) => {
    await resetState();
    // The controls only exist once there is a library to draw from.
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', {
        data: { name: 'Rain', category: 'Weather', text: 'wet streets' },
      }),
    );

    await open(page, '/variation');
    await page.getByRole('button', { name: 'At most all' }).click();
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const mode = (await (await ctx.get('/api/prompt-mode')).json()) as { maxBlocks: number };
          return mode.maxBlocks;
        }),
      )
      .toBe(0);
    await page.screenshot({ path: 'test-results/41-unlimited-blocks.png' });
  });

  /** Two columns, because the library is long and the phone is narrow. */
  test('lays the prompt library out two blocks to a row', async ({ page }) => {
    await resetState();
    await withApi(async (ctx) => {
      for (const name of ['Golden hour', 'Blue hour', 'Overcast', 'Harsh noon']) {
        await ctx.post('/api/prompt-blocks', {
          data: { name, category: 'Lighting', text: name.toLowerCase() },
        });
      }
    });

    await open(page, '/blocks');
    const first = await page.getByText('Golden hour', { exact: true }).boundingBox();
    const second = await page.getByText('Blue hour', { exact: true }).boundingBox();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    // Side by side: same row, different column.
    expect(Math.abs(first!.y - second!.y)).toBeLessThan(first!.height);
    expect(second!.x).toBeGreaterThan(first!.x + first!.width);
    await page.screenshot({ path: 'test-results/42-blocks-two-columns.png' });
  });
});

/**
 * Wave 23: the gallery gets an order and a shape, the bar stops moving, and
 * the model server gets a password.
 */
test.describe('the twenty-third wave', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Generate one picture and wait for it to land. */
  async function makePicture(page: Page, prompt: string, expected: number) {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill(prompt);
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=50')).json()) as {
              items: { images: unknown[] }[];
            };
            return gallery.items.reduce((total, item) => total + item.images.length, 0);
          }),
        { timeout: 40_000 },
      )
      .toBeGreaterThanOrEqual(expected);
    await dismissResult(page);
  }

  /**
   * Move every run that exists back a day.
   *
   * There is no API for "pretend this happened yesterday", and there should not
   * be — but without one there is only ever a single day and nothing to divide.
   * Straight into the same database the server is reading, which SQLite is
   * happy to allow.
   */
  /*
   * The folded-day sample is a server setting, so the two tests below that
   * change it would otherwise leave it changed for everything after them — and
   * for the next run, since it outlives the process.
   */
  test.afterEach(async () => {
    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { dayPreview: { gallery: 20, favorites: 5 } } }),
    );
  });

  async function backdateEverything(days: number) {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(join(dataDir(), 'latent.db'));
    try {
      db.prepare('UPDATE generations SET created_at = created_at - ?').run(days * 86_400_000);
    } finally {
      db.close();
    }
  }

  /*
   * The rule above the tab bar.
   *
   * Asserted by measurement rather than by reading the class list, because the
   * complaint was about a line appearing on screen and a class name is not
   * that. Anything that puts a border back — here or on a wrapper — fails.
   */
  test('draws no line across the bottom of the screen', async ({ page }) => {
    await open(page, '/gallery');

    const borders = await page.evaluate(() => {
      const found: string[] = [];
      const bottom = window.innerHeight / 2;
      for (const element of document.querySelectorAll<HTMLElement>('*')) {
        const box = element.getBoundingClientRect();
        if (box.top < bottom || box.width < window.innerWidth * 0.8) continue;
        const style = getComputedStyle(element);
        const width = Number.parseFloat(style.borderTopWidth);
        if (width > 0 && style.borderTopStyle !== 'none') {
          found.push(`${element.tagName}.${element.className} ${style.borderTopWidth}`);
        }
      }
      return found;
    });

    expect(borders).toEqual([]);
  });

  /**
   * Nothing pressable off the side of the screen.
   *
   * The gallery's toolbar grew a control at a time until the last two — the
   * blur and the grid layout — sat past the right-hand edge, where a phone
   * simply cannot reach them: the bar does not scroll, so they were not hidden,
   * they were gone. Measured across every screen rather than asserted on the
   * one that broke, because the way this happens is a control added to a row
   * that already fitted.
   */
  /**
   * The blur is the last button in every top row.
   *
   * It is the one control here reached for without looking — somebody has just
   * sat down beside you — and a button that is third from the right on one
   * screen and last on another is a button you have to find first.
   */
  test('keeps the blur in the same corner on every screen', async ({ page }) => {
    for (const route of ['/gallery', '/chat']) {
      await open(page, route);
      const blur = page.getByRole('button', { name: 'Blur every image' });
      await expect(blur).toBeVisible();

      const box = (await blur.boundingBox())!;
      const others = await page.locator('header, .safe-t').first().getByRole('button').all();

      for (const other of others) {
        const at = await other.boundingBox();
        // Same row, and nothing to the right of it.
        if (!at || Math.abs(at.y - box.y) > 8) continue;
        expect(at.x, `a button right of the blur on ${route}`).toBeLessThanOrEqual(box.x + 1);
      }
    }
  });

  test('keeps every control on the screen', async ({ page }) => {
    for (const route of ['/gallery', '/favorites', '/queue', '/generate', '/chat', '/settings']) {
      await open(page, route);
      // The bar renders with the screen; the pictures under it can take longer.
      await expect(page.locator('nav').first()).toBeVisible();

      const escaped = await page.evaluate(() => {
        const width = window.innerWidth;
        return Array.from(document.querySelectorAll<HTMLElement>('button, a, input'))
          .filter((node) => {
            const box = node.getBoundingClientRect();
            if (box.width === 0 && box.height === 0) return false;
            // Half a pixel of slack for sub-pixel layout, and only horizontally:
            // a long screen scrolls, a wide one is broken.
            return box.right > width + 0.5 || box.left < -0.5;
          })
          .map((node) => `${node.getAttribute('aria-label') ?? node.textContent?.trim() ?? ''}`);
      });

      expect(escaped, `controls off the side of ${route}`).toEqual([]);
    }
  });

  /*
   * The drag that took the whole interface with it.
   *
   * A touch drag beginning on the tab bar was handed to the document, which
   * scrolled the app up and left a band of background where it had been. All
   * three conditions that allowed it are asserted, because the gesture itself
   * cannot be: a mouse drag never scrolls a page, so driving one here would
   * pass whether the fix were present or not.
   */
  test('cannot be dragged away by the tab bar', async ({ page }) => {
    await open(page, '/gallery');

    // The bar is not a scrollable surface, so a drag starting on it is not a
    // scroll — which is what stopped the document being handed the gesture.
    await expect(page.locator('nav').first()).toHaveCSS('touch-action', 'none');

    for (const selector of ['html', 'body']) {
      const element = page.locator(selector);
      await expect(element).toHaveCSS('overscroll-behavior-y', 'none');

      /*
       * And there is nothing for it to scroll even if it were handed one.
       * `clip` rather than `hidden` on purpose: `hidden` would make these
       * scroll containers, which silently breaks every sticky header in the
       * app — so the overflow value is asserted too, not just the outcome.
       */
      await expect(element).toHaveCSS('overflow-y', 'clip');
      const scrollable = await element.evaluate(
        (node) => node.scrollHeight > node.clientHeight + 1,
      );
      expect(scrollable).toBe(false);
    }
  });

  test('cuts the gallery into days you can fold away', async ({ page }) => {
    // Every other picture in a folded day, so folding one of two leaves one.
    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { dayPreview: { gallery: 2, favorites: 5 } } }),
    );

    await makePicture(page, 'a lighthouse in fog', 1);
    await backdateEverything(1);
    await makePicture(page, 'a lighthouse at noon', 2);
    await makePicture(page, 'a lighthouse at noon again', 3);

    await open(page, '/gallery');

    // Two days, most recent first, each counting its own pictures.
    const dividers = page.getByTestId('day-divider');
    await expect(dividers).toHaveCount(2);
    await expect(dividers.nth(0)).toHaveAttribute('aria-label', 'Today, 2 pictures');
    await expect(dividers.nth(1)).toHaveAttribute('aria-label', 'Yesterday, 1 picture');

    const today = page.locator('img[alt*="at noon"]');
    const yesterday = page.locator('img[alt*="in fog"]');
    await expect(today).toHaveCount(2);
    await expect(yesterday.first()).toBeVisible();
    await page.screenshot({ path: 'test-results/65-gallery-days.png' });

    /*
     * Tapping the divider folds that day, and only that day.
     *
     * Folded is not empty: a folded day keeps every n-th picture, so it is
     * still something you can recognise rather than a date you have to open.
     * See the fold-by-default test below for the rule that decides which days
     * start that way.
     */
    await dividers.nth(0).click();
    await expect(dividers.nth(0)).toHaveAttribute('aria-expanded', 'false');
    await expect(today).toHaveCount(1);
    await expect(dividers.nth(0)).toContainText('1 shown');
    await expect(yesterday.first()).toBeVisible();

    // And it stays folded across a reload — the point of remembering it.
    await open(page, '/gallery');
    await expect(page.getByTestId('day-divider').nth(0)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('img[alt*="at noon"]')).toHaveCount(1);

    // Tapping again brings the whole day back.
    await page.getByTestId('day-divider').nth(0).click();
    await expect(page.locator('img[alt*="at noon"]')).toHaveCount(2);
  });

  /**
   * Days you have finished with start folded, and still show what they were.
   *
   * The old rule was "everything open until you fold it", which costs one tap
   * per day forever and is a decision nobody wants to make daily. The new one
   * is that today and yesterday are open and the rest are not — and that a
   * folded day is not blank: it keeps every n-th picture, so it is still
   * something you can recognise rather than a date you have to open.
   */
  test('folds older days by itself, and leaves a sample of each showing', async ({ page }) => {
    // One in every two, so three pictures make a sample of two — enough to
    // prove it is a sample and not the lot, at three renders rather than forty.
    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { dayPreview: { gallery: 2, favorites: 5 } } }),
    );

    await makePicture(page, 'the first of the old day', 1);
    await makePicture(page, 'the second of the old day', 2);
    await makePicture(page, 'the third of the old day', 3);
    await backdateEverything(3);
    await makePicture(page, 'one from today', 4);

    await open(page, '/gallery');

    const dividers = page.getByTestId('day-divider');
    await expect(dividers).toHaveCount(2);

    // Today is open without being asked; the older day is not.
    await expect(dividers.nth(0)).toHaveAttribute('aria-expanded', 'true');
    await expect(dividers.nth(1)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('img[alt*="from today"]').first()).toBeVisible();

    /*
     * Two of the three, and the heading says so.
     *
     * The count beside the date is the whole day — folding must not make a day
     * look smaller than it is — and "2 shown" is what stops the strip below
     * being mistaken for all of it.
     */
    // Named by its weekday, which moves with the calendar — what is being
    // asserted is the count, and that it is the whole day rather than the
    // sample.
    await expect(dividers.nth(1)).toHaveAttribute('aria-label', /, 3 pictures$/);
    await expect(dividers.nth(1)).toContainText('2 shown');
    await expect(page.locator('img[alt*="old day"]')).toHaveCount(2);
    await page.screenshot({ path: 'test-results/102-folded-day-preview.png' });

    // Opening it shows the day entire, and the note about the sample goes.
    await dividers.nth(1).click();
    await expect(page.locator('img[alt*="old day"]')).toHaveCount(3);
    await expect(dividers.nth(1)).not.toContainText('shown');
  });

  test('sorts the gallery, and drops the day headings when the order crosses them', async ({
    page,
  }) => {
    await makePicture(page, 'the older one', 1);
    await backdateEverything(1);
    await makePicture(page, 'the newer one', 2);

    await open(page, '/gallery');
    await expect(page.getByTestId('day-divider').nth(0)).toHaveAttribute('aria-label', /^Today/);

    await page.getByRole('button', { name: 'Sort and filter' }).click();
    await page.getByRole('button', { name: /Oldest first/ }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    // Same two days, the other way up.
    await expect(page.getByTestId('day-divider').nth(0)).toHaveAttribute(
      'aria-label',
      /^Yesterday/,
    );
    await expect(page.locator('img[alt*="older one"]').first()).toBeVisible();

    /*
     * Sorting by rating deliberately mixes days, so heading the list with
     * dates would be a lie about what you are looking at.
     */
    await page.getByRole('button', { name: 'Sort and filter' }).click();
    await page.getByRole('button', { name: /Best rated/ }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    await expect(page.getByTestId('day-divider')).toHaveCount(0);
    await expect(page.locator('img[alt*="one"]').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/66-gallery-sorted.png' });
  });
});

/**
 * The cover that goes up when you are no longer looking at the app.
 *
 * The moment it is for is the one you did not plan: the phone locked and handed
 * back, the screen shared, the laptop turned round. What has to be true is
 * narrow and testable — the cover is opaque, it is over everything but the
 * navigation, and the way back in is a tap.
 */
test.describe('the privacy cover', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Leaving the app, as the browser reports it. */
  const leave = (page: Page) =>
    page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

  test('covers everything but the tab bar, and a tap brings it back', async ({ page }) => {
    await open(page, '/gallery');

    const cover = page.getByTestId('privacy-cover');
    await expect(cover).toHaveCount(0);

    await leave(page);
    await expect(cover).toBeVisible();
    await page.screenshot({ path: 'test-results/103-privacy-cover.png' });

    /*
     * Opaque, and nothing of the app is visible through it.
     *
     * Asserted by measurement rather than by reading a class: a frosted pane
     * over the gallery is still a gallery you can read the shape of, and the
     * shape is the part somebody recognises across a room.
     */
    const solid = await cover.evaluate((node) => {
      const style = getComputedStyle(node);
      const match = /rgba?\(([^)]+)\)/.exec(style.backgroundColor);
      const alpha = match ? Number(match[1]!.split(',')[3] ?? '1') : 1;
      return alpha === 1 && style.opacity === '1';
    });
    expect(solid).toBe(true);

    // The tab bar stays on top of it, which is what makes it feel like part of
    // the app rather than a crash: the way out is the navigation that was
    // always there. Asked of the page — what is under the middle of the tab —
    // rather than of the boxes, because the cover is the whole screen now and
    // the bar is lifted over it.
    const tab = page.getByRole('link', { name: 'Gallery' });
    await expect(tab).toBeVisible();
    expect(await onTop(tab)).toBe(true);

    // A tap anywhere on it puts you back where you were.
    await cover.click();
    await expect(cover).toHaveCount(0);
    await expect(page).toHaveURL(/\/gallery$/);
  });

  /** Whether this element is what a tap at its centre would land on. */
  const onTop = (target: import('@playwright/test').Locator) =>
    target.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit !== null && node.contains(hit);
    });

  /*
   * Over the full-screen layers too.
   *
   * The viewer and every sheet are layers of their own above the app, and the
   * cover used to sit inside the app, under them — so leaving with a picture
   * open left the picture on screen, the one case the cover is most for.
   */
  test('covers a picture open in the viewer, and the tabs still work', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('not for the room');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await dismissResult(page);
    await page.getByRole('link', { name: 'Gallery' }).click();
    await page.locator('main img').first().click({ timeout: 60_000 });
    const picture = page.getByTestId('viewer-image');
    await expect(picture).toBeVisible();

    await leave(page);
    const cover = page.getByTestId('privacy-cover');
    await expect(cover).toBeVisible();
    expect(await onTop(cover)).toBe(true);
    // The picture is still there underneath, just not what is on top.
    expect(await onTop(picture)).toBe(false);
    await page.screenshot({ path: 'test-results/103-privacy-cover-viewer.png' });

    await page.getByRole('link', { name: 'Supervisor' }).click();
    await expect(cover).toHaveCount(0);
    await expect(page).toHaveURL(/\/supervisor$/);
  });

  /*
   * Opening the file chooser blurs the window while the app is the thing in
   * use. Covering it then put the cover over the picture being attached.
   */
  test('stays down while a file is being chosen', async ({ page }) => {
    await open(page, '/gallery');
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.dataset.testid = 'probe-file';
      document.body.append(input);
    });
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-testid="probe-file"]').click();
    await chooser;
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(300);
    await expect(page.getByTestId('privacy-cover')).toHaveCount(0);

    // Back from the chooser, a blur is a blur again.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await leave(page);
    await expect(page.getByTestId('privacy-cover')).toBeVisible();
  });

  test('a tab lifts it and goes where it says', async ({ page }) => {
    await open(page, '/gallery');
    await leave(page);
    await expect(page.getByTestId('privacy-cover')).toBeVisible();

    await page.getByRole('link', { name: 'Supervisor' }).click();
    await expect(page.getByTestId('privacy-cover')).toHaveCount(0);
    await expect(page).toHaveURL(/\/supervisor$/);
  });

  /*
   * Put back however the test ended.
   *
   * The switch below is a server setting, so a test that fails part way through
   * leaves it off for every test after it — including the two above, which then
   * fail for a reason that has nothing to do with them. One red test turning
   * into three is how a suite stops being read.
   */
  test.afterEach(async () => {
    await withApi((ctx) => ctx.patch('/api/settings', { data: { privacy: { cover: true } } }));
  });

  test('stays down entirely once it is switched off', async ({ page }) => {
    await withApi((ctx) => ctx.patch('/api/settings', { data: { privacy: { cover: false } } }));

    /*
     * Waited for, rather than assumed.
     *
     * The cover is armed optimistically — it is on by default, so the app
     * assumes it rather than leaving the first moment after sign-in uncovered.
     * Leaving before the answer arrives is therefore *expected* to raise it.
     * What this test is about is the answer: once it is in, the cover comes
     * down and stays down.
     */
    const settled = page.waitForResponse(
      (response) => response.url().includes('/api/settings') && response.ok(),
    );
    await open(page, '/gallery');
    await settled;

    await leave(page);
    // Given a moment to be wrong, rather than asserted the instant after.
    await page.waitForTimeout(400);
    await expect(page.getByTestId('privacy-cover')).toHaveCount(0);
  });
});

test.describe('designs', () => {
  const DESIGNS = [
    { label: 'iOS', value: 'ios' },
    { label: 'HeroUI', value: 'hero' },
    { label: 'shadcn/ui', value: 'shadcn' },
    { label: 'Classic', value: 'classic' },
  ] as const;

  /**
   * Each library draws the switch its own way, and the switch has to stay the
   * same control underneath: a named switch whose state is read out, whose
   * drawing stays inside it, and which flips once per tap.
   */
  test('switches the whole app to each design and back, keeping every control', async ({
    page,
  }) => {
    await open(page, '/settings?in=pictures');
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-design', 'classic');

    for (const design of DESIGNS) {
      const choice = page.getByRole('group', { name: 'Design' }).getByRole('button', {
        name: new RegExp(`^${design.label.replace('/', '\\/')}`),
      });
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(root).toHaveAttribute('data-design', design.value);

      const blur = page.getByRole('switch', { name: 'Blur every image' });
      await expect(blur).toHaveAttribute('aria-checked', 'false');
      await blur.click();
      await expect(blur).toHaveAttribute('aria-checked', 'true');
      await expect(root).toHaveAttribute('data-blur', 'on');

      // Whatever the library draws stays inside the control.
      const track = (await blur.boundingBox())!;
      for (const part of await blur.locator('span').all()) {
        const box = await part.boundingBox();
        if (!box || box.width < 2) continue;
        expect(box.x).toBeGreaterThanOrEqual(track.x - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(track.x + track.width + 1);
      }

      // Konsta's drawing has a checkbox of its own; it must not be a second control.
      await expect(blur.locator('input')).toHaveCount(design.value === 'ios' ? 1 : 0);
      await expect(page.getByRole('checkbox')).toHaveCount(0);
      if (design.value === 'ios') {
        // Nor something the keyboard can land on.
        await expect(blur.locator('[inert]')).toHaveCount(1);
      }

      await blur.click();
      await expect(blur).toHaveAttribute('aria-checked', 'false');

      // A button is still a button with its name, under every library.
      await expect(page.getByRole('button', { name: 'Delete all media…' })).toBeVisible();

      if (process.env.LATENT_DESIGN_SHOTS) {
        await page.screenshot({ path: `${process.env.LATENT_DESIGN_SHOTS}/${design.value}.png` });
      }
    }
  });

  test('keeps the chosen design across a reload, before the first paint', async ({ page }) => {
    await open(page, '/settings?in=pictures');
    await page.getByRole('group', { name: 'Design' }).getByRole('button', { name: /^iOS/ }).click();
    await page.reload();
    // Set by the entry script, so it is there as soon as the page is.
    await expect(page.locator('html')).toHaveAttribute('data-design', 'ios');
    await expect(page.locator('html')).toHaveClass(/k-ios/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#000000');

    await page
      .getByRole('group', { name: 'Design' })
      .getByRole('button', { name: /^Classic/ })
      .click();
    await expect(page.locator('html')).not.toHaveClass(/k-ios/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0a0a0f');
  });
});

test.describe('restarting Latent', () => {
  /*
   * Only as far as the confirmation: pressing it for real would restart the
   * server this run is talking to. The restart itself is covered by the
   * server's own tests, with the process exit stubbed out.
   */
  test('offers a restart in System settings, and asks first', async ({ page }) => {
    await open(page, '/settings?in=system');
    const section = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'Restart' }),
    });
    await expect(section).toBeVisible();
    await section.getByRole('button', { name: /^(Restart Latent|Stop Latent…)$/ }).click();
    await expect(
      section.getByRole('button', { name: /^(Restart now|Stop Latent)$/ }),
    ).toBeVisible();
    await page.screenshot({ path: 'test-results/restart-latent.png' });
    await section.getByRole('button', { name: 'Cancel' }).click();
    await expect(section.getByRole('button', { name: /^(Restart now|Stop Latent)$/ })).toHaveCount(
      0,
    );
  });
});
