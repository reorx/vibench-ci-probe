// pnpm release tag (deploy/release/tag.ts): when the tag that starts a release may be pushed or moved. The public
// repository is a fake gh; that the snapshot is the right one is deploy/release/snapshot.ts's, and the push itself is
// tested with a real repository in scripts/test/public-snapshot.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tagRelease, type TagOptions } from '../release/tag.ts';
import { worldIn } from './public-release-fixture.ts';
import { cliPackage, scratch, write } from './release-fixture.ts';

type T = { after(fn: () => void): void };
const other = 'e'.repeat(40);

/** The public master has the version commit of 1.1.0; 1.0.0 is public. */
function ready(t: T) {
  const repo = scratch(t, 'release-tag-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '-A', '.github', 'apps', 'CHANGELOG.md');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'snapshot');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'master', '--template=');
  write(repo, 'apps/cli/package.json', cliPackage('1.1.0'));
  write(repo, 'CHANGELOG.md', '## 1.1.0\n\n- 新的\n');
  write(repo, '.github/workflows/release.yml', 'name: release\n');
  const head = commit();
  mkdirSync(join(repo, 'world'));
  const world = worldIn(repo);
  world.set('releases', '[{"tag_name":"v1.0.0","draft":false,"prerelease":false,"assets":[]}]');
  world.set('tag', '');
  const pushes: unknown[][] = [];
  const steps = {
    snapshot: () => git('rev-parse', 'HEAD'),
    push(...args: unknown[]) {
      pushes.push(args);
      world.set('tag', args[1] + '\n');
    },
  };
  /** It is synchronous, so no other test sees the changed environment. */
  const tag = (options: Partial<TagOptions> = {}) => {
    const { PATH } = process.env;
    Object.assign(process.env, { PATH: world.env.PATH, WORLD: world.env.WORLD });
    try {
      return tagRelease({ repo, version: '1.1.0', replace: false, dry: false, ...options }, steps);
    } finally {
      process.env.PATH = PATH;
      delete process.env.WORLD;
    }
  };
  const draft = () =>
    world.edit('releases', (all) => all.push({ tag_name: 'v1.1.0', draft: true, prerelease: false, assets: [] }));
  return { ...world, repo, commit, head, tag, pushes, draft };
}

test('tag: pushes once, on the public snapshot', (t) => {
  const { tag, head, pushes } = ready(t);
  assert.deepEqual(tag({ dry: true }), { tag: 'v1.1.0', commit: head, pushed: false });
  assert.deepEqual(pushes, []);
  assert.deepEqual(tag(), { tag: 'v1.1.0', commit: head, pushed: true });
  assert.deepEqual(tag(), { tag: 'v1.1.0', commit: head, pushed: false }, 'again');
  assert.deepEqual(pushes, [['v1.1.0', head, undefined]]);
});

test('tag: moves only when told to, takes the draft away, and never after the Release is public', (t) => {
  const f = ready(t);
  f.set('tag', other + '\n');
  f.draft();
  assert.throws(() => f.tag(), /在另一个提交 e+ 上.*--replace/);
  assert.deepEqual(f.tag({ replace: true, dry: true }).pushed, false);
  assert.equal(JSON.parse(f.world('releases')).length, 2, 'the draft is still there');
  assert.deepEqual(f.tag({ replace: true }).pushed, true);
  assert.deepEqual(f.pushes, [['v1.1.0', f.head, other]]);
  assert.equal(JSON.parse(f.world('releases')).length, 1);

  // Somebody deleted the tag by hand: its draft is still of another commit.
  f.set('tag', '');
  f.draft();
  assert.throws(() => f.tag(), /草稿还在.*--replace/);

  for (const prerelease of [false, true]) {
    f.edit('releases', (all) => Object.assign(all[1], { draft: false, prerelease }));
    assert.throws(() => f.tag({ replace: true }), /已经公开/);
  }
  assert.equal(f.pushes.length, 1);
});

test('tag: refuses a snapshot that is not this version', (t) => {
  const f = ready(t);
  assert.throws(() => f.tag({ version: '1.1' }), /X\.Y\.Z/);
  assert.throws(() => f.tag({ version: '1.2.0' }), /是 1\.1\.0，不是 1\.2\.0[\s\S]*## 1\.2\.0/);
  f.edit('releases', (all) => (all[0].tag_name = 'v1.3.0'));
  assert.throws(() => f.tag(), /必须高于 1\.3\.0/);
  write(f.repo, '.github/workflows/release.yml', '');
  execFileSync('git', ['rm', '-qf', '.github/workflows/release.yml'], { cwd: f.repo });
  write(f.repo, '.github/CLA.md', 'x');
  f.commit();
  assert.throws(() => f.tag(), /没有 \.github\/workflows\/release\.yml/);
  assert.deepEqual(f.pushes, []);
});
