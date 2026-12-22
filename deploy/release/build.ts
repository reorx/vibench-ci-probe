// Builds a Vibench package from a commit in one go (kb/plans/2026-11-13-release-install/release-package.md A5,「逻辑变动」
// deploy/release/): the three stages after each other. GitHub Actions runs them apart, each on its own machine.
//   compile.ts   git archive → install → Web → the two Bun binaries → Vibench.app
//   package.ts   signing → build.json → a reproducible tar.gz and, outside it, release.json
//   verify.ts    the tar is what release.json says, and what is in it runs
// The Server is in bin/vibench (kb/plans/2026-12-07-runtime-layering/server-on-bun.md B6 C); its migrations and the Web
// stay on disk (M13: sirv cannot read files inside the binary). No Node: an old `vibench upgrade` runs a version's
// db-tools on its Node whenever node/ is there.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePublicOutputDirectory } from '../public-artifacts.ts';
import { checkTestBreak, commitAt, compileIn, git, versionTags, type CompileSteps } from './compile.ts';
import { defaultLocalVersion, listFiles, parseRelease, releaseFileFor, type Channel } from './manifest.ts';
import {
  checkVersion,
  newArchive,
  packageRelease,
  placeArchive,
  type BuildResult,
  type PackageOptions,
} from './package.ts';
import { checkRelease } from './verify.ts';

export interface BuildSteps extends CompileSteps {
  /** Throws unless the package at `out` works as `version`. */
  smoke(out: string, version: string): void;
}

export interface BuildOptions extends Pick<PackageOptions, 'out' | 'signIdentity' | 'codesign' | 'now' | 'log'> {
  /** The git repository to build from. */
  repo: string;
  ref: string;
  /** Default for a local build: <apps/cli/package.json's version in `ref`>-local.<UTC yyyymmddHHMM>. */
  version?: string;
  channel?: Channel;
  /** Builds a package whose Server (bin/vibench __server) exits at once, marked testOnly in build.json. */
  testBreak?: 'server-start';
}

/**
 * The command line's version in the commit, read from git like the rest of the build's input: the base of a local
 * build's default version. Only x.y.z, so that the default is <base>-local.<time> and nothing else.
 */
function cliVersionAt(repo: string, sha: string): string {
  const { version } = JSON.parse(git(repo, ['show', `${sha}:apps/cli/package.json`])) as { version?: unknown };
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new Error(
      `apps/cli/package.json of ${sha.slice(0, 12)} has no x.y.z version to base --version on: ${String(version)}`,
    );
  return version;
}

export async function buildRelease(options: BuildOptions, steps: BuildSteps): Promise<BuildResult> {
  const { repo, channel = 'local', signIdentity, codesign, now = () => new Date(), log = () => {} } = options;
  const sha = commitAt(repo, options.ref);
  if (channel !== 'local' && !options.version) throw new Error(`a ${channel} build needs its --version`);
  const version = options.version ?? defaultLocalVersion(cliVersionAt(repo, sha), now());
  checkVersion({ version, channel, signIdentity }, { tags: versionTags(repo, sha), testOnly: !!options.testBreak });
  checkTestBreak(options.testBreak);
  const archive = newArchive(options.out, version);

  const scratch = mkdtempSync(join(tmpdir(), 'vibench-release-'));
  try {
    compileIn(scratch, { repo, ref: sha, testBreak: options.testBreak, log }, steps);
    const built = await packageRelease({
      unsigned: join(scratch, 'unsigned'),
      out: join(scratch, 'signed'),
      version,
      channel,
      signIdentity,
      codesign,
      appEntitlements: join(scratch, 'source/deploy/release/app/entitlements.plist'),
      now,
      log,
    });

    log('smoke');
    const root = join(scratch, 'smoke');
    mkdirSync(root);
    const { build } = checkRelease(built.archive, parseRelease(readFileSync(built.release, 'utf8')), root);
    steps.smoke(root, version);
    const left = listFiles(root).filter((path) => path !== 'build.json' && !Object.hasOwn(build.files, path));
    if (left.length) throw new Error(`the smoke left files in the package: ${left.join(', ')}`);

    makePublicOutputDirectory(options.out);
    placeArchive(built.archive, archive);
    return { ...built, archive, release: releaseFileFor(archive) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
