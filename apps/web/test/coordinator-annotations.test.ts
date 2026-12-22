import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  annotationHold,
  annotationRefs,
  createAnnotationDrafts,
  type DraftAnnotation,
  goingNow,
  inTextOrder,
  placeSent,
  pointedAnnotations,
  quoteHold,
  sentGroups,
  sentLabel,
  unsentOf,
} from '../src/lib/coordinator-annotations.ts';
import type { CoordinatorArtifact } from '../src/lib/api/types.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import type { CoordinatorRef } from '../src/lib/api/types.ts';
import { userPoints, userSays } from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-22T06:00:00.000Z';
const C = 'c1';

/** A browser's storage as every tab of it sees it; `full`: refuses to keep more. */
function browser() {
  const items = new Map<string, string>();
  const storage = {
    full: false,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (storage.full) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  return storage;
}

const open = (storage: ReturnType<typeof browser> | undefined = browser(), scope = 'local') => {
  const drafts = createAnnotationDrafts(() => storage);
  drafts.start(scope);
  return drafts;
};

const note = (id: string, start: number, text = `话 ${id}`): DraftAnnotation => ({
  id,
  quote: `引文 ${id}`,
  start,
  end: start + 4,
  text,
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The user's message at `seq`, cancelled before the Router took it. */
function cancelled(seq: number, text: string, refs: CoordinatorRef[]): ThreadEntry {
  const said = userPoints(userSays(seq, AT, text), refs);
  return { ...said, placement: { ...said.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT } } };
}

describe('没发的批注存在这台设备上', () => {
  it('关掉再打开都在：批注、改过的话、另外想说的一句', () => {
    const storage = browser();
    const first = open(storage);
    first.add(C, 'A3-2', note('a', 40));
    first.add(C, 'A3-2', note('b', 10));
    first.edit(C, 'A3-2', 'a', '改过的话');
    first.write(C, 'A3-2', '另外说一句');
    const again = open(storage).get(C, 'A3-2');
    expect(again.annotations.map(({ id, text }) => [id, text])).toEqual([
      ['a', '改过的话'],
      ['b', '话 b'],
    ]);
    expect(again.words).toBe('另外说一句');
  });

  it('各版不串，各 Coordinator 不串，各主机不串', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-1', note('old', 0));
    drafts.add(C, 'A3-2', note('new', 0));
    drafts.add('c2', 'A3-2', note('other', 0));
    drafts.remove(C, 'A3-2', 'new');
    expect(drafts.get(C, 'A3-1').annotations.map(({ id }) => id)).toEqual(['old']);
    expect(drafts.get(C, 'A3-2').annotations).toEqual([]);
    expect(drafts.get('c2', 'A3-2').annotations.map(({ id }) => id)).toEqual(['other']);
    expect(open(storage, 'host:h1').get(C, 'A3-1').annotations).toEqual([]);
  });

  it('任意次序的写、改、删，两个标签页轮着来，再打开读到的都和一份简单的对照一样', () => {
    const step = fc.record({
      tab: fc.constantFrom(0, 1),
      artifact: fc.constantFrom('A3-1', 'A3-2', 'A4-1'),
      id: fc.constantFrom('a', 'b', 'c'),
      what: fc.constantFrom('add', 'edit', 'remove', 'write'),
      text: fc.string({ minLength: 1 }),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        const storage = browser();
        const tabs = [open(storage), open(storage)];
        const model = new Map<string, { annotations: Map<string, string>; words: string }>();
        for (const { tab, artifact, id, what, text } of steps) {
          const held = model.get(artifact) ?? { annotations: new Map(), words: '' };
          model.set(artifact, held);
          if (what === 'add' && !held.annotations.has(id)) {
            tabs[tab]!.add(C, artifact, note(id, 0, text));
            held.annotations.set(id, text);
          } else if (what === 'edit') {
            tabs[tab]!.edit(C, artifact, id, text);
            if (held.annotations.has(id)) held.annotations.set(id, text);
          } else if (what === 'remove') {
            tabs[tab]!.remove(C, artifact, id);
            held.annotations.delete(id);
          } else if (what === 'write') {
            tabs[tab]!.write(C, artifact, text);
            held.words = text;
          }
        }
        const again = open(storage);
        for (const [artifact, held] of model) {
          const read = again.get(C, artifact);
          expect(read.annotations.map(({ id, text }) => [id, text])).toEqual([...held.annotations]);
          expect(read.words).toBe(held.words);
        }
      }),
    );
  });

  it('存的东西坏了当作没有，写还能写', () => {
    const storage = browser();
    open(storage).add(C, 'A3-2', note('a', 0));
    const [key] = ['vibench.annotations.v1:local'];
    storage.setItem(key!, '{"c1":{"A3-2":{"annotations":[{"id":1},null],"words":3}},"c2":7}');
    const drafts = open(storage);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ annotations: [], words: '' });
    drafts.add(C, 'A3-2', note('b', 0));
    expect(
      open(storage)
        .get(C, 'A3-2')
        .annotations.map(({ id }) => id),
    ).toEqual(['b']);
  });

  it('浏览器存不下：页面上还在，并且说得出来', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 0));
    expect(drafts.kept()).toBe(true);
    storage.full = true;
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', '一句');
    expect(drafts.kept()).toBe(false);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '一句' });
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['a', 'b']);
    storage.full = false;
    drafts.edit(C, 'A3-2', 'b', '改');
    expect(drafts.kept()).toBe(true);
    expect(open(storage).get(C, 'A3-2').annotations).toHaveLength(2);
  });

  it('退出登录、断开主机时清掉这台主机的', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 0));
    drafts.clear();
    expect(drafts.get(C, 'A3-2').annotations).toEqual([]);
    expect(open(storage).get(C, 'A3-2').annotations).toEqual([]);
  });
});

