import type { artifactSubmitted } from '@vibench/prompts';
import type { Ctx } from '../context.ts';
import { artifactRelativePath, baseName } from './paths.ts';
import { localReferences } from './references.ts';

interface FileSnapshot {
  path: string;
  name: string;
  bytes: Uint8Array;
  size: number;
  sha256: string;
}

type Skipped = NonNullable<Parameters<typeof artifactSubmitted>[3]>;
export interface Snapshot extends FileSnapshot {
  files: FileSnapshot[];
  skipped: Skipped;
  bundleSize: number;
  bundleSha256: string | null;
}

function references(file: FileSnapshot) {
  if (!/\.(html?|md|markdown|css)$/i.test(file.name) || file.bytes.includes(0)) return [];
  return localReferences(file.name, new TextDecoder().decode(file.bytes));
}

async function digest(main: FileSnapshot, files: FileSnapshot[]) {
  const members = files.map(({ path, sha256 }) => [path, sha256]);
  const data = JSON.stringify([main.sha256, members]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Read direct links first, then links from those documents. All paths are relative to the main file. */
export async function readBundle(ctx: Ctx, deviceId: string, deadline: number, main: FileSnapshot): Promise<Snapshot> {
  const files: FileSnapshot[] = [];
  const skipped: Skipped = [];
  let size = main.size;
  const root = main.path.slice(0, main.path.lastIndexOf('/') + 1);
  const seen = new Set([main.name]);
  const queue = /\.(html?|md|markdown)$/i.test(main.name) ? [main] : [];
  let limit: 'too_large' | 'too_many' | undefined;
  for (const source of queue) {
    for (const ref of references(source)) {
      const path = artifactRelativePath(main.path, source.path, ref);
      if (path === null) {
        const dir = source.path.slice(root.length, source.path.lastIndexOf('/') + 1);
        skipped.push({ path: dir + ref, reason: 'outside' });
        continue;
      }
      if (seen.has(path)) continue;
      seen.add(path);
      const maxBytes = ctx.limits.artifactBundleMaxBytes - size;
      const deadlineMs = deadline - Date.parse(ctx.now());
      if (files.length + 1 >= ctx.limits.artifactBundleMaxFiles) limit = 'too_many';
      if (maxBytes <= 0) limit = 'too_large';
      if (limit || deadlineMs <= 0) {
        skipped.push({ path, reason: limit ?? 'timeout' });
        continue;
      }
      const result = await ctx.files
        .readFile(deviceId, root + path, { maxBytes, deadlineMs })
        .catch(() => ({ ok: false, error: { code: 'unreadable' } }) as const);
      if (!result.ok) {
        const code = result.error.code;
        if (code === 'too_large') limit = code;
        const reason =
          code === 'path_not_found' ||
          code === 'not_a_file' ||
          code === 'changed' ||
          code === 'timeout' ||
          code === 'too_large'
            ? code
            : 'unreadable';
        skipped.push({ path: source === main ? ref : path, reason });
        continue;
      }
      const file = { ...result.value, name: baseName(path), path };
      files.push(file);
      size += file.size;
      if (source === main) queue.push({ ...file, path: root + path });
    }
  }
  return { ...main, files, skipped, bundleSize: size, bundleSha256: files.length ? await digest(main, files) : null };
}
