import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, request as apiRequest, test, type Page } from '@playwright/test';

import {
  editWithReference,
  img2img,
  loadImageFromFolder,
  ltxVideoGguf,
  minimaxMusic,
  mediaDirector,
  minimaxReferencePicker,
  sd15Txt2Img,
  sdxlBaseRefiner,
  videoCombine,
  sd15Txt2ImgUi,
  subgraphVideoUi,
  subgraphSwitchesUi,
  groupedCanvasUi,
  sd15WithLoraInput,
  uiFormatWorkflow,
  withLlamaServer,
  withPresetChat,
  withTextPreview,
} from '../shared/src/fixtures/workflows.js';
import { defaultSampling } from '../shared/src/apiTypes.js';
import { renderPlaceholder } from '../server/src/mock/png.js';

/**
 * The full journey a phone user takes: import a workflow, generate, watch it
 * run, and find the result in the gallery.
 *
 * Each test resets server state through the API rather than assuming a fresh
 * database — the dev server is reused between runs, so "it passed once" must
 * not depend on what a previous run left behind.
 */

const BASE_URL = process.env.LATENT_E2E_URL ?? 'http://127.0.0.1:6173';
const WORKFLOW_NAME = 'sd15 txt2img';
const PASSWORD = 'e2e-password';

async function withApi<T>(
  fn: (ctx: Awaited<ReturnType<typeof apiRequest.newContext>>) => Promise<T>,
) {
  const ctx = await apiRequest.newContext({ baseURL: BASE_URL });
  try {
    // Every API route needs a session now.
    await ctx.post('/api/auth/login', { data: { password: PASSWORD } });
    return await fn(ctx);
  } finally {
    await ctx.dispose();
  }
}

/**
 * The same, with a pass for the notes about what you like.
 *
 * Those routes want the password a second time — being signed in is
 * deliberately not enough for that one screen — so a test that sets them up
 * buys a pass the way the app does.
 */
/**
 * Open the notes sheet, which asks for the password even though you are in.
 *
 * A helper because it is now two steps everywhere, and because the assertion
 * that it *is* two steps belongs in one test rather than in all of them.
 */
async function openTasteSheet(page: Page) {
  await page.getByRole('button', { name: 'What you like' }).click();
  const sheet = page.getByRole('dialog', { name: 'What you like' });
  const password = sheet.getByLabel('Password');
  if (await password.isVisible().catch(() => false)) {
    await password.fill(PASSWORD);
    await sheet.getByRole('button', { name: 'Open' }).click();
    await expect(password).toBeHidden();
  }
  return sheet;
}

async function withTaste<T>(
  fn: (
    ctx: Awaited<ReturnType<typeof apiRequest.newContext>>,
    headers: Record<string, string>,
  ) => Promise<T>,
) {
  return withApi(async (ctx) => {
    const opened = (await (
      await ctx.post('/api/taste/unlock', { data: { password: PASSWORD } })
    ).json()) as { ticket: string };
    return fn(ctx, { 'x-latent-taste': opened.ticket });
  });
}

/**
 * Sign in if the login screen is showing.
 *
 * Each Playwright test gets a fresh browser context, so the session cookie does
 * not carry over between them.
 */
async function signIn(page: Page) {
  const password = page.getByPlaceholder('Password');
  if (await password.isVisible().catch(() => false)) {
    await password.fill(PASSWORD);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(password).toBeHidden();
  }
}

/**
 * Go to a route and make sure we are past the login screen.
 *
 * The app renders a spinner while it fetches `/api/status`, so checking for the
 * password field immediately can miss it and leave the test poking at a login
 * screen that appears a moment later. Wait for the app to settle on one of its
 * two possible shells first.
 */
async function open(page: Page, path = '/') {
  await page.goto(path);
  await page
    .locator('nav, input[placeholder="Password"]')
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 });
  await signIn(page);
  // Past login, the tab bar is always present.
  await page.locator('nav').first().waitFor({ state: 'visible', timeout: 20_000 });
}

/**
 * Put away the result sheet.
 *
 * Only open when the progress bar was left open — see the rule in `LiveBar` —
 * so for most tests there is nothing here to close. Short on purpose: when it
 * is up it is up the moment the run ends, so a long wait here would only be
 * time spent proving a negative.
 */
async function dismissResult(page: Page) {
  const dismiss = page.getByRole('button', { name: 'Dismiss' });
  try {
    await dismiss.waitFor({ state: 'visible', timeout: 1_500 });
  } catch {
    return;
  }
  await dismiss.click();
}

/**
 * Blocks, Random and Monitor live behind the "More" tab now, so getting to one
 * is two taps rather than one. In its own helper because every test that uses
 * those screens would otherwise repeat it.
 */
async function openModule(
  page: Page,
  label: 'Blocks' | 'Models' | 'Random' | 'Monitor' | 'Supervisor' | 'Study' | 'Cut',
) {
  // Supervisor is a tab of its own; the rest are behind More.
  const tab = page.getByRole('link', { name: label, exact: true });
  if (await tab.isVisible()) {
    await tab.click();
    return;
  }
  await page.getByRole('button', { name: 'More modules' }).click();
  await page.getByTestId('more-menu').getByRole('button', { name: label }).click();
  await expect(page.getByTestId('more-menu')).toHaveCount(0);
}

/**
 * Wipe everything a test could observe, so a run never depends on what a
 * previous one left behind. The dev server is reused between runs, so this has
 * to cover every user-visible collection — not just the obvious two.
 */
async function resetState() {
  await withApi(async (ctx) => {
    /*
     * The queue, first of all.
     *
     * It is state a test can observe — the Queue screen lists it — and it was
     * the one collection this did not wipe, which is how a batch queued by one
     * test turned up among another's cards and failed it on a value it never
     * asked for. Two describes had grown their own copy of these two lines for
     * exactly that reason; this is where they belong.
     *
     * Before the gallery is emptied, not after: a job that finishes during the
     * reset would otherwise write its row in behind us.
     */
    await ctx.delete('/api/queue');
    await ctx.post('/api/queue/interrupt');

    const workflows = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
    for (const workflow of workflows) await ctx.delete(`/api/workflows/${workflow.id}`);

    const gallery = (await (await ctx.get('/api/gallery?limit=100')).json()) as {
      items: { id: string }[];
    };
    for (const item of gallery.items) await ctx.delete(`/api/gallery/${item.id}`);
    // Failed runs are no longer in the gallery; they have their own list.
    await ctx.delete('/api/generations/failed');

    const favorites = (await (await ctx.get('/api/favorites')).json()) as { id: string }[];
    for (const favorite of favorites) await ctx.delete(`/api/favorites/${favorite.id}`);

    const blocks = (await (await ctx.get('/api/prompt-blocks')).json()) as { id: string }[];
    for (const block of blocks) await ctx.delete(`/api/prompt-blocks/${block.id}`);

    /*
     * Notes about what the user likes go into the system prompt, so one left
     * behind would quietly colour every later chat test's reply.
     */
    const opened = (await (
      await ctx.post('/api/taste/unlock', { data: { password: PASSWORD } })
    ).json()) as { ticket: string };
    const pass = { 'x-latent-taste': opened.ticket };
    const taste = (await (await ctx.get('/api/taste', { headers: pass })).json()) as {
      categories: { id: string }[];
      entries: { id: string }[];
    };
    for (const entry of taste.entries ?? []) {
      await ctx.delete(`/api/taste/entries/${entry.id}`, { headers: pass });
    }
    for (const category of taste.categories ?? []) {
      await ctx.delete(`/api/taste/categories/${category.id}`, { headers: pass });
    }

    /*
     * System prompts reach into every workflow with a field of the same name,
     * so one left behind would quietly rewrite a later test's text input. The
     * chat's choice of one goes with them.
     */
    const prompts = (await (await ctx.get('/api/system-prompts')).json()) as { id: string }[];
    for (const prompt of prompts) await ctx.delete(`/api/system-prompts/${prompt.id}`);

    /*
     * And for the same reason, the general arrangement: it reaches into every
     * workflow's form by field name, so one left behind would move a later
     * test's fields out from under it.
     */
    await ctx.patch('/api/settings', { data: { fieldArrangement: [] } });

    /*
     * Model notes are server state too, and the words in one are what the
     * Models screen shows — a set left behind reads as the file's own metadata
     * having changed, which is a confusing way to fail.
     */
    for (const folder of ['loras', 'checkpoints']) {
      const listed = (await (await ctx.get(`/api/models?folder=${folder}`)).json()) as {
        models: { name: string; note: unknown }[];
      };
      for (const model of listed.models ?? []) {
        if (!model.note) continue;
        /*
         * Deleted, not blanked. Blanking the fields leaves the Civitai half of
         * the note behind — it is patched, not replaced — and a description
         * surviving into the next test reads as the file's own metadata having
         * changed, which is a baffling way to fail.
         */
        await ctx.delete(`/api/models/${folder}/${encodeURIComponent(model.name)}/note`);
      }
    }

    /*
     * Model servers are connections now. The ComfyUI one is left alone — it is
     * what the whole suite runs against — but a stale llama entry would point
     * the chat at a port from a previous test.
     */
    const connections = (await (await ctx.get('/api/connections')).json()) as {
      id: string;
      kind: string;
    }[];
    for (const connection of connections) {
      if (connection.kind === 'llama') await ctx.delete(`/api/connections/${connection.id}`);
    }

    // Random prompt mode is server-side state; leaving it on would silently
    // rewrite the prompt in every test that follows.
    await ctx.patch('/api/prompt-mode', {
      data: {
        enabled: false,
        blockIds: [],
        minBlocks: 2,
        maxBlocks: 4,
        keepTyped: true,
        groupLimits: {},
        params: [],
      },
    });

    const setups = (await (await ctx.get('/api/prompt-mode/presets')).json()) as { id: string }[];
    for (const setup of setups) await ctx.delete(`/api/prompt-mode/presets/${setup.id}`);

    // Studies own generations of their own, hidden from the gallery — so
    // deleting gallery entries above does not reach them.
    const studies = (await (await ctx.get('/api/studies')).json()) as { id: string }[];
    for (const study of studies) await ctx.delete(`/api/studies/${study.id}`);

    /*
     * The ComfyUI folder drives importing, the input picker and the workflow
     * scan, so a test that sets one must not leave it for the next — and the
     * queue policy decides whether Generate keeps or drops what is already
     * waiting, which quietly breaks any later test that queues a batch.
     */
    await ctx.patch('/api/settings', {
      data: {
        comfyRoot: null,
        importRoot: null,
        inputRoot: null,
        queuePolicy: 'append',
      },
    });

    // Endless generation is server-side and survives a reload, let alone a test.
    await ctx.put('/api/generate/endless', {
      data: { workflowId: '', values: {}, enabled: false },
    });
  });

  /*
   * The portable settings files, which are deliberately *not* part of the
   * database: a re-imported workflow adopts the arrangement a previous install
   * had for that name, so leaving them in place would carry one test's form
   * layout into the next one's freshly seeded workflow.
   */
  for (const name of ['latent-settings.json', 'latent-prompt-blocks.json']) {
    rmSync(join('data/e2e', name), { force: true });
  }
}

/** Import a workflow directly, for tests whose subject isn't the import flow. */
async function seedWorkflow(name = WORKFLOW_NAME) {
  await withApi(async (ctx) => {
    await ctx.post('/api/workflows', { data: { name, graph: sd15Txt2Img } });
  });
}

/**
 * To the Queue screen: its own entry on a tablet's rail, under More on a phone.
 */
async function openQueue(page: Page) {
  const link = page.getByRole('link', { name: 'Queue' });
  if (await link.isVisible()) {
    await link.click();
    return;
  }
  await page.getByRole('button', { name: 'More modules' }).click();
  await page
    .getByTestId('more-menu')
    .getByRole('button', { name: /^Queue/ })
    .click();
}

