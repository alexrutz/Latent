import { inflateRawSync } from 'node:zlib';

/**
 * Reading a zip, enough to unpack a module: stored and deflated entries.
 *
 * A module zip is a folder an AI packed, a few files of text and pictures.
 * Rather than a dependency for that, the format's own table of contents (the
 * central directory at the end) is read, and each entry inflated with Node's
 * zlib. Limits keep a strange file from becoming a large one: a few thousand
 * entries, a few hundred megabytes unpacked, and no names that climb out of
 * the folder they are unpacked into.
 */

export interface ZipEntry {
  /** With `/`, never absolute, never with `..`. */
  name: string;
  data: Buffer;
}

export class ZipError extends Error {
  override name = 'ZipError';
}

const MAX_ENTRIES = 5000;
const MAX_TOTAL = 512 * 1024 * 1024;

export function readZip(buffer: Buffer): ZipEntry[] {
  // The end-of-central-directory record: 22 bytes plus a comment of up to 64 KB.
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError('That is not a zip file (no table of contents at its end).');

  const count = buffer.readUInt16LE(end + 10);
  const directoryOffset = buffer.readUInt32LE(end + 16);
  if (count > MAX_ENTRIES)
    throw new ZipError(`The zip has ${count} files; at most ${MAX_ENTRIES}.`);

  const entries: ZipEntry[] = [];
  let offset = directoryOffset;
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new ZipError('The zip’s table of contents is damaged.');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const rawName = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    const name = rawName.replace(/\\/g, '/');
    if (name.endsWith('/')) continue; // a folder: made when a file inside it is written
    if (
      name.startsWith('/') ||
      /^[a-zA-Z]:/.test(name) ||
      name.split('/').some((part) => part === '..' || part === '')
    ) {
      throw new ZipError(`The zip holds "${rawName}", a path that would leave the folder.`);
    }
    if (name.startsWith('__MACOSX/') || name.split('/').pop() === '.DS_Store') continue;

    total += size;
    if (total > MAX_TOTAL) throw new ZipError('The zip unpacks to more than 512 MB.');

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new ZipError(`The zip’s entry for "${name}" is damaged.`);
    }
    const localName = buffer.readUInt16LE(localOffset + 26);
    const localExtra = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const packed = buffer.subarray(start, start + compressedSize);

    let data: Buffer;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) });
    else throw new ZipError(`"${name}" is packed in a way this cannot read (method ${method}).`);
    if (data.length !== size) throw new ZipError(`"${name}" did not unpack to its stated size.`);
    entries.push({ name, data });
  }
  return entries;
}

/**
 * A module zip usually holds the module folder itself (`my-module/…`) rather
 * than its contents. When every entry shares one top folder, it is dropped.
 */
export function stripCommonFolder(entries: ZipEntry[]): ZipEntry[] {
  const first = entries[0]?.name.split('/')[0];
  if (!first || entries.some((entry) => !entry.name.startsWith(`${first}/`))) return entries;
  return entries.map((entry) => ({ ...entry, name: entry.name.slice(first.length + 1) }));
}
