import { reanchor } from './annotation-anchoring.ts';
import type { CoordinatorArtifact, CoordinatorArtifactAnnotationsResponse, CoordinatorRef } from './api/types.ts';
import { artifactId } from './coordinator-artifacts.ts';
import { mentionedAtStart } from './coordinator-refs.ts';
import type { ThreadEntry } from './coordinator-thread.ts';
import { dayLabel, formatClock } from './format.ts';
import { isBlank } from './forms.ts';

// The user's annotations on an Artifact's version
// (kb/plans/2026-12-21-worker-questions-and-artifact-loop/pointed-messages.md): a passage selected in the viewer
// and what the user says of it. Until they are sent they are drafts in this device's browser, by Coordinator and
// version, together with the words to go along. Sent, they are part of a message of the user's in the Thread, and
// the Server lists those of a version. A message cancelled before anyone was given it puts them back among the
// drafts. Never part of an answer: an Artifact is reviewed, a Question is answered.

/** A passage and what the user says of it. The offsets count the text as drawn (lib/annotation-text.ts). */
export interface DraftAnnotation {
  id: string;
  quote: string;
  start: number;
  end: number;
  text: string;
}

/** What a version has that is not sent, in the order it was written. */
export interface AnnotationDraft {
  annotations: readonly DraftAnnotation[];
  /** The user's words to go along; they may stay empty. */
  words: string;
  /** Where the passages of the messages sent from this device begin, by the message: a quote alone may occur twice. */
  placed: Readonly<Record<number, readonly number[]>>;
  sending: boolean;
  /** Why the last send did not go, until something is changed or sent again. */
  failure: string | null;
}

const NO_DRAFT: AnnotationDraft = { annotations: [], words: '', placed: {}, sending: false, failure: null };

/** The Server's limits (packages/coordinator src/components/message-refs.ts). */
export const QUOTE_LIMIT = 2000;
export const TEXT_LIMIT = 8192;
const SENT_AT_ONCE = 50;

/** As they stand in the text; of two that begin together the longer first. */
export function inTextOrder<T extends { start: number; end: number }>(annotations: readonly T[]): T[] {
  return annotations.toSorted((a, b) => a.start - b.start || b.end - a.end);
}

/** What goes when it is sent: a message takes so many, the rest waits for the next. */
export function goingNow(annotations: readonly DraftAnnotation[]): DraftAnnotation[] {
  return inTextOrder(annotations).slice(0, SENT_AT_ONCE);
}

/** Why nothing can be written on the passage selected; undefined when it can. `waiting`: how many are not sent. */
export function quoteHold(quote: string, waiting: number): string | undefined {
  if (quote.length > QUOTE_LIMIT)
    return `选中了 ${quote.length.toLocaleString('en-US')} 个字，一条批注最多引 ${QUOTE_LIMIT.toLocaleString('en-US')} 个字。选短一些再写，或者分成两条`;
  if (waiting >= SENT_AT_ONCE) return `一次最多发 ${SENT_AT_ONCE} 条批注，没发的已经有 ${waiting} 条。先发出去再写`;
  return undefined;
}

/** Why the words of an annotation cannot be saved, besides being blank; undefined when nothing holds them. */
export function textHold(text: string): string | undefined {
  if (text.length <= TEXT_LIMIT) return undefined;
  return `写了 ${text.length.toLocaleString('en-US')} 个字，一条批注最多 ${TEXT_LIMIT.toLocaleString('en-US')} 个字`;
}

/** Why the words cannot go along with the annotations; undefined when nothing holds them. */
export function annotationHold(words: string): string | undefined {
  const name = mentionedAtStart(words);
  return name ? `批注只发给 Coordinator。要直接对 ${name} 说，请另发一条消息` : undefined;
}

/** What goes with the message: each passage as selected, with the words as written. */
export function annotationRefs(artifact: string, annotations: readonly DraftAnnotation[]): CoordinatorRef[] {
  return annotations.map(({ quote, text }) => ({ to: artifact, quote, text }));
}

type Passage = Extract<CoordinatorRef, { quote: string }>;

/** What a message says of Artifacts, by version, in the order it says it. */
function passagesOf(entry: ThreadEntry): Map<string, Passage[]> {
  const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
  return Map.groupBy(
    refs.filter((ref) => 'quote' in ref),
    ({ to }) => to,
  );
}