async function importViaUi(page: Page, name: string, graph: unknown) {
  await open(page, '/settings?in=workflows');
  // Exact: a configured import folder puts a "Show <path>" button on the same
  // screen, and those paths contain the word "import".
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: `${name}.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(graph)),
  });
}

/**
 * A `DataTransfer` carrying one small PNG, built inside the page.
 *
 * Playwright cannot start a drag from the operating system, so a drop is driven
 * by dispatching the events with a transfer the page made for itself. The file
 * is real bytes — the handler filters on `type`, and a stub with the wrong
 * shape would pass a test the browser would not.
 */
async function fileTransfer(page: Page) {
  return page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    // A 1×1 PNG, which is all the drop path needs to see.
    const bytes = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      ),
      (character) => character.charCodeAt(0),
    );
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    return transfer;
  });
}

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
      const mock = await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8188' });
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
      const mock = await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8188' });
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
    await page.getByRole('button', { name: 'Delete all generated media…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Delete all generated media' });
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
    const manifest = await page.request.get(`${BASE_URL}/manifest.webmanifest`);
    expect(manifest.ok()).toBe(true);

    const parsed = (await manifest.json()) as { name: string; display: string; icons: unknown[] };
    expect(parsed.name).toBe('Latent');
    expect(parsed.display).toBe('standalone');
    expect(parsed.icons.length).toBeGreaterThan(0);

    // The icons the manifest promises must actually be served.
    expect((await page.request.get(`${BASE_URL}/icon-192.png`)).ok()).toBe(true);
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

test.describe('gallery, favourites and the prompt builder', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Generate a batch and wait until at least `count` images exist. */
  async function generate(page: Page, prompt: string, batch = 1) {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill(prompt);
    if (batch > 1) await page.getByRole('button', { name: String(batch), exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await expect
      .poll(
        async () => {
          const page2 = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as { items: { images: unknown[] }[] };
          });
          return page2.items.reduce((total, item) => total + item.images.length, 0);
        },
        { timeout: 40_000 },
      )
      .toBeGreaterThanOrEqual(batch);
  }

  test('only ever loads thumbnails in the grid', async ({ page }) => {
    await generate(page, 'thumbnail check');

    const requested: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/view')) requested.push(request.url());
    });

    await open(page, '/gallery');
    await expect(page.locator('img[alt*="thumbnail check"]').first()).toBeVisible({
      timeout: 20_000,
    });
    await page.waitForTimeout(500);

    // Every image the grid pulls must be a preview — that is the whole point of
    // the data-saving requirement.
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((url) => url.includes('preview='))).toBe(true);

    /*
     * And the bytes really are the small version. Asserting the URL alone would
     * pass even if the server quietly served the full-size file — which is
     * exactly what it did for months, because ComfyUI's `preview=` re-encodes
     * without resizing and the mock used to hide that by resizing. So check
     * what the browser actually decoded: the mock renders results at 512px,
     * and a thumbnail is 384.
     */
    const decoded = await page
      .locator('img[alt*="thumbnail check"]')
      .first()
      .evaluate((image: HTMLImageElement) => image.naturalWidth);
    expect(decoded).toBe(384);
  });

  /**
   * A long gallery used to stutter. Two causes, both fixed: reporting an image's
   * size was a React Query mutation that re-rendered every tile on each of the
   * hundred loads, and off-screen tiles were still being laid out and painted.
   */
  test('keeps a long grid cheap to scroll', async ({ page }) => {
    await generate(page, 'scroll load', 8);

    /*
     * Every size report this page makes, from the moment the gallery opens.
     *
     * Watched from before the first tile rather than from after it: a tile
     * scrolled into view for the first time is *allowed* to report — that is
     * the one measurement it exists to take — so what has to be proved is that
     * nothing reports twice, and that can only be seen across the whole visit.
     */
    const reports: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/dimensions')) reports.push(request.postData() ?? '');
    });

    await open(page, '/gallery');
    await expect(page.locator('img[alt*="scroll load"]').first()).toBeVisible({ timeout: 30_000 });

    // Off-screen tiles opt out of rendering work.
    const contained = await page
      .locator('img[alt*="scroll load"]')
      .first()
      .evaluate((image: HTMLImageElement) => {
        const tile = image.closest('div[style]');
        return tile ? getComputedStyle(tile).contentVisibility : null;
      });
    expect(contained).toBe('auto');

    await page.locator('main').evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await page.waitForTimeout(600);
    await page.locator('main').evaluate((element) => element.scrollTo(0, 0));
    await page.waitForTimeout(600);

    /*
     * Each image reports its size at most once, ever. Before, this fired on
     * every load and on every remount — the request storm that came with the
     * re-render storm — so scrolling a long grid up and down was a request per
     * tile per pass.
     */
    expect(reports.length).toBeGreaterThan(0);
    expect(new Set(reports).size).toBe(reports.length);
  });

  /**
   * A tile is the shape of its picture, when its row agrees on a shape.
   *
   * The grid used to be squares, which crops a third off a 2:3 portrait — and
   * a gallery of generated pictures is mostly not square, because the ratio was
   * chosen on purpose when the picture was made. Rows are a twelfth of a column
   * tall now, so any shape between 2:1 and 1:2 is drawable; the row decides,
   * because a row with two heights in it leaves a hole under the shorter one.
   *
   * Measured in the browser rather than asserted on a style string: the height
   * comes out of sub-row spans, a zero row gap and the tile's own padding, and
   * the only thing worth checking is what all that arithmetic actually drew.
   */
  test('draws a row of portraits as portraits, not as squares', async ({ page }) => {
    // The seeded workflow, told to make portraits. Through the stored values
    // rather than a second workflow, so the picker is not part of this test.
    await withApi(async (ctx) => {
      const listed = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
      await ctx.patch(`/api/workflows/${listed[0]!.id}`, {
        data: { lastValues: { '5.width': 512, '5.height': 768 } },
      });
    });

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a portrait');
    await page.getByRole('button', { name: '4', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    await page.getByRole('button', { name: 'Grid layout' }).click();
    await page.getByLabel('Columns').fill('2');
    await page.getByRole('button', { name: 'Done' }).click();

    // The picture's own box: the tile minus its gutter padding, which is the
    // thing whose shape this test is about.
    const tiles = page.getByRole('img', { name: 'a portrait' });
    await expect(tiles).toHaveCount(4, { timeout: 60_000 });

    /*
     * The shape is only known once the browser has loaded a picture and told
     * the server how big it is, so the first paint is square and the tiles
     * settle a moment later. Poll rather than race it.
     */
    await expect
      .poll(
        async () => {
          const boxes = await tiles.evaluateAll((nodes) =>
            nodes.map((node) => {
              const box = node.getBoundingClientRect();
              return { width: box.width, height: box.height, top: Math.round(box.top) };
            }),
          );
          if (boxes.some((box) => box.width === 0)) return 0;
          return boxes[0]!.height / boxes[0]!.width;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(1.3);

    const boxes = await tiles.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { width: box.width, height: box.height, top: Math.round(box.top) };
      }),
    );

    // 512x768 is 1.5 tall for its width, within the half-unit the row grid
    // rounds to.
    for (const box of boxes) {
      expect(box.height / box.width).toBeGreaterThan(1.4);
      expect(box.height / box.width).toBeLessThan(1.6);
    }

    // And nothing is ragged: two columns, so the four tiles are two pairs, and
    // each pair shares a top edge and a height.
    expect(boxes[0]!.top).toBe(boxes[1]!.top);
    expect(boxes[2]!.top).toBe(boxes[3]!.top);
    expect(Math.round(boxes[0]!.height)).toBe(Math.round(boxes[1]!.height));
    expect(boxes[2]!.top).toBeGreaterThan(boxes[0]!.top);

    await page.screenshot({ path: 'test-results/93-portrait-tiles.png' });
  });

  test('lets the grid width be changed and remembers it', async ({ page }) => {
    await generate(page, 'grid check');
    await open(page, '/gallery');

    await page.getByRole('button', { name: 'Grid layout' }).click();
    await page.getByLabel('Columns').fill('4');
    await page.getByRole('button', { name: 'Done' }).click();

    const grid = page.locator('div[style*="grid-template-columns"]').first();
    await expect(grid).toHaveAttribute('style', /repeat\(4,/);

    // The choice belongs to the device, so it must survive a reload.
    await page.reload();
    await signIn(page);
    await expect(page.locator('div[style*="grid-template-columns"]').first()).toHaveAttribute(
      'style',
      /repeat\(4,/,
    );
  });

  test('skips past queued placeholders to the newest finished image', async ({ page }) => {
    // One finished image, then a queue of slow jobs stacked on top of it.
    await generate(page, 'the one I want to see');

    await open(page, '/');
    await page.getByRole('button', { name: /Steps/ }).click();
    await page.getByRole('textbox', { name: 'Steps' }).fill('60');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: '8', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();

    // The finished image must be on screen without scrolling, even though eight
    // placeholders now sit above it in the list.
    const thumb = page.locator('img[alt*="the one I want to see"]').first();
    await expect(thumb).toBeInViewport({ timeout: 20_000 });
    await page.screenshot({ path: 'test-results/11-gallery-autoscroll.png' });

    await withApi((ctx) => ctx.delete('/api/queue'));
    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  test('favourites an image and offers to make more like it', async ({ page }) => {
    await generate(page, 'a keeper');

    await open(page, '/gallery');
    await page.locator('img[alt*="a keeper"]').first().click();
    await page.getByRole('button', { name: /Favourite/ }).click();

    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('link', { name: 'Favourites' }).click();

    await expect(page.getByRole('heading', { name: 'Favourites' })).toBeVisible();
    const favorite = page.locator('img[alt="a keeper"]').first();
    await expect(favorite).toBeVisible({ timeout: 20_000 });

    // One tap opens the picture itself, and re-running it is an action on it.
    await favorite.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reseed', exact: true })).toBeVisible();

    /*
     * Favourites carry their own rating, separate from the gallery's: the
     * stars on the picture say it came out well, these say you want more like
     * it. It lives with the rest of what a favourite knows, behind Details.
     */
    await page.getByRole('button', { name: 'Details' }).click();
    // Scoped to the sheet: the picture's own stars are on the panel behind it,
    // and telling the two apart is the point of them being separate.
    await page
      .getByRole('group', { name: 'Want more like this' })
      .getByRole('button', { name: '4 stars' })
      .click();
    await page.screenshot({ path: 'test-results/12-favourites.png' });

    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('★★★★').first()).toBeVisible();
  });

  /**
   * A favourite opens in the viewer the gallery opens, in one tap.
   *
   * It used to get a stripped one with nothing on it, so the picture you had
   * already said you cared about was the one you could do least with. Then it
   * got a page of its own in front of the viewer, which was one tap too many
   * for looking at a picture you are already looking at a thumbnail of.
   */
  test('opens a favourite in the gallery’s own viewer', async ({ page }) => {
    await generate(page, 'the same viewer');

    await open(page, '/gallery');
    await page.locator('img[alt*="the same viewer"]').first().click();
    await page.getByRole('button', { name: /Favourite/ }).click();
    await page.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('link', { name: 'Favourites' }).click();
    const favorite = page.locator('img[alt="the same viewer"]').first();
    await expect(favorite).toBeVisible({ timeout: 20_000 });
    await favorite.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    // Every action the gallery's viewer carries, including the rating that
    // stores the bytes on this device.
    for (const name of ['Save', 'Keep', 'Reseed', 'Reuse', 'Upscale', 'Details']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Favourited' })).toBeVisible();
    await page.screenshot({ path: 'test-results/83-favourite-viewer.png' });

    // Rating from here writes to the run the favourite came from, which is only
    // possible because the viewer is looking at that run rather than at a copy.
    await page.getByRole('button', { name: '3 stars' }).click();
    await expect
      .poll(async () => {
        const gallery = await withApi(async (ctx) => {
          const response = await ctx.get('/api/gallery');
          return (await response.json()) as { items: { images: { rating: number }[] }[] };
        });
        return gallery.items.flatMap((item) => item.images).map((image) => image.rating);
      })
      .toContain(3);

    // And the settings behind the picture are readable, as they are anywhere else.
    await page.getByRole('button', { name: 'Details' }).click();
    await expect(page.getByText('the same viewer').first()).toBeVisible();
  });

  /**
   * Swiping in Favourites moves through the favourites.
   *
   * The list you are looking at is the list you swipe: opening the third
   * favourite and flicking gives the second, exactly as the gallery gives the
   * next picture. It used to give the next image of the *batch* the favourite
   * came out of — pictures you had not asked to see, from a list you were not
   * in.
   */
  test('swipes from one favourite to the next', async ({ page }) => {
    for (const title of ['first favourite', 'second favourite']) {
      await generate(page, title);
      await open(page, '/gallery');
      await page.locator(`img[alt*="${title}"]`).first().click();
      await page.getByRole('button', { name: /Favourite/ }).click();
      await page.getByRole('button', { name: 'Close' }).click();
    }

    await page.getByRole('link', { name: 'Favourites' }).click();
    await expect(page.locator('img[alt="first favourite"]').first()).toBeVisible({
      timeout: 20_000,
    });

    await page.locator('main img').first().click();
    const counter = page.getByText(/^\d+ \/ 2$/);
    await expect(counter).toBeVisible();

    const stage = page.locator('div.touch-none').first();
    const box = (await stage.boundingBox()) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    const midY = box.y + box.height / 2;
    const base = { pointerId: 1, bubbles: true, isPrimary: true };
    const from = box.x + box.width * 0.8;
    const to = from - box.width * 0.6;
    await stage.dispatchEvent('pointerdown', { ...base, clientX: from, clientY: midY });
    await stage.dispatchEvent('pointermove', { ...base, clientX: to, clientY: midY });
    await stage.dispatchEvent('pointerup', { ...base, clientX: to, clientY: midY });

    await expect(counter).toHaveText('2 / 2');
  });

  test('switches favourites between thumbnails and a compact list', async ({ page }) => {
    await generate(page, 'list mode');
    await open(page, '/gallery');
    await page.locator('img[alt*="list mode"]').first().click();
    await page.getByRole('button', { name: /Favourite/ }).click();
    await page.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('link', { name: 'Favourites' }).click();
    await expect(page.locator('img[alt="list mode"]').first()).toBeVisible({ timeout: 20_000 });

    // Thumbnails are the default; turning them off gives a text list.
    await page.getByRole('switch').first().click();
    await expect(page.locator('img[alt="list mode"]')).toHaveCount(0);
    await expect(page.getByText('list mode').first()).toBeVisible();
  });

  test('builds a prompt from saved blocks instead of typing', async ({ page }) => {
    // Blocks are made in their own tab now; this is about using them.
    await open(page, '/blocks');
    await page.getByRole('button', { name: 'New block' }).click();
    await page.getByLabel('Block name').fill('Golden hour');
    await page.getByLabel('Block group').fill('Lighting');
    await page.getByLabel('Block text').fill('warm rim light, long shadows');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.getByRole('link', { name: 'Generate' }).click();
    await page.getByRole('button', { name: '+ Prompt blocks' }).click();

    await expect(page.getByRole('button', { name: 'Golden hour' })).toBeVisible();
    await page.getByRole('button', { name: 'Golden hour' }).click();
    await page.screenshot({ path: 'test-results/13-prompt-blocks.png' });

    await page.getByRole('button', { name: 'Done' }).click();

    // Tapping the chip appended the fragment to the prompt.
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue(
      /warm rim light, long shadows$/,
    );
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
    const count = await chips.count();
    expect(count).toBeGreaterThanOrEqual(3);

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

    // And the runs it queued used both pictures, not the first one twice.
    const used = await withApi(async (ctx) => {
      const history = (await (
        await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8188' })
      )
        .get('/history')
        .then((response) => response.json())) as Record<
        string,
        { prompt?: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
      >;
      void ctx;
      return new Set(
        Object.values(history).map((entry) => String(entry.prompt?.[2]['1']?.inputs.image ?? '')),
      );
    });
    expect([...used].some((image) => image.endsWith('harbour.png'))).toBe(true);
    expect([...used].some((image) => image.endsWith('lighthouse.png'))).toBe(true);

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

test.describe('living in the gallery', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Generate a batch and wait for the images to land. */
  async function generateBatch(page: Page, prompt: string, batch: number) {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill(prompt);
    if (batch > 1) await page.getByRole('button', { name: String(batch), exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Counted for *this* prompt, not the gallery as a whole: an earlier run's
    // images would otherwise satisfy the wait before this one had started.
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
      .toBeGreaterThanOrEqual(batch);
  }

  /**
   * A batch is not a meaningful boundary when flicking through results, so the
   * viewer swipes across the whole gallery — including from one run into the next.
   */
  test('swipes across every image, not just one run', async ({ page }) => {
    await generateBatch(page, 'first run', 2);
    await generateBatch(page, 'second run', 2);

    await open(page, '/gallery');
    // The newest run is at the top, so the first tile belongs to it.
    await page.locator('main img').first().click();

    // Four pictures across two runs, all in one swipeable list.
    const counter = page.getByText(/^\d+ \/ 4$/);
    await expect(counter).toBeVisible();
    await expect(page.locator('div.z-60 img')).toHaveAttribute('alt', /second run/);

    const stage = page.locator('div.touch-none').first();

    /**
     * A horizontal flick, dispatched as the pointer events the viewer listens
     * for. Driving the handler directly rather than asking the browser to
     * synthesise a touch gesture: what is being tested here is the navigation
     * across runs, not Chromium's gesture recognition.
     */
    const swipe = async (direction: -1 | 1) => {
      const box = (await stage.boundingBox()) as {
        x: number;
        y: number;
        width: number;
        height: number;
      };
      const midY = box.y + box.height / 2;
      const from = box.x + box.width * (direction < 0 ? 0.8 : 0.2);
      const to = from + direction * box.width * 0.6;

      // `bubbles` matters: React listens at the root, so a non-bubbling event
      // dispatched on a descendant never reaches the handler at all.
      const base = { pointerId: 1, bubbles: true, isPrimary: true };
      await stage.dispatchEvent('pointerdown', { ...base, clientX: from, clientY: midY });
      await stage.dispatchEvent('pointermove', { ...base, clientX: to, clientY: midY });
      await stage.dispatchEvent('pointerup', { ...base, clientX: to, clientY: midY });
    };

    // Swiping to the end crosses out of this run and into the previous one,
    // which is the whole point — a batch is not a boundary worth stopping at.
    await swipe(-1);
    await swipe(-1);
    await swipe(-1);
    await expect(counter).toHaveText('4 / 4');
    await expect(page.locator('div.z-60 img')).toHaveAttribute('alt', /first run/);

    // …and back the other way.
    await swipe(1);
    await expect(counter).toHaveText('3 / 4');
  });

  /** Tapping the picture closes it — the gesture everyone tries first. */
  test('closes an opened image with a tap', async ({ page }) => {
    await generateBatch(page, 'tap to close', 1);
    await open(page, '/gallery');

    await page.locator('img[alt*="tap to close"]').first().click();
    await expect(page.getByRole('button', { name: 'Details' })).toBeVisible();

    // The middle of the picture: the top-left corner is the close button now
    // that the chrome floats over a full-bleed image.
    const stage = page.locator('div.touch-none').first();
    const box = await stage.boundingBox();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

    // Deferred by the double-tap window, so give it a moment.
    await expect(page.getByRole('button', { name: 'Details' })).toBeHidden({ timeout: 5_000 });
  });

  /**
   * Favouriting saved silently: nothing on screen changed, so it looked broken
   * and invited a second tap that saved a duplicate.
   */
  test('shows that an image is favourited, and unfavourites on a second tap', async ({ page }) => {
    await generateBatch(page, 'a keeper too', 1);
    await open(page, '/gallery');
    await page.locator('img[alt*="a keeper too"]').first().click();

    const button = page.getByRole('button', { name: 'Favourite', exact: true });
    await expect(button).toHaveAttribute('aria-pressed', 'false');

    await button.click();
    // The label carries the state, so it reads correctly as well as looking it.
    await expect(page.getByRole('button', { name: 'Favourited' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Favourited' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Tapping again removes it rather than saving a second copy.
    await page.getByRole('button', { name: 'Favourited' }).click();
    await expect(page.getByRole('button', { name: 'Favourite', exact: true })).toBeVisible();

    const favourites = await withApi(
      async (ctx) => (await (await ctx.get('/api/favorites')).json()) as unknown[],
    );
    expect(favourites).toHaveLength(0);
  });

  /** The action row used to run off the right edge with nothing to say so. */
  test('keeps every viewer action inside the screen', async ({ page }) => {
    await generateBatch(page, 'button row', 1);
    await open(page, '/gallery');
    await page.locator('img[alt*="button row"]').first().click();

    const width = page.viewportSize()?.width ?? 0;
    expect(width).toBeGreaterThan(0);

    for (const name of ['Favourite', 'Save', 'Reseed', 'Reuse', 'Upscale', 'Details']) {
      const button = page.getByRole('button', { name: new RegExp(name) }).first();
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box, `${name} has no box`).not.toBeNull();
      const { x, width: w } = box as { x: number; width: number };
      expect(x, `${name} starts off screen`).toBeGreaterThanOrEqual(0);
      expect(x + w, `${name} runs past the right edge`).toBeLessThanOrEqual(width + 1);
    }
    await page.screenshot({ path: 'test-results/25-viewer-actions.png' });
  });

  /**
   * Comparing a sweep means reading the numbers off the thumbnails. Opening each
   * picture to find them loses the comparison entirely.
   */
  test('draws chosen parameters on thumbnails and on the big picture', async ({ page }) => {
    await generateBatch(page, 'overlay check', 2);
    await open(page, '/gallery');
    await dismissResult(page);

    // Nothing overlaid until asked.
    await expect(page.getByTestId('param-overlay')).toHaveCount(0);

    await page.getByRole('button', { name: 'Values on thumbnails' }).click();
    await page.getByRole('button', { name: 'Steps', exact: true }).click();
    await page.getByRole('button', { name: 'CFG', exact: true }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    const overlays = page.getByTestId('param-overlay');
    await expect(overlays.first()).toBeVisible();
    // Short labels plus the value: `St20 Cf8`, readable without opening anything.
    await expect(overlays.first()).toContainText('St');
    await expect(overlays.first()).toContainText('20');
    await page.screenshot({ path: 'test-results/26-grid-overlay.png' });

    // The viewer keeps its own, separate selection. Scoped to the viewer: the
    // grid is still mounted behind it, overlays and all.
    await page.locator('img[alt*="overlay check"]').first().click();
    const viewer = page.locator('div.z-60');
    await expect(viewer.getByTestId('param-overlay')).toHaveCount(0);

    await page.getByRole('button', { name: 'Values on the picture' }).click();
    await page.getByRole('button', { name: 'Seed', exact: true }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(viewer.getByTestId('param-overlay')).toBeVisible();
    await expect(viewer.getByTestId('param-overlay')).toContainText('Se');
    // …and it is the viewer's own list, not the grid's.
    await expect(viewer.getByTestId('param-overlay')).not.toContainText('Cf');

    // The choice belongs to the device, so it survives a reload.
    await page.reload();
    await signIn(page);
    await expect(page.getByTestId('param-overlay').first()).toContainText('St');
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
 * Wave eleven: keeping what matters, throwing the rest away, and the several
 * ways the app used to mislead you about what it was doing.
 */
test.describe('keeping, deleting and looking closely', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  /** Generate one picture and open it in the viewer. */
  async function generateAndOpen(page: Page, prompt: string) {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill(prompt);
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Nothing covers the screen any more, but a stray sheet from an earlier
    // step would, so this stays.
    await dismissResult(page);

    await page.getByRole('link', { name: 'Gallery' }).click();
    await page.locator('main img').first().click({ timeout: 60_000 });
  }

  /*
   * Bypassing a node from the form, as the editor's Bypass does it.
   */
  test('bypasses a node from the workflow view, and the run goes without it', async ({ page }) => {
    await open(page, '/');
    // The sampler's settings on the main screen — seed, steps — are live.
    const faded = page.locator('main [data-bypassed]');
    await expect(faded).toHaveCount(0);

    // Advanced is settings only: no Bypass switches among them any more.
    await page.getByRole('button', { name: 'Advanced' }).click();
    const advanced = page.getByRole('dialog', { name: 'Advanced' });
    await expect(advanced.getByRole('button', { name: /^Bypass/ })).toHaveCount(0);
    await advanced.getByRole('button', { name: 'Done' }).click();

    // The workflow in the order it runs: a column per step, left to right.
    await page.getByRole('button', { name: /^Workflow.*nodes/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Workflow' });
    const board = sheet.getByTestId('workflow-steps');
    await expect(board.locator('[data-node]')).toHaveCount(Object.keys(sd15Txt2Img).length);
    await expect(board.getByRole('region', { name: /^Step \d+$/ })).toHaveCount(5);
    await expect(
      board
        .getByRole('region', { name: 'Step 1' })
        .getByRole('article', { name: 'Load Checkpoint' }),
    ).toBeVisible();
    await expect(
      board.getByRole('region', { name: 'Step 5' }).getByRole('article', { name: 'Save Image' }),
    ).toBeAttached();
    await page.screenshot({ path: 'test-results/108a-steps-open.png' });

    // Wider than the screen, and it scrolls sideways along the run.
    const scroll = await board.evaluate((element) => ({
      width: element.scrollWidth,
      shown: element.clientWidth,
    }));
    expect(scroll.width).toBeGreaterThan(scroll.shown);

    // A tap opens a card: where its inputs come from, and what its values are.
    const sampler = board.getByRole('article', { name: 'KSampler' });
    await sampler.scrollIntoViewIfNeeded();
    await sampler.getByRole('button', { name: /^KSampler/ }).click();
    await expect(sampler.getByText('← Load Checkpoint')).toBeVisible();
    await expect(sampler.locator('dd', { hasText: /^euler$/ })).toBeVisible();
    // What it reads and feeds are marked in their own steps.
    await expect(board.getByRole('article', { name: 'VAE Decode' })).toHaveClass(/ring-accent/);

    // A bypass that leaves the save with nothing is said at once.
    const decode = board.getByRole('article', { name: 'VAE Decode' });
    await decode.getByRole('button', { name: 'Bypass' }).click();
    await expect(decode.getByRole('button', { name: 'Bypass', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(sheet.getByRole('status')).toContainText("without its 'images'");
    await decode.getByRole('button', { name: 'Bypass', exact: true }).click();
    await expect(sheet.getByRole('status')).toHaveCount(0);

    // The sampler can go: its latent goes straight on to the decode.
    await sampler.getByRole('button', { name: 'Bypass' }).click();
    await expect(sampler.getByRole('button', { name: 'Bypass', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(sheet.getByText('1 bypassed')).toBeVisible();
    await page.screenshot({ path: 'test-results/108-bypass.png' });
    await sheet.getByRole('button', { name: 'Done' }).click();

    // The row says so, and the sampler's settings fade as they do in Advanced;
    // the prompt, which is another node's, does not.
    await expect(page.getByRole('button', { name: /^Workflow.*1 bypassed/ })).toBeVisible();
    await expect(faded.first()).toBeVisible();
    await expect(faded.first()).toHaveClass(/opacity-50/);
    await expect(faded.filter({ has: page.getByPlaceholder('Describe the image…') })).toHaveCount(
      0,
    );
    await page.screenshot({ path: 'test-results/108b-bypass-main.png' });

    await page.getByPlaceholder('Describe the image…').fill('without the sampler');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // What reached ComfyUI: no sampler, and the decode reading the latent the
    // sampler would have been given.
    await expect
      .poll(
        async () => {
          const mock = await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8188' });
          const history = (await (await mock.get('/history')).json()) as Record<
            string,
            {
              prompt?: [
                number,
                string,
                Record<string, { class_type: string; inputs: Record<string, unknown> }>,
              ];
            }
          >;
          await mock.dispose();
          const last = Object.values(history).at(-1)?.prompt?.[2];
          return last && !Object.values(last).some((node) => node.class_type === 'KSampler')
            ? 'without the sampler'
            : 'not yet';
        },
        { timeout: 30_000 },
      )
      .toBe('without the sampler');
  });

  /*
   * A star shows the moment it is tapped, and costs no refetch.
   *
   * It used to wait for the server — which archives the picture first — and
   * then for the gallery to fetch every page scrolled through, one after
   * another, before the star on screen changed.
   */
  /*
   * Whether the picture on screen is a favourite comes from a small index,
   * not from every favourite in full — which the viewer used to fetch, settings
   * and all, each time it opened.
   */
  test('asks only which pictures are favourites when the viewer opens', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/favorites')) asked.push(url.pathname + url.search);
    });
    await generateAndOpen(page, 'is this one kept');
    await expect(page.getByRole('button', { name: /^Favourite/ })).toBeVisible();
    expect(asked.some((path) => path.startsWith('/api/favorites/index'))).toBe(true);
    expect(asked.filter((path) => /^\/api\/favorites(\?|$)/.test(path))).toEqual([]);
  });

  test('lights a star at once and fetches no gallery pages for it', async ({ page }) => {
    await generateAndOpen(page, 'rate me quickly');

    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/gallery/*/rating', async (route) => {
      await held;
      await route.continue();
    });
    const galleryReads: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/gallery(\?|$)/.test(request.url())) galleryReads.push(request.url());
    });

    const star = page.getByRole('button', { name: '3 stars' });
    await star.click();
    // Lit while the server has not even been asked yet.
    await expect(star).toHaveAttribute('aria-pressed', 'true');

    const answered = page.waitForResponse('**/api/gallery/*/rating');
    release();
    await answered;
    await page.waitForTimeout(500);
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    expect(galleryReads).toEqual([]);
  });

  /**
   * The finished run stays reachable without taking the screen: the bar carries
   * the thumbnail, and the sheet it opens is the same one as before.
   */
  test('offers the finished picture from the bar, one tap away', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('show me straight away');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // The bar carries the thumbnail; the sheet is behind one tap.
    const bar = page.getByRole('button', { name: 'Show the finished picture' });
    await expect(bar).toBeVisible({ timeout: 60_000 });
    await bar.click();

    await expect(page.getByRole('dialog').getByText('Rate it')).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
    await page.screenshot({ path: 'test-results/36-result-opens.png' });
  });

  /** A rating is a judgement; being made to pass one to save a file is a tax. */
  test('keeps a picture without rating it, and deletes one for good', async ({ page }) => {
    await generateAndOpen(page, 'keep this one');

    const keep = page.getByRole('button', { name: /Keep/ });
    await expect(keep).toHaveAttribute('aria-pressed', 'false');
    await keep.click();
    await expect(page.getByRole('button', { name: /Kept/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Kept means copied locally — the same promise a rating makes.
    await expect(page.getByText('Stored on this device')).toBeVisible();
    await page.screenshot({ path: 'test-results/37-keep.png' });

    // And deleting takes two taps, then the picture is gone.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Sure?' }).click();

    await expect(page.locator('main img')).toHaveCount(0, { timeout: 30_000 });
  });

  /**
   * The list grows underneath the viewer, which used to reset a zoom seconds
   * after it was set up — the index of the picture changed, the picture did not.
   */
  test('holds a zoom while the gallery changes underneath it', async ({ page }) => {
    await generateAndOpen(page, 'look closely');

    // The viewer's copy, not the thumbnail behind it.
    const stage = page.getByRole('img', { name: 'look closely' }).last();
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();

    const centre = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    await page.mouse.dblclick(centre.x, centre.y);

    const zoomed = await stage.evaluate((element) => element.style.transform);
    expect(zoomed).toMatch(/scale\(([2-9]|1\.[5-9])/);

    // Something finishing elsewhere must not disturb it.
    await withApi(async (ctx) => {
      const workflows = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
      await ctx.post('/api/generate', {
        data: { workflowId: workflows[0]?.id, values: { '6.text': 'a new arrival' } },
      });
    });

    await page.waitForTimeout(4_000);
    expect(await stage.evaluate((element) => element.style.transform)).toBe(zoomed);
    await page.screenshot({ path: 'test-results/38-zoom-held.png' });

    await withApi((ctx) => ctx.post('/api/queue/interrupt'));
  });

  /** The phrases that go on everything, chosen once rather than tapped each time. */
  test('appends the chosen blocks to every prompt', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', {
        data: { name: 'House style', category: 'Style', text: 'muted colours, fine grain' },
      }),
    );

    await open(page, '/');
    await page.getByRole('button', { name: '+ Always append' }).click();
    await page.getByRole('button', { name: /House style/ }).click();
    await expect(page.getByText('muted colours, fine grain')).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();

    // The chip says what will happen without opening anything.
    await expect(page.getByRole('button', { name: /Always: House style/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/39-always-blocks.png' });

    await page.getByPlaceholder('Describe the image…').fill('a quiet street');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Appended on the server, so it lands whatever the prompt came from.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
              items: { title: string }[];
            };
            return gallery.items[0]?.title ?? '';
          }),
        { timeout: 60_000 },
      )
      .toContain('muted colours, fine grain');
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
 * Wave thirteen: the gallery's detail surfaces, and the two things that were
 * quietly wrong underneath them.
 */
test.describe('the thirteenth wave', () => {
  /** Get one finished picture into the gallery and open it. */
  const openFirstImage = async (page: import('@playwright/test').Page) => {
    await page.getByRole('link', { name: 'Gallery' }).click();
    const thumb = page.locator('main img').first();
    await expect(thumb).toBeVisible({ timeout: 60_000 });
    await thumb.click();
    await expect(page.getByRole('button', { name: 'Details' })).toBeVisible();
  };

  test.beforeEach(async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a heron on a jetty');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await dismissResult(page);
  });

  /**
   * A long value is the one you most want to read and the one least likely to
   * fit, so cutting it off permanently hides exactly what the list is for.
   */
  test('opens a long detail line on a tap and closes it again', async ({ page }) => {
    await openFirstImage(page);
    await page.getByRole('button', { name: 'Details' }).click();

    const row = page.locator('dd', { hasText: 'a heron on a jetty' }).first();
    await expect(row).toHaveClass(/truncate/);

    await row.click();
    await expect(row).not.toHaveClass(/truncate/);
    await page.screenshot({ path: 'test-results/43-detail-expanded.png' });

    await row.click();
    await expect(row).toHaveClass(/truncate/);
  });

  /** Both edges flush, and every action the same size. */
  test('sets the viewer actions in even columns', async ({ page }) => {
    await openFirstImage(page);

    const favourite = await page.getByRole('button', { name: /Favourite/ }).boundingBox();
    const save = await page.getByRole('button', { name: 'Save', exact: true }).boundingBox();
    const keep = await page.getByRole('button', { name: /Keep$/ }).boundingBox();
    expect(favourite).not.toBeNull();

    // Three to a row, so the first three share a top edge and equal widths.
    expect(Math.abs(favourite!.y - save!.y)).toBeLessThan(2);
    expect(Math.abs(save!.y - keep!.y)).toBeLessThan(2);
    expect(Math.abs(favourite!.width - save!.width)).toBeLessThan(2);
    await page.screenshot({ path: 'test-results/44-viewer-actions.png' });
  });

  /** Two columns, because a workflow has more knobs than a phone has rows. */
  test('lists the drawable values two to a row', async ({ page }) => {
    await openFirstImage(page);
    await page.getByRole('button', { name: 'Values on the picture' }).click();

    /*
     * The computed track list, not the geometry of two elements picked out of
     * it: a portalled sheet leaves an older one in the tree, and "these two
     * boxes share a top edge" then quietly compares rows of different lists.
     */
    const list = page.getByTestId('overlay-choices').last();
    await expect(list).toBeVisible();
    const columns = await list.evaluate(
      (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
    );
    expect(columns).toBe(2);
    await page.screenshot({ path: 'test-results/45-overlay-picker.png' });
  });

  /**
   * The viewer must not pan sideways however long a chosen value turns out to
   * be — a model's answer is a paragraph, not a number.
   */
  test('never lets the drawn values push the page sideways', async ({ page }) => {
    await openFirstImage(page);
    await page.getByRole('button', { name: 'Values on the picture' }).click();

    // Everything on at once: the widest the overlay can possibly get.
    for (const choice of await page.getByTestId('overlay-choices').last().locator('button').all()) {
      await choice.click();
    }
    // The backdrop, not the Close button: with every value chosen the sheet is
    // tall enough that its own header can sit under the overlay.
    await page.locator('div[role="presentation"]').last().click({ force: true });
    await expect(page.getByRole('button', { name: 'Values on the picture' })).toBeVisible();

    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    await page.screenshot({ path: 'test-results/46-overlay-wide.png' });
  });
});

/**
 * Wave fourteen: the footer had grown taller than the picture it belongs to,
 * and panning a zoomed image quietly undid the zoom.
 */
test.describe('the fourteenth wave', () => {
  const openFirst = async (page: import('@playwright/test').Page) => {
    await page.getByRole('link', { name: 'Gallery' }).click();
    const thumb = page.locator('main img').first();
    await expect(thumb).toBeVisible({ timeout: 60_000 });
    await thumb.click();
    await expect(page.getByRole('button', { name: 'Details' })).toBeVisible();
  };

  test.beforeEach(async ({ page }) => {
    await resetState();
    await seedWorkflow();
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a kestrel over a field');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await dismissResult(page);
  });

  /** The picture is what the screen is for; the actions are not. */
  test('keeps the viewer actions to two short rows', async ({ page }) => {
    await openFirst(page);

    const first = await page.getByRole('button', { name: 'Favourite' }).boundingBox();
    const last = await page.getByRole('button', { name: 'Delete' }).boundingBox();
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();

    // Top of the first row to the bottom of the last: two rows, not four.
    const height = last!.y + last!.height - first!.y;
    expect(height).toBeLessThan(110);
    await page.screenshot({ path: 'test-results/47-viewer-actions-compact.png' });
  });

  /**
   * Panning used to fall through to the tap branch, and a single tap while
   * zoomed means "zoom back out" — so moving a zoomed picture scheduled its own
   * reset a fifth of a second later, every time.
   */
  test('holds the zoom while the picture is panned', async ({ page }) => {
    await openFirst(page);

    // The viewer's own copy, not the thumbnail behind it.
    const stage = page.getByRole('img', { name: /kestrel/ }).last();
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();
    const centre = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };

    await page.mouse.dblclick(centre.x, centre.y);
    const zoomed = await stage.evaluate((element) => element.style.transform);
    expect(zoomed).toMatch(/scale\(([2-9]|1\.[5-9])/);

    // Drag it, the way you would to look at a corner.
    await page.mouse.move(centre.x, centre.y);
    await page.mouse.down();
    await page.mouse.move(centre.x - 70, centre.y - 40, { steps: 10 });
    await page.mouse.up();

    // Well past the double-tap window that used to fire the reset.
    await page.waitForTimeout(900);
    const after = await stage.evaluate((element) => element.style.transform);
    expect(after).toMatch(/scale\(([2-9]|1\.[5-9])/);
    // …and it stayed where it was put.
    expect(after).not.toBe(zoomed);
    await page.screenshot({ path: 'test-results/48-zoom-panned.png' });
  });

  /** A sheet must not be draggable sideways off the screen. */
  test('does not pan the details picker sideways', async ({ page }) => {
    await openFirst(page);
    await page.getByRole('button', { name: 'Values on the picture' }).click();

    // Nothing inside the sheet may reach past its right edge — that overflow is
    // what made the whole panel draggable off the screen.
    const overflow = await page
      .getByTestId('overlay-choices')
      .last()
      .evaluate((element) => {
        const panel = element.parentElement as HTMLElement;
        const right = panel.getBoundingClientRect().right;
        let worst = 0;
        for (const node of panel.querySelectorAll('*')) {
          worst = Math.max(worst, node.getBoundingClientRect().right - right);
        }
        return worst;
      });
    expect(overflow).toBeLessThanOrEqual(1);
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
 * Wave seventeen: the chat module.
 *
 * Driven against a stand-in for llama.cpp whose replies are scripted, because
 * what these tests are about is the plumbing around the model — the stream, the
 * tool dialogs, and what accepting one actually does — rather than the model.
 */
const LLAMA = 'http://127.0.0.1:8189';

/** Queue what the mock model will say next. */
const script = async (...replies: unknown[]) => {
  const context = await apiRequest.newContext({ baseURL: LLAMA });
  try {
    await context.post('/__script', { data: replies });
  } finally {
    await context.dispose();
  }
};

/**
 * Throw away anything a previous test queued or sent.
 *
 * The scripted replies are a queue on the mock, so a test that ends before
 * consuming what it scripted hands its leftovers to whichever test runs next
 * — which then reads a reply meant for something else and fails for a reason
 * that has nothing to do with it. One failure became fourteen that way.
 *
 * At the top level rather than inside the chat suite, because the tablet suite
 * drives the chat too and a helper two suites need is not one suite's.
 */
const resetLlama = async () => {
  const context = await apiRequest.newContext({ baseURL: LLAMA });
  try {
    await context.post('/__reset');
  } finally {
    await context.dispose();
  }
};

/**
 * Point the chat at the stand-in model server.
 *
 * A connection like any other now, in the same list as ComfyUI's — which is
 * the whole point of the change: one list, one dialog, one way of saying
 * "talk to this box".
 */
const useLlama = async (url = LLAMA): Promise<string> => {
  return withApi(async (ctx) => {
    const created = await ctx.post('/api/connections', {
      data: { kind: 'llama', name: `Model server ${url}`, url },
    });
    const connection = (await created.json()) as { id: string };
    await ctx.post(`/api/connections/${connection.id}/activate`);
    return connection.id;
  });
};

test.describe('the chat module', () => {
  /** How many requests the model server has been sent so far. */
  const requestCount = async (): Promise<number> => {
    const context = await apiRequest.newContext({ baseURL: LLAMA });
    try {
      return ((await (await context.get('/__requests')).json()) as unknown[]).length;
    } finally {
      await context.dispose();
    }
  };

  /**
   * Press ✦ and take the first of its two options.
   *
   * The button offers rather than fires now — "generate now" and "fresh prompt,
   * then generate" — so every test that used to press it goes through the same
   * two taps a person does.
   */
  const pressPromptButton = async (page: Page) => {
    await page.getByRole('button', { name: 'Build a prompt' }).click();
    await page.getByRole('button', { name: 'Generate now' }).click();
  };

  /** Everything the model server has been sent, for "was this ever said". */
  const allRequests = async (): Promise<string> => {
    const context = await apiRequest.newContext({ baseURL: LLAMA });
    try {
      return JSON.stringify((await (await context.get('/__requests')).json()) as unknown[]);
    } finally {
      await context.dispose();
    }
  };

  /** The whole of the last request, for asserting on what was sent. */
  const lastRequest = async (): Promise<string> => {
    const context = await apiRequest.newContext({ baseURL: LLAMA });
    try {
      const sent = (await (await context.get('/__requests')).json()) as unknown[];
      return JSON.stringify(sent.at(-1) ?? {});
    } finally {
      await context.dispose();
    }
  };

  /** Which tools the last request actually put in front of the model. */
  const lastOffer = async (): Promise<string[]> => {
    const context = await apiRequest.newContext({ baseURL: LLAMA });
    try {
      const sent = (await (await context.get('/__requests')).json()) as {
        tools?: { function: { name: string } }[];
      }[];
      return (sent.at(-1)?.tools ?? []).map((tool) => tool.function.name);
    } finally {
      await context.dispose();
    }
  };

  test.beforeEach(async () => {
    await resetState();
    await resetLlama();
    await useLlama();
    // The whole chat block, not a patch of it: settings merge, so a test that
    // switches a tool off would otherwise leave it off for everything after it.
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            thinking: true,
            generation: { workflowId: '', values: {} },
            // Pinned, all of it: settings merge, so anything a test changes
            // stays changed for every test after it.
            promptButton: 'generate',
            showDiff: { inDialog: true, underPicture: true },
            tools: {
              build_prompt: 'settled',
              prompt_blocks: 'settled',
              ask_user: 'settled',
            },
            // Off unless the test is about it: every render would otherwise be
            // followed by a turn carrying a picture, which is a different reply
            // from the one most of these are asserting on.
            review: { enabled: false, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
            // Pinned for the same reason as everything else here: a run left on
            // would accept the next test's proposals for it.
            autonomous: { enabled: false, maxRounds: 4 },
            // Pinned like the rest: a run left on would take over the next
            // test, and so would its draw rules — settings merge one group
            // deep, so a test that switches a heading off leaves it off.
            wander: {
              workflowId: '',
              attributes: 3,
              sampling: 'chat',
              draw: {
                categories: {},
                perCategory: 0,
                loose: 'draw',
                pinned: 'draw',
                avoidRepeats: 0,
              },
            },
          },
        },
      }),
    );
    // A conversation carries over between tests otherwise, and the transcript
    // is what most of these assert on.
    await withApi(async (ctx) => {
      const chats = (await (await ctx.get('/api/chat/conversations')).json()) as { id: string }[];
      for (const chat of chats) await ctx.delete(`/api/chat/conversations/${chat.id}`);
    });
  });

  /** Chat is the middle tab, and the three set-up modules are behind one more. */
  test('puts Chat in the middle and the rest behind More', async ({ page }) => {
    await open(page, '/');

    const tabs = page.locator('nav li');
    await expect(tabs).toHaveCount(7);

    // Fourth of seven is the middle.
    const labels = await tabs.evaluateAll((all) =>
      all.map((tab) => tab.textContent?.replace(/[^A-Za-z]/g, '') ?? ''),
    );
    expect(labels[3]).toBe('Chat');

    // Blocks, Random and Monitor are not tabs any more.
    expect(labels.join(' ')).not.toContain('Blocks');

    await page.getByRole('button', { name: 'More modules' }).click();
    await expect(page.getByTestId('more-menu')).toBeVisible();
    await page.screenshot({ path: 'test-results/55-tabs.png' });

    await page.getByRole('button', { name: 'Blocks' }).click();
    await expect(page.getByRole('heading', { name: 'Blocks', exact: true })).toBeVisible();
    await expect(page.getByTestId('more-menu')).toHaveCount(0);
  });

  /*
   * Put away by a tap anywhere else, or Escape.
   *
   * The layer meant to catch the outside tap was fixed-positioned inside the
   * blurred bar, which made it only as big as the bar: a tap on the page went
   * through to whatever was there and the menu stayed open.
   */
  test('puts the More menu away on a tap elsewhere, or Escape', async ({ page }) => {
    await open(page, '/settings');
    const menu = page.getByTestId('more-menu');
    const more = page.getByRole('button', { name: 'More modules' });

    // A tap on the page closes it, and only closes it: the button underneath
    // is not pressed on the way.
    await more.click();
    await expect(menu).toBeVisible();
    await page.getByRole('button', { name: 'Workflows', exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings$/);

    // Escape, with the focus back on the button that opened it.
    await more.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();

    // Another tab goes where it says.
    await more.click();
    await expect(menu).toBeVisible();
    await page.locator('nav').getByRole('link', { name: 'Gallery', exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(/\/gallery/);
  });

  test('streams a reply and folds the reasoning away', async ({ page }) => {
    await script({
      reasoning: 'They want something calm.',
      content: 'How about a harbour at dawn?',
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('suggest something');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByText('How about a harbour at dawn?')).toBeVisible({ timeout: 30_000 });

    // The reasoning is there, and closed.
    const thinking = page.getByRole('button', { name: /Thinking/ });
    await expect(thinking).toBeVisible();
    await expect(page.getByText('They want something calm.')).toHaveCount(0);
    await thinking.click();
    await expect(page.getByText('They want something calm.')).toBeVisible();
    await page.screenshot({ path: 'test-results/56-chat.png' });
  });

  /**
   * The tool this module exists for: a prompt you can send straight to ComfyUI
   * with the settings you already have.
   */
  test('offers a built prompt, and generating it uses the Generate settings', async ({ page }) => {
    await seedWorkflow();
    await script({
      content: 'Here is one.',
      toolCall: {
        name: 'build_prompt',
        arguments: {
          prompt: 'a harbour at dawn, soft light, muted colours',
          reason: 'Calm, blue, early.',
        },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();

    // The dialog floats over the transcript, which is blurred behind it.
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole('textbox', { name: 'The prompt' })).toHaveValue(
      'a harbour at dawn, soft light, muted colours',
    );
    // …and it says what generating would actually do.
    await expect(dialog.getByText(/Generating with/)).toBeVisible();
    await expect(dialog.getByText(WORKFLOW_NAME)).toBeVisible();
    await page.screenshot({ path: 'test-results/57-build-prompt.png' });

    await dialog.getByRole('button', { name: 'Generate' }).click();

    // It queued with the same workflow the Generate screen would have used.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
              items: { title: string }[];
            };
            return gallery.items[0]?.title ?? '';
          }),
        { timeout: 60_000 },
      )
      .toContain('a harbour at dawn');

    // And you are still in the conversation, with the picture in it. Being sent
    // to the Generate screen threw away the thread at the moment it paid off.
    expect(new URL(page.url()).pathname).toBe('/chat');
    const picture = page.getByRole('button', { name: /Open picture/ }).first();
    await expect(picture).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: 'test-results/60-chat-picture.png' });

    // Tap to look at it properly, tap again to put it away.
    await picture.click();
    const viewer = page.getByTestId('viewer-image');
    await expect(viewer).toBeVisible();
    await viewer.click();
    await expect(viewer).toHaveCount(0);
  });

  /**
   * Looking at what came out, and saying so.
   *
   * The turn after a render used to be the model talking about a picture it had
   * never seen. Shown the result and the prompt together, it can say which
   * parts arrived — and, when they are far enough apart, offer a rewrite that
   * is a proposal like any other.
   */
  test('shows the finished picture to the model and offers its rewrite', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
          },
        },
      }),
    );

    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dawn, soft light', reason: 'Calm and blue.' },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });

    // What it says about the picture, and what it proposes instead.
    await script({
      content: 'The light is right, but there is no harbour in it.',
      toolCall: {
        name: 'revise_prompt',
        arguments: {
          prompt: 'a working harbour at dawn, boats at the quay, soft light',
          reason: 'The harbour itself never appeared.',
          score: 4,
        },
      },
    });

    await dialog.getByRole('button', { name: 'Generate' }).click();

    /*
     * The rewrite waits rather than covering the picture.
     *
     * The whole point of the review is that you see the result first, read what
     * the model made of it, and then decide — so the proposal arrives folded
     * away above the composer, and the transcript behind it stays readable.
     */
    const putAside = page.getByRole('button', { name: /Proposed a rewrite — waiting on you/ });
    await expect(putAside).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Open picture/ }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/88-prompt-review-aside.png' });

    // And opens when you go to it.
    await putAside.click();
    const rewrite = page.getByRole('dialog');
    await expect(rewrite.getByText('After looking at the picture')).toBeVisible();
    await expect(rewrite.getByText('matched 4/10')).toBeVisible();
    await expect(rewrite.getByRole('textbox', { name: 'The prompt' })).toHaveValue(
      'a working harbour at dawn, boats at the quay, soft light',
    );
    await page.screenshot({ path: 'test-results/89-prompt-review.png' });

    // The picture went over as a picture, and the only tool on that turn was
    // the rewrite — not a fresh proposal on top of one nobody has looked at.
    expect(await lastOffer()).toEqual(['revise_prompt']);
    expect(await lastRequest()).toContain('image_url');

    /*
     * And it is a proposal: refusing it leaves the conversation where it was,
     * with the rewrite still in the transcript as something to run later.
     */
    await script({ content: 'Fair enough.' });
    await rewrite.getByRole('button', { name: 'Reject' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
    await expect(
      page.getByRole('button', { name: /a working harbour at dawn.*Again/ }),
    ).toBeVisible({ timeout: 30_000 });

    /*
     * And the picture is still there for the next thing said about it.
     *
     * The point of keeping it in view: "make the sky darker" has to land on the
     * render rather than on the model's own description of one it saw two turns
     * ago, which every change after that would compound.
     */
    await script({ content: 'Darker it is.' });
    await page.getByPlaceholder('Say something…').fill('make the sky darker');
    // Rejecting is itself a turn — the model is told — so the composer is busy
    // for a moment afterwards, and a Send pressed then does nothing at all.
    const send = page.getByRole('button', { name: 'Send' });
    await expect(send).toBeEnabled({ timeout: 30_000 });
    await send.click();
    await expect(page.getByText('Darker it is.')).toBeVisible({ timeout: 30_000 });
    expect(await lastRequest()).toContain('image_url');
  });

  /**
   * You see it first. The model gets it second.
   *
   * The run finishing is not the same as the render being visible — there is a
   * refetch and a download between the two — and against a fast model the
   * judgement of a picture used to arrive before the picture did. Nothing is
   * sent to the model until the transcript has actually drawn it.
   */
  test('shows the picture before the model is given it', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
          },
        },
      }),
    );

    /*
     * The picture is made slow to arrive, which is the only way to tell the two
     * orders apart: with an instant image both sequences look identical.
     */
    await page.route('**/api/view**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      await route.continue();
    });

    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 });

    await script({ content: 'It came out well.' });
    const before = await requestCount();
    await page.getByRole('dialog').getByRole('button', { name: 'Generate' }).click();

    // Wait for the render itself to finish, upstream of anything on screen.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery')).json()) as {
              items: { status: string; images: unknown[] }[];
            };
            const run = gallery.items[0];
            return run?.status === 'completed' && run.images.length > 0;
          }),
        { timeout: 90_000 },
      )
      .toBe(true);

    /*
     * Finished, and still nothing said about it: the picture is on its way down
     * a deliberately slow connection, and the model has not been handed
     * anything. This is the assertion the whole change is about.
     */
    expect(await requestCount()).toBe(before);
    await expect(page.getByText('It came out well.')).toHaveCount(0);

    // Once it is there to look at, the turn happens.
    await expect(page.getByRole('button', { name: /Open picture/ }).first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText('It came out well.')).toBeVisible({ timeout: 60_000 });
    expect(await requestCount()).toBeGreaterThan(before);
    await page.screenshot({ path: 'test-results/92-picture-first.png' });
  });

  /**
   * Carrying on is an answer.
   *
   * A rewrite waits folded away, and the honest reading of "talk about
   * something else instead" is that you do not want it. Leaving it pending
   * would put the next thing said into a conversation the model thinks is
   * still waiting on a decision.
   */
  test('drops an undecided proposal when you say something else', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
          },
        },
      }),
    );

    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 });

    await script({
      content: 'The harbour is missing.',
      toolCall: {
        name: 'revise_prompt',
        arguments: {
          prompt: 'a working harbour at dawn',
          reason: 'Put the harbour in.',
          score: 4,
        },
      },
    });
    await page.getByRole('dialog').getByRole('button', { name: 'Generate' }).click();

    const putAside = page.getByRole('button', { name: /Proposed a rewrite — waiting on you/ });
    await expect(putAside).toBeVisible({ timeout: 90_000 });

    // Say something else instead of deciding.
    await script({ content: 'Right, something else then.' });
    await page.getByPlaceholder('Say something…').fill('actually, make it a lighthouse');
    const send = page.getByRole('button', { name: 'Send' });
    await expect(send).toBeEnabled();
    await send.click();

    // The proposal is gone — refused, not left hanging — and the conversation
    // carries on with what was said.
    await expect(putAside).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText('Right, something else then.')).toBeVisible({ timeout: 30_000 });

    // Refused rather than left hanging — and the model was told so, which is
    // what keeps the next turn from arriving in a conversation still waiting.
    const decided = await withApi(async (ctx) => {
      const chats = (await (await ctx.get('/api/chat/conversations')).json()) as { id: string }[];
      const detail = (await (await ctx.get(`/api/chat/conversations/${chats[0]?.id}`)).json()) as {
        messages: { toolCall?: { tool: string }; toolResult?: { decision: string } }[];
      };
      return detail.messages.find((message) => message.toolCall?.tool === 'revise_prompt')
        ?.toolResult?.decision;
    });
    expect(decided).toBe('rejected');

    // It stays reachable, like any other prompt in the transcript.
    await expect(page.getByRole('button', { name: /a working harbour at dawn/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/90-proposal-dropped.png' });
  });

  /**
   * Left to get on with it.
   *
   * Every piece of this existed already — the model writes a prompt, the render
   * comes back, it is shown the picture and proposes a rewrite while the match
   * falls short. The mode is the tap that accepted each of those, made
   * automatic, and the thing worth proving end to end is that the loop actually
   * closes: two renders from one sentence, with nobody touching a dialog, and a
   * stop the moment the model says the picture is good.
   */
  test('accepts its own prompts and carries on until the picture is good', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
            autonomous: { enabled: true, maxRounds: 4 },
          },
        },
      }),
    );

    // The whole run, scripted up front: a prompt, a rewrite after seeing the
    // first render, and a verdict that ends it after the second.
    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      {
        content: 'The light is right, but there is no harbour in it.',
        toolCall: {
          name: 'revise_prompt',
          arguments: {
            prompt: 'a working harbour at dawn, boats at the quay',
            reason: 'The harbour never appeared.',
            score: 4,
          },
        },
      },
      { content: 'That is the picture — the harbour is there and the light held.' },
    );

    await open(page, '/chat');
    await expect(page.getByTestId('autonomous-strip')).toBeVisible();

    await page.getByPlaceholder('Say something…').fill('make me something at dawn');
    await page.getByRole('button', { name: 'Send' }).click();

    // Both renders arrive without a single tap, and the verdict ends the run.
    await expect(page.getByText('That is the picture')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('button', { name: /Open picture/ })).toHaveCount(2);
    // Nothing was ever left waiting on a decision.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /waiting on you/ })).toHaveCount(0);
    // Two renders, and the strip says so as it signs off.
    await expect(page.getByTestId('autonomous-strip')).toContainText(
      'Cleared the mark after 2 of 4 rounds',
    );
    await page.screenshot({ path: 'test-results/92-autonomous.png' });

    expect(
      await withApi(async (ctx) => {
        const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
          items: unknown[];
        };
        return gallery.items.length;
      }),
    ).toBe(2);
  });

  /**
   * The brake.
   *
   * A model convinced its prompt is nearly right will rewrite it indefinitely,
   * and by definition nobody is watching. At the limit the run stops with the
   * last proposal waiting rather than throwing it away — so the work is there
   * when you come back to it.
   */
  test('stops at the round limit with the proposal waiting', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            review: { enabled: true, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
            autonomous: { enabled: true, maxRounds: 1 },
          },
        },
      }),
    );

    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      {
        content: 'Still not there.',
        toolCall: {
          name: 'revise_prompt',
          arguments: {
            prompt: 'a working harbour at dawn, boats at the quay',
            reason: 'The harbour never appeared.',
            score: 4,
          },
        },
      },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('make me something at dawn');
    await page.getByRole('button', { name: 'Send' }).click();

    // One render, and then it stops — with the rewrite folded away, exactly as
    // an unaccepted proposal always is.
    const putAside = page.getByRole('button', { name: /Proposed a rewrite — waiting on you/ });
    await expect(putAside).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('autonomous-strip')).toContainText('Stopped after 1 of 1 rounds');
    await expect(page.getByRole('button', { name: /Open picture/ })).toHaveCount(1);

    // And it is still a proposal: opening it gives the ordinary dialog.
    await putAside.click();
    await expect(page.getByRole('dialog').getByText('After looking at the picture')).toBeVisible();
  });

  /**
   * Two ways to press the prompt button, in the space of one.
   *
   * The second exists for a conversation that has converged: every prompt is
   * the last one with two words moved, because the last one is sitting in the
   * history being treated as the thing to improve. Choosing it throws that
   * prompt away — the model is told so — asks for a different composition, and
   * generates it without a dialog in the middle.
   */
  test('offers a fresh composition beside generate now', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { chat: { promptButton: 'generate' } } }),
    );

    await script(
      { content: 'A harbour, then.' },
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a different composition entirely', reason: 'Started over.' },
        },
      },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('a harbour');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('A harbour, then.')).toBeVisible({ timeout: 30_000 });

    // The button does not fire any more — it offers.
    await page.getByRole('button', { name: 'Build a prompt' }).click();
    await expect(page.getByRole('button', { name: 'Generate now' })).toBeVisible();
    const fresh = page.getByRole('button', { name: 'Fresh prompt, then generate' });
    await expect(fresh).toBeVisible();
    await page.screenshot({ path: 'test-results/100-generate-choice.png' });

    await fresh.click();

    // It generated without asking, and the model was told to start over.
    await expect(page.getByRole('button', { name: /Open picture/ }).first()).toBeVisible({
      timeout: 90_000,
    });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    /*
     * Across every request, not the last one: accepting the prompt starts a
     * turn of its own, so by the time the picture is here the build turn is two
     * requests back.
     */
    expect(await allRequests()).toContain('Throw the last prompt away');
  });

  /**
   * The one screen that asks for the password twice.
   *
   * Everything else in the app is pictures and settings — what a phone on a
   * table shows to whoever picks it up. This is a written description of
   * somebody, so the door asks again, and nothing behind it is on screen until
   * it has been answered: not the notes, not how many there are.
   */
  test('asks for the password before showing what you like', async ({ page }) => {
    await withTaste(async (ctx, headers) => {
      await ctx.post('/api/taste/entries', { data: { text: 'a private note' }, headers });
    });

    await open(page, '/chat');
    await page.getByRole('button', { name: 'What you like' }).click();

    const sheet = page.getByRole('dialog', { name: 'What you like' });
    await expect(sheet.getByLabel('Password')).toBeVisible();
    await expect(sheet.getByText('a private note')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/99-taste-locked.png' });

    // The wrong one says so and shows nothing.
    await sheet.getByLabel('Password').fill('not the password');
    await sheet.getByRole('button', { name: 'Open' }).click();
    await expect(sheet.getByRole('alert')).toBeVisible();
    await expect(sheet.getByText('a private note')).toHaveCount(0);

    await sheet.getByLabel('Password').fill(PASSWORD);
    await sheet.getByRole('button', { name: 'Open' }).click();
    await expect(sheet.getByText('a private note')).toBeVisible({ timeout: 30_000 });

    /*
     * And closing it locks again: the pass is held in the tab and handed back,
     * so coming back is another password rather than a second look.
     */
    await sheet.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'What you like' }).click();
    await expect(sheet.getByLabel('Password')).toBeVisible();
    await expect(sheet.getByText('a private note')).toHaveCount(0);
  });

  /**
   * The headings, once there are enough of them to need managing.
   *
   * Folded away by default so a dozen fit on a phone screen, renamed in place
   * because a heading is one word, and ordered with the two buttons rather than
   * by dragging — a drag on a list of collapsed rows is a gesture that competes
   * with scrolling it.
   */
  test('folds, renames and reorders what you like', async ({ page }) => {
    await withTaste(async (ctx, headers) => {
      for (const name of ['Colour', 'Places', 'Films']) {
        await ctx.post('/api/taste/categories', { data: { name }, headers });
      }
    });

    await open(page, '/chat');
    const sheet = await openTasteSheet(page);

    // All three are on screen at once, and none of them is open.
    for (const name of ['Colour', 'Places', 'Films']) {
      await expect(sheet.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    await expect(sheet.getByRole('button', { name: /^Rename/ })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/98-taste-folded.png' });

    // Opening one shows what is under it, and what can be done to it.
    await sheet.getByRole('button', { name: /^Colour/ }).click();
    await sheet.getByRole('button', { name: 'Rename Colour' }).click();
    const field = sheet.getByRole('textbox', { name: 'Rename Colour' });
    await field.fill('Colour and light');
    await field.blur();
    await expect(sheet.getByRole('button', { name: /^Colour and light/ })).toBeVisible({
      timeout: 30_000,
    });

    /*
     * And the order is the order the model reads them in, so it is worth being
     * able to change. Moving the first one down puts the second one first.
     */
    await sheet.getByRole('button', { name: 'Move Colour and light down' }).click();
    await expect
      .poll(async () =>
        withTaste(async (ctx, headers) => {
          const profile = (await (await ctx.get('/api/taste', { headers })).json()) as {
            categories: { name: string }[];
          };
          return profile.categories.map((category) => category.name);
        }),
      )
      .toEqual(['Places', 'Colour and light', 'Films']);
  });

  /**
   * Wandering: picture after picture, out of the notes, until you stop it.
   *
   * Nothing about this is a conversation — no proposal to accept, no comment on
   * what came out — so what is worth proving is that the loop actually turns:
   * one tap produces a picture, and then another, with nobody touching
   * anything. And that tapping one of them answers the only question an endless
   * stream raises: what was that one?
   */
  test('wanders through what you like, picture after picture', async ({ page }) => {
    await seedWorkflow();
    await withTaste(async (ctx, headers) => {
      await ctx.post('/api/taste/entries', { data: { text: 'low fog over water' }, headers });
      await ctx.post('/api/taste/entries', { data: { text: 'brutalist stairwells' }, headers });
      await ctx.patch('/api/settings', {
        data: { chat: { wander: { attributes: 2, sampling: 'chat' } } },
      });
    });

    // Two rounds of prompts, and a third in case the loop is quicker than the
    // assertions — a queue that runs dry mid-test would fail for the wrong
    // reason.
    await script(
      ...[1, 2, 3].map((round) => ({
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: `wandering picture ${round}`, reason: 'From the notes.' },
        },
      })),
    );

    await open(page, '/chat');
    await page.getByRole('button', { name: 'Wander through your notes' }).click();

    // It says what it is doing, and offers the way out.
    const strip = page.getByTestId('wander-strip');
    await expect(strip).toBeVisible();

    // Two pictures, with nothing tapped in between.
    await expect(page.getByRole('button', { name: /^Open picture/ })).toHaveCount(2, {
      timeout: 120_000,
    });
    await expect(strip).toContainText('Wandering');
    await page.screenshot({ path: 'test-results/96-wandering.png' });

    /*
     * The notes were drawn on the server and never sent out: what the model was
     * asked is the only place they appear, and the browser sees a prompt.
     */
    const asked = await lastRequest();
    expect(asked).toContain('drawn at random');

    await strip.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByTestId('wander-strip')).toHaveCount(0);

    /*
     * A picture opens the viewer, here as everywhere else — and the viewer is
     * over the whole conversation, so a swipe is the picture before it rather
     * than the end of a batch of one.
     */
    await page
      .getByRole('button', { name: /^Open picture/ })
      .last()
      .click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect(page.getByText(/^\d+ \/ 2$/)).toBeVisible();
    await page.screenshot({ path: 'test-results/97-wander-viewer.png' });
    await page.getByRole('button', { name: 'Close' }).click();

    /*
     * What made it is the corner button: in a wandering round the prompt is
     * never written above the picture, so this is the only way to it.
     */
    await page
      .getByRole('button', { name: /What made picture/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('textbox', { name: 'The prompt' })).toHaveValue(
      /wandering picture/,
    );

    /*
     * And what it was drawn from, which is the other half of "what was that
     * one?". The notes are never written above the picture as it arrives — the
     * mode is for being shown things — but a picture that comes out well has to
     * be able to say why.
     */
    await expect(dialog.getByText('Drawn from what you like')).toBeVisible();
    const drawn = dialog.locator('li', { hasText: /low fog over water|brutalist stairwells/ });
    await expect(drawn).toHaveCount(2);
    await page.screenshot({ path: 'test-results/97-wander-prompt.png' });
  });

  /**
   * Choosing what a round is allowed to draw from.
   *
   * The mode began as a flat shuffle of everything switched on, which treats a
   * heading of near-synonyms and a heading of settled decisions as the same
   * thing. What is worth proving here is the whole path: the rules are set on
   * the sheet, and the very next round obeys them — one heading in every
   * picture, another out of it altogether.
   */
  test('sets what wandering draws from, and draws that way', async ({ page }) => {
    await seedWorkflow();
    await withTaste(async (ctx, headers) => {
      const heading = async (name: string) => {
        const made = (await (
          await ctx.post('/api/taste/categories', { data: { name }, headers })
        ).json()) as { id: string };
        return made.id;
      };
      const format = await heading('Format');
      const later = await heading('Ideas for later');
      await ctx.post('/api/taste/entries', {
        data: { text: 'shot on 6x6 film', categoryId: format },
        headers,
      });
      await ctx.post('/api/taste/entries', {
        data: { text: 'a lighthouse someday', categoryId: later },
        headers,
      });
      await ctx.post('/api/taste/entries', { data: { text: 'low fog over water' }, headers });
      await ctx.patch('/api/settings', {
        data: { chat: { wander: { attributes: 2, sampling: 'chat' } } },
      });
    });

    await open(page, '/settings?in=chat');
    await page.getByRole('button', { name: 'Set up…' }).click();

    const sheet = page.getByRole('dialog', { name: 'What wandering draws from' });
    await expect(sheet).toBeVisible();

    /*
     * The rules about the draw itself need no password: "at most one from a
     * heading" says nothing about who you are.
     */
    await sheet.getByRole('radio', { name: 'At most from one heading: 1' }).click();

    // The headings do, because choosing between them means reading them — and
    // a heading's name is part of the profile like anything else in it.
    await expect(sheet.getByText('Format')).toHaveCount(0);
    await sheet.getByLabel('Password').fill(PASSWORD);
    await sheet.getByRole('button', { name: 'Show the headings' }).click();
    await expect(sheet.getByText('Format')).toBeVisible({ timeout: 30_000 });

    await sheet.getByRole('radio', { name: 'Format: Always' }).click();
    await sheet.getByRole('radio', { name: 'Ideas for later: Never' }).click();
    await page.screenshot({ path: 'test-results/95-wander-setup.png' });
    await sheet.getByRole('button', { name: 'Done' }).click();

    // Said back on the settings screen, so the rules are visible without
    // opening anything or typing the password again.
    await expect(page.getByText(/1 heading always in/)).toBeVisible();

    // And the next round draws that way.
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a square photograph', reason: 'From the notes.' },
      },
    });
    await open(page, '/chat');
    await page.getByRole('button', { name: 'Wander through your notes' }).click();
    await expect(page.getByRole('button', { name: /^Open picture/ })).toHaveCount(1, {
      timeout: 120_000,
    });
    await page.getByTestId('wander-strip').getByRole('button', { name: 'Stop' }).click();

    const asked = await lastRequest();
    expect(asked).toContain('shot on 6x6 film');
    expect(asked).not.toContain('a lighthouse someday');
  });

  /**
   * Leaving the tab, which is the whole reason the module was rebuilt.
   *
   * A backgrounded page is frozen: its open streams are cut, its timers slow to
   * a crawl, and any step between two awaits never runs. While the loop lived
   * in the browser that meant a wandering run stopped the moment you looked at
   * something else — and often stopped mid-step, with a proposal accepted and
   * no render started, in a state the conversation could not continue from.
   *
   * The loop is the server's now. What this proves is the consequence: go
   * somewhere else entirely, come back, and it has carried on without you.
   */
  test('carries on wandering while you are looking at something else', async ({ page }) => {
    await seedWorkflow();
    await withTaste(async (ctx, headers) => {
      await ctx.post('/api/taste/entries', { data: { text: 'low fog over water' }, headers });
      await ctx.patch('/api/settings', {
        data: { chat: { wander: { attributes: 1, sampling: 'chat' } } },
      });
    });

    await script(
      ...[1, 2, 3, 4, 5].map((round) => ({
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: `away picture ${round}`, reason: 'From the notes.' },
        },
      })),
    );

    await open(page, '/chat');
    await page.getByRole('button', { name: 'Wander through your notes' }).click();
    await expect(page.getByRole('button', { name: /^Open picture/ })).toHaveCount(1, {
      timeout: 120_000,
    });

    /*
     * Away. Not a hidden tab — a different screen entirely, which unmounts the
     * chat and is exactly what used to kill the run.
     */
    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page).toHaveURL(/\/gallery$/);

    // It kept going, and the gallery is where the proof lands.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=20')).json()) as {
              items: { title: string }[];
            };
            return gallery.items.filter((item) => item.title.includes('away picture')).length;
          }),
        { timeout: 120_000 },
      )
      .toBeGreaterThanOrEqual(3);

    /*
     * And coming back shows what happened rather than what was last seen. The
     * transcript is re-read from the server, and the strip is still counting.
     */
    await page.getByRole('link', { name: 'Chat' }).click();
    await expect(page.getByTestId('wander-strip')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open picture/ }).nth(2)).toBeVisible({
      timeout: 60_000,
    });
    await page.screenshot({ path: 'test-results/93-wander-away.png' });

    await page.getByTestId('wander-strip').getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByTestId('wander-strip')).toHaveCount(0);
  });

  /**
   * Notes about what you like, written from the chat and read by the model.
   *
   * The feature exists for the moment the composer is empty: "give me an idea"
   * is a question nothing can answer well without knowing who is asking. What
   * is worth proving end to end is the whole path — written on the sheet,
   * encrypted on the way to disk, and back out again in the system prompt of
   * the very next message — plus the switch, which is how you change your mind
   * for an evening without deleting anything.
   */
  test('writes down what you like, and puts it in front of the model', async ({ page }) => {
    await script({ content: 'How about a wet street at night?' });

    await open(page, '/chat');
    /*
     * Next to the chat list, because it answers the same question: what now?
     * And behind the password, because what is behind it is a description of a
     * person rather than a setting.
     */
    const sheet = await openTasteSheet(page);
    await expect(sheet).toBeVisible();

    await sheet.getByLabel('Something you like').fill('low fog over water');
    await sheet.getByRole('button', { name: 'Remember it' }).click();
    await expect(sheet.getByText('low fog over water')).toBeVisible({ timeout: 30_000 });

    // A heading, and a note filed under it.
    // Pinned: it stops being a starting point and becomes a rule, so it holds
    // even for a picture that has already been described.
    await sheet.getByRole('button', { name: 'low fog over water always applies' }).click();
    await expect(
      sheet.getByRole('button', { name: 'low fog over water always applies' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await sheet.getByLabel('New category').fill('Weather');
    await sheet.getByRole('button', { name: 'Add category' }).click();

    /*
     * Headings arrive folded: a page of open cards is three of them on a phone,
     * and a list long enough to be worth having is one whose shape you can see.
     */
    await sheet.getByRole('button', { name: /^Weather/ }).click();
    await sheet.getByLabel('Add to Weather').fill('bright noon sun');
    await sheet.getByRole('button', { name: 'Save to Weather' }).click();
    await expect(sheet.getByText('bright noon sun')).toBeVisible({ timeout: 30_000 });

    // Switched off is not deleted: the note stays, silenced.
    await sheet.getByRole('switch', { name: 'bright noon sun feeds in' }).click();
    await expect
      .poll(async () =>
        withTaste(async (ctx, headers) => {
          const profile = (await (await ctx.get('/api/taste', { headers })).json()) as {
            entries: { text: string; active: boolean }[];
          };
          return profile.entries.find((entry) => entry.text === 'bright noon sun')?.active;
        }),
      )
      .toBe(false);

    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/91-taste-sheet.png' });

    await page.getByPlaceholder('Say something…').fill('give me an idea');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('How about a wet street at night?')).toBeVisible({
      timeout: 30_000,
    });

    const sent = await lastRequest();
    expect(sent).toContain('What this person likes');
    expect(sent).toContain('low fog over water');
    // Pinned, so it arrives as a rule that holds — with the limit that keeps it
    // out of prompts it has nothing to do with.
    expect(sent).toContain('Things that always hold');
    expect(sent).toContain('only where it actually bears on the picture');
    // Switched off, so it never left the database.
    expect(sent).not.toContain('bright noon sun');
  });

  /**
   * The picture in the conversation opens the viewer everything else opens.
   *
   * It is the one you are most likely to want to keep the moment you see it —
   * you have just asked for it — and a cut-down viewer here meant going to the
   * gallery to do anything with the result of the conversation you were having.
   */
  test('opens a chat picture in the gallery’s own viewer', async ({ page }) => {
    await seedWorkflow();
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dusk', reason: 'Warm.' },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 });

    await script({ content: 'There it is.' });
    await page.getByRole('dialog').getByRole('button', { name: 'Generate' }).click();

    const picture = page.getByRole('button', { name: /Open picture/ }).first();
    await expect(picture).toBeVisible({ timeout: 90_000 });
    await picture.click();

    // Every action the gallery gives a picture, on the one in the conversation.
    for (const name of ['Favourite', 'Save', 'Keep', 'Details']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '4 stars' }).click();
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const gallery = (await (await ctx.get('/api/gallery')).json()) as {
            items: { images: { rating: number }[] }[];
          };
          return gallery.items[0]?.images?.[0]?.rating ?? 0;
        }),
      )
      .toBe(4);
    await page.screenshot({ path: 'test-results/91-chat-viewer.png' });
  });

  /**
   * A question, with the answers already written.
   *
   * The tool that makes the rest of them worth having: the model stops instead
   * of guessing, and answering is one tap.
   */
  test('asks a question and carries the answer back', async ({ page }) => {
    await script(
      {
        toolCall: {
          name: 'ask_user',
          arguments: {
            question: 'Portrait or landscape?',
            options: ['Portrait', 'Landscape'],
            reason: 'It decides the composition.',
          },
        },
      },
      { content: 'Landscape it is.' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('a harbour');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText('Portrait or landscape?')).toBeVisible();
    await expect(dialog.getByText('It decides the composition.')).toBeVisible();
    /*
     * The answer it did not think of is always available too — folded behind
     * the last chip, because it is reached for far less often than it costs in
     * height when several questions are on screen at once.
     */
    await expect(dialog.getByRole('textbox', { name: /Your own answer to/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: /^Say it yourself/ }).click();
    await expect(dialog.getByRole('textbox', { name: /Your own answer to/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/61-ask-user.png' });

    // Tapping picks; Send confirms. Two taps rather than one, because a call
    // can carry several questions and answering the first should not close it.
    await dialog.getByRole('button', { name: 'Landscape' }).click();
    await dialog.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('Landscape it is.')).toBeVisible({ timeout: 30_000 });

    /*
     * The model is told the question as well as the answer.
     * "Landscape" alone says nothing about which of several questions it
     * belongs to, so the result is written back as pairs.
     */
    await expect(page.getByText('Portrait or landscape? — Landscape')).toBeVisible();
  });

  /**
   * Four questions at once, with answers long enough to be worth reading.
   *
   * Both halves of the same problem. An answer that says something useful —
   * "warm, low sun through haze" rather than "warm" — used to be cut to one
   * line with an ellipsis, so the button hid the very thing it was offering.
   * And the row it sits in was tall enough that four questions did not fit on
   * a phone, which defeats the point of asking them together.
   */
  test('fits several questions on the screen, answers unabridged', async ({ page }) => {
    const questions = [
      {
        question: 'What light?',
        options: [
          'warm, low sun through haze, long shadows across the grass',
          'flat overcast with no shadows',
        ],
      },
      { question: 'How close?', options: ['a wide shot with room around it', 'tight on the face'] },
      { question: 'What time of year?', options: ['deep winter, everything bare', 'high summer'] },
      {
        question: 'On film or digital?',
        options: ['grainy 400-speed colour film', 'clean digital'],
      },
    ];

    await script({
      toolCall: { name: 'ask_user', arguments: { questions, reason: 'It decides the look.' } },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('a house on a hill');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });

    // Every question is on screen, without scrolling to find the last of them.
    for (const entry of questions) {
      await expect(dialog.getByText(entry.question)).toBeInViewport();
    }
    await page.screenshot({ path: 'test-results/61-ask-user-many.png' });

    /*
     * And the long answer is shown in full: it wraps onto a second line rather
     * than being trimmed, so what the button says is what tapping it means.
     */
    const long = dialog.getByRole('button', {
      name: 'warm, low sun through haze, long shadows across the grass',
    });
    await expect(long).toHaveCSS('text-overflow', 'clip');
    const wrapped = await long.evaluate((node) => {
      const style = getComputedStyle(node);
      const lines = Math.round(
        (node.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) /
          parseFloat(style.lineHeight),
      );
      return { lines, full: node.scrollWidth <= node.clientWidth + 1 };
    });
    expect(wrapped.full).toBe(true);
    expect(wrapped.lines).toBeGreaterThan(1);
  });

  /**
   * The pace setting that is a guarantee rather than an instruction.
   *
   * Every other level is a sentence in the system prompt, which a small model
   * can talk itself out of. Off has to mean the tool is not on offer at all.
   */
  test('does not offer a tool that is switched off', async ({ page }) => {
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            tools: { build_prompt: 'off', prompt_blocks: 'settled', ask_user: 'settled' },
          },
        },
      }),
    );
    await script({ content: 'Tell me more first.' });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('give me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Tell me more first.')).toBeVisible({ timeout: 30_000 });

    const offered = await lastOffer();
    expect(offered).toContain('ask_user');
    expect(offered).not.toContain('build_prompt');
  });

  /** Rejecting leaves the conversation exactly where it was. */
  test('carries on chatting when a prompt is rejected', async ({ page }) => {
    await seedWorkflow();
    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      { content: 'Fair enough — what would you change?' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Reject' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('Fair enough — what would you change?')).toBeVisible({
      timeout: 30_000,
    });
    // Nothing was queued.
    expect(
      await withApi(async (ctx) => {
        const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
          items: unknown[];
        };
        return gallery.items.length;
      }),
    ).toBe(0);
  });

  /**
   * Gemma 4's thought channel, which its template is supposed to keep out of
   * the visible output and in llama.cpp routinely does not.
   */
  test("folds away Gemma's thought channel too", async ({ page }) => {
    await script({
      channelThinking: 'They said calm, so muted colours.',
      content: 'How about a harbour at dawn?',
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('something calm');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByText('How about a harbour at dawn?')).toBeVisible({ timeout: 30_000 });
    // The channel tokens are gone from the answer, not merely hidden.
    await expect(page.getByText(/channel/)).toHaveCount(0);

    const thinking = page.getByRole('button', { name: /Thinking/ });
    await expect(thinking).toBeVisible();
    await thinking.click();
    await expect(page.getByText('They said calm, so muted colours.')).toBeVisible();
  });

  /** A reply full of asterisks is a reply that looks broken. */
  test('renders the Markdown a model writes', async ({ page }) => {
    await script({
      content:
        '## Two directions\n\nEither **a harbour** or `something quieter`.\n\n- dawn light\n- long lens',
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('ideas?');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByText('Two directions')).toBeVisible({ timeout: 30_000 });
    // The marks are gone and the structure is real.
    await expect(page.getByText('**')).toHaveCount(0);
    await expect(page.locator('strong, .font-semibold').getByText('a harbour')).toBeVisible();
    // Scoped: the tab bar is a list of seven too.
    await expect(page.locator('main').getByRole('listitem')).toHaveCount(2);
    await page.screenshot({ path: 'test-results/65-markdown.png' });
  });

  /**
   * Which workflow, chosen on the dialog itself.
   *
   * The same description is worth trying through the fast draft graph and the
   * slow one, and being sent to Settings between the two would be absurd.
   */
  test('picks the workflow to generate with on the dialog', async ({ page }) => {
    await seedWorkflow();
    await seedWorkflow('the other one');
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
      },
    });

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });

    // Both are offered, and one of them is already the choice.
    const other = dialog.getByRole('button', { name: 'the other one' });
    await expect(other).toBeVisible();
    await other.click();
    await expect(other).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: 'test-results/66-workflow-picker.png' });

    await dialog.getByRole('button', { name: 'Generate' }).click();

    // It ran through the workflow picked here, not the default one.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
              items: { workflowName: string }[];
            };
            return gallery.items[0]?.workflowName ?? '';
          }),
        { timeout: 60_000 },
      )
      .toBe('the other one');
  });

  /**
   * Your own message, immediately.
   *
   * It used to appear only once the whole reply had finished, which against a
   * local model is half a minute of watching your own sentence not be there.
   */
  test('shows what you said before the reply arrives', async ({ page }) => {
    await script({ content: 'A harbour, then.' });

    await open(page, '/chat');
    // Away and back, which is when this went wrong.
    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.getByRole('heading', { name: 'Gallery' })).toBeVisible();
    await page.getByRole('link', { name: 'Chat' }).click();

    await page.getByPlaceholder('Say something…').fill('something calm please');
    await page.getByRole('button', { name: 'Send' }).click();

    /*
     * Scoped to the transcript on purpose: the first thing said also names the
     * conversation, so an unscoped match finds the header too.
     */
    const said = page.getByRole('paragraph').filter({ hasText: 'something calm please' });

    // There before the answer is, and still there after.
    await expect(said).toBeVisible();
    await expect(page.getByText('A harbour, then.')).toBeVisible({ timeout: 30_000 });
    await expect(said).toBeVisible();
    await page.screenshot({ path: 'test-results/67-own-message.png' });
  });

  /**
   * A prompt stays reachable for the rest of the conversation.
   *
   * Wanting the same picture with one thing changed is the commonest thing
   * there is, and the alternative was a trip to the gallery to find the result
   * and press reuse — which loses the conversation the prompt came out of.
   */
  test('runs an earlier prompt again, and can wind back to it', async ({ page }) => {
    await seedWorkflow();
    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      { content: 'Queued that one.' },
      { content: 'Talking about something else now.' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('build me a prompt');
    await page.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });

    // The picture lands and the model says its piece about it…
    await expect(page.getByText('Queued that one.')).toBeVisible({ timeout: 60_000 });

    // …and then something else, so there is a tail to wind back over.
    await page.getByPlaceholder('Say something…').fill('never mind, tell me a joke');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Talking about something else now.')).toBeVisible({
      timeout: 30_000,
    });

    // The prompt is still there, as something you can press.
    const again = page.getByRole('button', { name: /a harbour at dawn/ });
    await expect(again).toBeVisible();
    await again.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Generate again' })).toBeVisible();
    await page.screenshot({ path: 'test-results/68-revisit.png' });

    await dialog.getByRole('button', { name: 'Generate again' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });

    // Two runs of the same prompt now.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=20')).json()) as {
              items: { title: string }[];
            };
            return gallery.items.filter((item) => item.title.includes('a harbour at dawn')).length;
          }),
        { timeout: 60_000 },
      )
      .toBe(2);

    // And winding back drops everything said after it.
    await again.click();
    await page.getByRole('button', { name: /Carry on from here/ }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('never mind, tell me a joke')).toHaveCount(0);
    await expect(again).toBeVisible();
  });

  /** A half-written sentence should survive going to look something up. */
  test('keeps what you were typing when you leave the tab', async ({ page }) => {
    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('a lighthouse, but');

    await page.getByRole('link', { name: 'Gallery' }).click();
    await expect(page.getByRole('heading', { name: 'Gallery' })).toBeVisible();
    await page.getByRole('link', { name: 'Chat' }).click();

    await expect(page.getByPlaceholder('Say something…')).toHaveValue('a lighthouse, but');
  });

  /**
   * The button that asks for a prompt, and queues it without asking twice.
   *
   * Its whole point is that you have finished talking and want the picture, so
   * by default there is no dialog to read.
   */
  test('builds and queues a prompt from the button', async ({ page }) => {
    await seedWorkflow();
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
      },
    });

    await open(page, '/chat');
    await pressPromptButton(page);
    // No dialog to decide: it queued.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
              items: { title: string }[];
            };
            return gallery.items[0]?.title ?? '';
          }),
        { timeout: 60_000 },
      )
      .toContain('a harbour at dawn');

    expect(new URL(page.url()).pathname).toBe('/chat');
    await expect(page.getByRole('button', { name: /Open picture/ }).first()).toBeVisible({
      timeout: 60_000,
    });
    await page.screenshot({ path: 'test-results/70-prompt-button.png' });
  });

  /** The same button, set to show its work first. */
  test('shows the prompt first when the button is set to', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: { chat: { promptButton: 'dialog' } },
      }),
    );
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a lighthouse in fog', reason: 'Quiet.' },
      },
    });

    await open(page, '/chat');
    await pressPromptButton(page);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole('textbox', { name: 'The prompt' })).toHaveValue(
      'a lighthouse in fog',
    );
  });

  /**
   * What changed since the last prompt, marked.
   *
   * Two paragraphs of near-identical prose are hard to compare by eye, which is
   * how you regenerate something you meant to change and do not notice.
   */
  test('marks what changed between one prompt and the next', async ({ page }) => {
    await seedWorkflow();
    /*
     * Four replies, not two: accepting a prompt asks the model for a word
     * about it, and that turn takes the next scripted reply with it.
     */
    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      { content: 'Queued the first.' },
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dusk', reason: 'Later.' },
        },
      },
      { content: 'Queued the second.' },
    );

    await open(page, '/chat');
    await pressPromptButton(page);
    await expect(page.getByRole('button', { name: /Open picture/ }).first()).toBeVisible({
      timeout: 60_000,
    });

    // Second prompt, same conversation. The button is hidden while a reply is
    // still arriving, so wait for it rather than racing it.
    await expect(page.getByText('Queued the first.')).toBeVisible({ timeout: 30_000 });
    await pressPromptButton(page);
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
              items: { title: string }[];
            };
            return gallery.items.filter((item) => item.title.includes('harbour')).length;
          }),
        { timeout: 60_000 },
      )
      .toBe(2);

    /*
     * Both pictures, not both queue entries: the panel is part of the finished
     * run, so a gallery row that exists but has no image yet still shows the
     * progress bar and nothing to open.
     */
    await expect(page.getByRole('button', { name: /Open picture/ })).toHaveCount(2, {
      timeout: 60_000,
    });

    // The prompt is under the picture, and opening it marks the change.
    const panel = page.getByRole('button', { name: 'The prompt used' }).last();
    await expect(panel).toBeVisible();
    await panel.click();
    // The word it replaced is struck through, the new one highlighted — the
    // span carries the text itself, so this reads it rather than its children.
    await expect(page.locator('.line-through').last()).toHaveText('dawn');
    await expect(page.locator('.bg-success\\/20').last()).toHaveText('dusk');
    await page.screenshot({ path: 'test-results/71-prompt-diff.png' });
  });

  /** Blocks arrive one at a time, and only what you keep is saved. */
  test('keeps the proposed blocks you choose, as edited', async ({ page }) => {
    await script(
      {
        content: 'Three ideas.',
        toolCall: {
          name: 'prompt_blocks',
          arguments: {
            reason: 'Lighting you keep asking for.',
            blocks: [
              { action: 'add', name: 'Golden hour', category: 'Lighting', text: 'warm rim light' },
              { action: 'add', name: 'Overcast', category: 'Lighting', text: 'flat grey sky' },
              { action: 'add', name: 'Nonsense', category: 'Lighting', text: 'ignore me' },
            ],
          },
        },
      },
      { content: 'Saved.' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('block ideas please');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole('button', { name: 'Keep 3' })).toBeVisible();

    // Drop one, and correct another before keeping it.
    await dialog.getByRole('button', { name: 'Keep Nonsense' }).click();
    await expect(dialog.getByRole('button', { name: 'Keep 2' })).toBeVisible();

    await dialog.getByRole('button', { name: 'Edit Overcast' }).click();
    await dialog.getByRole('textbox', { name: 'Block text' }).fill('flat grey daylight');
    await page.screenshot({ path: 'test-results/58-blocks-tool.png' });

    await dialog.getByRole('button', { name: 'Keep 2' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const blocks = await withApi(
      async (ctx) =>
        (await (await ctx.get('/api/prompt-blocks')).json()) as { name: string; text: string }[],
    );
    expect(blocks.map((block) => block.name).sort()).toEqual(['Golden hour', 'Overcast']);
    expect(blocks.find((block) => block.name === 'Overcast')?.text).toBe('flat grey daylight');
  });

  /**
   * Throwing one out, which is the half that never worked.
   *
   * The model names a block and its group — no id, no text, because it has been
   * shown the library and has no reason to quote a uuid back. Everything after
   * that is the server's job: find the block, show the person the fragment that
   * is actually going to go, and delete that one.
   */
  test('removes a block the model asks to remove', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', {
        data: { name: 'Vague mood', category: 'Mood', text: 'nice vibes' },
      }),
    );
    await script(
      {
        content: 'That one is doing no work.',
        toolCall: {
          name: 'prompt_blocks',
          arguments: {
            reason: 'Too vague to draw anything from.',
            blocks: [{ action: 'remove', name: 'Vague mood', category: 'Mood' }],
          },
        },
      },
      { content: 'Gone.' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('anything worth throwing out?');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    // Said in words, not as the raw action name, and showing the block's own
    // wording rather than whatever the model guessed it said.
    await expect(dialog.getByText('remove', { exact: true })).toBeVisible();
    await expect(dialog.getByText('nice vibes')).toBeVisible();
    await page.screenshot({ path: 'test-results/72-block-removal.png' });

    await dialog.getByRole('button', { name: 'Keep 1' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const blocks = await withApi(
      async (ctx) => (await (await ctx.get('/api/prompt-blocks')).json()) as { name: string }[],
    );
    expect(blocks.some((block) => block.name === 'Vague mood')).toBe(false);
  });

  /**
   * Typing a whole word into a proposed block, which used to be impossible.
   *
   * The rows were keyed by the block's name while the name was the thing being
   * edited, so every keystroke gave the row a new identity, React rebuilt it,
   * and the field lost focus — one character went in and the rest went nowhere.
   * `fill` would not have caught it; this types.
   */
  test('keeps the cursor in a block field while you type into it', async ({ page }) => {
    await script(
      {
        toolCall: {
          name: 'prompt_blocks',
          arguments: {
            reason: 'One idea.',
            blocks: [
              { action: 'add', name: 'Golden hour', category: 'Lighting', text: 'warm rim light' },
            ],
          },
        },
      },
      { content: 'Saved.' },
    );

    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('one block please');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Edit Golden hour' }).click();

    const name = dialog.getByRole('textbox', { name: 'Block name' });
    await name.fill('');
    await name.pressSequentially('Dawn haze');
    await expect(name).toHaveValue('Dawn haze');
    await expect(name).toBeFocused();

    // And the group field says "group", the same word the library screen uses.
    await expect(dialog.getByRole('textbox', { name: 'Block group' })).toBeVisible();

    await dialog.getByRole('button', { name: 'Keep 1' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const blocks = await withApi(
      async (ctx) => (await (await ctx.get('/api/prompt-blocks')).json()) as { name: string }[],
    );
    expect(blocks.some((block) => block.name === 'Dawn haze')).toBe(true);
  });

  /**
   * The dialog covers the screen, and the answer is often behind it.
   *
   * "Is this different from the last one?" and "what did I say five messages
   * ago?" are both questions the transcript answers, and the transcript is what
   * the dialog is sitting on top of. Putting it aside has to leave the call
   * exactly where it was.
   */
  test('puts a tool call aside and brings it back', async ({ page }) => {
    await seedWorkflow();
    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { chat: { promptButton: 'dialog' } } }),
    );
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a lighthouse in fog', reason: 'Quiet.' },
      },
    });

    await open(page, '/chat');
    await pressPromptButton(page);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-transcript')).toHaveClass(/blur-sm/);

    await dialog.getByRole('button', { name: 'Put this aside' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The conversation is readable again, not merely uncovered.
    await expect(page.getByTestId('chat-transcript')).not.toHaveClass(/blur-sm/);
    await page.screenshot({ path: 'test-results/77-tool-call-aside.png' });

    // And the way back is pinned where it cannot scroll away.
    const pill = page.getByRole('button', { name: /Proposed a prompt/ });
    await expect(pill).toBeVisible();
    await pill.click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'The prompt' })).toHaveValue(
      'a lighthouse in fog',
    );
  });

  /**
   * Nothing said about a picture until there is a picture.
   *
   * The model's turn after an accepted prompt is *about* the render, and it
   * used to be asked for the moment the job was queued — so it described, and
   * often proposed changing, something that did not exist yet.
   */
  test('waits for the render before the model speaks again', async ({ page }) => {
    /*
     * Sixty steps rather than twenty, so the render lasts long enough to be
     * observed. At the default the whole thing is over in well under a second,
     * which is short enough that "replied too early" and "replied on time"
     * look the same from here.
     */
    const slow = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    slow['3']!.inputs.steps = 60;
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph: slow } }),
    );

    await withApi((ctx) =>
      ctx.patch('/api/settings', { data: { chat: { promptButton: 'dialog' } } }),
    );
    await script(
      {
        toolCall: {
          name: 'build_prompt',
          arguments: { prompt: 'a harbour at dawn', reason: 'Calm.' },
        },
      },
      { content: 'That one came out well.' },
    );

    await open(page, '/chat');
    await pressPromptButton(page);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Generate', exact: true }).click();

    // Said out loud, so the pause does not read as the chat having died.
    await expect(page.getByText(/Rendering — the reply comes once/)).toBeVisible({
      timeout: 30_000,
    });
    // And nothing from the model while that is up.
    await expect(page.getByText('That one came out well.')).toHaveCount(0);

    await expect(page.getByText('That one came out well.')).toBeVisible({ timeout: 60_000 });

    /*
     * The check that matters: by the time the reply is on screen the run it is
     * about has already finished. Before this, the reply arrived within a
     * fraction of a second of queueing, while the run was still sampling.
     */
    const status = await withApi(async (ctx) => {
      const gallery = (await (await ctx.get('/api/gallery?limit=10')).json()) as {
        items: { title: string; status: string }[];
      };
      return gallery.items.find((item) => item.title.includes('harbour'))?.status ?? '';
    });
    expect(status).toBe('completed');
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
    const db = new Database(join('data/e2e', 'latent.db'));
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
 * Wave 24: the parameter study module.
 *
 * The sampler and the statistics are unit-tested, and the server half is
 * covered end to end against a real ComfyUI. What is left for the browser is
 * the shape of the two phases — that setting one up is possible with a thumb,
 * that a tap on a third of the picture is a rating, and that the pictures stay
 * out of the gallery.
 */
test.describe('parameter studies', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
    await withApi(async (ctx) => {
      const workflows = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
      for (const workflow of workflows) {
        await ctx.patch(`/api/workflows/${workflow.id}`, { data: { visible: true } });
      }
    });
  });

  /** Set a study up, run it, and rate what it made — the whole loop by thumb. */
  test('varies a parameter, renders it, and rates by tapping the picture', async ({ page }) => {
    await open(page, '/');
    await openModule(page, 'Study');

    await page.getByRole('button', { name: 'New' }).click();
    await page.getByRole('button', { name: WORKFLOW_NAME }).click();

    // Four pictures is enough to have something to rate and quick to render.
    const count = page.getByLabel('How many pictures');
    await expect(count).toBeVisible();
    await count.fill('4');
    await count.blur();

    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: /Steps/ }).first().click();

    // The levels are spelled out, because a range plus a count is not obvious.
    await expect(page.getByText(/^\d+ values?$/)).toBeVisible();
    await page.screenshot({ path: 'test-results/68-study-setup.png' });

    await page.getByRole('button', { name: 'Start rendering' }).click();

    /*
     * Straight to the rating zones.
     *
     * Deliberately not asserting the progress figure on the way past: four
     * shots against the mock render in under a second, and the study turns
     * itself over to its rating phase the moment the last one lands — so any
     * assertion about a partly-rendered study is a race with the thing working
     * properly.
     */
    const good = page.getByTestId('rate-3');
    await expect(good).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: 'test-results/69-study-rating.png' });

    /*
     * Three zones on the picture, and the verdicts are mixed so the analysis
     * has something other than one value to work with. Looping until the
     * "everything is rated" state rather than a fixed four times, because a
     * shot that failed to render is not offered.
     */
    const zones = ['rate-3', 'rate-1', 'rate-2', 'rate-3'];
    for (const zone of zones) {
      if (
        await page
          .getByText('Everything is rated')
          .isVisible()
          .catch(() => false)
      )
        break;
      await page.getByTestId(zone).click();
      await page.waitForTimeout(500);
    }

    await expect(page.getByText('Everything is rated')).toBeVisible({ timeout: 20_000 });

    // And the analysis is underneath, naming the parameter that was varied.
    await expect(page.getByText(/^\d+ rated$/)).toBeVisible();
    await expect(page.getByText('Steps').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/70-study-results.png' });
  });

  /**
   * The reason study output is marked at all: a study is hundreds of frames
   * that differ by one setting, and the gallery is not where those belong.
   */
  test('keeps its pictures out of the gallery, until one is kept', async ({ page }) => {
    const studyId = await withApi(async (ctx) => {
      const workflows = (await (await ctx.get('/api/workflows')).json()) as { id: string }[];
      const workflow = workflows[0] as { id: string };

      const study = (await (
        await ctx.post('/api/studies', {
          data: { name: 'hidden output', workflowId: workflow.id },
        })
      ).json()) as { id: string };

      await ctx.patch(`/api/studies/${study.id}`, {
        data: {
          shotCount: 2,
          factors: [
            {
              kind: 'numeric',
              key: '3.steps',
              label: 'Steps',
              min: 2,
              max: 3,
              quantise: { mode: 'interval', step: 1 },
              distribution: 'uniform',
              integer: true,
              cost: 0,
            },
          ],
        },
      });
      await ctx.post(`/api/studies/${study.id}/start`);
      return study.id;
    });

    // Wait for both to land.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const detail = (await (await ctx.get(`/api/studies/${studyId}`)).json()) as {
              rendered: number;
            };
            return detail.rendered;
          }),
        { timeout: 60_000 },
      )
      .toBe(2);

    /*
     * The gallery shows none of them — asserted as "no pictures at all", which
     * is what the claim actually is, rather than by matching the wording of an
     * empty state that is free to change.
     */
    await open(page, '/gallery');
    await expect(page.getByText('Nothing generated yet')).toBeVisible();
    await expect(page.locator('img')).toHaveCount(0);

    // Keep one, and it appears — as an ordinary picture with a favourite.
    await open(page, '/');
    await openModule(page, 'Study');
    await page.getByTestId('study-row').first().click();

    const keep = page.getByRole('button', { name: 'Keep' });
    await expect(keep).toBeVisible({ timeout: 20_000 });
    await keep.click();
    await expect(page.getByRole('button', { name: 'Kept' })).toBeVisible();

    await open(page, '/gallery');
    await expect(page.locator('img').first()).toBeVisible({ timeout: 20_000 });

    await open(page, '/favorites');
    await expect(page.locator('img').first()).toBeVisible({ timeout: 20_000 });

    /*
     * The note saying where it came from is asserted through the API rather
     * than on screen: the favourites list is in thumbnail mode by default, and
     * that mode deliberately shows the picture and nothing else.
     */
    const notes = await withApi(async (ctx) => {
      const favorites = (await (await ctx.get('/api/favorites')).json()) as {
        note: string | null;
      }[];
      return favorites.map((favorite) => favorite.note ?? '');
    });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('From the study');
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
 * Wave 25: one list of servers, one collection of instructions.
 *
 * Three changes with one idea behind them — things that were scattered are
 * collected: both kinds of server into one section with one dialog, every
 * system prompt into a list of its own, and the chat's own state out of the
 * screen that happens to be showing it.
 */
test.describe('the twenty-fifth wave', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  /** Both kinds of server sit in one section and share one dialog. */
  test('adds a model server through the same dialog as ComfyUI', async ({ page }) => {
    await open(page, '/settings');

    const connections = page.getByRole('heading', { name: 'Connections' });
    await expect(connections).toBeVisible();

    // One section, both kinds listed under it.
    const section = page.locator('section', { has: connections });
    await expect(section).toContainText('ComfyUI');
    await expect(section).toContainText('Model server');

    await section.getByRole('button', { name: 'Add a Model server connection' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();

    // The kind is pre-chosen from the button that opened it, and the rest of
    // the form is the one ComfyUI uses.
    await expect(sheet.getByRole('button', { name: 'Model server', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet.getByPlaceholder('Rented GPU').fill('Downstairs box');
    await sheet.getByPlaceholder('http://127.0.0.1:8080').fill('http://127.0.0.1:8189');
    await sheet.getByRole('button', { name: 'None', exact: true }).click();
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);

    // Added, in use, and it has not stood ComfyUI down.
    const stored = await withApi(
      async (ctx) =>
        (await (await ctx.get('/api/connections')).json()) as {
          kind: string;
          name: string;
          isActive: boolean;
        }[],
    );
    expect(stored.find((entry) => entry.name === 'Downstairs box')?.isActive).toBe(true);
    expect(stored.some((entry) => entry.kind === 'comfy' && entry.isActive)).toBe(true);
    await page.screenshot({ path: 'test-results/72-connections.png' });
  });

  /**
   * The point of collecting the prompts: a workflow's text field is filled from
   * the library rather than carrying its own copy of the wording.
   */
  test('fills a workflow’s text field from the prompt named after it', async ({ page }) => {
    // The negative prompt node, titled after the prompt we are about to write.
    const graph = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<string, unknown>;
    (graph['7'] as { _meta?: unknown })._meta = { title: 'House rules' };
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name: 'Named field', graph } }));

    await open(page, '/settings?in=chat');
    const prompts = page.locator('section', {
      has: page.getByRole('heading', { name: 'System prompts' }),
    });
    await prompts.getByRole('button', { name: 'Add' }).click();

    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Prompt name').fill('House rules');
    await sheet.getByLabel('Prompt text').fill('no text, no watermark, no signature');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(prompts).toContainText('no text, no watermark');
    await page.screenshot({ path: 'test-results/73-system-prompts.png' });

    // The form says where that field's text comes from rather than offering a
    // box whose contents would be replaced on the way out.
    await open(page, '/');
    await expect(page.getByText('from the system prompt “House rules”')).toBeVisible();

    await page.getByPlaceholder('Describe the image…').fill('prompt library check');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // What was actually submitted, which is where the substitution happens.
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const gallery = (await (await ctx.get('/api/gallery?limit=20')).json()) as {
              items: { title: string; values: Record<string, unknown> }[];
            };
            return gallery.items.find((item) => item.title === 'prompt library check')?.values[
              '7.text'
            ];
          }),
        { timeout: 60_000 },
      )
      .toBe('no text, no watermark, no signature');
  });

  /**
   * The instability this wave was mostly about.
   *
   * Leaving the chat used to abort the reply in flight and destroy everything
   * the screen was holding — the transcript, a half-typed message, a tool
   * dialog waiting on a decision. Coming back then re-opened the conversation
   * from scratch and raced whatever was left, which is how messages went
   * missing. The conversation lives outside the screen now, so this is a
   * render rather than a reload.
   */
  test('keeps the conversation and the reply while another tab is visited', async ({ page }) => {
    const llama = await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8189' });
    try {
      await withApi(async (ctx) => {
        const created = await ctx.post('/api/connections', {
          data: { kind: 'llama', name: 'Mock model server', url: 'http://127.0.0.1:8189' },
        });
        const connection = (await created.json()) as { id: string };
        await ctx.post(`/api/connections/${connection.id}/activate`);
      });
      await llama.post('/__script', { data: [{ content: 'A harbour at dawn, then.' }] });

      await open(page, '/chat');
      await page.getByPlaceholder('Say something…').fill('something calm');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(page.getByText('A harbour at dawn, then.')).toBeVisible({ timeout: 30_000 });

      // A half-typed message survives the trip too — it is state about the
      // conversation, not about the screen.
      await page.getByPlaceholder('Say something…').fill('and maybe a lighthouse');

      await page.getByRole('link', { name: 'Gallery' }).click();
      await expect(page.getByPlaceholder('Say something…')).toHaveCount(0);
      await page.getByRole('link', { name: 'Chat' }).click();

      await expect(page.getByText('A harbour at dawn, then.')).toBeVisible();
      // The paragraph in the transcript, not the heading the title also became.
      await expect(page.getByRole('paragraph').filter({ hasText: 'something calm' })).toBeVisible();
      await expect(page.getByPlaceholder('Say something…')).toHaveValue('and maybe a lighthouse');
      await page.screenshot({ path: 'test-results/74-chat-return.png' });
    } finally {
      await llama.dispose();
    }
  });

  /**
   * The workflows reach the same model server the chat does.
   *
   * The address is a widget on the node, so it lives inside the workflow — and
   * a rented box gets a new one every time it is started. The form says where
   * the value is coming from rather than offering a box about to be replaced.
   */
  test('shows a llama-server node’s address as the connection’s', async ({ page }) => {
    await withApi(async (ctx) => {
      await ctx.post('/api/workflows', {
        data: { name: 'Asks a llama-server', graph: withLlamaServer },
      });
      const created = await ctx.post('/api/connections', {
        data: {
          kind: 'llama',
          name: 'Rented model server',
          url: 'http://127.0.0.1:8189',
        },
      });
      const connection = (await created.json()) as { id: string };
      await ctx.post(`/api/connections/${connection.id}/activate`);
    });

    await open(page, '/');
    await page.getByRole('button', { name: 'Advanced' }).click();

    // All five widgets that describe how to reach the server, not just one.
    const marked = page.getByText('from the model server “Rented model server”');
    await expect(marked.first()).toBeVisible();
    await expect(marked).toHaveCount(5);
    await expect(page.getByText('http://127.0.0.1:8189').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/75-model-server-field.png' });
  });

  /**
   * The preset-chat node's form, which its own values decide.
   *
   * `/object_info` says `Preset 1…6`; the graph says what they were renamed to,
   * and `slot_count` says how many of them exist. A form built from the
   * definition alone offers a dropdown of names nobody uses and twelve text
   * boxes for six prompts that are not there.
   */
  test('names the preset-chat slots and hides the ones not in use', async ({ page }) => {
    await withApi(async (ctx) => {
      await ctx.post('/api/workflows', {
        data: { name: 'Preset chat', graph: withPresetChat },
      });
    });

    await open(page, '/');
    await page.getByRole('button', { name: 'Advanced' }).click();

    // Each system prompt is headed by its own slot's name.
    await expect(page.getByText('Caption', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Rewrite', { exact: true }).first()).toBeVisible();
    // Three of six slots are in use, so the rest are not on screen at all.
    await expect(page.getByText('System 4', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Name 5', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/76-preset-chat-slots.png' });

    // And the picker offers those same names rather than the declared ones —
    // presets only, since turning the model off is the switch's job now and not
    // a disguised entry in the list of presets.
    await page.getByRole('button', { name: /^Active/ }).click();
    await expect(page.getByRole('button', { name: 'passthrough', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Rewrite', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Preset 3', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Preset 4', exact: true })).toHaveCount(0);
  });

  /**
   * The switch that used to be an entry in the picker.
   *
   * Handing the prompt straight through was picked from the same dropdown as
   * the presets, which put "do not run the model at all" in a list of ways to
   * run it and took two taps to find. It is its own control now, and while it
   * is off the picker has nothing left to choose, so it fades — in place, so
   * flipping the switch moves nothing else on the form.
   */
  test('turns the preset model off with a switch, not a dropdown entry', async ({ page }) => {
    await withApi(async (ctx) => {
      await ctx.post('/api/workflows', {
        data: { name: 'Preset chat', graph: withPresetChat },
      });
    });

    await open(page, '/');
    await page.getByRole('button', { name: 'Advanced' }).click();

    const useModel = page.getByRole('button', { name: /^Use model/ });
    await expect(useModel).toBeVisible();
    await expect(useModel).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /^Active/ })).toBeVisible();

    // Where every control sits in the sheet's content — not on the screen,
    // which the sheet scrolls — so a flip of the switch can be seen to move none.
    const sheet = page.getByRole('dialog', { name: 'Advanced' });
    const positions = () =>
      sheet.getByRole('button').evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const scroller = button.closest('.overflow-y-auto');
          if (!scroller) return [];
          const box = button.getBoundingClientRect();
          const top = box.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
          return [{ label: button.textContent?.trim().split(/\s+/)[0] ?? '', x: box.left, y: top }];
        }),
      );
    const before = await positions();
    /** The same controls, each within a couple of pixels of where it was. */
    const unmoved = async () => {
      const after = await positions();
      expect(after.map((entry) => entry.label)).toEqual(before.map((entry) => entry.label));
      after.forEach((entry, index) => {
        expect(Math.abs(entry.x - before[index]!.x), entry.label).toBeLessThanOrEqual(2);
        expect(Math.abs(entry.y - before[index]!.y), entry.label).toBeLessThanOrEqual(2);
      });
    };

    await useModel.click();
    await expect(useModel).toHaveAttribute('aria-pressed', 'false');
    // Nothing to pick between when the model is not being asked, so the picker
    // fades — and stays where it is, as does everything after it.
    const active = page.getByRole('button', { name: /^Active/ });
    await expect(active).toBeVisible();
    await expect(active.locator('xpath=..')).toHaveClass(/opacity-50/);
    await unmoved();
    await page.screenshot({ path: 'test-results/86-preset-passthrough-switch.png' });

    // And back, without having to remember which preset it was on.
    await useModel.click();
    await expect(active.locator('xpath=..')).not.toHaveClass(/opacity-50/);
    await unmoved();
  });
});

/**
 * The result sheet, and when it is allowed to take the screen.
 *
 * Presenting the picture unasked was right for the case it was written for —
 * watching a render finish — and wrong for the one that actually happens more:
 * you queue something and carry straight on typing the next prompt, and a sheet
 * lands over the keyboard for a picture you were not waiting to look at.
 */
test.describe('the twenty-sixth wave', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  test('leaves a finished picture in the bar while you are doing something else', async ({
    page,
  }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('quiet result');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // The bar says so, and nothing has covered the form.
    const bar = page.getByRole('button', { name: 'Show the finished picture' });
    await expect(bar).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);
    // Still where you were, with what you typed.
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue('quiet result');
    await page.screenshot({ path: 'test-results/78-quiet-result.png' });

    /*
     * And the row it shares with Generate still fits on the screen.
     *
     * The bar used to render its full-width shape here — the one meant to span
     * the app above the tab bar — next to a Generate button also asking for the
     * whole row, plus the endless switch. The three together overflowed, and the
     * footer clips what overflows, so the buttons went under the edge.
     */
    const generate = page.getByRole('button', { name: /^Generate/ });
    const endless = page.getByRole('button', { name: 'Endless generation' });
    const [barBox, buttonBox, endlessBox] = await Promise.all([
      bar.boundingBox(),
      generate.boundingBox(),
      endless.boundingBox(),
    ]);
    const viewport = page.viewportSize()!;

    // One row: same top, in order, nothing past the right edge.
    expect(Math.abs(barBox!.y - buttonBox!.y)).toBeLessThan(4);
    expect(Math.abs(barBox!.y - endlessBox!.y)).toBeLessThan(4);
    expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(buttonBox!.x + 1);
    expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(endlessBox!.x + 1);
    expect(endlessBox!.x + endlessBox!.width).toBeLessThanOrEqual(viewport.width);

    // It still queues, which is the whole point of it being reachable.
    await generate.click();
    await expect(page.getByRole('button', { name: /Queued|Generate/ })).toBeVisible();

    // And the picture is one tap away rather than gone.
    await bar.click();
    await expect(page.getByRole('button', { name: 'Dismiss' })).toBeVisible();
  });

  /**
   * Opening a picture fetches what this screen can show, not the original.
   *
   * On a recent workflow that is the difference between a moment and several
   * seconds — and between two megapixels of bitmap in the browser and sixteen,
   * while it is probably also rendering the next one.
   */
  test('opens a picture at the size of the screen, not the file', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a big one');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await page.getByRole('link', { name: 'Gallery' }).click();

    const requested: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/view')) requested.push(request.url());
    });

    await page.locator('main img').first().click({ timeout: 60_000 });
    const viewer = page.getByTestId('viewer-image');
    await expect(viewer).toBeVisible();

    /*
     * The whole point, stated as a request: the viewer names a box and never
     * asks for the file. A `/api/view` with no `fit` is the old behaviour —
     * twenty megabytes for a screen that can show two — and there must not be
     * one, which is why this asserts on the absence rather than on a pixel
     * count. The mock renders 512², under this phone's 1170-pixel box, and the
     * server refuses to enlarge, so the size that comes back proves nothing.
     */
    await expect
      .poll(() => requested.filter((url) => url.includes('fit=')).length)
      .toBeGreaterThan(0);
    expect(requested.filter((url) => !url.includes('fit=') && !url.includes('preview='))).toEqual(
      [],
    );

    const viewport = page.viewportSize()!;
    const ratio = await page.evaluate(() => window.devicePixelRatio);
    const box = requested.find((url) => url.includes('fit='))!;
    expect(new URL(box).searchParams.get('fit')).toBe(
      `${Math.round(viewport.width * ratio)}x${Math.round(viewport.height * ratio)}`,
    );

    const decoded = await viewer.evaluate((image: HTMLImageElement) => ({
      width: image.naturalWidth,
      height: image.naturalHeight,
    }));
    expect(decoded.width).toBeLessThanOrEqual(Math.round(viewport.width * ratio));
    expect(decoded.height).toBeLessThanOrEqual(Math.round(viewport.height * ratio));
    await page.screenshot({ path: 'test-results/80-view-sized.png' });

    // Half the screen's resolution is half the box, and still a box.
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Grid layout' }).click();
    await page.getByRole('radio', { name: '0.5×' }).click();
    await page.keyboard.press('Escape');

    requested.length = 0;
    await page.locator('main img').first().click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect
      .poll(() => requested.filter((url) => url.includes('fit=')).length)
      .toBeGreaterThan(0);
    const halved = new URL(requested.find((url) => url.includes('fit='))!).searchParams.get('fit')!;
    expect(halved).toBe(
      `${Math.round((viewport.width * ratio) / 2)}x${Math.round((viewport.height * ratio) / 2)}`,
    );

    // And the last step is the way back to the file itself: no box at all.
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Grid layout' }).click();
    await page.getByRole('radio', { name: 'The file' }).click();
    await page.keyboard.press('Escape');

    requested.length = 0;
    await page.locator('main img').first().click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect
      .poll(
        () => requested.filter((url) => !url.includes('fit=') && !url.includes('preview=')).length,
      )
      .toBeGreaterThan(0);
  });

  test('fetches the zoomed-in part at the screen’s resolution too', async ({ page }) => {
    /*
     * A picture with more pixels than this screen, which is the only case where
     * a crop can add anything. The mock renders the size its latent asks for,
     * and 2048² against a 1170-pixel box leaves plenty to zoom into — at the
     * default 512 the server would refuse to enlarge and the viewer would
     * correctly decide a crop was pointless.
     */
    const big = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    big['5']!.inputs.width = 2048;
    big['5']!.inputs.height = 2048;
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph: big } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('something to zoom into');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await page.getByRole('link', { name: 'Gallery' }).click();

    const requested: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/view')) requested.push(request.url());
    });

    await page.locator('main img').first().click({ timeout: 60_000 });
    const viewer = page.getByTestId('viewer-image');
    await expect(viewer).toBeVisible();
    // The base layer has to have arrived: the crop is worked out from the copy
    // that was actually delivered, not from anything on record.
    await expect
      .poll(() => viewer.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);

    // Double-tap to zoom, which is the gesture a phone actually uses.
    const box = (await viewer.boundingBox())!;
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.touchscreen.tap(centre.x, centre.y);
    await page.touchscreen.tap(centre.x, centre.y);

    await expect
      .poll(() => requested.filter((url) => url.includes('crop=')).length, { timeout: 20_000 })
      .toBeGreaterThan(0);

    /*
     * The rectangle is fractions of the picture, and a zoom about the centre
     * asks for the middle of it. Pixels would mean the browser had to know how
     * big the file is — which it does not, having only ever seen a copy.
     */
    const crop = new URL(requested.find((url) => url.includes('crop='))!).searchParams.get('crop')!;
    const [x, y, width, height] = crop.split(',').map(Number) as [number, number, number, number];
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThan(1);
    expect(x).toBeGreaterThan(0);
    expect(x + width).toBeLessThanOrEqual(1);
    expect(y + height).toBeLessThanOrEqual(1);

    await expect(page.getByTestId('viewer-detail')).toBeVisible();
    await page.screenshot({ path: 'test-results/81-view-zoomed.png' });
  });

  test('shows the result at once when the progress bar was left open', async ({ page }) => {
    /*
     * Sixty steps, so there is time to open the bar before the run is over —
     * at the default the whole thing is finished inside a second.
     */
    const slow = JSON.parse(JSON.stringify(sd15Txt2Img)) as Record<
      string,
      { inputs: Record<string, unknown> }
    >;
    slow['3']!.inputs.steps = 60;
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: WORKFLOW_NAME, graph: slow } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('watched result');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Watching it: the progress sheet, opened by hand.
    await page.getByRole('button', { name: 'Generation progress' }).click();
    await expect(page.getByRole('button', { name: 'Cancel this run' })).toBeVisible({
      timeout: 30_000,
    });

    // The same sheet becomes the result rather than closing and re-opening.
    await expect(page.getByRole('button', { name: 'Dismiss' })).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: 'test-results/79-watched-result.png' });
  });
});

/**
 * A clip for the reference picker's video slot, from the phone.
 *
 * Every slot asked the phone for images, so a video could not be chosen at
 * all — and the server refused anything that was not one.
 */
test.describe('uploading a reference clip', () => {
  test.beforeEach(async () => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', {
        data: { name: 'H3 references', graph: minimaxReferencePicker },
      }),
    );
  });

  test('asks the phone for a video in a video slot, and uploads it as it is', async ({ page }) => {
    await open(page, '/');
    const slot = page.getByTestId('image-drop').filter({ hasText: 'Video 1' });
    // The fixture's slot already holds a clip, shown by name and by a still
    // from it, so two clips can be told apart.
    await expect(slot.getByText('clip.mp4', { exact: true })).toBeVisible();
    await expect(slot.getByRole('button', { name: 'Replace' })).toBeVisible();
    await expect(slot.getByTestId('slot-preview')).toHaveAttribute(
      'src',
      /\/api\/browse\/thumb\?.*clip\.mp4/,
    );

    // And the folder browser shows clips as tiles with a still and a name.
    await slot.getByRole('button', { name: 'Browse folders' }).click();
    const browser = page.getByRole('dialog', { name: 'Pick a video' });
    const tile = browser.getByRole('button', { name: /a-clip\.webm/ });
    await expect(tile.locator('img')).toHaveAttribute(
      'src',
      /\/api\/browse\/thumb\?.*a-clip\.webm/,
    );
    await expect(tile).toContainText('a-clip.webm');
    await page.screenshot({ path: 'test-results/112-video-tiles.png' });
    await browser.getByRole('button', { name: 'Cancel' }).click();

    /*
     * A ComfyUI whose comfyllama is too old to make stills answers the
     * thumbnail with an error. The clip itself stands in: the browser shows a
     * frame of it, fetched through /view, for ComfyUI's own folders.
     */
    await page.route('**/api/browse/thumb**', (route) =>
      route.fulfill({ status: 415, body: 'That image could not be read.' }),
    );
    await page.reload();
    const again = page.getByTestId('image-drop').filter({ hasText: 'Video 1' });
    await again.getByRole('button', { name: 'Browse folders' }).click();
    const older = page.getByRole('dialog', { name: 'Pick a video' });
    await expect(
      older.getByRole('button', { name: /a-clip\.webm/ }).locator('video'),
    ).toHaveAttribute('src', /\/api\/view\?.*filename=a-clip\.webm.*type=output.*#t=0\.5$/);
    await older.getByRole('button', { name: 'Cancel' }).click();
    await page.unroute('**/api/browse/thumb**');
    // The phone's chooser is told to offer videos.
    await expect(slot.locator('input[type="file"]')).toHaveAttribute(
      'accept',
      /^video\/\*,.*\.mov/,
    );

    // A picture in a video slot is turned away, saying why.
    await slot.locator('input[type="file"]').setInputFiles({
      name: 'holiday.png',
      mimeType: 'image/png',
      buffer: Buffer.from('png'),
    });
    await expect(slot.getByText('That is a picture; this slot takes a video.')).toBeVisible();

    // A clip goes straight up — no photo editor — and fills the slot.
    await slot.locator('input[type="file"]').setInputFiles({
      name: 'walk.mp4',
      mimeType: 'video/mp4',
      buffer: Buffer.from('not really a video'),
    });
    await expect(page.getByRole('heading', { name: 'Adjust photo' })).toHaveCount(0);
    await expect(slot.getByText(/_walk\.mp4$/).first()).toBeVisible();
    await expect(slot.getByRole('button', { name: 'Replace' })).toBeVisible();
    await page.screenshot({ path: 'test-results/112-video-slot.png' });

    // And a picture slot still asks for pictures.
    const picture = page.getByTestId('image-drop').filter({ hasText: 'Picture 1' });
    await expect(picture.locator('input[type="file"]')).toHaveAttribute('accept', /^image\/\*,/);

    /*
     * A voice memo in a sound slot. Windows often calls an `.m4a` a video, and
     * a chooser asked only for `audio/*` hid it — so the extensions are named,
     * and the name is believed over the type.
     */
    const sound = page.getByTestId('image-drop').filter({ hasText: 'Audio 1' });
    await expect(sound.locator('input[type="file"]')).toHaveAttribute('accept', /\.m4a(,|$)/);
    await sound.locator('input[type="file"]').setInputFiles({
      name: 'memo.m4a',
      mimeType: 'video/mp4',
      buffer: Buffer.from('not really a recording'),
    });
    await expect(sound.getByText(/this slot takes/)).toHaveCount(0);
    await expect(sound.getByText(/_memo\.m4a$/).first()).toBeVisible();

    // An empty slot's buttons keep to one row too: Upload is no wider than Replace.
    const empty = page.getByTestId('image-drop').filter({ hasText: 'Picture 2' });
    const tops = await Promise.all(
      ['Upload', 'Browse folders', 'Bypass'].map(async (name) =>
        Math.round((await empty.getByRole('button', { name, exact: true }).boundingBox())!.y),
      ),
    );
    expect(new Set(tops).size).toBe(1);
  });
});