describe('发送', () => {
  it('成功：发出去的那些和那句话没了，等的时候新写的还在', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', ' 一句 ');
    const went: unknown[] = [];
    let answer = (_: { seq: number }) => {};
    const sent = drafts.send(C, 'A3-2', (annotations, words) => {
      went.push(
        annotations.map(({ id }) => id),
        words,
      );
      return new Promise<{ seq: number }>((resolve) => (answer = resolve));
    });
    expect(went).toEqual([['b', 'a'], ' 一句 ']);
    expect(drafts.get(C, 'A3-2').sending).toBe(true);
    drafts.add(C, 'A3-2', note('c', 0));
    // Pressed again: it does not go twice.
    void drafts.send(C, 'A3-2', () => {
      throw new Error('不该再发');
    });
    answer({ seq: 9 });
    expect(await sent).toBe(true);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '', sending: false, failure: null });
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['c']);
    expect(
      open(storage)
        .get(C, 'A3-2')
        .annotations.map(({ id }) => id),
    ).toEqual(['c']);
  });

  it('失败：批注和那句话都不动，写出原因；再改一下原因就收起', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    drafts.write(C, 'A3-2', '一句');
    const sent = await drafts.send(
      C,
      'A3-2',
      () => Promise.reject(new Error('断了')),
      (error) => `没发出去：${(error as Error).message}`,
    );
    expect(sent).toBe(false);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '一句', sending: false, failure: '没发出去：断了' });
    expect(drafts.get(C, 'A3-2').annotations).toHaveLength(1);
    drafts.edit(C, 'A3-2', 'a', '改');
    expect(drafts.get(C, 'A3-2').failure).toBeNull();
  });

  it('那句话开头是 @名字、一条批注也没有：不发', async () => {
    const drafts = open();
    const never = () => {
      throw new Error('不该发');
    };
    drafts.write(C, 'A3-2', '一句');
    expect(await drafts.send(C, 'A3-2', never)).toBe(false);
    drafts.add(C, 'A3-2', note('a', 0));
    drafts.write(C, 'A3-2', '@search-cli 看一下');
    expect(await drafts.send(C, 'A3-2', never)).toBe(false);
    expect(annotationHold('@search-cli 看一下')).toBe('批注只发给 Coordinator。要直接对 search-cli 说，请另发一条消息');
    expect(annotationHold('给 @search-cli 的')).toBeUndefined();
    expect(annotationHold('')).toBeUndefined();
  });

  it('等的时候清掉了（换了账号）：回来的结果不动新的草稿', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    let answer = (_: { seq: number }) => {};
    const sent = drafts.send(C, 'A3-2', () => new Promise<{ seq: number }>((resolve) => (answer = resolve)));
    drafts.clear();
    drafts.add(C, 'A3-2', note('a', 5));
    answer({ seq: 9 });
    await sent;
    await settle();
    expect(drafts.get(C, 'A3-2').annotations).toHaveLength(1);
  });

  it('发出的是引文和原话，按正文里的先后', () => {
    expect(annotationRefs('A3-2', inTextOrder([note('a', 40, ' 原样 \n'), note('b', 10)]))).toEqual([
      { to: 'A3-2', quote: '引文 b', text: '话 b' },
      { to: 'A3-2', quote: '引文 a', text: ' 原样 \n' },
    ]);
  });
});

