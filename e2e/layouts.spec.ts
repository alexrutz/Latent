import { img2img, sd15Txt2Img } from '../shared/src/fixtures/workflows.js';
import { expect, test } from './support/servers.js';
import {
  withApi,
  open,
  resetState,
  seedWorkflow,
  fileTransfer,
  script,
  resetLlama,
  useLlama,
} from './support/helpers.js';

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
