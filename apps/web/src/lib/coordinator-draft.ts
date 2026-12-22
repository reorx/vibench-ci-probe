import type { DraftAttachment } from '../features/attachments/use-attachment-draft.ts';
import { type KeptAttachment, keptAttachments } from './attachments.ts';
import { keptTarget, replyHold, type ReplyTarget } from './coordinator-refs.ts';
import { isBlank } from './forms.ts';

// What the user is writing to a Coordinator's Router, one draft per Coordinator, held by whoever renders
// the work page so it outlives the input (an End takes it away, going home unmounts the page). A send
// belongs to the draft, not to the input that started it. What goes leaves the draft in the same step,
// before anything is asked of the network, and is held in `sending` until the answer: the same words are
// never both on their way and in the input, where the next Enter would send them again. Meanwhile the
// draft does not go again, from this input or a later one; what is written then is a new draft. A success
// drops what was held; a failed send, thrown or rejected, puts it back in front of the new words
// (`putBack`), to edit and send again. While an input method is picking characters in the input
// (`compose`) they wait in `sending` until it is done: changing the text would break it off. `clear`
// ends all of that: a send made before it no longer says anything about any draft, whether it succeeds
// or fails.
//
// The draft holds the files that go with the words too (coordinator-interactions.md「附件（9b）」),
// each uploaded as it is added (features/attachments). They go only when every one is uploaded, the
// words may then be blank. They leave and come back with the words; one added while the send waited is
// the new draft's.
//
// The message the words reply to is part of the draft as well (「回复一条消息」): it goes, comes back and is handed
// over with them. One picked while a send waits stands when that send fails: the words that come back join it.

/** Words and the files that go with them. */
export interface DraftContent {
  text: string;
  /** The files to go with the words, in the order added. */
  attachments: readonly DraftAttachment[];
  /** The message the words reply to; absent for words that reply to none. */
  reply?: ReplyTarget;
}

export interface ComposerDraft extends DraftContent {
  /** Counts every change of the text, so the same text written again is a different edit. */
  edit: number;
  /** What a send took out of the draft and waits for the answer to, or null. */
  sending: DraftContent | null;
}

const NO_DRAFT: ComposerDraft = { text: '', attachments: [], edit: 0, sending: null };

/** What a reload hands over of one draft: its text alone as before, or with the uploads done and what it replies to. */
type KeptDraft = string | { text: string; attachments: KeptAttachment[]; reply?: ReplyTarget };

export interface DraftStore {
  get(id: string): ComposerDraft;
  edit(id: string, text: string): void;
  /** Changes the draft's files from what they are when the change lands (an upload done). */
  attach(id: string, change: (current: DraftAttachment[]) => DraftAttachment[]): void;
  /** Has the draft reply to `target`, in place of the one before; null: to none. The words stay as they are. */
  reply(id: string, target: ReplyTarget | null): void;
  /** Puts words and files back in the draft, in front of what is there, on lines of their own. */
  putBack(id: string, content: DraftContent): void;
  /**
   * An input method began picking characters in the draft's input: until the function returned is
   * called, a failed send does not put its words back.
   */
  compose(id: string): () => void;
  /** Forgets every draft and every send still waiting: another account or host. */
  clear(): void;
  /**
   * What is written and not known to be sent, by Coordinator; undefined when there is nothing. What
   * waits for its answer is in it: better there twice than lost.
   */
  unsent(): Record<string, KeptDraft> | undefined;
  /**
   * Takes the draft's words and files out and sends them through `deliver`, the files as their upload
   * ids, unless there is nothing to send, a file is not uploaded (sendHold), a reply starts with an @name
   * (replyHold), or it already waits on a send. `blank`: there is something to send besides the words and files (the option picked on an
   * answer card).
   */
  send(
    id: string,
    deliver: (text: string, attachments: string[], reply?: ReplyTarget) => Promise<unknown> | void,
    options?: { blank?: boolean },
  ): void;
  subscribe(listener: () => void): () => void;
  /** Changes only when a draft does: for useSyncExternalStore. */
  snapshot(): Readonly<Record<string, ComposerDraft>>;
}