describe('取消发送', () => {
  const texts = (drafts: ReturnType<typeof open>, artifact = 'A3-2') =>
    inTextOrder(drafts.get(C, artifact).annotations).map(({ text }) => text);

  /** Sends what the version has as message `seq`; what it became once cancelled. */
  async function sendAs(drafts: ReturnType<typeof open>, seq: number, artifact = 'A3-2') {
    const went: { refs: CoordinatorRef[]; words: string } = { refs: [], words: '' };
    await drafts.send(C, artifact, (annotations, words) => {
      Object.assign(went, { refs: annotationRefs(artifact, annotations), words });
      return Promise.resolve({ seq });
    });
    return cancelled(seq, went.words, went.refs);
  }

  it('放回没发：原来的引文、位置和话，随它写的那句话也回来，刷新后还在', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40, ' 原样 \n'));
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', ' 其余没问题 ');
    const gone = await sendAs(drafts, 77);
    expect(texts(drafts)).toEqual([]);
    expect(drafts.takenBack(C, gone)).toBe(0);
    drafts.takeBack(C, gone);
    const back = open(storage).get(C, 'A3-2');
    expect(inTextOrder(back.annotations)).toEqual([
      { ...note('b', 10), id: expect.any(String) },
      { ...note('a', 40, ' 原样 \n'), id: expect.any(String) },
    ]);
    expect(back).toMatchObject({ words: ' 其余没问题 ', placed: {} });
    expect(drafts.takenBack(C, gone)).toBe(2);
    // They are drafts like any other: changed, deleted, sent again.
    const [first, second] = inTextOrder(back.annotations);
    drafts.edit(C, 'A3-2', first!.id, '改过');
    drafts.remove(C, 'A3-2', second!.id);
    expect(drafts.takenBack(C, gone)).toBe(1);
    const again = await sendAs(drafts, 78);
    expect(again).toMatchObject({
      content: { text: ' 其余没问题 ', refs: [{ to: 'A3-2', quote: '引文 b', text: '改过' }] },
    });
    expect(drafts.get(C, 'A3-2')).toMatchObject({ annotations: [], words: '' });
    expect(drafts.takenBack(C, gone)).toBe(0);
  });

  it('取消之前又写了新的：新旧都在，两句话也都在', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.write(C, 'A3-2', '先说的');
    const gone = await sendAs(drafts, 77);
    drafts.add(C, 'A3-2', note('c', 20));
    drafts.write(C, 'A3-2', '后说的');
    drafts.takeBack(C, gone);
    expect(texts(drafts)).toEqual(['话 c', '话 a']);
    expect(drafts.get(C, 'A3-2').words).toBe('先说的\n后说的');
  });

  it('两个标签页都知道取消了：只放回一次', async () => {
    const storage = browser();
    const [one, other] = [open(storage), open(storage)];
    one.add(C, 'A3-2', note('a', 40));
    one.write(C, 'A3-2', '一句');
    const gone = await sendAs(one, 77);
    one.takeBack(C, gone);
    other.takeBack(C, gone);
    expect(other.get(C, 'A3-2')).toMatchObject({ words: '一句', annotations: [{ text: '话 a' }] });
    expect(other.get(C, 'A3-2').annotations).toHaveLength(1);
  });

  it('在别的设备上发的：没有记下位置，按发出的次序放回；一条消息里的几版各回各的，那句话跟着第一版', () => {
    const drafts = open();
    drafts.takeBack(
      C,
      cancelled(9, '一句', [
        { to: 'A3-2', quote: '一', text: '甲' },
        { to: 'A4-1', quote: '三', text: '丙' },
        { to: 'A3-2', quote: '二', text: '乙' },
      ]),
    );
    expect(texts(drafts)).toEqual(['甲', '乙']);
    expect(texts(drafts, 'A4-1')).toEqual(['丙']);
    expect([drafts.get(C, 'A3-2').words, drafts.get(C, 'A4-1').words]).toEqual(['一句', '']);
    expect(drafts.takenBack(C, cancelled(9, '一句', []))).toBe(0);
  });

  it('没有批注的消息取消了：草稿不动', () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    const before = drafts.get(C, 'A3-2');
    drafts.takeBack(C, cancelled(9, '只是一句话', []));
    drafts.takeBack(C, cancelled(10, '一条回复', [{ to: 'E:4' }]));
    expect(drafts.get(C, 'A3-2')).toBe(before);
  });

  it('任意次序的写、删、发、取消：每条批注和每句话都恰好在一处，位置不变', async () => {
    const step = fc.record({
      what: fc.constantFrom('add', 'add', 'say', 'remove', 'send', 'cancel'),
      at: fc.nat({ max: 200 }),
      reopen: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
        const storage = browser();
        let drafts = open(storage);
        const written = new Map<string, number>();
        const said: string[] = [];
        let sent: ThreadEntry[] = [];
        for (const [n, { what, at, reopen }] of steps.entries()) {
          if (reopen) drafts = open(storage);
          const held = drafts.get(C, 'A3-2');
          if (what === 'add') {
            drafts.add(C, 'A3-2', note(`n${n}`, at, `批注${n}。`));
            written.set(`批注${n}。`, at);
          } else if (what === 'say') {
            drafts.write(C, 'A3-2', `${held.words}说${n}。`);
            said.push(`说${n}。`);
          } else if (what === 'remove' && held.annotations.length > 0) {
            const { id, text } = held.annotations[at % held.annotations.length]!;
            drafts.remove(C, 'A3-2', id);
            written.delete(text);
          } else if (what === 'send' && held.annotations.length > 0) sent.push(await sendAs(drafts, 100 + n));
          else if (what === 'cancel' && sent.length > 0) {
            const gone = sent[at % sent.length]!;
            sent = sent.filter((entry) => entry !== gone);
            drafts.takeBack(C, gone);
          }
        }
        const { annotations, words } = open(storage).get(C, 'A3-2');
        const messages = sent.flatMap((entry) => (entry.kind === 'user.message' ? [entry.content] : []));
        const texts = messages.flatMap(({ refs = [] }) => refs.flatMap((ref) => ('text' in ref ? [ref.text] : [])));
        expect([...annotations.map(({ text }) => text), ...texts].toSorted()).toEqual([...written.keys()].toSorted());
        for (const { text, start } of annotations) expect(start).toBe(written.get(text));
        const all = [words, ...messages.map(({ text }) => text)].join('');
        for (const each of said) expect(all.split(each)).toHaveLength(2);
      }),
      { seed: 20261222, numRuns: 200 },
    );
  });
});

