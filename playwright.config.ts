import { defineConfig, devices } from '@playwright/test';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;

/**
 * Drives the built app against the mock ComfyUI in a phone-sized browser.
 *
 * Run `npm run build` first — this serves the production bundle from the real
 * server, so it exercises the same static-serving and proxy paths a deployment
 * would.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  /*
   * Tests run side by side, each worker against its own servers. Three of
   * them, which leaves a core of four for the browsers and the build; set
   * E2E_WORKERS to change it.
   */
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 3),
  /*
   * One retry, and a retried test is reported as *flaky* rather than passed.
   *
   * Playwright prints the flaky ones at the end of the run with their own
   * count, so a test that needed the retry is still something you are told
   * about; a genuine break fails twice and still fails. What the retry absorbs
   * is a wait that misses its timeout while three workers, their browsers and
   * nine servers share four cores. Run with `--retries 0` to see those.
   */
  retries: 1,
  reporter: [['list']],

  use: {
    // baseURL is each worker's own Latent, set in e2e/support/servers.ts.
    trace: 'retain-on-failure',
  },

  projects: [
    {
      name: 'iPhone 14',
      // The tablet and desk layouts have projects of their own below; these
      // assertions are about the phone one and would be checking a different
      // tree here.
      grepInvert: /@tablet|@desk/,
      // The iPhone viewport, touch behaviour, DPR and user agent, but driven by
      // Chromium — WebKit is not available in every environment, and none of
      // what these tests assert is engine-specific.
      use: {
        ...devices['iPhone 14'],
        defaultBrowserType: 'chromium',
        // Sandboxes and CI images often ship one pre-installed browser whose
        // build number doesn't match this Playwright version. Point at it
        // explicitly when told to; otherwise use Playwright's own download.
        ...(CHROMIUM_PATH ? { launchOptions: { executablePath: CHROMIUM_PATH } } : {}),
      },
    },
    /*
     * The 9.7-inch tablet, on its side.
     *
     * 1024×768, which is both breakpoints at once — wide enough for the
     * two-pane screens and therefore for everything the narrower tablet layout
     * does as well. Only the tests tagged `@tablet` run here: the rest of the
     * suite is about behaviour rather than layout, and running four hundred
     * assertions twice to check that a button still exists buys nothing.
     */
    {
      name: 'iPad',
      grep: /@tablet/,
      use: {
        ...devices['iPad (gen 6) landscape'],
        defaultBrowserType: 'chromium',
        ...(CHROMIUM_PATH ? { launchOptions: { executablePath: CHROMIUM_PATH } } : {}),
      },
    },
    /*
     * A desk.
     *
     * 1600×1000 — a laptop's screen, not a monitor's, deliberately: the desk
     * layout has to be right at the bottom of its range as well as at the top,
     * and 1280 of width has to hold a named sidebar, a readable column and the
     * bench panel all at once. A test run at 2560 would prove only that there
     * was room to spare.
     *
     * No touch, and a mouse: this is the one project where hover exists and
     * where a keyboard is the primary way of getting about, which is most of
     * what the layout is for.
     */
    {
      name: 'Desk',
      grep: /@desk/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1600, height: 1000 },
        ...(CHROMIUM_PATH ? { launchOptions: { executablePath: CHROMIUM_PATH } } : {}),
      },
    },
  ],

  /*
   * No webServer: each worker starts its own Latent, mock ComfyUI and mock
   * llama-server, on its own ports and data folder. See e2e/support/servers.ts.
   */
});
