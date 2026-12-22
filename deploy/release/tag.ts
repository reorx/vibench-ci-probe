// pnpm release tag X.Y.Z [--replace] [--dry-run] (kb/docs/deployment.md「自动发布」): puts the version's tag on the
// newest public snapshot, which starts the release workflow there. The snapshot is published before, by
// scripts/public-snapshot/cli.ts; nothing else goes to the public repository from here. Until the Release is public
// the tag can be moved with --replace, afterwards never.
import { fetchPublic, pushTag, sourceOf } from '../../scripts/public-snapshot/tree.ts';
import { notesFor } from './candidate.ts';
import { compareSemver } from './manifest.ts';
import {
  findTag,
  gh,
  isStable,
  releaseOf,
  releases,
  repository,
  stableVersions,
  trialRepository,
} from './published.ts';
import { ask, run, settled } from './shell.ts';
import { releaseSnapshot } from './snapshot.ts';

const CLI = 'apps/cli/package.json';
const WORKFLOW = '.github/workflows/release.yml';

export interface TagOptions {
  /** A checkout that has the private history. */
  repo: string;
  version: string;
  /** Moves a tag whose Release is not public, and deletes the draft that was made for it. */
  replace: boolean;
  /** Every check, no push. */
  dry: boolean;
}

export interface TagSteps {
  /** The newest commit of the public master, which is the snapshot of its private source and nothing else. */
  snapshot(): string;
  push(tag: string, commit: string, replaces?: string): void;
}

const realSteps: TagSteps = {
  snapshot() {
    const head = ask(() => fetchPublic(true));
    const { target } = releaseSnapshot(sourceOf(head));
    if (target !== head) throw Error('公开 master 刚刚变了，重新运行');
    return target;
  },
  push: pushTag,
};

function problemsOf(repo: string, commit: string, version: string, previous: string | undefined): string[] {
  const git = (...args: string[]) => run('git', '-C', repo, ...args);
  const problems: string[] = [];
  const cli = JSON.parse(git('show', `${commit}:${CLI}`)).version;
  if (cli !== version) problems.push(`${CLI} 是 ${cli}，不是 ${version}`);
  try {
    notesFor(git('show', commit + ':CHANGELOG.md'), version);
  } catch (error) {
    problems.push((error as Error).message);
  }
  if (!git('ls-tree', '--name-only', commit, '--', WORKFLOW)) problems.push(`没有 ${WORKFLOW}，推了标签也不会开始发布`);
  if (previous && compareSemver(version, previous) <= 0) problems.push('版本必须高于 ' + previous);
  return problems;
}

export function tagRelease({ repo, version, replace, dry }: TagOptions, steps = realSteps) {
  if (!isStable(version)) throw Error('需要 X.Y.Z 版本号');
  if (trialRepository) throw Error('VIBENCH_RELEASE_REPO 只用于单独运行的步骤');
  const tag = 'v' + version;
  const all = releases();
  const release = releaseOf(tag, all);
  if (release && !release.draft) throw Error(tag + ' 已经公开，标签不能再动。改好后发下一个版本号');
  const commit = steps.snapshot();
  const problems = problemsOf(repo, commit, version, stableVersions(all)[0]);
  if (problems.length)
    throw Error(`公开 master 上的 ${commit} 不能发 ${version}\n` + problems.map((line) => '- ' + line).join('\n'));

  const now = findTag(tag);
  if (now === commit) {
    console.error(`${tag} 已经在这个提交上。要重跑，在 GitHub 的运行页面上点 Re-run`);
    return { tag, commit, pushed: false };
  }
  if ((now || release) && !replace)
    throw Error(
      `${tag} ${now ? '在另一个提交 ' + now + ' 上' : '的标签没有了，但草稿还在'}。它没有公开过，确认要换成 ${commit} 就加 --replace，会删掉已有的草稿`,
    );
  if (dry) return { tag, commit, pushed: false };
  // The draft's files are of the other commit, and the workflow keeps the notes of a draft it finds.
  if (release) gh('delete', tag, '--yes');
  steps.push(tag, commit, now);
  settled(() => {
    if (findTag(tag) !== commit) throw Error(`推送之后 GitHub 上的 ${tag} 不在 ${commit} 上，先查清`);
  });
  console.error(`${tag} 已推送，发布在 https://github.com/${repository}/actions/workflows/release.yml 上进行`);
  return { tag, commit, pushed: true };
}