describe('引文和话的上限', () => {
  it('2,000 个字可以，2,001 个不行，写明选了多少', () => {
    expect(quoteHold('字'.repeat(2000), 0)).toBeUndefined();
    expect(quoteHold('字'.repeat(2314), 0)).toBe(
      '选中了 2,314 个字，一条批注最多引 2,000 个字。选短一些再写，或者分成两条',
    );
  });

  it('没发的已经有 50 条：先发出去', () => {
    expect(quoteHold('字', 49)).toBeUndefined();
    expect(quoteHold('字', 50)).toBe('一次最多发 50 条批注，没发的已经有 50 条。先发出去再写');
  });

  it('取消之后超过 50 条：先发正文里在前的 50 条和那句话，剩下的留着', async () => {
    const drafts = open();
    for (let n = 0; n < 53; n += 1) drafts.add(C, 'A3-2', note(`n${n}`, 1000 - n));
    drafts.write(C, 'A3-2', '一句');
    expect(goingNow(drafts.get(C, 'A3-2').annotations)).toHaveLength(50);
    let went: DraftAnnotation[] = [];
    await drafts.send(C, 'A3-2', (annotations) => {
      went = annotations;
      return Promise.resolve({ seq: 9 });
    });
    expect([went.length, went[0]!.id, went[49]!.id]).toEqual([50, 'n52', 'n3']);
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['n0', 'n1', 'n2']);
    expect(drafts.get(C, 'A3-2').words).toBe('');
  });
});