/** The versions a message annotates, with how many passages of each. */
export function pointedAnnotations(entry: ThreadEntry): { artifact: string; count: number }[] {
  return Array.from(passagesOf(entry), ([artifact, held]) => ({ artifact, count: held.length }));
}

/** 「给 A3-2 搜索接口的 plan 写了 3 条批注」 in one line, where the box under the words cannot be. */
export function annotatedWords({ artifact, count }: { artifact: string; count: number }, title?: string): string {
  return `给 ${artifact}${title ? ` ${title} ` : ' '}写了 ${count} 条批注`;
}

/** The annotations of one message. */
export interface SentGroup {
  entry: number;
  at: string;
  annotations: readonly { id: string; quote: string; text: string }[];
}

/** What was sent of a version, by message, the latest first; those of a message in the order they went. */
export function sentGroups(
  sent: CoordinatorArtifactAnnotationsResponse['annotations'],
): SentGroup[] {
  return Array.from(
    Map.groupBy(sent, ({ entry }) => entry),
    ([entry, held]) => ({
      entry,
      at: held[0]!.at,
      annotations: held.map(({ quote, text }, n) => ({ id: `${entry}-${n}`, quote, text })),
    }),
  ).sort((a, b) => b.entry - a.entry);
}

const JUST_MS = 60_000;

/** 「今天 11:15 发给 Coordinator」. */
export function sentLabel(at: string, now: Date): string {
  const date = new Date(at);
  const when = +now - +date < JUST_MS ? '刚才' : `${dayLabel(date, now)} ${formatClock(at)} `;
  return `${when}发给 Coordinator`;
}

/** Where an annotation is marked in the text. */
export interface Placed {
  id: string;
  quote: string;
  start: number;
  end: number;
}

/**
 * Where the text says what was sent of it; one it does not say is left out. The Server keeps the quotes alone: where
 * one occurs twice, this device goes by where it was when it was sent (`placed`), another by the order, in which the
 * passages of a message went as they stand in the text.
 */
export function placeSent(groups: readonly SentGroup[], placed: AnnotationDraft['placed'], text: string): Placed[] {
  return groups.flatMap(({ entry, annotations }) => {
    let from = 0;
    return annotations.flatMap(({ id, quote }, n) => {
      const near = placed[entry]?.[n] ?? Math.max(text.indexOf(quote, from), 0);
      const found = placeDrafts([{ id, quote, start: near, end: near + quote.length }], text);
      from = found[0]?.start ?? from;
      return found;
    });
  });
}

/** Where the text says what the drafts were written on, now: it may be drawn another way since. */
export function placeDrafts(annotations: readonly Placed[], text: string): Placed[] {
  const found = reanchor(
    annotations.map(({ id, quote, start, end }) => ({ id, quote, start, end })),
    text,
  );
  return found.annotations.filter(({ id }) => !found.unplaced.includes(id));
}

/**
 * What a file's tag says of annotations written and not sent, and the version that has them: the latest of
 * `versions` (the latest first) that does. One older than the latest is named. A version whose content was
 * cleared cannot be opened to send them.
 */
export function unsentOf(
  versions: readonly CoordinatorArtifact[],
  count: (id: string) => number,
): { artifact: CoordinatorArtifact; words: string } | null {
  const artifact = versions.find((each) => each.clearedAt === null && count(artifactId(each)) > 0);
  if (!artifact) return null;
  const words = `${count(artifactId(artifact))} 条批注没发`;
  return { artifact, words: artifact === versions[0] ? words : `${artifactId(artifact)} 上 ${words}` };
}

/** Whether the list stands beside the text: one choice for every Artifact, in this browser. */
export const ANNOTATION_PANEL_KEY = 'vibench.annotations.panel.v1';

/** `window`: only reaching for `localStorage` already throws where the browser forbids it. */
type Page = { readonly localStorage: Pick<Storage, 'getItem' | 'setItem'> };

export function readPanelOpen(page: Page): boolean {
  return attempt(() => page.localStorage.getItem(ANNOTATION_PANEL_KEY)) === 'true';
}

export function keepPanelOpen(page: Page, open: boolean): void {
  // Without storage the choice holds on this page only.
  attempt(() => page.localStorage.setItem(ANNOTATION_PANEL_KEY, String(open)));
}

export const ANNOTATION_DRAFTS_KEY = 'vibench.annotations.v1';

type Kept = Pick<AnnotationDraft, 'annotations' | 'words' | 'placed'>;
type Versions = Readonly<Record<string, AnnotationDraft>>;
type All = Readonly<Record<string, Versions>>;