/** Why the draft cannot go yet though it has files, as the input says it; undefined when nothing holds it. */
export function sendHold(draft: Pick<ComposerDraft, 'attachments'>): string | undefined {
  if (draft.attachments.some((item) => item.status === 'uploading')) return '附件上传中，传完才能发';
  if (draft.attachments.some((item) => item.status === 'failed')) return '有附件上传失败：重试或删掉之后才能发';
  return undefined;
}

/** Whether the draft has anything to send: words, or files. */
export function hasContent(draft: ComposerDraft): boolean {
  return !isBlank(draft.text) || draft.attachments.length > 0;
}

/**
 * The draft's files and the ones on their way, which come back if the send fails: what a file added now
 * must not share a name with, nor go over the limit together with.
 */
export function heldAttachments(draft: ComposerDraft): readonly DraftAttachment[] {
  return draft.sending ? [...draft.sending.attachments, ...draft.attachments] : draft.attachments;
}

/** `first` in front of `then`, on lines of their own; they reply to what was picked last. */
function joined(first: DraftContent, then: DraftContent): DraftContent {
  return {
    text: first.text !== '' && then.text !== '' ? `${first.text}\n${then.text}` : first.text + then.text,
    attachments: [...first.attachments, ...then.attachments],
    reply: then.reply ?? first.reply,
  };
}

/** Whether something holds the draft back: its files, whom it is written to, or a send not answered yet. */
function heldBack(draft: ComposerDraft): boolean {
  return sendHold(draft) !== undefined || replyHold(draft) !== undefined || draft.sending !== null;
}

/** Whether Enter or the button sends the draft now. */
export function canSend(draft: ComposerDraft): boolean {
  return hasContent(draft) && !heldBack(draft);
}

/**
 * The desktop input's 发送 button (KI-162): there while the draft has files, which Enter alone did not
 * tell how to send; words alone go with Enter as before. Held back as Enter is. The phone's input
 * always has its own.
 */
export function sendButton(draft: ComposerDraft): { disabled: boolean } | undefined {
  if (draft.attachments.length === 0) return undefined;
  return { disabled: !canSend(draft) };
}

/**
 * The key of the draft of words to a Worker in its session: one per Coordinator and Worker (web.md P5),
 * in the same store as the Router's, whose keys are the Coordinators' ids. A NUL cannot be in either.
 */
export function workerDraftKey(id: string, name: string): string {
  return `${id}\u0000${name}`;
}

/** The key the Coordinators' drafts are handed over a reload under (connection/reload-drafts.ts). */
const COORDINATOR_DRAFTS = 'coordinators';

interface Handover {
  keep(key: string, current: () => unknown): () => void;
  take<T>(key: string, recognise: (kept: unknown) => T | undefined): T | undefined;
}

/**
 * The app's draft store: every Coordinator's draft is written down just before a reload the versions
 * ask for, whichever page is open, and put back after it, with the files uploaded by then.
 */
export function createKeptDraftStore(handover: Handover): DraftStore {
  const store = createDraftStore();
  const kept = handover.take(COORDINATOR_DRAFTS, (value) =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined,
  );
  for (const [id, value] of Object.entries(kept ?? {})) {
    if (typeof value === 'string') {
      store.edit(id, value);
      continue;
    }
    if (typeof value !== 'object' || value === null) continue;
    const { text, attachments, reply } = value as Record<string, unknown>;
    if (typeof text !== 'string') continue;
    store.edit(id, text);
    const files = keptAttachments(attachments) ?? [];
    if (files.length > 0) store.attach(id, () => files.map(fromKept));
    const target = keptTarget(reply);
    if (target) store.reply(id, target);
  }
  handover.keep(COORDINATOR_DRAFTS, () => store.unsent());
  return store;
}

/** An upload a reload handed over, as it was done. */
function fromKept(kept: KeptAttachment): DraftAttachment {
  return { key: kept.id, name: kept.name, mime: kept.mime, size: kept.size, status: 'done', upload: kept };
}

/** The uploads done of a draft, as a reload keeps them. */
function keptOf(attachments: readonly DraftAttachment[]): KeptAttachment[] {
  return attachments.flatMap((item) => {
    if (item.status !== 'done' || !item.upload) return [];
    const { id, name, mime, size, width, height } = item.upload;
    return [{ id, name, mime, size, width, height }];
  });
}

