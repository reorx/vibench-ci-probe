// The second stage of a package: signing the compiled files (unsigned.ts), writing build.json, and packing a
// reproducible tar.gz with its release.json. This is the only stage that needs the Developer ID certificate, so it
// uses Node's built-ins, /usr/bin/codesign and /usr/bin/tar and nothing else: no dependency, no git, and no program
// out of the package is run (kb/docs/deployment.md「构建发布包」).
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { makePublicOutputDirectory } from '../public-artifacts.ts';
import {
  archiveName,
  CHANNELS,
  contentIdOf,
  hashFiles,
  isSemver,
  listFiles,
  releaseFileFor,
  sha256File,
  type BuildManifest,
  type Channel,
  type ReleaseManifest,
} from './manifest.ts';
import { signBinaries } from './sign.ts';
import { checkUnsigned, readUnsigned, unsignedPackage } from './unsigned.ts';

export interface PackageOptions {
  /** The folder the compile stage made. It stays as it is. */
  unsigned: string;
  /** The folder the tar and release.json go to. */
  out: string;
  version: string;
  channel: Channel;
  /** Signs the App and the two binaries with this identity (VIBENCH_CODESIGN_IDENTITY); without it they stay ad-hoc. */
  signIdentity?: string;
  /** The codesign to run; tests give a fake one. */
  codesign?: string;
  /** Default: the one next to this file. */
  appEntitlements?: string;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface BuildResult {
  archive: string;
  release: string;
  version: string;
  channel: Channel;
  build: string;
  contentId: string;
  sha256: string;
  size: number;
  signed: string | null;
  testOnly: boolean;
}

/** What a package may be called, given what is known of its commit. Checked before any work. */
export function checkVersion(
  { version, channel, signIdentity }: Pick<PackageOptions, 'version' | 'channel' | 'signIdentity'>,
  commit: { tags: string[]; testOnly?: boolean },
): void {
  if (!CHANNELS.includes(channel)) throw new Error(`--channel must be local, nightly or stable: ${channel}`);
  if (channel !== 'local' && !signIdentity)
    throw new Error(`a ${channel} build is published: set VIBENCH_CODESIGN_IDENTITY to sign it`);
  if (!isSemver(version)) throw new Error(`--version must be a semantic version (semver.org): ${version}`);
  if (channel !== 'stable') return;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`a stable --version is X.Y.Z: ${version}`);
  if (commit.testOnly) throw new Error('a stable build cannot have a --test-break');
  if (!commit.tags.includes('v' + version))
    throw new Error(`a stable build is made from its public tag: v${version} is not on this commit`);
}

/** Where a package goes in `out`. Throws when one of that version is there already. */
export function newArchive(out: string, version: string): string {
  const archive = join(out, archiveName(version));
  for (const path of [archive, releaseFileFor(archive)])
    if (existsSync(path)) throw new Error(`${path} is already there: build another --version, or remove it first`);
  return archive;
}

/** Puts a finished tar and its release.json at `archive`, which has all of it or is not there. */
export function placeArchive(from: string, archive: string): void {
  const partial = `${archive}.partial`;
  try {
    copyFileSync(from, partial, constants.COPYFILE_FICLONE);
    chmodSync(partial, 0o644);
    copyFileSync(releaseFileFor(from), releaseFileFor(archive));
    chmodSync(releaseFileFor(archive), 0o644);
    renameSync(partial, archive);
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Same modes and times for the same content, so that the same tree makes the same tar. */
function normalize(root: string, time: number): void {
  for (const path of listFiles(root)) {
    const file = join(root, path);
    chmodSync(file, statSync(file).mode & 0o111 ? 0o755 : 0o644);
    utimesSync(file, time, time);
  }
}

/**
 * The tar.gz of exactly `paths` under `root`, the same bytes for the same files: ustar, in the given order, no
 * owner names or extended attributes (no com.apple.* either), times as normalize() left them, and gzip without a
 * name or time in its header.
 */
async function pack(root: string, paths: string[], archive: string, scratch: string): Promise<void> {
  const list = join(scratch, 'files.txt');
  writeFileSync(list, paths.join('\n') + '\n');
  const tar = join(scratch, 'package.tar');
  const args = [
    '-c',
    '--format',
    'ustar',
    '--no-recursion',
    '--no-xattrs',
    '--no-acls',
    '--no-fflags',
    '--no-mac-metadata',
    '--uid',
    '0',
    '--gid',
    '0',
    '--uname',
    'root',
    '--gname',
    'wheel',
    '-f',
    tar,
    '-C',
    root,
    '-T',
    list,
  ];
  const env = { ...process.env, COPYFILE_DISABLE: '1' };
  const result = spawnSync('/usr/bin/tar', args, { encoding: 'utf8', env });
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr || result.error}`);
  await pipeline(createReadStream(tar), createGzip(), createWriteStream(archive));
}

export async function packageRelease(options: PackageOptions): Promise<BuildResult> {
  const { version, channel, log = () => {}, now = () => new Date() } = options;
  const unsigned = readUnsigned(options.unsigned);
  checkVersion(options, unsigned);
  const target = newArchive(options.out, version);

  const scratch = mkdtempSync(join(tmpdir(), 'vibench-package-'));
  try {
    const stage = join(scratch, 'package');
    cpSync(unsignedPackage(options.unsigned), stage, { recursive: true, mode: constants.COPYFILE_FICLONE });
    checkUnsigned(stage, unsigned);
    for (const path of Object.keys(unsigned.files))
      chmodSync(join(stage, path), unsigned.executables.includes(path) ? 0o755 : 0o644);
    // Before the files are hashed: build.json lists the signed bytes.
    log('signing');
    const signing = signBinaries(stage, options.signIdentity, {
      codesign: options.codesign,
      log,
      appEntitlements: options.appEntitlements,
    });

    const files = hashFiles(stage);
    const manifest: BuildManifest = {
      schema: 1,
      build: unsigned.build,
      builtAt: now().toISOString(),
      contentId: contentIdOf(files),
      platform: unsigned.platform,
      apiVersion: unsigned.apiVersion,
      tunnelVersion: unsigned.tunnelVersion,
      protocolVersion: unsigned.protocolVersion,
      migrations: unsigned.migrations,
      signing,
      files,
      ...(unsigned.testOnly ? { testOnly: true as const } : {}),
    };
    writeFileSync(join(stage, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
    normalize(stage, unsigned.committedAt);

    log('packing');
    const archive = join(scratch, archiveName(version));
    await pack(stage, ['build.json', ...Object.keys(files)], archive, scratch);
    const release: ReleaseManifest = {
      schema: 1,
      version,
      channel,
      build: unsigned.build,
      contentId: manifest.contentId,
      archive: archiveName(version),
      sha256: sha256File(archive),
      apiVersion: manifest.apiVersion,
      tunnelVersion: manifest.tunnelVersion,
      size: statSync(archive).size,
      createdAt: now().toISOString(),
    };
    writeFileSync(releaseFileFor(archive), JSON.stringify(release, null, 2) + '\n');
    makePublicOutputDirectory(options.out);
    placeArchive(archive, target);
    return {
      archive: target,
      release: releaseFileFor(target),
      version,
      channel,
      build: unsigned.build,
      contentId: manifest.contentId,
      sha256: release.sha256,
      size: release.size,
      signed: signing?.identity ?? null,
      testOnly: !!unsigned.testOnly,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
