import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';

import { Archive } from './archive.js';
import { Auth } from './auth.js';
import { ThumbnailCache, ViewRenderer } from './images/thumbnails.js';
import { Importer } from './importer.js';
import { InputLibrary } from './inputLibrary.js';
import { PasswordGate } from './gate.js';
import { Taste } from './taste.js';
import { readBuiltCommit, RESTART_EXIT_CODE, Updater } from './update.js';
import { Vault } from './vault.js';
import { plainConnection, type ConnectionConfig } from './comfy/connection.js';
import { loadConfig, projectRoot, type Config } from './config.js';
import { Store } from './db.js';
import { Orchestrator } from './orchestrator.js';
import { StateFiles } from './statefile.js';
import { Endless } from './endless.js';
import { StudyRunner } from './study.js';
import { Supervisor } from './supervisor.js';
import { Sweeper } from './sweeper.js';
import { WorkflowScanner } from './workflowScan.js';
import { registerBrowseRoutes } from './routes/browse.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerConnectionRoutes, toConfig } from './routes/connections.js';
import type { AppContext } from './routes/context.js';
import { registerGalleryRoutes } from './routes/gallery.js';
import { registerFavoriteRoutes } from './routes/favorites.js';
import { registerGenerateRoutes } from './routes/generate.js';
import { registerImportRoutes } from './routes/import.js';
import { registerInputImageRoutes } from './routes/inputImages.js';
import { registerLayoutRoutes } from './routes/layouts.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerStudyRoutes } from './routes/studies.js';
import { registerUpdateRoutes } from './routes/update.js';
import { registerPromptBlockRoutes } from './routes/promptBlocks.js';
import { registerPresetRoutes } from './routes/presets.js';
import { registerQueueRoutes } from './routes/queue.js';
import { registerModelRoutes } from './routes/models.js';
import { registerSupervisorRoutes } from './routes/supervisor.js';
import { registerScriptRoutes } from './routes/scripts.js';
import { registerCutRoutes } from './routes/cut.js';
import { registerDuplicateRoutes } from './routes/duplicates.js';
import { registerModuleRoutes, SIGNED_V1_PATHS } from './routes/modules.js';
import { guardV1 } from './modules/access.js';
import { ModuleRegistry } from './modules/registry.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerSystemPromptRoutes } from './routes/systemPrompts.js';
import { registerTasteRoutes } from './routes/taste.js';
import { registerWorkflowRoutes } from './routes/workflows.js';
import { attachTerminal } from './terminal.js';

/** Routes reachable before logging in. */
const PUBLIC_API_PATHS = new Set([
  '/api/status',
  // What this server is and how to sign in. A client that has no credential
  // yet has to be able to ask, and the answer says nothing about the machine.
  '/api/app',
  '/api/auth/login',
  '/api/auth/logout',
  // The claim endpoint has to be reachable by definition; it refuses once a
  // password exists, so it cannot be used to take over a configured server.
  '/api/auth/setup',
]);

/**
 * A raw request path, without its query, decoded the way the router decodes it.
 *
 * Only the fallback for a request no route matched. A path that will not decode
 * — a stray `%` — is returned as it arrived: it cannot have matched a route
 * either, and guarding the raw text is the safe reading of it.
 */
