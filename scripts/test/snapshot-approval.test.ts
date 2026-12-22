// What scripts/public-snapshot/exclude.txt leaves out must be what deploy/release/snapshot.ts approves: releasing a
// stable version refuses anything else. Here, where `unit --changed` runs when the rules change, so that a rule
// without its approval shows with the change and not at the next release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { approved, checkOmissions } from '../../deploy/release/snapshot.ts';
import { match, parseRules } from '../public-snapshot/rules.ts';

const root = join(import.meta.dirname, '../..');
const file = join(root, 'scripts/public-snapshot/exclude.txt');
const DISCORD = 'scripts/discord/';

/** The files of the working tree, new ones too, split by the rules. */
function split(rules: ReturnType<typeof parseRules>) {
  const listed = execFileSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  const paths = [...new Set(listed.split('\0'))].filter((path) => path && existsSync(join(root, path)));
  const excluded = new Set(match(rules, paths).flatMap((rule) => rule.paths));
  return { excluded: [...excluded], published: paths.filter((path) => !excluded.has(path)) };
}

test(
  '仓库现在的排除规则和发布核验批准的名单一致，多一条或少一条都拒绝',
  { skip: !existsSync(file) && '公开仓库里没有排除规则' },
  () => {
    const text = readFileSync(file, 'utf8');
    const check = (rules: ReturnType<typeof parseRules>) => {
      const { excluded, published } = split(rules);
      checkOmissions(excluded, published);
    };
    check(parseRules(text));
    assert.throws(() => check(parseRules(text + '\n# 多出来的\ndeploy/release/install.sh\n')), {
      message: /名单以外多排除了：deploy\/release\/install\.sh$/,
    });
    for (const pattern of ['kb/confidential/', DISCORD]) {
      const rest = parseRules(text).filter((rule) => rule.pattern !== pattern);
      assert.equal(rest.length, parseRules(text).length - 1);
      assert.throws(() => check(rest), { message: new RegExp(`必须排除却没有排除：${pattern}`) });
    }
  },
);

test('scripts/discord/ 按整个目录批准：里面的文件增减都行，目录不在也行，同名开头的别处不行', () => {
  const ours = [...approved];
  checkOmissions(ours, ['README.md']);
  checkOmissions([...ours, DISCORD + 'cli.ts', DISCORD + 'test/new.test.ts'], ['README.md']);
  for (const path of ['scripts/discord.ts', 'scripts/discord-bot/cli.ts', 'apps/scripts/discord/cli.ts'])
    assert.throws(() => checkOmissions([...ours, path], []), { message: new RegExp(`多排除了：${path}$`) });
  assert.throws(() => checkOmissions([...ours, DISCORD + 'cli.ts'], [DISCORD + 'config.ts']), {
    message: /必须排除却没有排除：scripts\/discord\/config\.ts$/,
  });
});