describe('已发的', () => {
  const sent = [
    { entry: 12, at: '2026-12-22T03:15:00.000Z', quote: '一', text: '甲' },
    { entry: 12, at: '2026-12-22T03:15:00.000Z', quote: '二', text: '乙' },
    { entry: 30, at: '2026-12-22T05:00:00.000Z', quote: '一', text: '丙' },
  ];

  it('每次发送一组，新的在前，组里次序不变', () => {
    expect(sentGroups(sent).map(({ entry, annotations }) => [entry, annotations.map(({ text }) => text)])).toEqual([
      [30, ['丙']],
      [12, ['甲', '乙']],
    ]);
  });

  it('刚发的写「刚才」，早些的写几点', () => {
    const at = new Date(2026, 11, 22, 11, 15).toISOString();
    expect(sentLabel(at, new Date(2026, 11, 22, 11, 15, 40))).toBe('刚才发给 Coordinator');
    expect(sentLabel(at, new Date(2026, 11, 22, 15, 0))).toBe('今天 11:15 发给 Coordinator');
    expect(sentLabel(at, new Date(2026, 11, 23, 15, 0))).toBe('昨天 11:15 发给 Coordinator');
  });

  it('在正文里找回来：重复出现的词，这台设备发的回到原处，别的取同一次里前一条之后的那处', () => {
    const text = '一二一二一';
    const placed = (starts: Record<number, number[]>) =>
      placeSent(sentGroups(sent), starts, text).map(({ id, start }) => [id, start]);
    expect(placed({})).toEqual([
      ['30-0', 0],
      ['12-0', 0],
      ['12-1', 1],
    ]);
    expect(placed({ 12: [2, 3] })).toEqual([
      ['30-0', 0],
      ['12-0', 2],
      ['12-1', 3],
    ]);
    // One sent from another device: the second goes on from the first, never back before it.
    const later = [
      { entry: 40, at: AT, quote: '二', text: '甲' },
      { entry: 40, at: AT, quote: '一', text: '乙' },
    ];
    expect(placeSent(sentGroups(later), {}, text).map(({ start }) => start)).toEqual([1, 2]);
  });

  it('发出去之后这台设备记得每条在哪', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.add(C, 'A3-2', note('b', 10));
    await drafts.send(C, 'A3-2', () => Promise.resolve({ seq: 77 }));
    expect(open(storage).get(C, 'A3-2').placed).toEqual({ 77: [10, 40] });
  });

  it('正文里没有的不标', () => {
    expect(placeSent(sentGroups([{ entry: 1, at: AT, quote: '没有', text: '话' }]), {}, '正文')).toEqual([]);
  });
});

describe('Thread 上和文件上写什么', () => {
  it('一条消息批注了哪一版、几条；回复和普通的话没有', () => {
    const says = (refs?: unknown) =>
      ({ ...userSays(3, AT, ''), content: { text: '', ...(refs ? { refs } : {}) } }) as unknown as ThreadEntry;
    expect(
      pointedAnnotations(
        says([
          { to: 'A3-2', quote: '一', text: '甲' },
          { to: 'A3-2', quote: '二', text: '乙' },
        ]),
      ),
    ).toEqual([{ artifact: 'A3-2', count: 2 }]);
    expect(pointedAnnotations(says([{ to: 'E:4' }]))).toEqual([]);
    expect(pointedAnnotations(says())).toEqual([]);
  });

  it('没发的提醒：最新版上有就写几条，在旧版上写明是哪一版，内容清理了的不算', () => {
    const version = (n: number, clearedAt: string | null = null) =>
      ({ n: 3, version: n, path: '/p', entry: n, clearedAt }) as unknown as CoordinatorArtifact;
    const versions = [version(3), version(2), version(1)];
    const counts = (held: Record<string, number>) => (id: string) => held[id] ?? 0;
    expect(unsentOf(versions, counts({}))).toBeNull();
    expect(unsentOf(versions, counts({ 'A3-3': 3, 'A3-1': 1 }))).toEqual({
      artifact: versions[0],
      words: '3 条批注没发',
    });
    expect(unsentOf(versions, counts({ 'A3-1': 1, 'A3-2': 2 }))).toEqual({
      artifact: versions[1],
      words: 'A3-2 上 2 条批注没发',
    });
    expect(unsentOf([version(1, AT)], counts({ 'A3-1': 1 }))).toBeNull();
  });
});
