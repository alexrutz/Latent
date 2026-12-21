import { request as apiRequest, type Page } from '@playwright/test';
import { sd15Txt2Img, withLlamaServer, withPresetChat } from '../shared/src/fixtures/workflows.js';
import { expect, llamaUrl, test } from './support/servers.js';
import {
  WORKFLOW_NAME,
  PASSWORD,
  withApi,
  openTasteSheet,
  withTaste,
  open,
  resetState,
  seedWorkflow,
  script,
  resetLlama,
  useLlama,
} from './support/helpers.js';

test.describe('the chat module', () => {
  /** How many requests the model server has been sent so far. */
  const requestCount = async (): Promise<number> => {
    const context = await apiRequest.newContext({ baseURL: llamaUrl() });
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
    const context = await apiRequest.newContext({ baseURL: llamaUrl() });
    try {
      return JSON.stringify((await (await context.get('/__requests')).json()) as unknown[]);
    } finally {
      await context.dispose();
    }
  };

  /** The whole of the last request, for asserting on what was sent. */
  const lastRequest = async (): Promise<string> => {
    const context = await apiRequest.newContext({ baseURL: llamaUrl() });
    try {
      const sent = (await (await context.get('/__requests')).json()) as unknown[];
      return JSON.stringify(sent.at(-1) ?? {});
    } finally {
      await context.dispose();
    }
  };

  /** Which tools the last request actually put in front of the model. */
  const lastOffer = async (): Promise<string[]> => {
    const context = await apiRequest.newContext({ baseURL: llamaUrl() });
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

    // The dialog closes on the choice; the removal is saved a moment later.
    await expect
      .poll(async () => {
        const blocks = await withApi(
          async (ctx) => (await (await ctx.get('/api/prompt-blocks')).json()) as { name: string }[],
        );
        return blocks.some((block) => block.name === 'Vague mood');
      })
      .toBe(false);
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
    await sheet.getByPlaceholder('http://127.0.0.1:8080').fill(llamaUrl());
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
    const llama = await apiRequest.newContext({ baseURL: llamaUrl() });
    try {
      await withApi(async (ctx) => {
        const created = await ctx.post('/api/connections', {
          data: { kind: 'llama', name: 'Mock model server', url: llamaUrl() },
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
          url: llamaUrl(),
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
    await expect(page.getByText(llamaUrl()).first()).toBeVisible();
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

    const llama = await apiRequest.newContext({ baseURL: llamaUrl() });
    const sent = (await (await llama.get('/__requests')).json()) as { model?: string }[];
    await llama.dispose();
    expect(sent.at(-1)?.model).toBe('qwen3-30b-a3b');
  });
});
