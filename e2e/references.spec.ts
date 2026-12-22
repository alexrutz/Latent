import {
  loadImageFromFolder,
  minimaxReferencePicker,
  referencePromptWriter,
  sd15Txt2Img,
} from '../shared/src/fixtures/workflows.js';
import { request as apiRequest } from '@playwright/test';
import { comfyUrl, expect, test } from './support/servers.js';
import { withApi, open, resetState } from './support/helpers.js';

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

    // Picture 2 has no switch in this workflow. A Bypass could only take out the
    // whole node, every other reference with it, so there is none.
    const switchless = page.getByTestId('image-drop').filter({ hasText: 'Picture 2' });
    await expect(switchless.getByRole('button', { name: 'Browse folders' })).toBeVisible();
    await expect(switchless.getByRole('button', { name: 'Bypass' })).toHaveCount(0);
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

  /*
   * Once chosen, a reference could be replaced but not taken out: a run with
   * one picture after a run with two meant resetting the whole form.
   */
  test('takes one reference out again, and runs with the other', async ({ page }) => {
    await open(page, '/');
    const slots = page.getByTestId('image-drop');
    const pick = async (slot: string, file: string, folder?: string) => {
      await slots.filter({ hasText: slot }).getByRole('button', { name: 'Browse folders' }).click();
      const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
      if (folder) await sheet.getByRole('button', { name: folder, exact: true }).click();
      await sheet.locator(`img[alt="${file}"]`).click();
      await expect(sheet).toBeHidden();
    };
    // An empty slot's buttons keep to one row: Upload is no wider than Replace.
    const tops = await Promise.all(
      ['Upload', 'Browse folders', 'Bypass'].map(async (name) => {
        const button = slots
          .filter({ hasText: 'Picture 1' })
          .getByRole('button', { name, exact: true });
        return Math.round((await button.boundingBox())!.y);
      }),
    );
    expect(new Set(tops).size).toBe(1);

    // Nothing chosen, nothing to remove.
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await pick('Picture 1', 'render_0008.png', 'monday');
    await pick('Picture 2', 'render_0007.png');
    await expect(slots).toHaveCount(5);
    await page.screenshot({ path: 'test-results/140-remove-reference.png' });

    await page.getByRole('button', { name: 'Remove Picture 2' }).click();
    const second = slots.filter({ hasText: 'Picture 2' });
    await expect(second.getByText('No image selected')).toBeVisible();
    await expect(second.getByRole('button', { name: 'Upload' })).toBeVisible();
    await expect(slots).toHaveCount(4);
    // Still gone after coming back to the form.
    await page.reload();
    await expect(second.getByText('No image selected')).toBeVisible();

    // Bypass keeps the file and leaves out that one slot, not the whole node.
    await pick('Picture 2', 'render_0007.png', 'monday');
    await pick('Picture 3', 'render_0007.png');
    await page.getByRole('button', { name: 'Remove Picture 2' }).click();
    const bypass = slots
      .filter({ hasText: 'Picture 3' })
      .getByRole('button', { name: 'Bypass', exact: true });
    await bypass.click();
    await expect(bypass).toHaveAttribute('aria-pressed', 'true');
    await expect(
      slots.filter({ hasText: 'Picture 1' }).getByRole('button', { name: 'Bypass', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');

    await page.getByRole('button', { name: /^Generate/ }).click();
    const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
    await expect
      .poll(async () => {
        const history = (await (await mock.get('/history')).json()) as Record<
          string,
          { prompt?: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
        >;
        return Object.values(history)
          .map((entry) => entry.prompt?.[2]['1']?.inputs)
          .find((inputs) => String(inputs?.picture_1).endsWith('render_0008.png'));
      })
      .toMatchObject({
        picture_2: '',
        use_picture_1: true,
        use_picture_3: false,
        picture_3: expect.stringMatching(/render_0007\.png$/) as unknown,
      });
    await mock.dispose();
  });

  test('grows the slots chosen in App Mode, on the form itself', async ({ page }) => {
    await resetState();
    const slots = [
      ...Array.from({ length: 9 }, (_, i) => `picture_${i + 1}`),
      ...Array.from({ length: 3 }, (_, i) => `video_${i + 1}`),
      ...Array.from({ length: 3 }, (_, i) => `audio_${i + 1}`),
    ];
    const chosen = slots.flatMap((slot) => [slot, `use_${slot}`]);
    const graph = {
      ...referencePromptWriter,
      '1': {
        ...referencePromptWriter['1'],
        _meta: { pinned: Object.fromEntries(chosen.map((name, at) => [name, at])) },
      },
    };
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name: 'App Mode', graph } }));

    await open(page, '/');
    const drops = page.getByTestId('image-drop');
    await expect(drops).toHaveCount(3);
    await expect(page.getByRole('button', { name: /^Use picture 1/ })).toBeVisible();
    await drops
      .filter({ hasText: 'Picture 1' })
      .getByRole('button', { name: 'Browse folders' })
      .click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet.getByRole('button', { name: 'monday', exact: true }).click();
    await sheet.locator('img[alt="render_0008.png"]').click();
    await expect(drops).toHaveCount(4);
    await expect(page.getByRole('button', { name: /^Use picture 2/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/131-app-mode-slots.png', fullPage: true });
  });
});

/** comfyllama's prompt writer: the picker's slots, one idea, and two dials. */
test.describe('the prompt writer', () => {
  test.beforeEach(async () => {
    await resetState();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Writer', graph: referencePromptWriter } }),
    );
  });

  test('shows its idea and one slot per kind, and runs with the settings', async ({ page }) => {
    await open(page, '/');
    const idea = page.getByText('a fox crosses the valley');
    await expect(idea).toBeVisible();
    const slots = page.getByTestId('image-drop');
    await expect(slots).toHaveCount(3);
    await expect(slots.filter({ hasText: 'Picture 1' })).toBeVisible();
    // Both dials on the form itself, side by side with the size.
    await page.getByText('Segments', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByText('Duration', { exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/130-prompt-writer.png' });

    await idea.fill('a hare on the ridge');
    await page.getByRole('button', { name: /^Generate/ }).click();
    const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
    await expect
      .poll(async () => {
        const history = (await (await mock.get('/history')).json()) as Record<
          string,
          { prompt?: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
        >;
        return Object.values(history)
          .map((entry) => entry.prompt?.[2]['1']?.inputs)
          .find((inputs) => inputs?.prompt === 'a hare on the ridge');
      })
      .toMatchObject({ duration: 40, segments: 3, max_tokens: 32768, llm_seed: 0 });
    await mock.dispose();
  });
});

/**
 * ComfyUI's Custom Combo: a dropdown whose choices are typed on the node.
 *
 * It came up empty, said that Ollama was not answering, and whatever was typed
 * ran as the first choice, because the position never went along with it.
 */
test.describe('a dropdown with choices of its own', () => {
  test('offers them, and sends the one picked with its place in the list', async ({ page }) => {
    await resetState();
    const graph = {
      ...sd15Txt2Img,
      '139': {
        class_type: 'CustomCombo',
        inputs: { choice: '2', option1: '2', option2: '3', option3: '4', option4: '' },
        _meta: { title: 'Number of segments' },
      },
    };
    await withApi((ctx) => ctx.post('/api/workflows', { data: { name: 'Long video', graph } }));
    await open(page, '/');
    await page.getByRole('button', { name: /^Number of segments/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Number of segments' });
    await expect(sheet.getByRole('listitem')).toHaveCount(3);
    await expect(sheet.getByText(/Ollama/)).toHaveCount(0);
    await sheet.getByRole('button', { name: '4', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await page.getByPlaceholder('Describe the image…').fill('four segments please');
    await page.getByRole('button', { name: /^Generate/ }).click();
    const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
    await expect
      .poll(async () => {
        const history = (await (await mock.get('/history')).json()) as Record<
          string,
          { prompt?: [number, string, Record<string, { inputs: Record<string, unknown> }>] }
        >;
        return Object.values(history)
          .map((entry) => entry.prompt?.[2])
          .filter((sent) => JSON.stringify(sent ?? {}).includes('four segments please'))
          .map((sent) => sent?.['139']?.inputs)[0];
      })
      .toMatchObject({ choice: '4', index: 2 });
    await mock.dispose();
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
   * This loader cannot run without a file, so taking its picture out bypasses
   * it, and choosing one again brings it back.
   */
  test('bypasses a loader whose picture is removed, until it gets another', async ({ page }) => {
    await open(page, '/');
    const field = page
      .getByTestId('image-drop')
      .filter({ has: page.getByRole('button', { name: 'Browse folders' }) });
    const bypass = field.getByRole('button', { name: 'Bypass', exact: true });
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
    await field.getByRole('button', { name: /^Remove / }).click();
    await expect(field.getByText('No image selected')).toBeVisible();
    await expect(bypass).toHaveAttribute('aria-pressed', 'true');

    await field.getByRole('button', { name: 'Browse folders' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick a picture' });
    await sheet.locator('img[alt^="render_"]').first().click();
    await expect(sheet).toBeHidden();
    await expect(field.getByText('No image selected')).toHaveCount(0);
    await expect(bypass).toHaveAttribute('aria-pressed', 'false');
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
