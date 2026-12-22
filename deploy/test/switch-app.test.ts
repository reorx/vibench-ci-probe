// `pnpm release switch-app` (deploy/release/switch.ts), and the way back with `pnpm release withdraw`, in the world of
// public-release-fixture.ts: 1.1.0 was built and published by the release workflow, the app site is still at 1.0.0.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { sha256File } from '../release/manifest.ts';
import { oldBuild, publishedRelease, uploadPage } from './public-release-fixture.ts';

type World = Awaited<ReturnType<typeof publishedRelease>>;
const uploads = (f: World) =>
  f.calls().filter((call) => call.includes('hosted deploy') && !call.endsWith('--check-only')).length;

/** Another page in the workflow's files, its digest right: `change` gets the folder the page is unpacked in. */
function repack(f: World, change: (dir: string) => void) {
  const dir = f.at('other-page');
  const tar = join(f.dir, 'web.tar');
  mkdirSync(dir);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  change(dir);
  execFileSync('tar', ['-cf', tar, '-C', dir, '.']);
  writeFileSync(join(f.dir, 'web.json'), JSON.stringify({ build: f.commit, sha256: sha256File(tar) }));
  uploadPage(f, f.commit);
}

describe('pnpm release switch-app', { concurrency: 4 }, () => {
  test('a run that stops is gone on with, and the site is switched once', async (t) => {
    const f = await publishedRelease(t);
    const run = (...flags: string[]) => f.cli(['switch-app', '1.1.0', ...flags]);
    const dry = await run('--dry-run');
    assert.deepEqual([dry.status, dry.result.switched, dry.result.live], [0, false, false], dry.stderr);
    assert.deepEqual([f.appVersion(), f.switches(), uploads(f)], ['1.0.0', [], 0]);
    assert.ok(f.calls().some((call) => call.endsWith('--check-only')));
    assert.ok(!f.calls().some((call) => call.includes('https://vibench.dev/install.sh')));

    for (const failure of ['actions/runs/70', 'hosted status', 'hosted deploy']) {
      f.set('fail', failure);
      assert.equal((await run()).status, 1, failure);
      assert.deepEqual([f.appVersion(), f.switches()], ['1.0.0', []], failure);
    }
    f.set('fail', 'https://vibench.dev/install.sh');
    const stopped = await run();
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /已经是 1\.1\.0.*重跑/);
    assert.deepEqual([f.appVersion(), f.switches()], ['1.1.0', ['deploy ' + f.commit]]);

    // The files of a workflow's run are gone after 90 days. They are only for the switch.
    f.set('fail', 'actions/artifacts');
    for (let count = 0; count < 2; count++) {
      const { status, stderr, result } = await run();
      assert.equal(status, 0, stderr);
      assert.deepEqual([result.switched, result.live, result.contentId], [false, true, 'b'.repeat(64)]);
    }
    assert.deepEqual(f.switches(), ['deploy ' + f.commit]);
    assert.equal(uploads(f), 2, 'the one that failed and the one that switched');
    assert.equal((await run('--dry-run')).result.live, true);
  });

  test('a page the site’s machine kept from a failed probe is switched to, not uploaded again', async (t) => {
    const f = await publishedRelease(t);
    f.set('probe-fails', '');
    const failed = await f.cli(['switch-app', '1.1.0']);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /probe failed/);
    assert.deepEqual([f.appVersion(), f.switches()], ['1.0.0', []]);
    rmSync(f.at('world/probe-fails'));
    const { status, stderr, result } = await f.cli(['switch-app', '1.1.0']);
    assert.equal(status, 0, stderr);
    assert.equal(result.switched, true);
    assert.deepEqual([f.appVersion(), f.switches(), uploads(f)], ['1.1.0', ['rollback ' + f.commit], 1]);
  });

  test('goes back when the page the machine kept is another one', async (t) => {
    const f = await publishedRelease(t);
    mkdirSync(f.at('world/host', f.commit));
    f.set(`host/${f.commit}/build.json`, '{}');
    const { status, stderr } = await f.cli(['switch-app', '1.1.0']);
    assert.equal(status, 1);
    assert.match(stderr, /不是同一份，app 站已切回 1{40}/);
    assert.deepEqual([f.appVersion(), f.switches()], ['1.0.0', ['rollback ' + f.commit, 'rollback ' + oldBuild]]);
  });

  const release = (change: (own: any) => void) => (f: World) => f.edit('releases', (all) => change(all.at(-1)));
  const artifact = (change: (own: any) => void) => (f: World) =>
    f.edit('artifacts', ({ artifacts }) => change(artifacts[0]));
  const refusals: [string, (f: World) => void, RegExp][] = [
    ['a draft', release((r) => (r.draft = true)), /尚未公开 v1\.1\.0/],
    ['a prerelease', release((r) => (r.prerelease = true)), /预发布/],
    ['no Release', (f) => f.edit('releases', (all) => all.pop()), /尚未公开 v1\.1\.0/],
    ['a tag on another commit', (f) => f.set('tag', '2'.repeat(40)), /v1\.1\.0 指向 2{40}/],
    ['a file more', release((r) => r.assets.push({ name: 'more', digest: '' })), /附件/],
    ['a file less', release((r) => r.assets.pop()), /附件/],
    ['another package', release((r) => (r.assets[0].digest = 'sha256:' + '0'.repeat(64))), /release\.json.*包/],
    ['a script GitHub has another digest of', (f) => f.set('assets/install.sh', '#!/bin/sh\n'), /install\.sh.*摘要/],
    ['a failed attestation', (f) => f.set('fail', 'verify-asset'), /injected failure/],
    ['a newer app site', (f) => f.edit('site/release.json', (r) => (r.version = '1.2.0')), /app 站已经是 1\.2\.0/],
    [
      'the same version with other files on the app site',
      (f) => f.edit('site/release.json', (r) => (r.version = '1.1.0')),
      /app 站上的 1\.1\.0 .*不是同一份/,
    ],
    ['another policy', (f) => f.set('policy', 'old'), /CSP/],
    ['no page', (f) => f.edit('artifacts', (list) => (list.artifacts = [])), /没有 app-site-1\.1\.0/],
    ['an expired page', artifact((a) => (a.expired = true)), /过期/],
    ['a page of another commit', artifact((a) => (a.workflow_run.head_sha = '2'.repeat(40))), /没有 app-site-1\.1\.0/],
    ['a page of a branch', artifact((a) => (a.workflow_run.head_branch = 'master')), /没有 app-site-1\.1\.0/],
    ['a rehearsal’s page', (f) => f.edit('run-70', (r) => (r.event = 'workflow_dispatch')), /没有 app-site-1\.1\.0/],
    ['another workflow’s page', (f) => f.edit('run-70', (r) => (r.path = 'x.yml')), /没有 app-site-1\.1\.0/],
    ['a broken download', artifact((a) => (a.digest = 'sha256:' + '0'.repeat(64))), /摘要/],
    [
      'a page that is not the one of its step output',
      (f) => {
        writeFileSync(join(f.dir, 'web.json'), JSON.stringify({ build: f.commit, sha256: '0'.repeat(64) }));
        uploadPage(f, f.commit);
      },
      /网页包 SHA-256/,
    ],
    [
      'a page with another release.json',
      (f) =>
        repack(f, (dir) => {
          const own = join(dir, 'release.json');
          writeFileSync(own, readFileSync(own, 'utf8').replace('新的', '别的'));
        }),
      /release\.json/,
    ],
    [
      'a page with another install.sh',
      (f) => repack(f, (dir) => writeFileSync(join(dir, 'install.sh'), 'x')),
      /install\.sh/,
    ],
    [
      'a page whose list names another install.sh',
      (f) =>
        repack(f, (dir) => {
          const list = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8'));
          list.files['install.sh'] = '0'.repeat(64);
          writeFileSync(join(dir, 'build.json'), JSON.stringify(list));
        }),
      /不一致/,
    ],
  ];
  for (const [name, change, reason] of refusals)
    test('refuses ' + name, async (t) => {
      const f = await publishedRelease(t);
      change(f);
      const { status, stderr } = await f.cli(['switch-app', '1.1.0']);
      assert.equal(status, 1);
      assert.match(stderr, reason);
      assert.deepEqual([f.switches(), uploads(f)], [[], 0]);
    });

  test('takes the newest page of the tag, and tells apart a Release without an attestation', async (t) => {
    const f = await publishedRelease(t);
    f.edit('releases', (all) => (all.at(-1).immutable = false));
    f.edit('artifacts', ({ artifacts }) => {
      const other = structuredClone(artifacts[0]);
      Object.assign(other, { id: 6, created_at: '2026-12-22T05:00:00Z' });
      Object.assign(other.workflow_run, { id: 60 });
      artifacts.unshift(other);
    });
    const { status, stderr } = await f.cli(['switch-app', '1.1.0', '--dry-run']);
    assert.equal(status, 0, stderr);
    assert.match(stderr, /没有发布证明/);
    assert.ok(!f.calls().some((call) => /verify-asset|runs\/60/.test(call)));
  });

  test('a trial repository is only rehearsed with, and the version is X.Y.Z', async (t) => {
    const f = await publishedRelease(t);
    const trial = await f.cli(['switch-app', '1.1.0'], { VIBENCH_RELEASE_REPO: 'someone/else' });
    assert.match(trial.stderr, /VIBENCH_RELEASE_REPO/);
    assert.match((await f.cli(['switch-app', '1.1.0-nightly.1'])).stderr, /X\.Y\.Z/);
    assert.match((await f.cli(['switch-app'])).stderr, /switch-app X\.Y\.Z \[--dry-run\]/);
    assert.deepEqual(f.calls(), []);

    const rehearsed = await f.cli(['switch-app', '1.1.0', '--dry-run'], { VIBENCH_RELEASE_REPO: 'someone/else' });
    assert.equal(rehearsed.status, 0, rehearsed.stderr);
    assert.ok(f.calls().some((call) => call.includes('repos/someone/else/actions/artifacts/7/zip')));
    f.set('policy', 'old');
    assert.match((await f.cli(['switch-app', '1.1.0', '--dry-run'])).stderr, /CSP/, 'a rehearsal has the last check too');
    assert.deepEqual([f.switches(), uploads(f)], [[], 0]);
  });
});

