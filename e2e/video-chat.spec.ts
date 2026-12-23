import { referencePromptWriter } from '../shared/src/fixtures/workflows.js';
import { expect, test } from './support/servers.js';
import { open, resetLlama, resetState, script, useLlama, withApi } from './support/helpers.js';

/** Working out a video in the chat, from the first picture to the run. */
test.describe('a chat about a video', () => {
  test.setTimeout(30_000);

  test.beforeEach(async () => {
    await resetState();
    await resetLlama();
    await useLlama();
    await withApi((ctx) =>
      ctx.post('/api/workflows', { data: { name: 'Long video', graph: referencePromptWriter } }),
    );
    await withApi((ctx) => ctx.post('/api/chat/conversations', { data: {} }));
  });

  test('goes from a picture to the video', async ({ page }) => {
    await open(page, '/chat');
    const card = page.getByRole('region', { name: 'The video so far' });
    await expect(card).toHaveCount(0);
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await expect(card).toContainText('Nothing decided yet');
    // What only makes sense for pictures is out of the way.
    await expect(page.getByRole('button', { name: 'Wander through your notes' })).toHaveCount(0);

    // A picture from the folders, and a clip from the phone.
    await page.getByRole('button', { name: 'Add media' }).click();
    await page.getByRole('button', { name: /^Picture from a folder/ }).click();
    await page.locator('img[alt="render_0001.png"]').click();
    await expect(card.getByRole('button', { name: /Picture 1/ })).toBeVisible();
    await page
      .getByLabel('Media from this device')
      .setInputFiles({ name: 'dance.mp4', mimeType: 'video/mp4', buffer: Buffer.from('clip') });
    await expect(card.getByRole('button', { name: /Video 1/ })).toBeVisible();

    // Media alone are something to send; what the model settles is on the card.
    // It may ask in the same answer, and then the question comes as a dialog.
    await script(
      {
        reasoning: 'A red coat. Is she the one?',
        toolCalls: [
          {
            name: 'update_plan',
            arguments: {
              people: 'The woman from Picture 1.',
              seconds: 20,
              media: [{ name: 'Picture 1', use: 'her face and the red coat' }],
            },
          },
          {
            name: 'ask_user',
            arguments: {
              questions: [{ question: 'Where is she?', options: ['At a door', 'On a train'] }],
              reason: 'The place decides the light.',
            },
          },
        ],
      },
      { content: 'A door, then.' },
    );
    await page.getByRole('button', { name: 'Send' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'At a door' }).click();
    await expect(page.getByRole('button', { name: /Thinking/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('A door, then.')).toBeVisible();
    await expect(card).toContainText('Still open: What happens, Place, Camera, Sound');
    await expect(card).toContainText('20 s');
    await page.screenshot({ path: 'test-results/90-video-chat.png' });

    // A line written by hand stays, and is marked.
    await card.getByRole('button', { name: /Still open/ }).click();
    await expect(card).toContainText('her face and the red coat');
    await card.getByRole('button', { name: 'Edit What happens' }).click();
    await card.getByRole('textbox', { name: 'What happens' }).fill('She unlocks a door.');
    await card.getByRole('button', { name: 'Edit Place' }).click();
    await expect(card).toContainText('What happens · yours');
    await page.screenshot({ path: 'test-results/91-video-card.png' });
    await card.getByRole('button', { name: /Still open/ }).click();

    // ✦ has the text written, and the strip says that there is one.
    const text =
      '=== SHARED ===\npeople: The woman in <Picture 1>.\n=== SEGMENT 1 ===\n' +
      'She walks up to the door. Her hand lifts the key.\n=== SEGMENT 2 ===\nThe key turns.';
    await script({ reasoning: 'The key is in her left hand.', content: text, holdMs: 1200 });
    await page.getByRole('button', { name: 'Write the text' }).click();
    await expect(page.getByTestId('writing-text')).toContainText(/Writing: \d+ words/);
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
    const thinking = page.getByRole('button', { name: /Thinking/ }).last();
    await thinking.click();
    await expect(page.getByTestId('thinking-body')).toHaveText('The key is in her left hand.');
    const strip = page.getByTestId('video-text');
    await expect(strip).toContainText('20 s in 2 segments');
    // Folded away beside the text once that is done, and not part of it.
    await expect(page.getByTestId('writing-text')).toHaveCount(0);
    await expect(page.getByTestId('thinking-body')).toHaveCount(0);
    await thinking.click();
    await expect(page.getByTestId('thinking-body')).toHaveText('The key is in her left hand.');
    await page.screenshot({ path: 'test-results/94-video-thinking.png' });

    // Only what is asked for changes, and it can be seen and taken back.
    await script(
      {
        toolCall: {
          name: 'write_text',
          arguments: { change: 'She hesitates before she opens the door.' },
        },
      },
      { content: '[3] Her hand lifts the key, and stops.' },
    );
    await page.getByPlaceholder('Say something…').fill('let her hesitate first');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Changed the text in 1 place.')).toBeVisible();
    await strip.getByRole('button', { name: 'Read' }).click();
    const sheet = page.getByRole('dialog', { name: 'The text' });
    await expect(sheet.getByRole('textbox', { name: 'Segment 1' })).toHaveValue(
      'She walks up to the door. Her hand lifts the key, and stops.',
    );
    await page.screenshot({ path: 'test-results/92-video-text.png' });
    await sheet.getByRole('button', { name: 'The prompts H3 gets' }).click();
    await expect(sheet.getByText(/Prompt 2 of 2/)).toBeVisible();
    await expect(sheet.getByRole('textbox', { name: 'Segment 1' })).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Back to the text' }).click();
    await sheet.getByRole('button', { name: 'What the last change did' }).click();
    await expect(sheet.getByText('Nothing changed here.')).toHaveCount(2);
    await sheet.getByRole('button', { name: 'Edit it' }).click();
    await sheet.getByRole('textbox', { name: 'Segment 2' }).fill('The key turns, twice.');
    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(sheet).toHaveCount(0);

    // Asked for right there, a change goes straight to the text.
    await script({ content: '[4] The key turns, twice. The door gives way.' });
    await strip.getByRole('button', { name: 'Read' }).click();
    await sheet.getByRole('textbox', { name: 'What should be different?' }).fill('it opens');
    await sheet.getByRole('button', { name: 'Change', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText('Changed the text in 1 place.')).toHaveCount(2);

    // And the run gets all of it.
    await strip.getByRole('button', { name: 'Generate' }).click();
    await expect(page.getByText('Generating the video: 20 seconds in 2 segments')).toBeVisible();
    await expect
      .poll(async () =>
        withApi(async (ctx) => {
          const { items } = (await (await ctx.get('/api/gallery')).json()) as {
            items: { values: Record<string, unknown> }[];
          };
          return items[0]?.values;
        }),
      )
      .toMatchObject({
        '1.prompt': 'She unlocks a door.',
        '1.finished_text': expect.stringContaining('The key turns, twice. The door gives way.'),
        '1.picture_1': 'output/render_0001.png',
        '1.video_1': expect.stringMatching(/^input\/.*\.mp4$/),
        '1.duration': 20,
        '1.segments': 2,
      });
    await page.screenshot({ path: 'test-results/93-video-run.png' });

    // Taken up again from the gallery, the text comes along, and says that it counts.
    await open(page, '/gallery');
    await page.locator('img[alt*="She unlocks a door"]').first().click();
    await page.getByRole('button', { name: 'Reuse', exact: true }).click();
    const finished = page.getByRole('button', { name: /^Used instead of the prompt/ });
    await expect(finished).toContainText('=== SHARED ===');
    await page.screenshot({ path: 'test-results/96-finished-text.png' });
    // Emptied, it is gone from the form, and the prompt counts again.
    await finished.click();
    const editor = page.getByRole('dialog').getByRole('textbox').first();
    await expect(editor).toHaveValue(/The key turns, twice/);
    await editor.fill('');
    await expect(finished).toHaveCount(0);
  });

  /*
   * Every word of a reply used to compare the texts of all videos above it,
   * which took minutes here and longer on a phone.
   */
  test('answers as quickly with long texts in the conversation', async ({ page }) => {
    const text = 'The woman turns the kite over and looks for the hole in it. '.repeat(120);
    await withApi(async (ctx) => {
      const made = await ctx.post('/api/chat/conversations', { data: { kind: 'video' } });
      const { id } = (await made.json()) as { id: string };
      for (const thing of ['kite', 'radio', 'lamp']) {
        await ctx.put(`/api/chat/conversations/${id}/text`, {
          data: { text: text.replaceAll('kite', thing) },
        });
        await ctx.post(`/api/chat/conversations/${id}/generate`, { data: {} });
      }
    });
    await open(page, '/chat');
    await expect(page.getByTestId('video-text')).toBeVisible();
    await script({
      reasoning: 'They want a slow scene. '.repeat(100),
      content: `${'So she waits by the window. '.repeat(40)}Shall we?`,
    });
    await page.getByPlaceholder('Say something…').fill('go on');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/Shall we\?/)).toBeVisible({ timeout: 8_000 });
  });

  test('says when no text came, and keeps what there is', async ({ page }) => {
    await open(page, '/chat');
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await script({ content: '' });
    await page.getByRole('button', { name: 'Write the text' }).click();
    await expect(page.getByText('The model wrote nothing. Try again.')).toBeVisible();

    // A chat with something in it stays what it is; a new one starts the same.
    await script({ content: 'Tell me more.' });
    await page.getByPlaceholder('Say something…').fill('a storm');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Tell me more.')).toBeVisible();
    await expect(page.getByRole('group', { name: 'What this chat is for' })).toHaveCount(0);
    await page.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByRole('button', { name: 'Video', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'Saved chats' }).click();
    await expect(page.getByRole('dialog').getByText('Video · a storm')).toBeVisible();
  });
});
