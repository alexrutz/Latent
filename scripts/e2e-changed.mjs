#!/usr/bin/env node
/**
 * Run the e2e spec files a change can reach, rather than all of them.
 *
 *   npm run e2e:changed               # against origin/main, plus uncommitted work
 *   npm run e2e:changed -- HEAD~3     # against some other base
 *   npm run e2e:changed -- --list     # only say which files it would run
 *
 * The suite is split by area (e2e/<area>.spec.ts), and a changed file maps to
 * the areas whose screens it draws or whose routes it serves. Anything it
 * cannot place — shared code, the server's core, the test support, a file no
 * rule names — runs the whole suite, because a guess that skips the one test
 * that would have caught it is worse than a slow run. Before a push the full
 * suite is still the rule; this is for the loop in between.
 *
 * Remaining arguments after the base go to Playwright as they are.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const ALL = 'ALL';

/** First match wins. A path no rule matches runs everything. */
const RULES = [
  // Never reach the browser.
  [/\.(md|txt)$|^docs\/|^comfyllama\/|^kit\/|\.test\.(ts|mjs)$|^server\/src\/mock\/fixtures/, []],
  // A spec file runs itself; the support files run everything.
  [/^e2e\/support\//, ALL],
  [/^e2e\/([\w-]+)\.spec\.ts$/, (match) => [match[1]]],
  [
    /^playwright\.config\.ts$|^package(-lock)?\.json$|^shared\/|^scripts\/(launcher|build-info)/,
    ALL,
  ],

  // Chat, its tools and the notes it reads.
  [/Chat|state\/chat|chat\/|ToolDialog|Taste|taste|Wander|systemPrompts|Markdown/, ['chat']],
  [/VideoBoard|ChatScreen|state\/chat|chat\/|FolderImagePicker|routes\/generate/, ['video-chat']],
  [/ScriptWriter|routes\/scripts/, ['script-writer']],
  [/Study|study|Variation/, ['studies']],
  [/Supervisor|supervisor/, ['supervisor']],
  [/Module|modules/, ['modules']],
  [/Cut|cut\.ts|ClipStill/, ['media']],
  [
    /Duplicates|duplicates|CompareWipe|ImageViewer|ViewerWithActions|Gallery|gallery|Favorites|favorites|ThumbGrid|DayDivider|WipeMedia|wipe|RatingStars/,
    ['gallery'],
  ],
  [/PromptBuilder|BlocksScreen|promptBlocks|AlwaysBlocks/, ['gallery', 'generate']],
  [
    /Reference|reference|FolderImagePicker|InputImagePicker|inputImages|inputLibrary|browse/,
    ['references', 'generate'],
  ],
  [/ImageEditor|LoraEditor|ModelsScreen|models|civitai/, ['generate', 'gallery']],
  [
    /Generate|ParamControl|ParamOverlay|PointLine|NumericInput|FieldArrangement|FormPreview|WorkflowSteps|BatchBar|LiveBar|LivePreview|Queue|queue|endless|routes\/generate|routes\/workflows|formSchema|workflowScan|workflowSource|importer|routes\/import|presets/,
    ['generate'],
  ],
  [/SideRail|Dock|KeyMap|layouts/, ['layouts']],
  [
    /PrivacyCover|RestartLatent|UpdateSoftware|update|BottomTabs|Settings|Login|Setup|UnlockArchive|Monitor|monitor|Terminal|terminal|Connections|connections|design|theme|routes\/system/,
    ['shell'],
  ],
];

function changedFiles(base) {
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean);
  const committed = git('diff', '--name-only', `${base}...HEAD`);
  const working = git('diff', '--name-only', 'HEAD');
  const untracked = git('ls-files', '--others', '--exclude-standard');
  return [...new Set([...committed, ...working, ...untracked])];
}

export function areasFor(files) {
  const areas = new Set();
  for (const file of files) {
    const rule = RULES.find(([pattern]) => pattern.test(file));
    if (!rule) {
      // Server and web code nobody has placed: everything.
      if (/^(web|server)\//.test(file)) return { all: true, reason: file };
      continue;
    }
    const [pattern, target] = rule;
    if (target === ALL) return { all: true, reason: file };
    const list = typeof target === 'function' ? target(file.match(pattern)) : target;
    for (const area of list) areas.add(area);
  }
  return { all: false, areas: [...areas].sort() };
}

function main() {
  const args = process.argv.slice(2);
  const listOnly = args.includes('--list');
  const rest = args.filter((arg) => arg !== '--list');
  const base = rest[0] && !rest[0].startsWith('-') ? rest.shift() : 'origin/main';

  const files = changedFiles(base);
  const picked = areasFor(files);

  let specs;
  if (picked.all) {
    console.log(`Running the whole suite: ${picked.reason} could reach any of it.`);
    specs = [];
  } else {
    specs = picked.areas.map((area) => `e2e/${area}.spec.ts`).filter((spec) => existsSync(spec));
    if (specs.length === 0) {
      console.log('Nothing changed that the e2e suite covers.');
      return;
    }
    console.log(`Running ${specs.join(', ')}`);
  }
  if (listOnly) return;

  const run = spawnSync('npx', ['playwright', 'test', ...specs, ...rest], { stdio: 'inherit' });
  process.exit(run.status ?? 1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