/**
 * The reference picker's slots grow as they are filled.
 *
 * Nine pictures, three videos and three sounds, nearly all empty on any one
 * run, made a form of fifteen empty boxes. Each kind now shows what is filled
 * and one empty slot after it.
 */
test.describe('reference slots that grow', () => {
  test.beforeEach(async () => {
    await resetState();
    const inputs: Record<string, unknown> = { video_fps: 24, video_seconds: 15 };
    const slots = [
      ...Array.from({ length: 9 }, (_, i) => `picture_${i + 1}`),
      ...Array.from({ length: 3 }, (_, i) => `video_${i + 1}`),
      ...Array.from({ length: 3 }, (_, i) => `audio_${i + 1}`),
    ];
    for (const slot of slots) inputs[slot] = '';
    for (const slot of slots) inputs[`use_${slot}`] = true;
    inputs.first_frame_as_picture = true;
    const graph = {
      ...minimaxReferencePicker,
      '1': { class_type: 'MiniMaxH3ReferencePicker', inputs },
    };
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name: 'H3 all slots', graph } }));
  });

  test('shows one empty slot per kind, and the next once it is filled', async ({ page }) => {
    await open(page, '/');
    const slots = page.getByTestId('image-drop');
    await expect(slots.filter({ hasText: 'Picture 1' })).toBeVisible();
    await expect(slots.filter({ hasText: 'Video 1' })).toBeVisible();
    await expect(slots.filter({ hasText: 'Audio 1' })).toBeVisible();
    await expect(slots).toHaveCount(3);

    await slots
      .filter({ hasText: 'Picture 1' })
      .getByRole('button', { name: 'Browse folders' })
      .click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet.getByRole('button', { name: 'monday', exact: true }).click();
    await sheet.locator('img[alt="render_0008.png"]').click();
    await expect(sheet).toBeHidden();

    await expect(slots.filter({ hasText: 'Picture 2' })).toBeVisible();
    await expect(slots).toHaveCount(4);
    await expect(slots.filter({ hasText: 'Picture 3' })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/120-growing-slots.png' });
  });
});