function decodedPath(url: string): string {
  const raw = url.split('?')[0] ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Decide which ComfyUI to talk to at boot.
 *
 * A fresh install seeds a preset from `COMFY_URL`, so an existing v1 deployment
 * keeps working with no configuration. After that the stored active connection
 * wins — the environment variable is only ever a starting point.
 */
function resolveConnection(store: Store, config: Config, app: FastifyInstance): ConnectionConfig {
  const active = store.getActiveConnection();
  if (active) return toConfig(active);

  if (store.countConnections('comfy') === 0) {
    const id = randomUUID();
    store.insertConnection(id, { name: 'Default', url: config.comfyUrl, authMode: 'none' });
    store.activateConnection(id);
    app.log.info(`Seeded the first connection from COMFY_URL (${config.comfyUrl})`);
    const seeded = store.getConnectionWithSecret(id);
    if (seeded) return toConfig(seeded);
  }

  // Connections exist but none is active (someone deleted the active one
  // directly in the database). Fall back rather than starting up broken.
  const first = store.listConnections().find((connection) => connection.kind === 'comfy');
  if (first) {
    store.activateConnection(first.id);
    const restored = store.getConnectionWithSecret(first.id);
    if (restored) return toConfig(restored);
  }
  return plainConnection(config.comfyUrl);
}

export interface BuiltApp {
  app: FastifyInstance;
  ctx: AppContext;
  config: Config;
}

export interface BuildHooks {
  /**
   * How the process ends for a restart. `process.exit` normally; a test
   * passes its own, so pressing Restart does not end the test run.
   */
  exit?: (code: number) => void;
}

export async function buildApp(
  overrides: Partial<Config> = {},
  hooks: BuildHooks = {},
): Promise<BuiltApp> {
  const config = { ...loadConfig(), ...overrides };

  /*
   * An explicitly placed data directory is self-contained.
   *
   * The settings files normally live a directory above the project so they
   * survive it being deleted — but a caller that has pointed the database
   * somewhere specific (a test, an embedded use) means "keep everything here",
   * and writing outside that would leak state between runs.
   */
  if (overrides.dataDir && !overrides.stateDir) config.stateDir = overrides.dataDir;
  // The same for the module folder: a test's modules stay in the test's folder.
  if (overrides.dataDir && !overrides.modulesDir) {
    config.modulesDir = join(overrides.dataDir, 'modules');
  }
  /*
   * …and that has to include the archive, which `loadConfig` derived from the
   * *default* data directory before the override was seen. Leaving it behind
   * put every caller's images in one shared folder — and because archive paths
   * are content-addressed, one run would then find another run's file already
   * at its path, keep it, and store a row pointing at bytes encrypted under a
   * key it does not have.
   */
  if (overrides.dataDir && !overrides.archiveDir) {
    config.archiveDir = resolve(overrides.dataDir, 'archive');
  }
  // `loadConfig` only creates the directory it derived itself.
  mkdirSync(config.dataDir, { recursive: true });

  const app = Fastify({
    logger: { level: config.logLevel },
    // Phones on a slow link uploading a 40 MB photo need generous timeouts.
    bodyLimit: 96 * 1024 * 1024,
  });

  const store = new Store(config.dbPath);
  const auth = new Auth(store, config.password);
  const vault = new Vault(store);
  const archive = new Archive(config.archiveDir, store, vault);
  const importer = new Importer(store, archive);
  const taste = new Taste(store, vault);
  /*
   * A book of passes each, rather than one shared between them.
   *
   * Closing the notes revokes every pass in that book, which is right for the
   * notes and would be the wrong thing entirely for an update three minutes
   * into `npm install` — it would lock the screen out of watching the thing it
   * started.
   */
  const tasteGate = new PasswordGate();
  const updateGate = new PasswordGate();
  const updater = new Updater({
    cwd: projectRoot,
    log: app.log,
    // Beside the compiled server; absent when running from source.
    builtCommit: readBuiltCommit(new URL('./build-info.json', import.meta.url)),
  });
  const inputs = new InputLibrary(store);
  const sweeper = new Sweeper(store, archive, app.log);
  /*
   * Before anything reads the database: a fresh install with settings files
   * next to it should come up already configured, including the connection the
   * orchestrator is about to be built around.
   */
  const stateFiles = new StateFiles(store, config.stateDir, app.log);
  /*
   * With the password in the environment the files can be read straight away.
   * Without it they stay sealed until somebody signs in — except for files
   * written before they were encrypted, which `restore` still reads so an
   * upgraded install comes up configured rather than blank.
   */
  if (config.password) stateFiles.unlock(config.password);
  else stateFiles.restore();

  /*
   * After the files have been read, so a restored `chat.baseUrl` is carried
   * across too rather than only one that was already in this database.
   */
  store.migrateChatSettings(randomUUID);

  const orchestrator = new Orchestrator(store, resolveConnection(store, config, app), app.log);
  const workflowScanner = new WorkflowScanner(store, orchestrator, stateFiles);
  // The context is built below and the runner needs it, so it is handed a
  // getter rather than the object — a cycle broken by a closure, not a cast.
  const endless = new Endless(store, orchestrator, () => ctx, app.log);
  const studyRunner = new StudyRunner(store, orchestrator, app.log);
  /*
   * The other processes on this machine.
   *
   * Built here and started below, after the routes: nothing it launches can be
   * managed until there is an API to manage it with, and a ComfyUI started
   * during boot that Latent then failed to finish booting around would be a
   * process with no parent that knows about it.
   */
  const supervisor = new Supervisor(store, app.log);
  /*
   * The runner has to hear about every run that settles, not only its own: it
   * is how a shot moves from queued to done, and how the last shot of a study
   * turns the study over to its rating phase. Filtering to study runs happens
   * inside, where the shot lookup already is.
   */
  orchestrator.onSettled((generationId, ok) => studyRunner.onGenerationSettled(generationId, ok));

  // With the password fixed in the environment there is nobody to wait for, so
  // the archive can be unsealed at boot. Otherwise it stays locked until the
  // first sign-in.
  if (config.password) vault.unlock(config.password);

  const ctx: AppContext = {
    config,
    store,
    orchestrator,
    auth,
    archive,
    vault,
    taste,
    tasteGate,
    updater,
    updateGate,
    importer,
    inputs,
    stateFiles,
    sweeper,
    workflowScanner,
    endless,
    studyRunner,
    supervisor,
    thumbnails: new ThumbnailCache(),
    views: new ViewRenderer(),
  };

  /*
   * Treat an empty JSON body as `{}`.
   *
   * Fastify's default parser rejects `content-type: application/json` with no
   * body outright, which turns every bodyless POST (`/activate`, `/interrupt`)
   * and DELETE into a 400 for any client that sets the header unconditionally —
   * which most HTTP helpers do.
   */
  app.addContentTypeParser<string>(
    'application/json',
    { parseAs: 'string' },
    (_request, body, done) => {
      if (body === undefined || body === null || body === '') {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body));
      } catch {
        const error = new Error('Invalid JSON body') as Error & { statusCode?: number };
        error.statusCode = 400;
        done(error, undefined);
      }
    },
  );

  await app.register(fastifyCookie);
  await app.register(fastifyMultipart);
  await app.register(fastifyWebsocket);

  /*
   * The session check, keyed to the route the router actually matched.
   *
   * It used to read `request.url`, the path exactly as the client sent it, and
   * guard whatever began with the text `/api/`. The router does not route on
   * that text: it percent-decodes the path first. So `/%61pi/settings` failed
   * the prefix test, skipped the check, and was then routed to
   * `/api/settings` like any other request — every route behind the login,
   * the supervisor that starts processes included, answered anyone who knew
   * to spell one letter in hex.
   *
   * `routeOptions.url` is the template of the route that was matched (`/api/
   * favorites/:id`), decided after the router's own decoding, so this check and
   * the router cannot disagree about which path was asked for whatever the
   * client does to the spelling. It is also what the public list is compared
   * against, which keeps `/api/status` reachable however it is spelled.
   *
   * A request that matched nothing has no route to protect — it ends in the
   * not-found handler — but rather than trust that, it falls back to the
   * decoded path, so a request this cannot classify is guarded, not waved
   * through.
   */
  /*
   * Modules, from the folders Latent is pointed at: its own next to the data
   * folder, and the ones added in Settings. `/api/v1`, which modules and API
   * keys use, has a gate of its own: a key works there and nowhere else.
   */
  const modules = new ModuleRegistry({
    builtInFolder: config.modulesDir,
    unpackDir: join(config.dataDir, 'modules-unpacked'),
    folders: () => store.moduleFolders(),
    enabled: (id) => store.moduleEnabled(id),
    log: (message) => app.log.info(message),
  });
  const v1Guard = guardV1(ctx, modules);

  app.addHook('onRequest', async (request, reply) => {
    const path = request.routeOptions.url ?? decodedPath(request.url);
    if (!path.startsWith('/api/')) return;
    if (PUBLIC_API_PATHS.has(path)) return;
    if (path === '/api/v1' || path.startsWith('/api/v1/')) {
      // A file's address is signed: the page that shows it carries no sign-in.
      if (SIGNED_V1_PATHS.has(path)) return;
      await v1Guard(request, reply);
      return;
    }
    await auth.guard(request, reply);
  });

  const chatEngine = registerChatRoutes(app, ctx);
  /*
   * Restarting: the same for the Restart button and for an installed update.
   *
   * The services running now are written down first, because closing stops
   * every one of them (see the onClose hook) and the next process should bring
   * them back. Then a clean close, and the exit code that asks whatever runs
   * Latent (its launcher, pm2, systemd, Docker) to start it again.
   */
  const restartLatent = async () => {
    app.log.warn('Restarting Latent.');
    store.setResumeServices(supervisor.runningServiceIds());
    await app.close();
    (hooks.exit ?? ((code: number) => process.exit(code)))(RESTART_EXIT_CODE);
  };

  registerSystemRoutes(app, ctx, { restart: restartLatent });
  registerModelRoutes(app, ctx);
  registerConnectionRoutes(app, ctx);
  registerWorkflowRoutes(app, ctx);
  registerPresetRoutes(app, ctx);
  registerLayoutRoutes(app, ctx);
  registerGenerateRoutes(app, ctx);
  registerQueueRoutes(app, ctx);
  registerGalleryRoutes(app, ctx);
  registerFavoriteRoutes(app, ctx);
  registerPromptBlockRoutes(app, ctx);
  registerTasteRoutes(app, ctx);
  registerSystemPromptRoutes(app, ctx);
  registerImportRoutes(app, ctx);
  registerInputImageRoutes(app, ctx);
  registerBrowseRoutes(app, ctx);
  registerMediaRoutes(app, ctx);
  registerStudyRoutes(app, ctx);
  registerSupervisorRoutes(app, ctx);
  registerScriptRoutes(app, ctx);
  registerCutRoutes(app, ctx);
  registerDuplicateRoutes(app, ctx);
  registerModuleRoutes(app, ctx, modules);
  modules.start();

  /**
   * Installing a new version, when the routes are wanted at all.
   *
   * On by default, unlike the terminal: this runs `git` and `npm` against the
   * remote the checkout already points at and cannot be aimed anywhere else
   * from outside, and running it needs the password a second time regardless.
   * `LATENT_UPDATE=0` removes it for anyone who would rather it did not exist.
   */
  if (config.updateEnabled) registerUpdateRoutes(app, ctx, { restart: restartLatent });

  /**
   * The shell. Registered only when explicitly enabled — a route that does not
   * exist cannot be reached by a stolen session cookie.
   */
  if (config.terminalEnabled) {
    app.log.warn('LATENT_TERMINAL is on: anyone who logs in gets a shell on this machine.');
    app.get('/api/terminal/ws', { websocket: true }, (socket, request) => {
      if (!auth.isAuthenticated(request)) {
        socket.close(4401, 'Authentication required');
        return;
      }
      void attachTerminal(socket, app.log);
    });
  }

  /** Drop archived copies of images nobody rated. */
  app.post('/api/archive/prune', async () => ({ removed: await archive.pruneUnrated() }));

  /**
   * The live event stream.
   *
   * Every connected device receives the same events; a `snapshot` is sent
   * immediately on connect so a phone waking from sleep is correct at once,
   * without replaying anything it missed.
   */
  app.get('/api/ws', { websocket: true }, (socket, request) => {
    // The onRequest hook already rejects an unauthenticated upgrade with a 401
    // during the handshake. This is defence in depth: if `/api/ws` were ever
    // added to PUBLIC_API_PATHS, the live stream must still stay private.
    if (!auth.isAuthenticated(request)) {
      socket.close(4401, 'Authentication required');
      return;
    }
    orchestrator.attachClient(socket);
  });

  await registerWebApp(app, config);

  app.addHook('onClose', async () => {
    modules.stop();
    /*
     * Before anything else: a child process outlives the parent that started it
     * unless the parent says otherwise, and a ComfyUI left holding a GPU with
     * nothing to stop it is the one failure of this whole module that somebody
     * would have to fix with Task Manager.
     */
    supervisor.stopAll();
    await orchestrator.stop();
    stateFiles.stop();
    endless.stop();
    studyRunner.pause();
    sweeper.stop();
    // Before the store closes: a run mid-step would otherwise reach for a
    // database that has gone. Its state stays as it is, so the next process
    // picks it up where this one left it.
    chatEngine.close();
    vault.lock();
    tasteGate.revokeAll();
    updateGate.revokeAll();
    store.close();
  });

  orchestrator.start();
  stateFiles.start();
  sweeper.start();
  /*
   * Pick up any conversation that was mid-something when this process stopped.
   *
   * A restart is indistinguishable from a crash from the database's side, and a
   * wandering run that quietly ends because the server was updated is exactly
   * the kind of unreliability this module was rebuilt to remove.
   */
  chatEngine.resume();
  /*
   * And anything that asked to come up with Latent.
   *
   * Last, and only for the services that opted in — see `blankConfig` for why
   * that is off by default. A supervisor that started processes on a machine
   * because it happened to be installed there would be a nasty surprise; one
   * that brings back the two you told it to is the point.
   */
  supervisor.startAutomatic(store.takeResumeServices());

  return { app, ctx, config };
}

/**
 * Serve the built PWA, falling back to `index.html` for client-side routes.
 * In development Vite serves the app instead and this is skipped.
 */
async function registerWebApp(app: FastifyInstance, config: Config): Promise<void> {
  const indexPath = join(config.webDir, 'index.html');
  if (!existsSync(indexPath)) {
    app.log.warn(
      `No built web app at ${config.webDir} — run "npm run build" (in development, use the Vite dev server).`,
    );
    return;
  }

  await app.register(fastifyStatic, { root: config.webDir, wildcard: false });

  app.setNotFoundHandler((request, reply) => {
    if (request.method !== 'GET' || request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.sendFile('index.html');
  });
}
