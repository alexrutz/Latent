import { expect, test } from './support/servers.js';
import { withApi, open, openModule, resetState, seedWorkflow } from './support/helpers.js';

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