/**
 * comfyllama's Media Director: references, prompt and size in one node.
 *
 * Its idea is the prompt on the form, its slots grow like the picker's, and
 * the LLM's settings stay out of the way while the LLM is off.
 */
test.describe('the Media Director', () => {
  test.beforeEach(async () => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Director', graph: mediaDirector } }),
    );
  });

  test('shows its idea as the prompt, one slot per kind, and runs', async ({ page }) => {
    await open(page, '/');
    await expect(page.getByText('a fox at dawn')).toBeVisible();
    const slots = page.getByTestId('image-drop');
    await expect(slots).toHaveCount(3);
    await expect(slots.filter({ hasText: 'Picture 1' })).toBeVisible();

    await page.getByRole('button', { name: 'Advanced' }).click();
    const advanced = page.getByRole('dialog', { name: 'Advanced' });
    await expect(advanced.getByRole('button', { name: /^Use LLM Off/ })).toBeVisible();
    await expect(advanced.getByText('System', { exact: true })).toHaveCount(0);
    await expect(advanced.getByText('Temperature', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('button', { name: /Queued/ })).toBeVisible();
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

/**
 * Before and after, in one frame.
 *
 * An edit workflow's result only means anything next to the picture it was made
 * from, and two thumbnails side by side is the wrong way to show that — the eye
 * cannot hold one still enough to subtract the other. A seam dragged across a
 * single frame can: everything on one side is before and everything on the
 * other is after.
 *
 * Which of a graph's inputs *is* the origin is not something the graph says, so
 * the node's title does: `Input Image [Reference]`. This drives that end to
 * end — through a real submit, so the origin is resolved and recorded the way
 * it is in use rather than poked into the database.
 */
test.describe('comparing an edit with what it was made from', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  test('wipes the edited picture away to show the original underneath', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'edit', graph: editWithReference } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a red coat');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await expect
      .poll(
        async () => {
          const gallery = await withApi(
            async (ctx) =>
              (await (await ctx.get('/api/gallery')).json()) as {
                items: { images: unknown[] }[];
              },
          );
          return gallery.items.reduce((total, item) => total + item.images.length, 0);
        },
        { timeout: 40_000 },
      )
      .toBeGreaterThanOrEqual(1);

    await open(page, '/gallery');
    await page.locator('img[alt*="a red coat"]').first().click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    // Both handles are there, both parked, revealing nothing.
    const across = page.getByTestId('compare-handle-vertical');
    const down = page.getByTestId('compare-handle-horizontal');
    await expect(across).toBeVisible();
    await expect(down).toBeVisible();
    await expect(across).toHaveAttribute('aria-valuenow', '0');
    await expect(down).toHaveAttribute('aria-valuenow', '0');
    await page.screenshot({ path: 'test-results/95-compare-parked.png' });

    /*
     * Parked is still a target you can hit, and not one sitting on top of a
     * button that does something else. Centring the tab on the seam put half of
     * it off the screen and the other half over the viewer's own controls.
     */
    const viewportAtRest = page.viewportSize()!;
    for (const handle of [across, down]) {
      const box = (await handle.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewportAtRest.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewportAtRest.height);
    }
    // Clear of the close button, which is where a top-parked tab used to land.
    const close = (await page.getByRole('button', { name: 'Close' }).boundingBox())!;
    const downBox = (await down.boundingBox())!;
    expect(downBox.y).toBeGreaterThan(close.y + close.height);

    /*
     * Dragged across the screen. The assertion is on the seam's position
     * rather than on pixels: what a wipe reveals is a clip, and reading a clip
     * back out of the compositor is not something a browser will tell you.
     */
    const viewport = page.viewportSize()!;
    const start = (await across.boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(viewport.width * 0.6, start.y + start.height / 2, { steps: 8 });
    await page.mouse.up();

    await expect
      .poll(async () => Number(await across.getAttribute('aria-valuenow')))
      .toBeGreaterThan(40);
    // And the other one has not moved with it: two seams, two answers.
    await expect(down).toHaveAttribute('aria-valuenow', '0');
    await page.screenshot({ path: 'test-results/96-compare-wipe.png' });

    // A tap on the parked one shows all of the original at once, and puts it
    // back — which is the thing wanted most often and should not need a drag.
    await down.click();
    await expect(down).toHaveAttribute('aria-valuenow', '100');
    await down.click();
    await expect(down).toHaveAttribute('aria-valuenow', '0');
    // The viewer is still open: a tap on a handle is not a tap on the picture.
    await expect(page.getByTestId('viewer-image')).toBeVisible();
  });

  /**
   * The handles are for edits, and only for edits.
   *
   * A workflow that draws from nothing has no before, and one whose image
   * inputs are untitled has not said which of its pictures is the origin —
   * guessing there would put a pose reference under a portrait and label it
   * "before".
   */
  test('leaves an ordinary render alone', async ({ page }) => {
    await seedWorkflow();

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('no before to show');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumb = page.locator('img[alt*="no before to show"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await thumb.click();

    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect(page.getByTestId('compare-handle-vertical')).toHaveCount(0);
    await expect(page.getByTestId('compare-handle-horizontal')).toHaveCount(0);
  });

  /**
   * Which edge a handle rests on is a question about the hand holding the
   * phone, so it is a setting — and one whose whole point is that the handle
   * moves when it changes.
   */
  test('parks the handles on the edges the settings name', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'edit', graph: editWithReference } }),
    );

    await open(page, '/gallery');
    await page.getByRole('button', { name: 'Grid layout' }).click();
    await page
      .getByRole('radiogroup', { name: 'Across' })
      .getByRole('radio', { name: 'right' })
      .click();
    await page
      .getByRole('radiogroup', { name: 'Down' })
      .getByRole('radio', { name: 'bottom' })
      .click();
    await page.getByRole('button', { name: 'Done' }).click();

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('parked the other way');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumb = page.locator('img[alt*="parked the other way"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await thumb.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    const viewport = page.viewportSize()!;
    const across = (await page.getByTestId('compare-handle-vertical').boundingBox())!;
    const down = (await page.getByTestId('compare-handle-horizontal').boundingBox())!;

    // Against the far edges, not the near ones.
    expect(across.x).toBeGreaterThan(viewport.width / 2);
    expect(down.y).toBeGreaterThan(viewport.height / 2);
  });

  /**
   * The tabs belong to the window, not to the picture.
   *
   * Inset from the edge they sit *on* the image and take a bite out of the one
   * thing this screen exists to show. Flush against it they read as furniture
   * on the frame, and on a phone the edge is where a thumb already rests.
   */
  /*
   * comfyllama's folder picture holds `input/<name>` for an upload, and for a
   * while that slot was not looked at at all — so an img2img built on it had
   * no before to wipe to, however its node was titled.
   */
  test('compares against a picture picked through the folder node too', async ({ page }) => {
    const graph = JSON.parse(JSON.stringify(loadImageFromFolder)) as Record<
      string,
      { inputs: Record<string, unknown>; _meta?: { title: string } }
    >;
    graph['1']!.inputs.image = 'input/example.png';
    graph['1']!._meta = { title: 'Input Image [Reference]' };
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name: 'folder edit', graph } }));

    await open(page, '/');
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect
      .poll(
        async () => {
          const gallery = await withApi(
            async (ctx) =>
              (await (await ctx.get('/api/gallery')).json()) as {
                items: { images: unknown[]; origins: { filename: string }[] }[];
              },
          );
          return gallery.items[0]?.origins?.[0]?.filename ?? null;
        },
        { timeout: 40_000 },
      )
      .toBe('example.png');

    await open(page, '/gallery');
    await page.getByRole('main').locator('img').first().click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect(page.getByTestId('compare-handle-vertical')).toBeVisible();
    await expect(page.getByTestId('compare-blend')).toBeVisible();
  });

  test('puts the wipe tabs flush against the edge of the screen', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'edit', graph: editWithReference } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('tabs on the edge');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumb = page.locator('img[alt*="tabs on the edge"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await thumb.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    const across = (await page.getByTestId('compare-handle-vertical').boundingBox())!;
    // Parked left, and touching it — no gap for the picture to show through.
    expect(across.x).toBe(0);
    // Small: every pixel it takes is a pixel of the picture.
    expect(across.width).toBeLessThan(44);
    expect(across.height).toBeLessThan(44);
  });

  /**
   * The third way to see the difference, and the only one that is not a seam.
   *
   * A seam answers "what changed *here*". Laying one picture over the other at
   * half strength answers "did anything move at all" — a shift of a few pixels
   * that no seam will find is obvious the moment the two are superimposed.
   */
  test('fades between the result and the original', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'edit', graph: editWithReference } }),
    );

    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('fade between them');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumb = page.locator('img[alt*="fade between them"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await thumb.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    // It starts on the result: opening a picture shows that picture.
    const fade = page.getByTestId('compare-blend');
    await expect(fade).toBeVisible();
    await expect(fade).toHaveValue('0');
    const layer = page.getByTestId('compare-origin-blend');
    expect(await layer.evaluate((node) => getComputedStyle(node).opacity)).toBe('0');

    // Half way, and the original is laid over the result at half strength.
    await fade.fill('50');
    await expect
      .poll(async () => layer.evaluate((node) => Number(getComputedStyle(node).opacity)))
      .toBeGreaterThan(0.4);
    await page.screenshot({ path: 'test-results/97-compare-fade.png' });

    // And all the way is the original alone.
    await fade.fill('100');
    await expect
      .poll(async () => layer.evaluate((node) => Number(getComputedStyle(node).opacity)))
      .toBe(1);

    // The viewer is still open: dragging the slider is not a tap on the picture.
    await expect(page.getByTestId('viewer-image')).toBeVisible();
  });
});