describe('pnpm release withdraw after switch-app', { concurrency: 2 }, () => {
  // GitHub's half can be done there too, before this one.
  for (const hidden of [false, true])
    test('puts the app site back' + (hidden ? ', also when the Release is a prerelease already' : ''), async (t) => {
      const f = await publishedRelease(t);
      assert.equal((await f.cli(['switch-app', '1.1.0'])).status, 0);
      if (hidden) f.edit('releases', (all) => (all.at(-1).prerelease = true));
      for (let count = 0; count < 2; count++) {
        const { status, stderr } = await f.cli(['withdraw', '1.1.0', '--yes']);
        assert.equal(status, 0, stderr);
        assert.deepEqual(f.switches(), ['deploy ' + f.commit, 'rollback ' + oldBuild]);
        assert.equal(f.appVersion(), '1.0.0');
        assert.equal(JSON.parse(f.world('releases')).at(-1).prerelease, true);
      }
      assert.equal(f.calls().filter((call) => call.includes('--prerelease')).length, hidden ? 0 : 1);
      assert.match((await f.cli(['switch-app', '1.1.0'])).stderr, /预发布/);
    });

  test('refuses a version that is not the newest or was never public', async (t) => {
    const f = await publishedRelease(t);
    assert.match((await f.cli(['withdraw', '1.0.0', '--yes'])).stderr, /最新稳定版/);
    assert.match((await f.cli(['withdraw', '1.2.0', '--yes'])).stderr, /最新稳定版/);
    assert.deepEqual(f.switches(), []);
  });
});
