import { readFileSync } from 'node:fs';
import { type Page } from '@playwright/test';
import { ltxVideoGguf, minimaxMusic, videoCombine } from '../shared/src/fixtures/workflows.js';
import { expect, test } from './support/servers.js';
import { withApi, open, openModule, resetState } from './support/helpers.js';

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