/**
 * Getting the controls out of the way of the picture.
 *
 * Every one of them floats over the image, and on some images that is exactly
 * where the thing you are looking at is — a face behind the close button, a
 * horizon under the action row. No arrangement avoids it on every picture, so
 * the answer is to be able to take them all away.
 */
test.describe('the viewer with nothing in front of the picture', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  test('hides every control, and a tap brings them back', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('nothing in the way');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumb = page.locator('img[alt*="nothing in the way"]').first();
    await expect(thumb).toBeVisible({ timeout: 40_000 });
    await thumb.click();

    const picture = page.getByTestId('viewer-image');
    await expect(picture).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();

    await page.getByRole('button', { name: 'Hide the controls' }).click();

    /*
     * Everything, not just the header. The footer's actions cover as much of a
     * picture as the header does, and "show me only the picture" has to mean
     * only the picture or it is not worth having.
     */
    // Scoped to the viewer: the gallery is still mounted behind it and has a
    // blur button of its own, which is not the one under test.
    const viewer = page.locator('div.z-60');
    await expect(viewer.getByRole('button', { name: 'Close' })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Hide the controls' })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Blur every image' })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Favourite' })).toBeHidden();
    await expect(viewer.getByRole('button', { name: 'Delete' })).toBeHidden();
    await expect(picture).toBeVisible();
    await page.screenshot({ path: 'test-results/98-viewer-bare.png' });

    /*
     * And back with a tap — the only way back, since the button that would undo
     * it went with everything else. Standing in for a missing control is what
     * this gesture does in every photo viewer, so it is the one people try.
     */
    const viewport = page.viewportSize()!;
    await page.mouse.click(viewport.width / 2, viewport.height / 2);
    await expect(viewer.getByRole('button', { name: 'Close' })).toBeVisible();
    // That tap must not have closed the viewer on the way past.
    await expect(picture).toBeVisible();
  });

  /*
   * Hiding them is a decision about how you want to look at things, not about
   * one picture — and having it undone by every swipe would make it useless for
   * the case it exists for: a run of pictures the buttons are in the way of.
   */
  test('stays hidden while you swipe through the run', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a run of them');
    await page.getByRole('button', { name: '2', exact: true }).click();
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const thumbs = page.locator('img[alt*="a run of them"]');
    await expect(thumbs).toHaveCount(2, { timeout: 60_000 });
    await thumbs.first().click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    const viewer = page.locator('div.z-60');
    await page.getByRole('button', { name: 'Hide the controls' }).click();
    await expect(viewer.getByRole('button', { name: 'Close' })).toHaveCount(0);

    const viewport = page.viewportSize()!;
    const y = viewport.height / 2;
    await page.mouse.move(viewport.width * 0.8, y);
    await page.mouse.down();
    await page.mouse.move(viewport.width * 0.1, y, { steps: 10 });
    await page.mouse.up();

    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Close' })).toHaveCount(0);
  });
});

