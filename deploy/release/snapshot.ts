import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filteredTree, ruleFile } from '../../scripts/public-snapshot/filtered.ts';
import { ask } from './shell.ts';
import { checkPublicHistory, fetchPublic, git, local, snapshotSource } from '../../scripts/public-snapshot/tree.ts';

// Independent of the source commit's rules. Any change to the approved omissions needs review.
export const approved = [
  'kb/confidential/local-operations.md',
  'kb/confidential/operations-guide.md',
  'kb/confidential/public-snapshot-scan.txt',
  'kb/plans/2026-12-17-coordinator-memory-claude-code-prompts.md',
  ruleFile,
];

// Approved as whole folders: whatever a source has there must be left out, files added since too; one from before the
// folder existed has nothing there. scripts/discord/ is the maintainer's own Discord server (A92-2, T223).
const approvedFolders = ['scripts/discord/'];

// Drafts and notes written on 2026-12-21, left out of the 1.2.5 snapshot on the maintainer's decision (Q179).
// The mockup and the five notes of the research behind it came later, on the maintainer's decision too (#150).
// They may be excluded but need not be; the approved set above must always be.
const optional = [
  'kb/notes/2026-12-21-acceptance-artideck-cross-insights.md',
  'kb/notes/2026-12-21-acceptance-insights.md',
  'kb/notes/2026-12-21-acceptance-research.md',
  'kb/notes/2026-12-21-artideck-insights.md',
  'kb/notes/2026-12-21-artideck-research.md',
  'kb/notes/2026-12-21-t6-verify-report-trial.html',
  'kb/plans/2026-12-21-next-item/index.md',
  'kb/plans/2026-12-21-next-item/mockups/next-item.html',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-bundles.md',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-questions.md',
  // What artifact-questions.md is called since 2026-12-22 (#150). A source from before has the old name.
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/index.md',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/mockups/pointed-messages.html',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/pointed-messages.md',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md',
  'kb/plans/2026-12-21-worker-questions-and-artifact-loop/worker-questions.md',
];

/**
 * Refuses a source whose rules leave out anything not approved, or publish what must be left out. `excluded` and
 * `published` are its files, split by its rules.
 */
export function checkOmissions(excluded: string[], published: string[]): void {
  const inFolder = (path: string) => approvedFolders.some((folder) => path.startsWith(folder));
  const extra = excluded.filter((path) => !approved.includes(path) && !optional.includes(path) && !inFolder(path));
  const missing = [...approved.filter((path) => !excluded.includes(path)), ...published.filter(inFolder)];
  if (!extra.length && !missing.length) return;
  const parts = [
    ...(extra.length ? ['名单以外多排除了：' + extra.join('、')] : []),
    ...(missing.length ? ['必须排除却没有排除：' + missing.join('、')] : []),
  ];
  throw Error('排除范围与 deploy/release/snapshot.ts 批准的名单不符。' + parts.join('。'));
}

function expectedTree(source: string) {
  const temp = mkdtempSync(join(tmpdir(), 'vibench-filter-'));
  try {
    const { tree, excluded, files } = filteredTree(source, temp);
    // Independently pin the complete approved tree for the historical redactions.
    if (source === '270b8d6933366230547b2edcacc8f57033668062' && tree !== '91d257932ab778c1c669e1247794a47d97be3dcc')
      throw Error('脱敏后的完整文件树与批准结果不符');
    checkOmissions(
      excluded,
      files.map((file) => file.path),
    );
    return tree;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function releaseSnapshot(source: string) {
  if (local !== undefined) throw Error('发布核验禁止覆盖公开仓库地址');
  const tree = expectedTree(source);
  console.log('过滤文件树 ' + tree);
  const head = ask(() => fetchPublic(true));
  checkPublicHistory(head);
  const matches = git('log', '--format=%H', '--fixed-strings', '--grep=Snapshot-Of: ' + source, head)
    .split('\n')
    .filter(Boolean);
  if (matches.length !== 1 || snapshotSource(matches[0]) !== source)
    throw Error('公开 master 缺少唯一有效的 Snapshot-Of: ' + source);
  const target = matches[0];
  if (git('rev-parse', target + '^{tree}') !== tree) throw Error('公开快照文件树与私有来源过滤结果不一致');
  console.log('公开快照 ' + target);
  return { target, tree };
}