export interface AnnotationDrafts {
  /** Reads what this browser keeps for a host, and follows its other tabs. */
  start(scope: string): void;
  get(id: string, artifact: string): AnnotationDraft;
  add(id: string, artifact: string, annotation: DraftAnnotation): void;
  edit(id: string, artifact: string, annotation: string, text: string): void;
  remove(id: string, artifact: string, annotation: string): void;
  /** Changes the words to go along. */
  write(id: string, artifact: string, words: string): void;
  /**
   * Sends what the version has (`goingNow`) through `deliver`, in the order of the text, unless there is nothing, the
   * words are held (`annotationHold`) or a send waits for its answer. What went leaves the drafts once `deliver` has the
   * message it became; until then, and when it fails (`failed` says why), everything stays. Whether it went.
   */
  send(
    id: string,
    artifact: string,
    deliver: (annotations: DraftAnnotation[], words: string) => Promise<{ seq: number }>,
    failed?: (error: unknown) => string,
  ): Promise<boolean>;
  /**
   * Puts what a cancelled message said of Artifacts back, beside what was written since, and its words before those
   * written since. Told twice (two tabs), it does so once.
   */
  takeBack(id: string, entry: ThreadEntry): void;
  /** How many of those are not sent again or deleted yet. */
  takenBack(id: string, entry: ThreadEntry): number;
  /** Forgets every draft kept for this host: another account or host. */
  clear(): void;
  /** False when the browser refused to keep the last change: it is on this page only. */
  kept(): boolean;
  subscribe(listener: () => void): () => void;
}

/** The ID of the nth annotation taken back from a message. */
const backId = (seq: number, n: number) => `back-${seq}-${n}`;

/** The draft with what the message `seq` said of its version, and `words` said along, back in it. */
function withBack(draft: AnnotationDraft, seq: number, passages: readonly Passage[], words: string): AnnotationDraft {
  // Sent from another device, nothing says where they were: in the order they went, found again by their quotes.
  const { [seq]: starts, ...placed } = draft.placed;
  const held = new Set(draft.annotations.map(({ id }) => id));
  const back = passages
    .map(({ quote, text }, n) => {
      const start = starts?.[n] ?? n;
      return { id: backId(seq, n), quote, start, end: start + quote.length, text };
    })
    .filter(({ id }) => !held.has(id));
  if (back.length === 0) return draft;
  return {
    ...draft,
    annotations: [...back, ...draft.annotations],
    words: [words, draft.words].filter((each) => !isBlank(each)).join('\n'),
    placed,
    failure: null,
  };
}

type StorageAccess = () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;

