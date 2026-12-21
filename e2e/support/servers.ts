/**
 * A set of servers per test worker, so tests can run side by side.
 *
 * The suite used to share one Latent, one mock ComfyUI and one mock
 * llama-server, started by Playwright's `webServer`, with one data folder.
 * Tests clean up shared state between them, so they could only run one at a
 * time. Each worker now starts its own three, on its own ports and with its own
 * data folder, and every test talks only to its worker's. Nothing is shared, so
 * any number of workers can run at once.
 *
 * Ports are spaced by worker: worker 0 has Latent on 6173, ComfyUI on 8188 and
 * llama on 8189 — the old fixed ones — worker 1 adds 10 to each, and so on.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import { test as base, expect, request, type BrowserContextOptions } from '@playwright/test';

const PORT_STEP = 10;

export interface WorkerServers {
  index: number;
  latent: number;
  comfy: number;
  llama: number;
  dataDir: string;
  modulesDir: string;
}

export function serversFor(index: number): WorkerServers {
  return {
    index,
    latent: 6173 + index * PORT_STEP,
    comfy: 8188 + index * PORT_STEP,
    llama: 8189 + index * PORT_STEP,
    dataDir: `data/e2e-w${index}`,
    modulesDir: `data/e2e-modules-w${index}`,
  };
}

/** The servers of the worker running the current test or hook. */
export function current(): WorkerServers {
  return serversFor(test.info().parallelIndex);
}

export const baseUrl = () => `http://127.0.0.1:${current().latent}`;
export const comfyUrl = () => `http://127.0.0.1:${current().comfy}`;
export const llamaUrl = () => `http://127.0.0.1:${current().llama}`;
export const dataDir = () => current().dataDir;
export const modulesDir = () => current().modulesDir;

/** Start a command in its own process group, so stopping it stops its children too. */
function start(command: string, args: string[], env: Record<string, string>, cwd?: string) {
  return spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'ignore',
    detached: true,
  });
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve();
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
      resolve();
    }, 8_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function waitFor(url: string, child: ChildProcess, what: string) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${what} exited before it was ready`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${what} did not answer at ${url} within 90 s`);
}

type StorageState = Exclude<BrowserContextOptions['storageState'], string | undefined>;

export const test = base.extend<
  { baseURL: string; storageState: BrowserContextOptions['storageState'] },
  { servers: WorkerServers; signedIn: StorageState }
>({
  // Started once per worker, before its first test, and stopped after its last.
  servers: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures it needs from this pattern.
    async ({}, use, workerInfo) => {
      const servers = serversFor(workerInfo.parallelIndex);
      mkdirSync(servers.dataDir, { recursive: true });
      mkdirSync(servers.modulesDir, { recursive: true });
      const comfy = `http://127.0.0.1:${servers.comfy}`;
      const mock = start(
        'npx',
        ['tsx', 'src/mock/run.ts'],
        {
          MOCK_PORT: String(servers.comfy),
          MOCK_LLAMA_PORT: String(servers.llama),
          MOCK_STEP_MS: '40',
        },
        'server',
      );
      const latent = start('node', ['scripts/launcher.mjs'], {
        PORT: String(servers.latent),
        COMFY_URL: comfy,
        /*
         * Civitai, as far as the model library is concerned. Pointed at the
         * mock so the suite never depends on a public site being up — and the
         * image origin separately, because the proxy's allowlist is the whole
         * security of that route and must not be widened by the base URL.
         */
        LATENT_CIVITAI_BASE: `${comfy}/civitai`,
        LATENT_CIVITAI_IMAGE_ORIGIN: comfy,
        LATENT_DATA_DIR: servers.dataDir,
        // The portable settings files, inside the test data directory too.
        LATENT_STATE_DIR: servers.dataDir,
        LATENT_MODULES_DIR: servers.modulesDir,
        LOG_LEVEL: 'warn',
        // A fixed password, so the suite logs in deterministically. The
        // first-run claim flow is covered by the integration tests.
        LATENT_PASSWORD: 'e2e-password',
        LATENT_TERMINAL: '1',
      });
      try {
        await waitFor(`${comfy}/system_stats`, mock, 'The mock ComfyUI');
        await waitFor(`http://127.0.0.1:${servers.latent}/api/status`, latent, 'Latent');
        await use(servers);
      } finally {
        await Promise.all([stop(latent), stop(mock)]);
      }
    },
    { scope: 'worker', auto: true, timeout: 120_000 },
  ],
  /*
   * Signed in once per worker, and every page starts with that session.
   *
   * Typing the password into the login screen cost every test a round trip
   * and a render it was not about. The cookie stays good until the password
   * changes, which no test does; `signIn` still copes with the login screen
   * for a test that starts without it.
   */
  signedIn: [
    async ({ servers }, use) => {
      const ctx = await request.newContext({ baseURL: `http://127.0.0.1:${servers.latent}` });
      const response = await ctx.post('/api/auth/login', { data: { password: 'e2e-password' } });
      if (!response.ok()) throw new Error(`Could not sign in: ${response.status()}`);
      const state = await ctx.storageState();
      await ctx.dispose();
      await use(state);
    },
    { scope: 'worker' },
  ],
  storageState: async ({ signedIn }, use) => {
    await use(signedIn);
  },
  // Pages open on this worker's Latent.
  baseURL: async ({ servers }, use) => {
    await use(`http://127.0.0.1:${servers.latent}`);
  },
});

export { expect };
