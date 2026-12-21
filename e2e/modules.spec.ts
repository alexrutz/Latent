import { cpSync, rmSync } from 'node:fs';
import { sd15Txt2Img } from '../shared/src/fixtures/workflows.js';
import { expect, modulesDir, test } from './support/servers.js';
import { withApi, open } from './support/helpers.js';

test.describe('modules', () => {
  /*
   * The two example modules from the kit, copied into the module folder the
   * way a user (or their AI) would, and used through the real app: under
   * More, from the viewer, and queueing runs.
   */
  // This worker's module folder, looked up while a test runs.
  const folder = () => modulesDir();

  test.beforeAll(async () => {
    for (const name of ['gallery-notes', 'prompt-batch']) {
      cpSync(`modules-kit/examples/${name}`, `${folder()}/${name}`, { recursive: true });
    }
    await withApi(async (ctx) => {
      await ctx.post('/api/modules/reload');
      // On, whatever an earlier run left behind.
      for (const id of ['gallery-notes', 'prompt-batch']) {
        await ctx.put(`/api/modules/${id}/enabled`, { data: { enabled: true } });
      }
    });
  });

  /*
   * The workflow the modules use, there before every test.
   *
   * Each test makes sure of it rather than the first one creating it for the
   * rest: tests run on several workers, and in any order on each, with other
   * groups' tests (which clear the workflows) in between.
   */
  const modulesWorkflow = () =>
    withApi(async (ctx) => {
      const listed = (await (await ctx.get('/api/workflows')).json()) as {
        id: string;
        name: string;
      }[];
      const found = listed.find((workflow) => workflow.name === 'For modules');
      if (found) return found.id;
      const created = (await (
        await ctx.post('/api/workflows', { data: { name: 'For modules', graph: sd15Txt2Img } })
      ).json()) as { id: string };
      return created.id;
    });

  test.beforeEach(async () => {
    await modulesWorkflow();
  });

  test.afterAll(async () => {
    rmSync(`${folder()}/gallery-notes`, { recursive: true, force: true });
    rmSync(`${folder()}/prompt-batch`, { recursive: true, force: true });
    await withApi((ctx) => ctx.post('/api/modules/reload'));
  });

  test('loads modules from a folder and runs them sealed off, through the bridge', async ({
    page,
  }) => {
    // A run to make notes on.
    const workflowId = await modulesWorkflow();
    const runId = await withApi(async (ctx) => {
      const queued = (await (
        await ctx.post('/api/generate', {
          data: { workflowId, values: { '6.text': 'a run worth a note' } },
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