/**
 * Sound, from the picker to the player.
 *
 * A music or speech workflow is queued and watched exactly like one that draws
 * a picture. What differs is the far end: there is no frame at all — not a
 * missing one, none — so the tile is a card rather than a thumbnail waiting for
 * a poster, and the viewer is a player rather than something to zoom.
 */
test.describe('generating audio', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  test('marks a sound workflow in the picker and plays what it produced', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'MiniMax Music', graph: minimaxMusic } }),
    );

    await open(page, '/');
    await page.getByRole('button', { name: 'Choose workflow' }).click();
    const picker = page.getByRole('dialog', { name: 'Workflow' });
    // Which of these makes a sound is worth knowing before you open the form.
    await expect(
      picker.getByRole('button', { name: /MiniMax Music/ }).getByText('sound'),
    ).toBeVisible();
    await picker.getByRole('button', { name: /MiniMax Music/ }).click();

    // How long the track runs is a control on the main screen, in seconds —
    // the audio equivalent of a video's frame count.
    await expect(page.getByText('Seconds', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/93-audio-form.png' });

    await page.getByPlaceholder('Describe the image…').first().fill('slow shoegaze instrumental');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await expect
      .poll(
        async () => {
          const gallery = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as {
              items: { title: string; images: { kind: string }[] }[];
            };
          });
          return gallery.items.find((item) => item.title === 'slow shoegaze instrumental')
            ?.images?.[0]?.kind;
        },
        { timeout: 60_000 },
      )
      .toBe('audio');

    await open(page, '/gallery');

    // A card, not a thumbnail that never arrives.
    const placeholder = page.getByTestId('audio-placeholder').first();
    await expect(placeholder).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: 'test-results/94-audio-grid.png' });

    await placeholder.click();

    const player = page.getByTestId('viewer-audio').locator('audio');
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute('src', /\/api\/view\?.*\.wav/);
    await expect(player).toHaveAttribute('controls', '');

    /*
     * It really plays. The mock writes a real WAV precisely so this assertion
     * can exist: `duration` is only a number once something has decoded the
     * file, so this is the browser saying it can play what Latent served.
     */
    await expect
      .poll(async () => player.evaluate((node: HTMLAudioElement) => node.duration), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);
    await page.screenshot({ path: 'test-results/95-audio-viewer.png' });

    // The actions that hand a picture to another graph are not offered.
    await expect(page.getByRole('button', { name: 'img2img' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Upscale' })).toBeDisabled();

    // Rating stores it here, exactly as it does for a picture.
    await page.getByRole('button', { name: '4 stars' }).click();
    await expect
      .poll(async () => {
        const gallery = await withApi(async (ctx) => {
          const response = await ctx.get('/api/gallery');
          return (await response.json()) as { items: { images: { archived: boolean }[] }[] };
        });
        return gallery.items[0]?.images?.[0]?.archived;
      })
      .toBe(true);

    /*
     * And how long it runs reaches the server from the only thing that can
     * read it — the browser that just played it — so the tile can say.
     */
    await expect
      .poll(
        async () => {
          const gallery = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as {
              items: { images: { durationMs: number | null }[] }[];
            };
          });
          return gallery.items[0]?.images?.[0]?.durationMs ?? 0;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  });
});

/**
 * Video, from the picker to the player.
 *
 * A workflow that ends in a clip is queued and watched exactly like one that
 * draws a picture — what differs is everything about the result: the tile has
 * no still until something makes one, the viewer plays rather than zooms, and
 * the actions that hand a picture to another graph are not offered.
 */
