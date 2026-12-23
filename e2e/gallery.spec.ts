import { request as apiRequest, type Page } from '@playwright/test';
import {
  editWithReference,
  loadImageFromFolder,
  sd15Txt2Img,
} from '../shared/src/fixtures/workflows.js';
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
} from './support/helpers.js';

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

  /*
   * A prompt or an LLM's thinking, opened beside its name, was a column of two
   * words a line down the right-hand side.
   */
  test('opens a long value under its name, across the whole width', async ({ page }) => {
    const prompt = 'A pier at dawn, and somebody mending a net on it. '.repeat(6).trim();
    await generate(page, prompt);
    await open(page, '/gallery');
    await page.locator('img[alt*="A pier at dawn"]').first().click();
    await page.getByRole('button', { name: 'Details' }).click();

    const row = page.getByRole('button', { name: /^6\.text/ });
    const value = row.locator('dd');
    const width = async () => (await value.boundingBox())!.width / (await row.boundingBox())!.width;
    expect(await width()).toBeLessThan(0.95);
    await row.click();
    await expect(value).toHaveText(prompt);
    expect(await width()).toBeGreaterThan(0.98);
    await expect(value).toHaveCSS('text-align', 'left');
    await page.screenshot({ path: 'test-results/95-long-value.png' });
    await row.click();
    expect(await width()).toBeLessThan(0.95);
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
          const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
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
