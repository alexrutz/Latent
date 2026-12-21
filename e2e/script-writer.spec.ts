import { request as apiRequest } from '@playwright/test';
import { ltxVideoGguf } from '../shared/src/fixtures/workflows.js';
import { comfyUrl, expect, test } from './support/servers.js';
import { withApi, open, resetState, script, resetLlama, useLlama } from './support/helpers.js';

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
    const mock = await apiRequest.newContext({ baseURL: comfyUrl() });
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