test.describe('generating video', () => {
  test.beforeEach(async () => {
    await resetState();
  });

  /** Queue one run of `graph` and wait for its clip to land in the gallery. */
  async function renderClip(page: Page, name: string, graph: unknown, prompt: string) {
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name, graph } }));

    await open(page, '/');
    await page.getByRole('button', { name: 'Choose workflow' }).click();
    const picker = page.getByRole('dialog', { name: 'Workflow' });
    await picker.getByRole('button', { name: new RegExp(name) }).click();

    await page.getByPlaceholder('Describe the image…').first().fill(prompt);
    await page.getByRole('button', { name: /^Generate/ }).click();

    await expect
      .poll(
        async () => {
          const gallery = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as {
              items: { title: string; images: { filename: string; kind: string }[] }[];
            };
          });
          return gallery.items.find((item) => item.title === prompt)?.images ?? [];
        },
        { timeout: 60_000 },
      )
      .not.toHaveLength(0);
  }

  test('marks a video workflow in the picker and plays what it produced', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'LTXV', graph: ltxVideoGguf } }),
    );

    await open(page, '/');
    await page.getByRole('button', { name: 'Choose workflow' }).click();
    // Which of these makes a clip is the first thing worth knowing about a list
    // of workflows, and the name does not reliably say.
    const picker = page.getByRole('dialog', { name: 'Workflow' });
    await expect(picker.getByRole('button', { name: /LTXV/ }).getByText('video')).toBeVisible();
    await picker.getByRole('button', { name: /LTXV/ }).click();

    // The frame count is a control on the main screen, not one integer among
    // twenty behind Advanced.
    await expect(page.getByText('Frames', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/84-video-form.png' });

    await page.getByPlaceholder('Describe the image…').first().fill('a paper boat');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await expect
      .poll(
        async () => {
          const gallery = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as {
              items: { title: string; images: { kind: string }[] }[];
            };
          });
          return gallery.items.find((item) => item.title === 'a paper boat')?.images?.[0]?.kind;
        },
        { timeout: 60_000 },
      )
      .toBe('video');

    await open(page, '/gallery');

    /*
     * No still yet, and the tile says so rather than quietly loading the clip:
     * a grid that autoplays videos pulls tens of megabytes over mobile data,
     * which is the exact thing thumbnails exist to prevent.
     */
    const placeholder = page.getByTestId('video-placeholder').first();
    await expect(placeholder).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: 'test-results/85-video-grid.png' });

    await placeholder.click();

    // A player, with the browser's own controls, pointed at this clip.
    const video = page.getByTestId('viewer-video');
    await expect(video).toBeVisible();
    await expect(video).toHaveAttribute('src', /\/api\/view\?.*\.webm/);
    await expect(video).toHaveAttribute('controls', '');

    /*
     * And it does not own the whole screen.
     *
     * Fitted to the clip's own shape, so the margins around it stay part of the
     * layer that handles a swipe to the next output and a tap to close — the
     * two gestures a picture has, which a full-bleed element would swallow.
     */
    const viewport = page.viewportSize()!;
    const box = (await video.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.height).toBeLessThan(viewport.height);

    // Rating a clip stores it here, exactly as it does for a picture.
    await page.getByRole('button', { name: '4 stars' }).click();
    await expect
      .poll(async () => {
        const gallery = await withApi(async (ctx) => {
          const response = await ctx.get('/api/gallery');
          return (await response.json()) as {
            items: { images: { archived: boolean }[] }[];
          };
        });
        return gallery.items[0]?.images?.[0]?.archived;
      })
      .toBe(true);

    // And img2img, which hands a picture to another graph, is refused,
    // because a clip is not an input image.
    await expect(page.getByRole('button', { name: 'img2img' })).toBeDisabled();
    // Upscale's cell offers Cut for a clip instead.
    await expect(page.getByRole('button', { name: 'Upscale' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cut', exact: true })).toBeEnabled();
    await page.screenshot({ path: 'test-results/86-video-viewer.png' });

    /*
     * The speed control, in the row rather than floating over the clip.
     *
     * It used to sit just above the bottom of the video, which is where the
     * browser draws its own scrubber and where this action row is — so it was
     * covered by the buttons it stood among. It takes Keep's cell on a clip
     * now, shows the rate it is on, and opens the rest upward, over the
     * picture, which is the one direction with nothing in it.
     */
    await expect(page.getByRole('button', { name: 'Keep', exact: true })).toHaveCount(0);
    const speed = page.getByRole('button', { name: '1×', exact: true });
    await expect(speed).toBeVisible();
    // Closed until asked: six speeds do not fit in a tenth of a phone.
    await expect(page.getByRole('button', { name: 'Play at 2×' })).toHaveCount(0);

    await speed.click();
    await page.screenshot({ path: 'test-results/87-video-speed.png' });
    await page.getByRole('button', { name: 'Play at 2×' }).click();

    // The popup closes, the cell says where it landed, and — the only part
    // that matters — the element is actually playing at that rate.
    await expect(page.getByRole('button', { name: 'Play at 2×' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '2×', exact: true })).toBeVisible();
    expect(await video.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(2);

    /*
     * The clip sits between the controls, not under them: its own play button
     * and scrubber are along its bottom edge, where the action row floats, so
     * Favourite and Reseed were drawn over Play. Read in one frame.
     */
    const clear = await page.evaluate(() => {
      const clip = document.querySelector('[data-testid="viewer-video"]')!.getBoundingClientRect();
      const row = document
        .querySelector('[aria-label="4 stars"]')!
        .closest('.safe-b')!
        .getBoundingClientRect();
      const close = document.querySelector('[aria-label="Close"]')!.getBoundingClientRect();
      return { bottom: clip.bottom <= row.top + 1, top: clip.top >= close.bottom - 1 };
    });
    expect(clear).toEqual({ bottom: true, top: true });

    /*
     * Hidden controls come back. A clip keeps its own taps for play and pause,
     * so with everything hidden there was no way back but reloading the page.
     */
    await page.getByRole('button', { name: 'Hide the controls' }).click();
    await expect(page.getByRole('button', { name: 'Close' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show the controls' }).click();
    await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show the controls' })).toHaveCount(0);
  });

  /**
   * The other half: VideoHelperSuite files its result under `gifs`, and what it
   * made here is a real animated GIF — which the browser draws as a picture.
   */
  test('shows a clip that a browser draws as an image', async ({ page }) => {
    await renderClip(page, 'Combine', videoCombine, 'a sweeping band');

    await open(page, '/gallery');
    const tile = page.getByTestId('video-placeholder').first();
    await expect(tile).toBeVisible({ timeout: 30_000 });
    await tile.click();

    // Drawn by an `<img>`, so this is the one video the viewer does not play —
    // and the frame it shows is the poster the clip did not have.
    const image = page.getByTestId('viewer-image');
    await expect(image).toBeVisible();
    await expect
      .poll(async () => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // Having decoded it, the browser hands a still back, and the gallery has a
    // thumbnail for a file this server cannot open.
    await expect
      .poll(
        async () => {
          const gallery = await withApi(async (ctx) => {
            const response = await ctx.get('/api/gallery');
            return (await response.json()) as {
              items: { images: { hasThumbnail: boolean }[] }[];
            };
          });
          return gallery.items[0]?.images?.[0]?.hasThumbnail;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('video-placeholder')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/87-video-poster.png' });
  });

  /**
   * The cutter: two cuts, the middle dropped, exported through ComfyUI.
   *
   * The mock's clips are only containers, with no frames to decode, so the
   * one being cut is served as a real four-second WebM: placing a cut needs
   * a player that knows how long the clip is.
   */
  test('cuts a clip into parts, drops one, and exports the rest', async ({ page }) => {
    await renderClip(page, 'LTXV', ltxVideoGguf, 'a paper boat to cut');
    const clip = readFileSync(new URL('./fixtures/four-seconds.webm', import.meta.url));
    // In byte ranges, as /api/view serves it: without them a clip cannot be seeked.
    await page.route(/\/api\/view\?.*filename=Latent_[^&]*\.webm/, (route) => {
      const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
      if (!range) {
        return route.fulfill({
          status: 200,
          headers: { 'content-type': 'video/webm', 'accept-ranges': 'bytes' },
          body: clip,
        });
      }
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      return route.fulfill({
        status: 206,
        headers: {
          'content-type': 'video/webm',
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${clip.length}`,
        },
        body: clip.subarray(start, end + 1),
      });
    });

    await open(page, '/');
    await openModule(page, 'Cut');
    await expect(page.getByRole('heading', { name: 'Cut' })).toBeVisible();
    await page.getByRole('button', { name: 'Cut a paper boat to cut' }).click();

    await expect(page.getByTestId('cut-time')).toHaveText(/\/ 0:04\.0$/);
    const timeline = page.getByTestId('cut-timeline');
    const box = (await timeline.boundingBox())!;
    const at = (fraction: number) =>
      timeline.click({ position: { x: box.width * fraction, y: box.height / 2 } });

    // Two cuts, at about a quarter and three quarters of the way.
    await at(0.25);
    await page.getByRole('button', { name: '✂︎ Cut here' }).click();
    await at(0.75);
    await page.getByRole('button', { name: '✂︎ Cut here' }).click();
    await expect(page.getByTestId('cut-marker')).toHaveCount(2);
    await expect(page.getByTestId('cut-part')).toHaveCount(3);

    // The middle part dropped.
    await page.getByRole('switch', { name: 'Keep part 2' }).click();
    await expect(page.getByTestId('cut-part').nth(1)).toHaveAttribute('data-keep', 'false');
    await expect(page.getByTestId('cut-summary')).toHaveText(/^2 of 3 parts · 0:02\.\d$/);

    // A cut chosen, removed, and made again.
    await page.getByRole('slider', { name: 'Cut 2' }).focus();
    await expect(page.getByTestId('cut-selected')).toContainText('Cut 2 at');
    await page.getByRole('button', { name: 'Remove cut' }).click();
    await expect(page.getByTestId('cut-marker')).toHaveCount(1);
    // Removing a cut never quietly drops footage: the joined part is kept.
    await expect(page.getByTestId('cut-part').nth(1)).toHaveAttribute('data-keep', 'true');
    await at(0.75);
    await page.getByRole('button', { name: '✂︎ Cut here' }).click();
    await expect(page.getByTestId('cut-part')).toHaveCount(3);
    await page.getByRole('switch', { name: 'Keep part 2' }).click();
    await expect(page.getByTestId('cut-summary')).toHaveText(/^2 of 3 parts/);
    await page.screenshot({ path: 'test-results/cut-editor.png' });

    // The cuts survive leaving and coming back.
    await page.reload();
    await expect(page.getByTestId('cut-part')).toHaveCount(3);

    await page.getByRole('button', { name: 'Export the cut' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sent to ComfyUI' })).toBeVisible();
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const page = (await (await ctx.get('/api/gallery')).json()) as {
              items: { title: string; images: { kind: string }[] }[];
            };
            const cut = page.items.find((item) => item.title.includes('— cut:'));
            return cut ? `${cut.title.split(' — ')[1]} ${cut.images[0]?.kind}` : null;
          }),
        { timeout: 60_000 },
      )
      .toMatch(/^cut: 2 parts, 0:02\.\d video$/);

    // And the viewer offers Cut for a clip, in place of Upscale.
    await open(page, '/gallery');
    await page.getByTestId('video-placeholder').last().click();
    await expect(page.getByRole('button', { name: 'Upscale' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cut', exact: true }).click();
    await expect(page).toHaveURL(/\/cut\?f=Latent_/);
  });

  /*
   * Making a clip smaller: the size chosen by its short side, with the clip
   * and the export side by side — an estimate first, then what was written.
   */
  test('scales a cut down and shows the sizes before and after', async ({ page }) => {
    await renderClip(page, 'LTXV', ltxVideoGguf, 'a kite to shrink');
    const clip = readFileSync(new URL('./fixtures/wide-480p.webm', import.meta.url));
    await page.route(/\/api\/view\?.*filename=Latent_[^&]*\.webm/, (route) => {
      const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
      if (!range) {
        return route.fulfill({
          status: 200,
          headers: { 'content-type': 'video/webm', 'accept-ranges': 'bytes' },
          body: clip,
        });
      }
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      return route.fulfill({
        status: 206,
        headers: {
          'content-type': 'video/webm',
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${clip.length}`,
        },
        body: clip.subarray(start, end + 1),
      });
    });

    await open(page, '/');
    await openModule(page, 'Cut');
    await page.getByRole('button', { name: 'Cut a kite to shrink' }).click();
    await expect(page.getByTestId('cut-time')).toHaveText(/\/ 0:02\.0$/);

    // Before: the clip as it plays, and its file size read without downloading it.
    await expect(page.getByTestId('cut-size-before')).toHaveText('854 × 480');
    await expect(page.getByTestId('cut-bytes-before')).toHaveText('48.2 KB');
    await expect(page.getByTestId('cut-size-after')).toHaveText('854 × 480');

    // Only sizes that make it smaller are offered.
    const sizes = page.getByRole('group', { name: 'Size' });
    await expect(sizes.getByRole('button')).toHaveText(['Original size', '360p']);
    await sizes.getByRole('button', { name: '360p' }).click();
    await expect(page.getByTestId('cut-size-after')).toHaveText('640 × 360');
    // Fewer pixels, an estimated smaller file, and said to be an estimate.
    await expect(page.getByTestId('cut-bytes-after')).toHaveText(/^≈ 31\.\d KB\s?−3\d %$/);
    await expect(page.getByTestId('cut-sizes')).toContainText('an estimate');
    await page.screenshot({ path: 'test-results/cut-sizes.png' });

    // Saved where it is chosen to be: a folder inside ComfyUI's output folder,
    // walked into and then made up new, and remembered for the next cut.
    await expect(page.getByTestId('cut-folder')).toHaveText('output/Latent/cut');
    await page.getByRole('button', { name: 'Change…' }).click();
    const picker = page.getByTestId('cut-folder-picker');
    await picker.getByRole('button', { name: 'output', exact: true }).click();
    await picker.getByRole('button', { name: '📁 monday' }).click();
    await picker.getByRole('textbox', { name: 'New folder' }).fill('edits');
    await picker.getByRole('button', { name: 'Add' }).click();
    await page.screenshot({ path: 'test-results/cut-folder.png' });
    await picker.getByRole('button', { name: 'Save in output/monday/edits' }).click();
    await expect(page.getByTestId('cut-folder')).toHaveText('output/monday/edits');

    const request = page.waitForRequest(
      (candidate) => candidate.url().endsWith('/api/cut') && candidate.method() === 'POST',
    );
    await page.getByRole('button', { name: 'Export the cut' }).click();
    expect(((await request).postDataJSON() as { folder?: string }).folder).toBe('monday/edits');
    // Once the run is done, the file it wrote is measured instead.
    await expect(page.getByTestId('cut-sizes')).toContainText('Measured on the exported file', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('cut-bytes-after')).not.toContainText('≈');
    await expect(page.getByTestId('cut-bytes-after')).toHaveText(/\d/);

    const cut = await withApi(async (ctx) => {
      const gallery = (await (await ctx.get('/api/gallery')).json()) as {
        items: { title: string; params: { label: string; value: string }[] }[];
      };
      return gallery.items.find((item) => item.title.includes('a kite to shrink — cut:'));
    });
    expect(cut?.title).toMatch(/, 640×360$/);
    expect(cut?.params[0]).toMatchObject({ label: 'Size', value: '640 × 360' });

    await page.reload();
    await expect(page.getByTestId('cut-folder')).toHaveText('output/monday/edits');
  });

  /*
   * Any clip in any browsable folder: here one in a folder of its own, which
   * ComfyUI's /view cannot serve, so it plays through comfyllama's file route.
   */
  test('cuts a clip picked with the folder browser', async ({ page }) => {
    const clip = readFileSync(new URL('./fixtures/four-seconds.webm', import.meta.url));
    await page.route(/\/api\/browse\/file\?.*holiday\.webm/, (route) => {
      const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
      return route.fulfill({
        status: range ? 206 : 200,
        headers: {
          'content-type': 'video/webm',
          'accept-ranges': 'bytes',
          ...(range ? { 'content-range': `bytes ${start}-${end}/${clip.length}` } : {}),
        },
        body: clip.subarray(start, end + 1),
      });
    });

    await open(page, '/cut');
    await page.getByRole('button', { name: 'Browse folders…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick a video' });
    await sheet.getByTestId('browse-categories').getByRole('button', { name: 'clips' }).click();
    await sheet.getByRole('button', { name: /holiday\.webm/ }).click();

    await expect(page).toHaveURL(/\/cut\?r=clips%2Fholiday\.webm/);
    await expect(page.getByTestId('cut-video')).toHaveAttribute(
      'src',
      /\/api\/browse\/file\?root=clips&path=holiday\.webm/,
    );
    await expect(page.getByTestId('cut-time')).toHaveText(/\/ 0:04\.0$/);
    const timeline = page.getByTestId('cut-timeline');
    const box = (await timeline.boundingBox())!;
    await timeline.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await page.getByRole('button', { name: '✂︎ Cut here' }).click();
    await page.getByRole('switch', { name: 'Keep part 1' }).click();
    await expect(page.getByTestId('cut-summary')).toHaveText(/^1 of 2 parts/);

    await page.getByRole('button', { name: 'Export the cut' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sent to ComfyUI' })).toBeVisible();
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const listed = (await (await ctx.get('/api/gallery')).json()) as {
              items: { title: string }[];
            };
            return listed.items.find((item) => item.title.startsWith('holiday — cut:'))?.title;
          }),
        { timeout: 60_000 },
      )
      .toMatch(/^holiday — cut: 1 part, 0:02\.\d$/);
  });
});

/**
 * The tablet layout.
 *
 * Only run on the `iPad` project — 1024×768, a nine-and-a-half-inch screen on
 * its side — which is what `@tablet` in every name here selects. What is worth
 * asserting is not that things look different: it is the three claims tablet
 * mode actually makes. Every destination is reachable without a menu; the two
 * halves of the loop this app is built around are on screen together; and
 * nothing that was a full-width phone control is now a full-width tablet one.
 */
test.describe('on a tablet', () => {
  test.beforeEach(async () => {
    await resetState();
    await resetLlama();
    await seedWorkflow();
  });

  /**
   * Navigation down the side, with nothing behind a menu.
   *
   * The four modules that live behind "More" on a phone are only there because
   * six labelled tabs is as many as a phone's width can carry. A rail has room
   * for all ten, so the menu should not exist at all — asserting its absence is
   * the point, since keeping it would be the easy way to ship this and would
   * leave the tablet with a phone's compromise for no reason.
   */
  test('@tablet puts every module on a rail instead of behind a menu', async ({ page }) => {
    await open(page, '/');

    const rail = page.getByTestId('side-rail');
    await expect(rail).toBeVisible();
    await expect(page.getByRole('button', { name: 'More modules' })).toHaveCount(0);

    for (const label of [
      'Generate',
      'Gallery',
      'Favourites',
      'Chat',
      'Queue',
      'Settings',
      'Blocks',
      'Random',
      'Monitor',
      'Study',
    ]) {
      await expect(rail.getByRole('link', { name: label })).toBeVisible();
    }

    // And it navigates, rather than merely listing.
    await rail.getByRole('link', { name: 'Monitor' }).click();
    await expect(page).toHaveURL(/\/monitor$/);
    await page.screenshot({ path: 'test-results/99-tablet-rail.png' });
  });

  /**
   * The prompt and the picture, on screen at once.
   *
   * This is the whole argument for tablet mode. On a phone, changing one word
   * of a prompt and seeing what it did means Generate → a bar → a viewer → back
   * → back, and the previous attempt is never visible at the same time as the
   * words that made it. Here the form keeps its column and the render lives
   * beside it.
   */
  test('@tablet generates with the result beside the form', async ({ page }) => {
    await open(page, '/');

    const workbench = page.getByTestId('workbench');
    await expect(workbench).toBeVisible();
    // Nothing made yet, and it says so rather than showing an empty box.
    await expect(workbench.getByText(/Nothing rendered yet/)).toBeVisible();

    await page.getByPlaceholder('Describe the image…').fill('a pier at dawn');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // The picture lands in the pane, and the form is still there beside it —
    // still filled in, still the thing you would edit next.
    await expect(workbench.getByTestId('workbench-still')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByPlaceholder('Describe the image…')).toHaveValue('a pier at dawn');
    // In the same 5:6 frame as the phone's preview, inside the pane.
    const frame = (await workbench.getByTestId('workbench-frame').boundingBox())!;
    const pane = (await workbench.boundingBox())!;
    expect(Math.abs(frame.height / frame.width - 6 / 5)).toBeLessThan(0.02);
    expect(frame.y + frame.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
    expect(frame.x + frame.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    await page.screenshot({ path: 'test-results/99-tablet-generate.png' });

    /*
     * And it opens the gallery's own viewer, over this workflow's runs — the
     * pane is a way into the pictures, not a dead end showing one of them.
     */
    await workbench.getByRole('button', { name: /^Open / }).click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
  });

  /**
   * The conversation and what it made, side by side.
   *
   * The chat's pictures are strung out through the transcript, which is the
   * wrong shape for comparing them — most obviously in a wandering run, which
   * is nothing but one picture after another with a few words in between.
   */
  test('@tablet shows the chat’s pictures beside the conversation', async ({ page }) => {
    await useLlama();
    // Only what this test depends on: a prompt proposal that arrives as a
    // dialog, and no review turn afterwards to script a second reply for.
    await withApi((ctx) =>
      ctx.patch('/api/settings', {
        data: {
          chat: {
            promptButton: 'dialog',
            generation: { workflowId: '', values: {} },
            tools: { build_prompt: 'settled', prompt_blocks: 'off', ask_user: 'off' },
            review: { enabled: false, threshold: 'balanced', keepInView: 2, askWhen: 'never' },
            autonomous: { enabled: false, maxRounds: 4 },
          },
        },
      }),
    );
    await script({
      toolCall: {
        name: 'build_prompt',
        arguments: { prompt: 'a harbour at night', reason: 'Asked for.' },
      },
    });

    await open(page, '/chat');
    const pictures = page.getByTestId('chat-pictures');
    await expect(pictures).toBeVisible();
    await expect(pictures.getByText(/Nothing yet/)).toBeVisible();

    await page.getByPlaceholder('Say something…').fill('a harbour');
    await page.getByRole('button', { name: 'Send' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: /^Generate/ }).click();

    // It arrives in the panel, numbered by where it sits rather than named by
    // a title every picture in the conversation would share.
    const first = pictures.getByRole('button', { name: 'Picture 1 in this conversation' });
    await expect(first).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: 'test-results/99-tablet-chat.png' });

    // And it is a way into the viewer, like every other picture in the app.
    await first.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
  });

  /**
   * Turned upright, it is still a tablet — but not a wide one.
   *
   * 768 across is the 9.7-inch screen in portrait, and the two-pane screens do
   * not fit in it: a form beside a picture there is 340 points each, which is
   * narrower than the phone the form was drawn for. So the rail and the
   * proportions stay and the second pane goes, which is the whole reason there
   * are two thresholds rather than one.
   */
  test('@tablet keeps the rail but drops the second pane in portrait', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await open(page, '/');

    await expect(page.getByTestId('side-rail')).toBeVisible();
    await expect(page.getByTestId('workbench')).toHaveCount(0);

    // And the form does not stretch to the full width just because it can.
    const form = page.getByPlaceholder('Describe the image…');
    const box = (await form.boundingBox())!;
    expect(box.width).toBeLessThan(768 - 84 - 40);
    await page.screenshot({ path: 'test-results/99-tablet-portrait.png' });

    /*
     * Turning it back brings the pane with it. Nothing here is decided once at
     * startup — it is two media queries, so a rotation is a re-layout.
     */
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByTestId('workbench')).toBeVisible();
  });

  /**
   * Sheets stop being sheets.
   *
   * A bottom sheet is a shape for a phone: it comes up from the edge the hand
   * is at, and it is full width because there is no width to spare. Left alone
   * on a tablet it is a band of controls a foot wide, hanging off an edge
   * nobody is holding.
   */
  test('@tablet opens sheets as panels in the middle, not bands along the bottom', async ({
    page,
  }) => {
    await open(page, '/gallery');
    await page.getByRole('button', { name: 'Layout' }).click();

    const panel = page.getByRole('dialog', { name: 'Layout' });
    await expect(panel).toBeVisible();

    const box = (await panel.boundingBox())!;
    const viewport = page.viewportSize()!;

    // Narrower than the screen, and clear of the bottom edge rather than sitting
    // on it — the two things that make it a panel rather than a sheet.
    expect(box.width).toBeLessThan(viewport.width * 0.7);
    expect(box.y + box.height).toBeLessThan(viewport.height - 16);
    expect(box.y).toBeGreaterThan(16);
    await page.screenshot({ path: 'test-results/99-tablet-sheet.png' });
  });

  /**
   * Nothing stretched to a hundred and forty characters a line.
   *
   * The failure this guards against is the one that makes a phone app on a
   * tablet look unfinished: rows whose label is at one edge of the screen and
   * whose control is at the other. Measured rather than read off a class list,
   * because the complaint is about what is on the screen.
   */
  /**
   * Arranging the phone's form from a desktop, and seeing the phone.
   *
   * The editor is a list of rows with handles — good for changing things and
   * useless for judging them. On a wide screen the phone goes beside it, drawn
   * from the same `planFormRuns` the generate screen lays itself out with, so
   * the two cannot disagree about the thing the preview exists to show.
   */
  test('@tablet shows the phone form beside the editor', async ({ page }) => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Layout demo', graph: sd15Txt2Img } }),
    );
    await open(page, '/settings?in=workflows');

    await page
      .getByRole('button', { name: /Edit form/ })
      .first()
      .click();

    const preview = page.getByLabel('Preview of the form on a phone');
    await expect(preview).toBeVisible();

    // The real fields, in the real arrangement — not a picture of a phone.
    await expect(preview.getByText('Prompt', { exact: true })).toBeVisible();
    await expect(preview.getByText('Steps', { exact: true })).toBeVisible();

    // Narrower than the pane beside it: the point is the phone's rhythm.
    const box = await preview.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.width).toBeLessThan(viewport.width / 2);

    await page.screenshot({ path: 'test-results/99-tablet-form-editor.png' });
  });

  test('@tablet holds the settings to a readable column', async ({ page }) => {
    await open(page, '/settings');
    await expect(page.getByRole('heading', { name: 'ComfyUI', exact: true })).toBeVisible();

    const width = await page
      .locator('main .readable')
      .first()
      .evaluate((node) => node.getBoundingClientRect().width);
    const viewport = page.viewportSize()!;

    expect(width).toBeLessThan(viewport.width * 0.85);
    await page.screenshot({ path: 'test-results/99-tablet-settings.png' });
  });

  /**
   * The grid uses the width it has been given.
   *
   * A tablet opening on two columns is two postcards and a scroll for the
   * third, which is the same picture count as a phone on twice the glass.
   */
  test('@tablet starts the gallery on more columns than a phone would', async ({ page }) => {
    await open(page, '/gallery');
    await page.getByRole('button', { name: 'Layout' }).click();
    const slider = page.getByRole('dialog').getByLabel('Columns');
    await expect(slider).toHaveValue('4');
    // And it can go further than a phone's five, which is where a phone runs
    // out of picture rather than out of room.
    await expect(slider).toHaveAttribute('max', '8');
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
 * The folder browser, and the favourites inside it.
 *
 * Everything the browser lists comes from the ComfyUI machine through Latent's
 * proxy — which is why none of it had ever been driven through a browser:
 * without a far end that answers the browse routes there is nothing to open.
 *
 * The favourites beside those roots are Latent's own, from the Gallery. They
 * used to be a second, private list you built inside this dialog out of file
 * paths, which was asking for the same curation twice with worse tools — you
 * already keep the pictures worth coming back to, and coming back to one is
 * mostly what a reference slot is for.
 */
test.describe('picking a picture out of a folder', () => {
  test.beforeEach(async () => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'From a folder', graph: loadImageFromFolder } }),
    );
  });

  /*
   * A Bypass beside the picture, taking the VAE Encode it feeds with it — an
   * encode left with no picture is a graph ComfyUI rejects.
   */
  test('bypasses the folder picture and the encode it feeds, from beside the picture', async ({
    page,
  }) => {
    await open(page, '/');
    const field = page
      .getByTestId('image-drop')
      .filter({ has: page.getByRole('button', { name: 'Browse folders' }) });
    const bypass = field.getByRole('button', { name: 'Bypass', exact: true });
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
    await expect(bypass).toHaveAttribute('title', /VAE ?Encode/);

    await bypass.click();
    const on = field.getByRole('button', { name: 'Bypass', exact: true });
    await expect(on).toHaveAttribute('aria-pressed', 'true');
    // Both are bypassed, as the workflow view counts them.
    await expect(page.getByRole('button', { name: /^Workflow.*2 bypassed/ })).toBeVisible();
    // This graph also saves the picture straight from the loader, so the
    // bypass would leave the save with nothing — said beside the button.
    await expect(field.getByText(/without its 'images'/)).toBeVisible();
    await page.screenshot({ path: 'test-results/110-folder-bypass.png' });
    // One row: Replace, Browse folders and Bypass side by side on a phone.
    const tops = await Promise.all(
      ['Replace', 'Browse folders', 'Bypass'].map(async (name) =>
        Math.round((await field.getByRole('button', { name, exact: true }).boundingBox())!.y),
      ),
    );
    expect(new Set(tops).size).toBe(1);

    await on.click();
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: /^Workflow.*bypassed/ })).toHaveCount(0);
  });

  test('browses the far machine, and offers the gallery favourites beside it', async ({ page }) => {
    await open(page, '/');

    const picker = page.getByRole('button', { name: 'Browse folders' });
    await expect(picker).toBeVisible();
    await picker.click();

    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await expect(sheet).toBeVisible();
    // The chip row, which is not the breadcrumb: both name the root.
    const categories = sheet.getByTestId('browse-categories');

    for (const root of ['output', 'input', 'temp']) {
      await expect(categories.getByRole('button', { name: root, exact: true })).toBeVisible();
    }

    /*
     * The category is there before there is anything in it.
     *
     * It used to appear only once something had been starred, so the feature
     * was invisible until you had already used it. Empty, it says where
     * favourites come from — which is the other screen, not this dialog.
     */
    const favourites = categories.getByRole('button', { name: '★ Favourites' });
    await expect(favourites).toBeVisible();
    await favourites.click();
    await expect(sheet.getByText(/Nothing in your favourites yet/)).toBeVisible();

    // Back to output, down into a folder, and pick what is in it — the
    // browser's actual job, unchanged.
    await categories.getByRole('button', { name: 'output', exact: true }).click();
    await sheet.getByRole('button', { name: 'monday', exact: true }).click();
    await sheet.locator('img[alt="render_0007.png"]').click();

    // The whole reference, root included: the same path exists under three.
    await expect(page.getByText('output/monday/render_0007.png')).toBeVisible();
    await page.screenshot({ path: 'test-results/100-folder-browser.png' });
  });

  test('picks a favourite kept in the gallery, and batches several at once', async ({ page }) => {
    /*
     * Two pictures, both favourited, which is the state this is about: the
     * dialog has to show what the Favourites tab shows, not a list of its own.
     *
     * Made through the API rather than through the form. What is being tested
     * is the dialog, and driving two full renders through the UI to reach it
     * would be a minute of this suite spent on a screen with its own tests.
     */
    await withApi(async (ctx) => {
      const made = (await (
        await ctx.post('/api/workflows', { data: { name: 'For favourites', graph: sd15Txt2Img } })
      ).json()) as { id: string };
      for (const prompt of ['a kept lighthouse', 'a kept harbour']) {
        await ctx.post('/api/generate', {
          data: { workflowId: made.id, values: { '6.text': prompt, '3.steps': 3 } },
        });
      }
    });

    const finished = async () =>
      withApi(async (ctx) => {
        const gallery = (await (await ctx.get('/api/gallery?limit=50')).json()) as {
          items: { id: string; status: string; images: { filename: string }[] }[];
        };
        return gallery.items.filter(
          (item) => item.status === 'completed' && item.images.length > 0,
        );
      });

    await expect.poll(async () => (await finished()).length, { timeout: 60_000 }).toBe(2);

    await withApi(async (ctx) => {
      for (const item of await finished()) {
        const image = item.images[0];
        if (image) await ctx.post('/api/favorites', { data: { generationId: item.id, image } });
      }
    });

    // Back to the workflow with the folder-browsing slot in it, which is not
    // the one the two pictures were just made with.
    await open(page, '/');
    await page.getByRole('button', { name: 'Choose workflow' }).click();
    await page
      .getByRole('dialog', { name: 'Workflow' })
      .getByRole('button', { name: 'From a folder' })
      .click();

    await page.getByRole('button', { name: 'Browse folders' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet
      .getByTestId('browse-categories')
      .getByRole('button', { name: '★ Favourites' })
      .click();

    // Both favourites are listed, with no star to press: they are already kept,
    // and this dialog is not where that decision is made any more.
    await expect(sheet.getByRole('checkbox')).toHaveCount(2);
    await expect(sheet.getByRole('button', { name: /in favourites$/ })).toHaveCount(0);

    /*
     * Ticking rather than tapping builds a list instead of picking one — which
     * is the whole of "batch mode", and it is not a mode: nothing about the
     * sheet changes until the first box is ticked.
     */
    const use = sheet.getByRole('button', { name: /^Use \d+$/ });
    await expect(use).toHaveCount(0);

    await sheet.getByRole('checkbox').nth(0).click();
    // Once one is ticked, a tap on the picture itself ticks it too, rather
    // than picking that one and dropping the list.
    const second = await sheet.getByRole('checkbox').nth(1).getAttribute('aria-label');
    const secondName = second!.replace(/^Add (.*) to the batch$/, '$1');
    await sheet.getByRole('img', { name: secondName, exact: true }).click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('checkbox').nth(1)).toHaveAttribute('aria-checked', 'true');
    await expect(sheet.getByRole('button', { name: 'Use 2' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Use 2' }).click();

    // The field holds one picture and the strip underneath holds the list,
    // which is what the next two renders will work through.
    const strip = page.getByTestId('batch-strip');
    await expect(strip).toBeVisible();
    await expect(strip.getByText('2 pictures, one per run')).toBeVisible();
    await page.screenshot({ path: 'test-results/101-favourite-batch.png' });
  });
});

/**
 * A list of pictures in one slot, worked through one render at a time.
 *
 * The behaviour this pins is the whole of "batch": the slot advances *after*
 * each run and wraps at the end. It went untested when it was written because
 * no workflow in the suite could both browse folders and be executed by the
 * mock — the folder loader was missing from `/object_info`, so every test of
 * the browser was a test of a node the mock then refused to run.
 */
test.describe('a batch of pictures in one slot', () => {
  test.beforeEach(async () => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Folder batch', graph: loadImageFromFolder } }),
    );
  });

  test('advances to the next picture after each run, and wraps', async ({ page }) => {
    await open(page, '/');

    await page.getByRole('button', { name: 'Browse folders' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet.getByRole('button', { name: 'monday', exact: true }).click();

    /*
     * By name, not by position.
     *
     * `getByRole('checkbox')` also matches the "include subfolders" switch
     * above the grid, which is how a first attempt at this test ticked one tile
     * and the recursion setting and then waited forever for a button that said
     * "Use 2".
     */
    const boxes = sheet.getByRole('checkbox', { name: /to the batch$/ });
    await expect(boxes).toHaveCount(2);
    await boxes.nth(0).click();
    await boxes.nth(1).click();

    await sheet.getByRole('button', { name: 'Use 2' }).click();
    await expect(sheet).toBeHidden();

    // The slot takes the first of the list, and the strip shows the list.
    const field = page.getByTestId('image-drop');
    await expect(field.getByText('output/monday/render_0007.png')).toBeVisible();
    await expect(
      page.getByTestId('batch-strip').getByText('2 pictures, one per run'),
    ).toBeVisible();

    // One run, and the slot has moved on to the second.
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(field.getByText('output/monday/render_0008.png')).toBeVisible();
    await page.screenshot({ path: 'test-results/106-batch-advanced.png' });

    // And the end of the list is the beginning again, not a stop.
    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(field.getByText('output/monday/render_0007.png')).toBeVisible();
  });

  test('leaves a slot with one picture exactly where it was', async ({ page }) => {
    await open(page, '/');

    await page.getByRole('button', { name: 'Browse folders' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet.getByRole('button', { name: 'monday', exact: true }).click();

    // Tapping the picture, rather than ticking it — which is what picking one
    // picture has always been, and has to keep being.
    await sheet.locator('img[alt="render_0008.png"]').click();
    await expect(sheet).toBeHidden();

    const field = page.getByTestId('image-drop');
    await expect(field.getByText('output/monday/render_0008.png')).toBeVisible();
    // No list, so no strip: the ordinary case is untouched by any of this.
    await expect(page.getByTestId('batch-strip')).toHaveCount(0);

    await page.getByRole('button', { name: /^Generate/ }).click();
    await expect(page.getByRole('button', { name: /Queued/ })).toBeVisible();
    await expect(field.getByText('output/monday/render_0008.png')).toBeVisible();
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
 * Wave 30: the desk.
 *
 * The third layout, and a different kind of step from the second. Phone to
 * tablet is "there is room for a second thing" — the render beside the form,
 * the pictures beside the conversation, both of them a second pane *of the
 * screen you are on*. This is the step where there is room for something that
 * is not the screen at all: what the machine is doing, in view while you read
 * the model library or edit a block.
 *
 * These run at 1600×1000 rather than on a monitor, because the layout has to be
 * right at the bottom of its range. Three columns at 2560 proves nothing.
 */
test.describe('at a desk', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
  });

  test('@desk names every destination instead of abbreviating it', async ({ page }) => {
    await open(page, '/');

    /*
     * The rail is the same rail — the same rows, the same links — turned on its
     * side and given the width to say what each one is. Five rems is a column
     * of glyphs you learn the position of; thirteen is a list you read.
     */
    const rail = page.getByTestId('side-rail');
    await expect(rail).toBeVisible();
    expect((await rail.boundingBox())!.width).toBeGreaterThan(180);

    // And the groups are named rather than merely ruled apart.
    await expect(rail.getByText('Every day')).toBeVisible();
    await expect(rail.getByText('Set up once')).toBeVisible();
  });

  test('@desk keeps the run in view while you are somewhere else', async ({ page }) => {
    await open(page, '/');

    /*
     * The whole argument for the panel. Queue something, walk away to another
     * screen entirely, and the run is still in front of you — where on a phone
     * it is a strip above the tab bar, and on a tablet it is a pane of the
     * Generate screen you have just left.
     */
    const dock = page.getByTestId('dock');
    await expect(dock).toBeVisible();
    await expect(dock.getByText('Nothing running.')).toBeVisible();

    await page.getByPlaceholder('Describe the image…').fill('a lighthouse at dusk');
    await page.getByRole('button', { name: /^Generate/ }).click();

    // Away to a screen that has nothing to do with generating.
    await page.getByRole('link', { name: 'Models' }).click();
    await expect(page).toHaveURL(/\/models$/);
    await expect(dock.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: 'test-results/103-desk-dock.png' });

    /*
     * And what came out lands in it — from anywhere, not only from the workflow
     * whose form happens to be open, which is the Generate pane's question
     * rather than this one's.
     */
    await expect(dock.getByTestId('dock-latest').locator('img').first()).toBeVisible({
      timeout: 60_000,
    });
  });

  test('@desk puts the panel away, and remembers', async ({ page }) => {
    await open(page, '/');
    const dock = page.getByTestId('dock');
    await expect(dock).toBeVisible();

    // By the key, because that is the point of having one.
    await page.keyboard.press('[');
    await expect(dock).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show the run panel' })).toBeVisible();

    /*
     * A decision about the room you have, not about the thing you are doing —
     * so it survives a reload rather than being re-applied every morning.
     */
    await page.reload();
    await expect(page.getByTestId('dock')).toHaveCount(0);

    await page.getByRole('button', { name: 'Show the run panel' }).click();
    await expect(page.getByTestId('dock')).toBeVisible();
  });

  test('@desk gets about on the keyboard, and stands down while you type', async ({ page }) => {
    await open(page, '/');

    // `g` then the destination's initial, the chord every mail client settled on.
    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/gallery$/);

    await page.keyboard.press('g');
    await page.keyboard.press('m');
    await expect(page).toHaveURL(/\/models$/);

    await page.keyboard.press('g');
    await page.keyboard.press('g');
    await expect(page).toHaveURL(/\/$/);

    /*
     * The rule that makes the rest of them safe: a prompt with the word
     * "gallery" in it is a prompt. Without this every `g` in it is a navigation
     * and the text you typed is on a screen you have left.
     */
    const prompt = page.getByPlaceholder('Describe the image…');
    await prompt.fill('');
    await prompt.type('a gallery of lighthouses');
    await expect(page).toHaveURL(/\/$/);
    await expect(prompt).toHaveValue('a gallery of lighthouses');

    // And the map of them is on the key every program has used for it —
    // once the text box has let go of the keyboard again.
    await prompt.blur();
    await page.keyboard.press('?');
    const map = page.getByRole('dialog', { name: 'Keyboard' });
    await expect(map).toBeVisible();
    await expect(map.getByText('Go to', { exact: true })).toBeVisible();
    await expect(map.getByText('g l')).toBeVisible();
    await page.screenshot({ path: 'test-results/104-desk-keys.png' });
  });

  /**
   * The viewer, which was the last thing in here still shaped like a phone.
   *
   * Ten forty-pixel cells in a strip along the bottom of a sixteen-hundred-point
   * window, with everything worth knowing about the picture behind a button
   * marked Details. The picture is still the point and still gets nearly all of
   * the screen; what changes is that the controls stand beside it in a column
   * wide enough to name them, and the settings that made it are simply there.
   */
  test('@desk opens a picture with its settings beside it, not behind a button', async ({
    page,
  }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a pier at dawn');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await open(page, '/gallery');
    const tile = page.locator('main img').first();
    await expect(tile).toBeVisible({ timeout: 60_000 });
    await tile.click();
    await expect(page.getByTestId('viewer-image')).toBeVisible();

    const aside = page.getByTestId('viewer-aside');
    await expect(aside).toBeVisible();

    /*
     * No Details button, because there is nothing behind it: the prompt, the
     * workflow, how long it took and every parameter are in the column.
     */
    await expect(page.getByRole('button', { name: 'Details', exact: true })).toHaveCount(0);
    await expect(aside.getByText('All parameters')).toBeVisible();
    await expect(aside.getByText('a pier at dawn').first()).toBeVisible();
    await expect(aside.getByRole('button', { name: 'Favourite' })).toBeVisible();

    // And the picture keeps the rest of the window rather than being letterboxed
    // into what is left over — which is the trade the column has to earn.
    const stage = (await page.getByTestId('viewer-image').boundingBox())!;
    const panel = (await aside.boundingBox())!;
    expect(stage.width).toBeGreaterThan(panel.width);
    await page.screenshot({ path: 'test-results/105-desk-viewer.png' });

    // Escape still closes it, and the arrows still walk the run.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('viewer-image')).toHaveCount(0);
  });

  /**
   * The pointer exists here, and until now nothing answered it.
   *
   * Every control said what a *press* looked like, because the app was written
   * for a device with no pointer. A surface where nothing responds to the mouse
   * reads as a picture of an interface rather than an interface.
   */
  /**
   * The same component, on the two other screens that had a list and a sheet.
   *
   * `DetailPane` exists so that "what happens to a record on a big screen" is
   * answered once. These prove it is actually answered once — that adopting it
   * is a two-line change and the behaviour that comes with it is the same.
   */
  test('@desk edits a block beside the library rather than over it', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/prompt-blocks', {
        data: { name: 'Golden hour', text: 'warm low sun, long shadows', category: 'Light' },
      }),
    );
    await open(page, '/blocks');

    // Nothing picked: the column says what it is for rather than being a hole.
    await expect(page.getByText(/Pick a block to edit it/)).toBeVisible();

    // Anchored: the drag handle beside it is a button named "Reorder Golden hour".
    await page.getByRole('button', { name: /^Golden hour/ }).click();
    const pane = page.getByTestId('detail-pane');
    await expect(pane).toBeVisible();
    await expect(pane.getByRole('textbox', { name: 'Block text' })).toHaveValue(
      'warm low sun, long shadows',
    );

    // The library is still there beside it — which is the whole point, since
    // wording a block means reading the ones you already have.
    await expect(page.getByRole('button', { name: /^Golden hour/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/106-desk-blocks.png' });

    // Escape puts it away, as it does for a sheet.
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
  });

  test('@desk lists the settings pages down the side', async ({ page }) => {
    await open(page, '/settings');

    /*
     * A row of five short words above a column of settings is a navigation you
     * keep re-reading to find out where you are. Down the side it says it once
     * — which is the arrangement every settings window has had for decades.
     */
    const pages = page.getByRole('navigation', { name: 'Settings pages' });
    await expect(pages).toBeVisible();
    for (const label of ['Servers', 'Workflows', 'Chat', 'Pictures', 'System']) {
      await expect(pages.getByRole('button', { name: label })).toBeVisible();
    }

    await pages.getByRole('button', { name: 'System' }).click();
    await expect(page).toHaveURL(/in=system/);
    await page.screenshot({ path: 'test-results/107-desk-settings.png' });
  });

  /**
   * Getting a picture in, the way a desk gets one in.
   *
   * The gesture a desktop has and a phone does not, and its absence is the kind
   * of gap you find by trying: the reference is in a folder open beside the
   * browser, you drag it across, and nothing happens. Driven through the DOM
   * rather than the OS — Playwright cannot start a real drag from the desktop —
   * so what this proves is the app's half: that the target says it is one, that
   * a dropped file reaches the editor, and that a stray drop is refused rather
   * than replacing the app with a PNG in a tab.
   */
  test('@desk takes a picture dropped onto the field that wants one', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'img2img', graph: img2img } }),
    );
    await open(page, '/');

    const picker = page.getByRole('button', { name: /img2img/ });
    if (await picker.isVisible().catch(() => false)) await picker.click();

    const field = page.getByTestId('image-drop').first();
    await expect(field).toBeVisible();

    /*
     * A drag carrying a file says so before it lands. Without that there is
     * nothing to tell you the drop will be caught, and a drag with no feedback
     * is a drag people abort.
     */
    await field.dispatchEvent('dragenter', { dataTransfer: await fileTransfer(page) });
    await expect(field).toHaveClass(/outline-dashed/);

    await field.dispatchEvent('drop', { dataTransfer: await fileTransfer(page) });

    /*
     * And it lands in the editor rather than being uploaded on the spot — the
     * same road a file chosen from the picker takes, because a dropped
     * photograph is as likely to be the wrong shape as a browsed one.
     */
    await expect(page.getByRole('dialog', { name: /Adjust|Edit/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/108-desk-drop.png' });
  });

  /**
   * The monitor is the one screen that wants the width itself.
   *
   * A chart's width *is* how much time is on screen at once, which is the
   * opposite of a settings row — so this is the one place the reading cap comes
   * off. Not all the way: past about a hundred rems the labels on the line are
   * further apart than they are informative.
   */
  test('@desk gives the charts more than the reading width', async ({ page }) => {
    await open(page, '/monitor');
    await expect(page.getByRole('heading', { name: 'Monitor' })).toBeVisible();

    const column = page.getByTestId('monitor-picker');
    const width = (await column.boundingBox())!.width;
    // 46rem is the cap every other screen keeps; this one is past it.
    expect(width).toBeGreaterThan(46 * 16);
  });

  /**
   * What the panel defers to, when the panel is not there.
   *
   * The live bar is suppressed at a desk because the bench says the same thing
   * in full, one column over — which stops being true the moment the bench is
   * put away, and that is remembered. Without this a run had no progress, no
   * ETA and no way to stop it anywhere outside Generate.
   */
  test('@desk brings the progress bar back when the bench is put away', async ({ page }) => {
    await open(page, '/');
    await page.getByPlaceholder('Describe the image…').fill('a pier at dusk');
    await page.getByRole('button', { name: /^Generate/ }).click();

    await page.getByRole('link', { name: 'Gallery' }).click();
    const dock = page.getByTestId('dock');
    await expect(dock.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 30_000 });

    // With the bench open the bar would be saying it twice.
    await expect(page.getByTestId('live-bar')).toHaveCount(0);

    await page.keyboard.press('[');
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId('live-bar')).toBeVisible();

    await page.keyboard.press('[');
    await expect(page.getByTestId('dock')).toBeVisible();
  });

  test('@desk answers the pointer before it is pressed', async ({ page }) => {
    await open(page, '/gallery');

    const link = page.getByTestId('side-rail').getByRole('link', { name: 'Models' });
    const before = await link.evaluate((el) => getComputedStyle(el).backgroundColor);
    await link.hover();
    await expect
      .poll(async () => link.evaluate((el) => getComputedStyle(el).backgroundColor))
      .not.toBe(before);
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

/**
 * Latent as the process that keeps the others running.
 *
 * ComfyUI and llama-server fall over; Latent does not. That asymmetry is the
 * whole argument for the module — the stable process gets the button that
 * starts the unstable ones — and what is worth proving through a browser is the
 * part somebody has to trust: that the form builds a command they can read
 * before anything is run, and that a command which cannot work says so rather
 * than failing silently.
 */
test.describe('the supervisor', () => {
  test.beforeEach(async () => {
    await resetState();
    await seedWorkflow();
    await withApi(async (ctx) => {
      const listed = (await (await ctx.get('/api/supervisor/services')).json()) as {
        services: { config: { id: string } }[];
      };
      for (const entry of listed.services) {
        await ctx.delete(`/api/supervisor/services/${entry.config.id}`);
      }
    });
  });

  test('builds a command out of a form, and says why it will not run', async ({ page }) => {
    await open(page, '/');
    await openModule(page, 'Supervisor');

    await expect(page.getByRole('heading', { name: 'Supervisor' })).toBeVisible();
    await expect(page.getByText('Nothing under Latent yet')).toBeVisible();

    await page.getByRole('button', { name: 'Add a service' }).first().click();
    await page
      .getByRole('dialog', { name: 'Add a service' })
      .getByRole('button', { name: /ComfyUI/ })
      .click();

    // Straight into its settings, because a service with no root cannot start.
    const settings = page.getByRole('dialog', { name: 'ComfyUI' });
    await expect(settings).toBeVisible();
    await expect(settings.getByText(/Set a root directory/)).toBeVisible();

    const root = settings.getByRole('textbox', { name: 'Root directory' });
    await root.fill('/opt/ComfyUI_windows_portable');
    // Committed when you have finished with it, not per keystroke: every save
    // is a request, and a path typed a character at a time would be forty.
    await root.press('Enter');

    /*
     * A root that holds none of the expected binaries says so, rather than
     * repeating the advice for a problem already dealt with. This folder is not
     * on the machine running the tests, which is exactly the case: somebody has
     * typed a path and got it wrong.
     */
    await expect(settings.getByText(/Nothing to run in/)).toBeVisible();

    /*
     * Naming the launcher is how you configure a machine whose folder this one
     * cannot see — and it is what a person with ComfyUI Portable would pick.
     *
     * The command appears then, and grows as the form is filled in. Showing it
     * is the point: a manager that hides the command it produces is a manager
     * you cannot debug.
     */
    await settings.getByLabel('How to start it').selectOption('portable');
    const command = settings.getByTestId('service-command');
    await expect(command).toContainText('ComfyUI/main.py');

    // A flag, set by its switch, lands in the command.
    await settings.getByRole('switch', { name: "Don't open a browser" }).click();
    await expect(command).toContainText('--disable-auto-launch');
    await page.screenshot({ path: 'test-results/104-supervisor-settings.png' });

    await settings.getByRole('button', { name: 'Done' }).click();

    /*
     * And starting it fails the way a wrong path fails: with the reason, on the
     * card, rather than a spinner that never resolves.
     *
     * The message is the operating system's own — there is no ComfyUI at that
     * path on this machine — which is deliberately not translated into
     * something friendlier. "ENOENT" names the file it could not find, and that
     * is the one piece of information that fixes the problem.
     */
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByText(/ENOENT|Nothing to run in/i)).toBeVisible();
    await page.screenshot({ path: 'test-results/105-supervisor-failed.png' });
  });

  test('copies a service log out for debugging', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, '/');
    await openModule(page, 'Supervisor');
    await page.getByRole('button', { name: 'Add a service' }).first().click();
    await page
      .getByRole('dialog', { name: 'Add a service' })
      .getByRole('button', { name: /ComfyUI/ })
      .click();
    const settings = page.getByRole('dialog', { name: 'ComfyUI' });
    await settings.getByRole('textbox', { name: 'Root directory' }).fill('/opt/no-such-comfy');
    await settings.getByRole('textbox', { name: 'Root directory' }).press('Enter');
    await settings.getByLabel('How to start it').selectOption('portable');
    await settings.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByText(/ENOENT|Nothing to run in/i)).toBeVisible();

    await page.getByRole('button', { name: 'Log', exact: true }).click();
    const log = page.getByRole('dialog', { name: /ComfyUI — log/ });
    await log.getByRole('button', { name: 'Copy log' }).click();
    await expect(log.getByRole('status')).toHaveText(/^Copied \d+ lines\.$/);
    const pasted = await page.evaluate(() => navigator.clipboard.readText());
    expect(pasted).toMatch(/^# ComfyUI log, \d+ lines, taken /);
    expect(pasted).toMatch(/\[latent\] /);

    // Over plain HTTP on the home network there is no navigator.clipboard;
    // the copy still has to work there.
    await page.evaluate(() =>
      Object.defineProperty(Navigator.prototype, 'clipboard', {
        get: () => undefined,
        configurable: true,
      }),
    );
    await log.getByRole('button', { name: 'Copy log' }).click();
    await expect(log.getByRole('status')).toHaveText(/^Copied \d+ lines\.$/);

    const download = page.waitForEvent('download');
    await log.getByRole('button', { name: 'Save as file' }).click();
    expect((await download).suggestedFilename()).toMatch(/^comfyui-log-.*\.txt$/);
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
      await expect(page.getByRole('button', { name: 'Delete all generated media…' })).toBeVisible();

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

/**
 * The script writer: a film written by the model as scenes and shots, drawn as
 * a strip and an arc, rendered a shot at a time with a video workflow, and the
 * clips joined by ComfyUI's own video nodes.
 */
test.describe('the script writer', () => {
  test.beforeEach(async () => {
    await resetState();
    await resetLlama();
    await useLlama();
  });

  test('writes a film, renders every shot, and joins them into one', async ({ page }) => {
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'LTXV shots', graph: ltxVideoGguf } }),
    );
    await script({
      content:
        'Here is the script:\n```json\n' +
        JSON.stringify({
          title: 'Message in a Bottle',
          logline: 'A keeper finds a note written by her future self.',
          style: '35mm film, cold dawn light, muted teal palette',
          characters: [{ name: 'Mara', look: 'a woman in her sixties in a yellow oilskin coat' }],
          scenes: [
            {
              heading: 'EXT. ROCKY SHORE – DAWN',
              summary: 'She finds the bottle.',
              mood: 'calm',
              shots: [
                {
                  action: 'Waves wash over black rocks',
                  size: 'extreme wide',
                  move: 'crane',
                  duration: 4,
                  intensity: 1,
                },
                {
                  action: 'Mara kneels and lifts a green bottle',
                  size: 'medium',
                  move: 'push in',
                  duration: 4,
                  intensity: 3,
                },
              ],
            },
            {
              heading: 'INT. LIGHTHOUSE – NIGHT',
              summary: 'She reads it.',
              mood: 'mysterious',
              shots: [
                {
                  action: 'Mara unrolls the note by lamplight',
                  size: 'close',
                  move: 'static',
                  duration: 6,
                  intensity: 5,
                  dialogue: 'It is my handwriting.',
                },
              ],
            },
          ],
        }) +
        '\n```',
    });

    await open(page, '/chat');
    await page.getByRole('button', { name: 'Script writer' }).click();
    const sheet = page.getByRole('dialog', { name: 'Script writer' });
    await sheet
      .getByLabel('What the film is about')
      .fill('A lighthouse keeper finds a message in a bottle written by her future self');
    await sheet.getByRole('button', { name: 'Start a script' }).click();
    await sheet.getByRole('button', { name: 'Write the script' }).click();

    // Drawn: three shots to scale on the strip, the arc, the board.
    const strip = sheet.getByTestId('film-strip');
    await expect(strip.getByRole('button', { name: /^Shot \d/ })).toHaveCount(3, {
      timeout: 30_000,
    });
    await expect(sheet.getByTestId('intensity-arc')).toBeVisible();
    await expect(sheet.getByTestId('script-runtime')).toContainText('0:14');
    await expect(sheet.getByLabel('Title')).toHaveValue('Message in a Bottle');
    await expect(sheet.getByRole('button', { name: '2. INT. LIGHTHOUSE – NIGHT' })).toBeVisible();
    await expect(sheet.getByText('“It is my handwriting.”')).toBeVisible();
    await page.screenshot({ path: 'test-results/script-board.png' });

    // The longest shot is the widest on the strip.
    const widths = await strip
      .getByRole('button', { name: /^Shot \d/ })
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
    expect(widths[2]!).toBeGreaterThan(widths[0]! * 1.3);

    // A shot opens with its framing, and its prompt carries the cast.
    await sheet.getByRole('button', { name: 'Shot 2', exact: true }).click();
    const shotSheet = page.getByRole('dialog', { name: 'Shot 2' });
    await expect(shotSheet.getByRole('button', { name: 'Medium' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(shotSheet.getByRole('button', { name: /Push in/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(shotSheet.getByLabel('Video prompt')).toHaveAttribute(
      'placeholder',
      /Mara \(a woman in her sixties in a yellow oilskin coat\)/,
    );
    await shotSheet.getByRole('button', { name: 'Done' }).click();

    // Render: every shot queued with the video workflow, then joined.
    await sheet.getByRole('tab', { name: 'Render' }).click();
    await expect(sheet.getByLabel('Video workflow')).toHaveValue(/.+/);
    await sheet.getByRole('button', { name: 'Render 3 shots' }).click();
    await expect(sheet.getByText('3 of 3 rendered')).toBeVisible({ timeout: 90_000 });
    await page.screenshot({ path: 'test-results/script-rendered.png' });

    await sheet.getByRole('button', { name: 'Join into one film' }).click();
    await expect(sheet.getByTestId('script-film')).toBeVisible({ timeout: 60_000 });
    await page.screenshot({ path: 'test-results/script-film.png' });

    // What ComfyUI was sent: each shot's own prompt and length, and a join
    // through its own nodes in script order.
    const mock = await apiRequest.newContext({ baseURL: 'http://127.0.0.1:8188' });
    const history = (await (await mock.get('/history')).json()) as Record<
      string,
      {
        prompt: [
          number,
          string,
          Record<string, { class_type: string; inputs: Record<string, unknown> }>,
        ];
      }
    >;
    await mock.dispose();
    const graphs = Object.values(history).map((entry) => entry.prompt[2]);
    // This film's shots only: the mock's history holds every earlier test's runs too.
    const shots = graphs
      .filter((graph) => String(graph['4']?.inputs.text ?? '').includes('muted teal palette'))
      .slice(-3);
    expect(shots).toHaveLength(3);
    // 4 s and 6 s at 25 fps, kept on LTX's 8n+1 grid.
    const lengths = shots.map((graph) => Number(graph['6']!.inputs.length)).sort((a, b) => a - b);
    expect(lengths).toEqual([97, 97, 153]);
    expect(
      shots.some((graph) => String(graph['4']!.inputs.text).includes('yellow oilskin coat')),
    ).toBe(true);
    const join = [...graphs]
      .reverse()
      .find((graph) =>
        Object.values(graph).some((node) => node.class_type === 'ConcatenateVideo'),
      )!;
    const concat = Object.values(join).find((node) => node.class_type === 'ConcatenateVideo')!;
    expect(Object.keys(concat.inputs).filter((key) => key.startsWith('videos.'))).toEqual([
      'videos.video0',
      'videos.video1',
      'videos.video2',
    ]);
    const files = Object.values(join)
      .filter((node) => node.class_type === 'LoadVideo')
      .map((node) => node.inputs.file);
    expect(files).toEqual([
      expect.stringMatching(/-001\.webm$/),
      expect.stringMatching(/-002\.webm$/),
      expect.stringMatching(/-003\.webm$/),
    ]);
  });
});

/**
 * A model server that fronts several models — llama-server in router mode,
 * llama-swap — picks one by the `model` of each request. The name can be
 * typed, not only picked from what the server lists, and it goes out with the
 * chat's requests and into a workflow's llama-server node left on "auto".
 */
test.describe('a model server in router mode', () => {
  test.beforeEach(async () => {
    await resetState();
    await resetLlama();
    await useLlama();
  });

  test.afterEach(async () => {
    await withApi((ctx) => ctx.patch('/api/settings', { data: { chat: { model: '' } } }));
  });

  test('sends a typed model name with every chat request', async ({ page }) => {
    await open(page, '/settings?in=chat');
    const field = page.getByLabel('Model name');
    await field.fill('qwen3-30b-a3b');
    await field.press('Enter');
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const settings = (await (await ctx.get('/api/settings')).json()) as {
            chat: { model: string };
          };
          return settings.chat.model;
        }),
      )
      .toBe('qwen3-30b-a3b');

    await script({ content: 'Routed.' });
    await open(page, '/chat');
    await page.getByPlaceholder('Say something…').fill('hello');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Routed.')).toBeVisible({ timeout: 30_000 });

    const llama = await apiRequest.newContext({ baseURL: LLAMA });
    const sent = (await (await llama.get('/__requests')).json()) as { model?: string }[];
    await llama.dispose();
    expect(sent.at(-1)?.model).toBe('qwen3-30b-a3b');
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

test.describe('duplicate media', () => {
  /*
   * Two runs of one seed make the same picture twice. The scan finds the pair,
   * keeps the copy chosen, removes the other, and both runs stay in the
   * gallery. Copies other tests left behind are left as they are.
   */
  test('finds two identical renders and removes the spare copy', async ({ page }) => {
    const ids = await withApi(async (ctx) => {
      const workflow = (await (
        await ctx.post('/api/workflows', { data: { name: 'Twins', graph: sd15Txt2Img } })
      ).json()) as { id: string };
      const made: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const queued = (await (
          await ctx.post('/api/generate', {
            data: {
              workflowId: workflow.id,
              values: { '6.text': 'two of a kind', '3.seed': 424_242 },
              randomizeSeeds: false,
            },
          })
        ).json()) as { generationIds: string[] };
        made.push(queued.generationIds[0]!);
      }
      return made;
    });
    // Both finished: their files, in the order they were made.
    let filenames: string[] = [];
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const records = await Promise.all(
              ids.map(
                async (id) =>
                  (await (await ctx.get(`/api/gallery/${id}`)).json()) as {
                    status: string;
                    images: { filename: string }[];
                  },
              ),
            );
            if (!records.every((record) => record.status === 'completed')) return false;
            filenames = records.map((record) => record.images[0]!.filename);
            return true;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);

    await open(page, '/');
    await openModule(page, 'Duplicates');
    await expect(page.getByRole('heading', { name: 'Duplicates' })).toBeVisible();
    await page.getByRole('button', { name: 'Find duplicates' }).click();
    await expect(page.getByTestId('duplicates-summary')).toContainText('spare cop');

    // Only this pair: every other group is left as it is.
    const groups = page.getByTestId('duplicate-group');
    const count = await groups.count();
    for (let i = 0; i < count; i += 1) {
      const group = groups.nth(i);
      if (!(await group.textContent())?.includes(filenames[0]!)) {
        await group.getByRole('button', { name: 'Leave as is' }).click();
      }
    }
    const ours = groups.filter({ hasText: filenames[0]! });
    await expect(ours).toContainText(filenames[1]!);
    await expect(ours).toContainText('in the gallery: two of a kind');
    // The older copy is kept unless told otherwise; keep the newer one instead.
    await ours.getByRole('radio', { name: `Keep output/${filenames[1]}` }).check();
    await expect(ours.getByText('Remove', { exact: true })).toHaveCount(1);
    await page.screenshot({ path: 'test-results/duplicates.png' });

    await page.getByRole('button', { name: /^Remove 1 spare copy/ }).click();
    await page.getByRole('button', { name: 'Remove 1 copy' }).click();
    await expect(page.getByTestId('duplicates-outcome')).toContainText('Removed 1 copy.');
    await expect(page.getByTestId('duplicates-outcome')).toContainText(
      '1 gallery picture now shows the copy that stayed.',
    );
    await expect(groups.filter({ hasText: filenames[0]! })).toHaveCount(0);

    // Both runs are still in the gallery, both showing the copy kept.
    const after = await withApi(async (ctx) =>
      Promise.all(
        ids.map(
          async (id) =>
            (
              (await (await ctx.get(`/api/gallery/${id}`)).json()) as {
                images: { filename: string }[];
              }
            ).images[0]!.filename,
        ),
      ),
    );
    expect(after).toEqual([filenames[1], filenames[1]]);
  });
});

test.describe('modules', () => {
  /*
   * The two example modules from the kit, copied into the module folder the
   * way a user (or their AI) would, and used through the real app: under
   * More, from the viewer, and queueing runs.
   */
  const folder = 'data/e2e-modules';

  test.beforeAll(async () => {
    for (const name of ['gallery-notes', 'prompt-batch']) {
      cpSync(`modules-kit/examples/${name}`, `${folder}/${name}`, { recursive: true });
    }
    await withApi(async (ctx) => {
      await ctx.post('/api/modules/reload');
      // On, whatever an earlier run left behind.
      for (const id of ['gallery-notes', 'prompt-batch']) {
        await ctx.put(`/api/modules/${id}/enabled`, { data: { enabled: true } });
      }
    });
  });

  test.afterAll(async () => {
    rmSync(`${folder}/gallery-notes`, { recursive: true, force: true });
    rmSync(`${folder}/prompt-batch`, { recursive: true, force: true });
    await withApi((ctx) => ctx.post('/api/modules/reload'));
  });

  test('loads modules from a folder and runs them sealed off, through the bridge', async ({
    page,
  }) => {
    // A run to make notes on.
    const runId = await withApi(async (ctx) => {
      const workflow = (await (
        await ctx.post('/api/workflows', { data: { name: 'For modules', graph: sd15Txt2Img } })
      ).json()) as { id: string };
      const queued = (await (
        await ctx.post('/api/generate', {
          data: { workflowId: workflow.id, values: { '6.text': 'a run worth a note' } },
        })
      ).json()) as { generationIds: string[] };
      return queued.generationIds[0]!;
    });
    await expect
      .poll(
        async () =>
          withApi(async (ctx) => {
            const record = (await (await ctx.get(`/api/gallery/${runId}`)).json()) as {
              status: string;
            };
            return record.status;
          }),
        { timeout: 30_000 },
      )
      .toBe('completed');

    // Under More, like any of Latent's own.
    await open(page, '/');
    await page.getByRole('button', { name: 'More modules' }).click();
    await page.getByTestId('more-menu').getByRole('button', { name: 'Gallery notes' }).click();
    await expect(page).toHaveURL(/\/m\/gallery-notes$/);

    const frame = page.frameLocator('[data-testid="module-frame"]');
    // Its own page, drawn in Latent's colours, reading the gallery through the bridge.
    const tile = frame.locator('.run').filter({ hasText: 'a run worth a note' }).first();
    await expect(tile).toBeVisible({ timeout: 15_000 });
    await expect(tile.locator('img')).toHaveJSProperty('complete', true);
    expect(
      await tile.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth),
    ).toBeGreaterThan(0);

    // Sealed: the page has no origin of its own, so nothing of Latent's.
    expect(await frame.locator('body').evaluate(() => window.origin)).toBe('null');
    expect(
      await frame.locator('body').evaluate(async () => {
        try {
          return (await fetch('/api/settings')).status;
        } catch {
          return 0;
        }
      }),
    ).not.toBe(200);

    await tile.click();
    await frame.locator('textarea').fill('the lighthouse one');
    await frame.getByRole('button', { name: 'Save note' }).click();
    // Latent's own toast, asked for by the module.
    await expect(page.getByRole('status').filter({ hasText: 'Note saved' })).toBeVisible();
    await expect(frame.locator('.note').first()).toHaveText('✎ the lighthouse one');
    await page.screenshot({ path: 'test-results/module-gallery-notes.png' });

    // What the page logged reaches Latent, for whoever is fixing it.
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const log = (await (await ctx.get('/api/modules/gallery-notes/log')).json()) as {
            lines: { text: string }[];
          };
          return log.lines.map((line) => line.text).join('\n');
        }),
      )
      .toContain('Gallery notes ready');

    // From the viewer: the module's own button, opening it on that picture.
    await open(page, '/gallery');
    await page.getByRole('img', { name: 'a run worth a note' }).first().click();
    await page.getByRole('button', { name: 'Note', exact: true }).click();
    await expect(page).toHaveURL(/\/m\/gallery-notes\?action=note&run=/);
    await expect(frame.locator('#focus textarea')).toHaveValue('the lighthouse one');
  });

  test('queues runs from a module by the workflow’s friendly input names', async ({ page }) => {
    await open(page, '/m/prompt-batch');
    const frame = page.frameLocator('[data-testid="module-frame"]');
    await frame.locator('select').selectOption({ label: 'For modules' });
    await frame.locator('textarea').fill('a module lighthouse');
    await frame.getByRole('button', { name: 'Queue them' }).click();
    await expect(frame.locator('.job').first()).toContainText('completed · a module lighthouse', {
      timeout: 30_000,
    });
    // It landed in the gallery like any other run.
    const titles = await withApi(async (ctx) => {
      const gallery = (await (await ctx.get('/api/gallery')).json()) as {
        items: { title: string }[];
      };
      return gallery.items.map((item) => item.title);
    });
    expect(titles).toContain('a module lighthouse');
  });

  test('lists the modules and their folders in Settings, and makes a key once', async ({
    page,
  }) => {
    await withApi((ctx) =>
      ctx.put('/api/modules/prompt-batch/enabled', { data: { enabled: true } }),
    );
    await open(page, '/settings?in=modules');
    const list = page.getByTestId('module-list');
    await expect(list.getByTestId('module-row')).toHaveCount(2);
    await expect(page.getByTestId('module-folders')).toContainText('e2e-modules');

    // Switched off, it leaves the More list.
    await list
      .locator('[data-module="prompt-batch"]')
      .getByRole('switch', { name: 'Prompt batch on' })
      .click();
    await page.getByRole('button', { name: 'More modules' }).click();
    await expect(page.getByTestId('more-menu')).not.toContainText('Prompt batch');
    await expect(page.getByTestId('more-menu')).toContainText('Gallery notes');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('more-menu')).toHaveCount(0);
    await list
      .locator('[data-module="prompt-batch"]')
      .getByRole('switch', { name: 'Prompt batch on' })
      .click();

    await page.getByRole('button', { name: 'Make a key' }).click();
    await expect(page.getByTestId('new-key')).toContainText('lat_');
    await page.screenshot({ path: 'test-results/module-settings.png' });
  });
});