export function createAnnotationDrafts(storage: StorageAccess): AnnotationDrafts {
  let key = `${ANNOTATION_DRAFTS_KEY}:local`;
  let all: All = {};
  let kept = true;
  /** How many times the drafts were cleared or another host's read: which of them a send's answer belongs to. */
  let clears = 0;
  let unfollow: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const get = (id: string, artifact: string) => all[id]?.[artifact] ?? NO_DRAFT;
  // Another tab writes the same item: each change starts from what is kept now, unless it could not be kept.
  const latest = () =>
    kept
      ? readDrafts(
          attempt(() => storage()?.getItem(key)),
          all,
        )
      : all;
  const change = (id: string, artifact: string, next: (draft: AnnotationDraft) => AnnotationDraft) => {
    const held = latest();
    all = { ...held, [id]: { ...held[id], [artifact]: next(held[id]?.[artifact] ?? NO_DRAFT) } };
    kept =
      attempt(() => {
        const store = storage();
        store?.setItem(key, writeDrafts(all));
        return store !== undefined;
      }) ?? false;
    emit();
  };
  const receive = (text: string | null) => {
    all = readDrafts(text, all);
    emit();
  };
  return {
    start: (scope) => {
      clears += 1;
      unfollow?.();
      key = `${ANNOTATION_DRAFTS_KEY}:${scope}`;
      all = {};
      kept = true;
      receive(attempt(() => storage()?.getItem(key)) ?? null);
      if (typeof window === 'undefined') return;
      const changed = (event: StorageEvent) => event.key === key && receive(event.newValue);
      window.addEventListener('storage', changed);
      unfollow = () => window.removeEventListener('storage', changed);
    },
    get,
    add: (id, artifact, annotation) =>
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: [...draft.annotations, annotation],
        failure: null,
      })),
    edit: (id, artifact, annotation, text) =>
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: draft.annotations.map((held) => (held.id === annotation ? { ...held, text } : held)),
        failure: null,
      })),
    remove: (id, artifact, annotation) =>
      change(id, artifact, (draft) => ({
        ...draft,
        annotations: draft.annotations.filter((held) => held.id !== annotation),
        failure: null,
      })),
    write: (id, artifact, words) => change(id, artifact, (draft) => ({ ...draft, words, failure: null })),
    send: async (id, artifact, deliver, failed = String) => {
      const { annotations, words, sending } = get(id, artifact);
      if (sending || annotations.length === 0 || annotationHold(words)) return false;
      const went = goingNow(annotations);
      const sentAfter = clears;
      change(id, artifact, (draft) => ({ ...draft, sending: true, failure: null }));
      try {
        const { seq } = await deliver(went, words);
        if (clears !== sentAfter) return true;
        const gone = new Set(went.map((each) => each.id));
        change(id, artifact, (draft) => ({
          annotations: draft.annotations.filter((held) => !gone.has(held.id)),
          words: draft.words === words ? '' : draft.words,
          placed: { ...draft.placed, [seq]: went.map(({ start }) => start) },
          sending: false,
          failure: null,
        }));
        return true;
      } catch (error) {
        if (clears === sentAfter)
          change(id, artifact, (draft) => ({ ...draft, sending: false, failure: failed(error) }));
        return false;
      }
    },
    takeBack: (id, entry) => {
      let words = entry.kind === 'user.message' ? entry.content.text : '';
      for (const [artifact, passages] of passagesOf(entry)) {
        const along = words;
        change(id, artifact, (draft) => withBack(draft, entry.seq, passages, along));
        words = '';
      }
    },
    takenBack: (id, entry) =>
      Array.from(passagesOf(entry), ([artifact, passages]) => {
        const ids = new Set(passages.map((_, n) => backId(entry.seq, n)));
        return get(id, artifact).annotations.filter((held) => ids.has(held.id)).length;
      }).reduce((sum, count) => sum + count, 0),
    clear: () => {
      clears += 1;
      all = {};
      attempt(() => storage()?.removeItem(key));
      emit();
    },
    kept: () => kept,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Reaching for the storage can itself be refused, and so can writing to it. */
function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}

function writeDrafts(all: All): string {
  const kept = Object.entries(all).flatMap(([id, versions]) => {
    const held = Object.entries(versions).flatMap(([artifact, { annotations, words, placed }]): [string, Kept][] =>
      annotations.length > 0 || !isBlank(words) || Object.keys(placed).length > 0
        ? [[artifact, { annotations, words, placed }]]
        : [],
    );
    return held.length > 0 ? [[id, Object.fromEntries(held)]] : [];
  });
  return JSON.stringify(Object.fromEntries(kept));
}

type Shape = Record<string, unknown>;
const isShape = (value: unknown): value is Shape =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is kept, whatever is not a draft left out. What only this page knows (a send on its way) comes from `held`. */
function readDrafts(text: string | null | undefined, held: All): All {
  const value: unknown = attempt(() => JSON.parse(text ?? '{}'));
  if (!isShape(value)) return {};
  const versions = (id: string, kept: unknown): Versions =>
    Object.fromEntries(
      Object.entries(isShape(kept) ? kept : {}).map(([artifact, draft]) => [
        artifact,
        readDraft(isShape(draft) ? draft : {}, held[id]?.[artifact]),
      ]),
    );
  return Object.fromEntries(Object.entries(value).map(([id, kept]) => [id, versions(id, kept)]));
}

function readDraft({ annotations, words, placed }: Shape, held: AnnotationDraft = NO_DRAFT): AnnotationDraft {
  return {
    annotations: Array.isArray(annotations) ? annotations.filter(isAnnotation) : [],
    words: typeof words === 'string' ? words : '',
    placed: isShape(placed)
      ? Object.fromEntries(Object.entries(placed).filter((each): each is [string, number[]] => isStarts(each[1])))
      : {},
    sending: held.sending,
    failure: held.failure,
  };
}

const isStarts = (value: unknown) => Array.isArray(value) && value.every(Number.isInteger);

function isAnnotation(value: unknown): value is DraftAnnotation {
  if (!isShape(value)) return false;
  const { id, quote, start, end, text } = value;
  return (
    typeof id === 'string' &&
    typeof quote === 'string' &&
    typeof text === 'string' &&
    Number.isInteger(start) &&
    Number.isInteger(end)
  );
}
