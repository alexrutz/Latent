/**
 * What the e2e spec files share: signing in, opening a screen, resetting the
 * server between tests, talking to the API and to the mock llama-server.
 * Moved here verbatim from the single app.spec.ts the suite used to be.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { request as apiRequest, type Page } from '@playwright/test';
import { sd15Txt2Img } from '../../shared/src/fixtures/workflows.js';
import { baseUrl, dataDir, expect, llamaUrl } from './servers.js';

/**
 * The full journey a phone user takes: import a workflow, generate, watch it
 * run, and find the result in the gallery.
 *
 * Each test resets server state through the API rather than assuming a fresh
 * database — a worker's servers live for all of its tests, so "it passed once"
 * must not depend on what the test before it left behind.
 */

export const WORKFLOW_NAME = 'sd15 txt2img';
export const PASSWORD = 'e2e-password';

export async function withApi<T>(
  fn: (ctx: Awaited<ReturnType<typeof apiRequest.newContext>>) => Promise<T>,
) {
  const ctx = await apiRequest.newContext({ baseURL: baseUrl() });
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
export async function openTasteSheet(page: Page) {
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

export async function withTaste<T>(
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
 * Pages start signed in — the worker signs in once and every context starts
 * with that cookie (see `signedIn` in servers.ts) — so this is for a test that
 * starts without it, and for a page that has just been told to sign in again.
 */
export async function signIn(page: Page) {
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
export async function open(page: Page, path = '/') {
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
export async function dismissResult(page: Page) {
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
export async function openModule(
  page: Page,
  label: 'Blocks' | 'Models' | 'Random' | 'Monitor' | 'Supervisor' | 'Study' | 'Cut' | 'Duplicates',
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
export async function resetState() {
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

    /*
     * Chat, too.
     *
     * A conversation left with a suggestion waiting opens the suggestion's
     * dialog over the next test that visits chat, and the script writer's
     * button is under it. With tests running on several workers in any order,
     * that next test is no longer always another chat test that cleans up
     * first.
     */
    const chats = (await (await ctx.get('/api/chat/conversations')).json()) as { id: string }[];
    for (const chat of chats) await ctx.delete(`/api/chat/conversations/${chat.id}`);
  });
  // And the mock llama-server's scripted replies, for the same reason.
  await resetLlama();

  /*
   * The portable settings files, which are deliberately *not* part of the
   * database: a re-imported workflow adopts the arrangement a previous install
   * had for that name, so leaving them in place would carry one test's form
   * layout into the next one's freshly seeded workflow.
   */
  for (const name of ['latent-settings.json', 'latent-prompt-blocks.json']) {
    rmSync(join(dataDir(), name), { force: true });
  }
}

/** Import a workflow directly, for tests whose subject isn't the import flow. */
export async function seedWorkflow(name = WORKFLOW_NAME) {
  await withApi(async (ctx) => {
    await ctx.post('/api/workflows', { data: { name, graph: sd15Txt2Img } });
  });
}

/**
 * To the Queue screen: its own entry on a tablet's rail, under More on a phone.
 */
export async function openQueue(page: Page) {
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

export async function importViaUi(page: Page, name: string, graph: unknown) {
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
export async function fileTransfer(page: Page) {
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

/**
 * Wave seventeen: the chat module.
 *
 * Driven against a stand-in for llama.cpp whose replies are scripted, because
 * what these tests are about is the plumbing around the model — the stream, the
 * tool dialogs, and what accepting one actually does — rather than the model.
 */

/** Queue what the mock model will say next. */
export const script = async (...replies: unknown[]) => {
  const context = await apiRequest.newContext({ baseURL: llamaUrl() });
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
export const resetLlama = async () => {
  const context = await apiRequest.newContext({ baseURL: llamaUrl() });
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
export const useLlama = async (url = llamaUrl()): Promise<string> => {
  return withApi(async (ctx) => {
    const created = await ctx.post('/api/connections', {
      data: { kind: 'llama', name: `Model server ${url}`, url },
    });
    const connection = (await created.json()) as { id: string };
    await ctx.post(`/api/connections/${connection.id}/activate`);
    return connection.id;
  });
};