/** Lets go of the page's copies of files that leave the draft. */
function release(attachments: readonly DraftAttachment[]) {
  for (const item of attachments) if (item.url) URL.revokeObjectURL(item.url);
}

export function createDraftStore(): DraftStore {
  let drafts: Readonly<Record<string, ComposerDraft>> = {};
  /** How many times the store was cleared: which of them a send's answer belongs to. */
  let clears = 0;
  /** The inputs an input method is at work in, by draft, and the failed send waiting for each to be done. */
  const composing = new Map<string, Set<object>>();
  const waiting = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  const get = (id: string) => drafts[id] ?? NO_DRAFT;
  const set = (id: string, draft: ComposerDraft) => {
    drafts = { ...drafts, [id]: draft };
    for (const listener of listeners) listener();
  };
  const withBack = (draft: ComposerDraft, content: DraftContent): ComposerDraft => ({
    ...draft,
    ...joined(content, draft),
    edit: draft.edit + 1,
  });
  const settled = (id: string, went: DraftContent, ok: boolean) => {
    const draft = { ...get(id), sending: null };
    if (ok) release(went.attachments);
    // In one step: the input never shows the draft free to go without the words that came back.
    set(id, ok ? draft : withBack(draft, went));
  };
  return {
    get,
    clear: () => {
      clears += 1;
      waiting.clear();
      for (const draft of Object.values(drafts)) release(heldAttachments(draft));
      drafts = {};
      for (const listener of listeners) listener();
    },
    unsent: () => {
      const written = Object.entries(drafts).flatMap(([id, draft]): [string, KeptDraft][] => {
        const { text, attachments, reply } = draft.sending ? joined(draft.sending, draft) : draft;
        const files = keptOf(attachments);
        if (files.length > 0 || reply) return [[id, { text, attachments: files, ...(reply && { reply }) }]];
        return text !== '' ? [[id, text]] : [];
      });
      return written.length > 0 ? Object.fromEntries(written) : undefined;
    },
    edit: (id, text) => {
      const draft = get(id);
      set(id, { ...draft, text, edit: draft.edit + 1 });
    },
    attach: (id, change) => {
      const draft = get(id);
      const next = change([...draft.attachments]);
      const same =
        next.length === draft.attachments.length && next.every((item, index) => item === draft.attachments[index]);
      if (!same) set(id, { ...draft, attachments: next });
    },
    reply: (id, target) => {
      const draft = get(id);
      if (draft.reply?.seq !== target?.seq) set(id, { ...draft, reply: target ?? undefined });
    },
    putBack: (id, content) => set(id, withBack(get(id), content)),
    compose: (id) => {
      const inputs = composing.get(id) ?? new Set();
      const input = {};
      composing.set(id, inputs.add(input));
      return () => {
        if (!inputs.delete(input) || inputs.size > 0) return;
        composing.delete(id);
        const back = waiting.get(id);
        waiting.delete(id);
        back?.();
      };
    },
    send: (id, deliver, { blank = false } = {}) => {
      const draft = get(id);
      if ((!blank && !hasContent(draft)) || heldBack(draft)) return;
      const went: DraftContent = { text: draft.text, attachments: draft.attachments, reply: draft.reply };
      set(id, { text: '', attachments: [], edit: draft.edit + 1, sending: went });
      const sentAfter = clears;
      const answered = (ok: boolean) => {
        if (clears !== sentAfter) return;
        // Only one: the draft does not go again before its words are back.
        if (!ok && composing.has(id)) waiting.set(id, () => settled(id, went, false));
        else settled(id, went, ok);
      };
      let result: Promise<unknown> | void;
      try {
        result = deliver(
          went.text,
          went.attachments.flatMap((item) => (item.upload ? [item.upload.id] : [])),
          went.reply,
        );
      } catch {
        // The caller shows what went wrong; here a failure only means the words come back.
        answered(false);
        return;
      }
      Promise.resolve(result).then(
        () => answered(true),
        () => answered(false),
      );
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => drafts,
  };
}
