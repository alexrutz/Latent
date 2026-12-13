import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { checkManifest, checkSources, MODULE_MANIFEST } from '@latent/shared';

import { projectRoot } from '../config.js';
import { readZip, stripCommonFolder, ZipError } from './zip.js';

const kit = join(projectRoot, 'modules-kit');

function filesOf(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else found.push(relative(root, path).split(sep).join('/'));
    }
  };
  walk(root);
  return found;
}

describe('the module kit', () => {
  const examples = readdirSync(join(kit, 'examples'));

  it.each(examples)('ships %s as a module that loads without a word of complaint', (name) => {
    const root = join(kit, 'examples', name);
    const files = filesOf(root);
    const { manifest, problems } = checkManifest(
      JSON.parse(readFileSync(join(root, MODULE_MANIFEST), 'utf8')),
      new Set(files),
    );
    expect(problems).toEqual([]);
    expect(manifest?.id).toBe(name);
    const sources = files
      .filter((file) => /\.(html|js)$/.test(file))
      .map((file) => ({ path: file, text: readFileSync(join(root, file), 'utf8') }));
    expect(checkSources(sources)).toEqual([]);
  });

  it('has the guide, the SDK and its types, and the OpenClaw skill', () => {
    const files = filesOf(kit);
    expect(files).toEqual(
      expect.arrayContaining([
        'MODULES.md',
        'latent-sdk.js',
        'latent-sdk.d.ts',
        'openclaw-skill/latent-modules/SKILL.md',
      ]),
    );
    // Every call the SDK offers is in the types, so an AI reading them knows it exists.
    const sdk = readFileSync(join(kit, 'latent-sdk.js'), 'utf8');
    const types = readFileSync(join(kit, 'latent-sdk.d.ts'), 'utf8');
    for (const method of sdk.matchAll(/call\('([a-z]+)\.([a-zA-Z]+)'/g)) {
      expect(types).toContain(`${method[2]}(`);
    }
    const skill = readFileSync(join(kit, 'openclaw-skill/latent-modules/SKILL.md'), 'utf8');
    const description = /^description: (.+)$/m.exec(skill)?.[1] ?? '';
    // OpenClaw asks for one line under 160 characters.
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThan(160);
    expect(skill).toMatch(/^name: latent-modules$/m);
  });
});

/** A zip, the way an archiver writes one: deflated entries and a table at the end. */
function zipOf(entries: Record<string, string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text);
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('reading a module zip', () => {
  it('unpacks deflated and stored entries, and drops the folder they share', () => {
    const entries = stripCommonFolder(
      readZip(zipOf({ 'mod/latent-module.json': '{"id":"x"}', 'mod/js/app.js': 'go()' })),
    );
    expect(entries.map((entry) => [entry.name, entry.data.toString()])).toEqual([
      ['latent-module.json', '{"id":"x"}'],
      ['js/app.js', 'go()'],
    ]);
    expect(readZip(zipOf({ 'a.txt': 'plain' }, false))[0]?.data.toString()).toBe('plain');
  });

  it('refuses a path that would leave the folder it is unpacked into', () => {
    for (const name of ['../evil.js', '/etc/passwd', 'C:/Windows/x', 'a/../../b']) {
      expect(() => readZip(zipOf({ [name]: 'x' }))).toThrow(ZipError);
    }
  });

  it('says plainly when a file is not a zip', () => {
    expect(() => readZip(Buffer.from('not a zip at all'))).toThrow(/not a zip/);
  });
});
