import { X } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { annotationHold, goingNow, inTextOrder, sentLabel, textHold } from '@/lib/coordinator-annotations.ts';
import { isBlank } from '@/lib/forms.ts';
import { HoverTip } from './HoverTip.tsx';
import type { Annotating } from './use-annotating.ts';

// The annotations of a version as a list, and the box one is written in (kb/docs/coordinator/ui/02-work.md
// 「批注一份 Artifact」). Beside the text on the desktop, in a sheet on the phone (AnnotatedText.tsx).

/** Writes the words of one annotation. ⌘↵ saves, Esc cancels (the viewer stays open for it, AnnotatedText.tsx). */
export function AnnotationEditor({
  initial = '',
  hold,
  autoFocus,
  fresh,
  saveLabel,
  note,
  onSave,
  onCancel,
  onDelete,
  unsaved,
}: {
  initial?: string;
  /** Why nothing can be saved on this passage. */
  hold?: string;
  autoFocus?: boolean;
  /** On a passage just selected: whoever opens it gives it the focus (AnnotatedText.tsx). */
  fresh?: boolean;
  saveLabel: string;
  /** Said beside the buttons. */
  note?: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  onDelete?: () => void;
  /** Keeps what is typed and not saved for whoever opened it, and starts from what it holds. */
  unsaved?: RefObject<string | null>;
}) {
  const [text, setText] = useState(() => unsaved?.current ?? initial);
  const field = useRef<HTMLTextAreaElement>(null);
  // On words already there, to go on writing after them.
  useEffect(() => field.current?.setSelectionRange(field.current.value.length, field.current.value.length), []);
  const held = hold ?? textHold(text);
  const ready = !held && !isBlank(text);
  const save = () => ready && onSave(text);
  return (
    <div className="an-editor">
      <textarea
        ref={field}
        aria-label="批注"
        placeholder="写你对这段的意见，原样发出"
        value={text}
        autoFocus={autoFocus}
        data-new={fresh || undefined}
        onChange={(event) => {
          setText(event.target.value);
          if (unsaved) unsaved.current = event.target.value === initial ? null : event.target.value;
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') onCancel();
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          save();
        }}
      />
      {held ? (
        <p className="an-hold" role="status">
          {held}
        </p>
      ) : null}
      <div className="an-bar">
        {onDelete ? (
          <button type="button" className="an-b danger" onClick={onDelete}>
            删除
          </button>
        ) : null}
        {note ? <span className="an-note">{note}</span> : null}
        <span className="an-grow" />
        <button type="button" className="an-b" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="an-b solid" disabled={!ready} onClick={save}>
          {saveLabel}
        </button>
      </div>
    </div>
  );
}

export function Quote({ sent, children }: { sent?: boolean; children: string }) {
  return <blockquote className={`an-quote${sent ? ' sent' : ''}`}>{children}</blockquote>;
}

/**
 * Those not sent, with what sends them, then what was sent, by message. `onEdit`: on the phone an annotation is
 * edited in a sheet of its own; without it, in its place.
 */
export function AnnotationList({
  annotating,
  now,
  device,
  empty,
  unplaced,
  onJump,
  onEdit,
}: {
  annotating: Annotating;
  now: Date;
  /** 「这台设备」, 「这台手机」. */
  device: string;
  /** Said when there are none. */
  empty: ReactNode;
  /** Those the text does not say, which cannot be gone to. */
  unplaced: ReadonlySet<string>;
  onJump: (id: string) => void;
  onEdit?: (id: string) => void;
}) {
  const { draft, sent, sentError, ended, focus, kept } = annotating;
  const drafts = inTextOrder(draft.annotations);
  const [editing, setEditing] = useState<string | null>(null);
  const wanted = useRef<HTMLElement>(null);
  const entry = focus?.entry;
  // Read after the list is there: gone to once it is.
  const there = sent.some((group) => group.entry === entry);
  useEffect(() => {
    if (there) wanted.current?.scrollIntoView({ block: 'start' });
  }, [there, entry]);
  const passage = (id: string, quote: string) => (
    <button
      type="button"
      className="an-q"
      disabled={unplaced.has(id)}
      aria-label={`到正文里这一处：${quote}`}
      onClick={() => onJump(id)}
    >
      {quote}
    </button>
  );
  return (
    <>
      {drafts.length === 0 && sent.length === 0 && !sentError ? <p className="an-empty">{empty}</p> : null}
      {drafts.length > 0 ? (
        <section className="an-group" aria-label="没发的批注">
          <h4>
            没发的 <span className="n">{drafts.length}</span>
            <span className="sub">{kept ? `存在${device}的浏览器里` : '浏览器没存下来，关掉页面就没了'}</span>
          </h4>
          <ol>
            {drafts.map((held, at) => (
              <li key={held.id} data-annotation={held.id}>
                <span className="num">{at + 1}</span>
                {passage(held.id, held.quote)}
                {editing === held.id ? (
                  <AnnotationEditor
                    autoFocus
                    initial={held.text}
                    saveLabel="保存"
                    onSave={(text) => {
                      annotating.edit(held.id, text);
                      setEditing(null);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <>
                    <p className="said">{held.text}</p>
                    <div className="ops">
                      {ended ? null : (
                        <button
                          type="button"
                          aria-label={`修改第 ${at + 1} 条批注`}
                          disabled={draft.sending}
                          onClick={() => (onEdit ?? setEditing)(held.id)}
                        >
                          修改
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`删除第 ${at + 1} 条批注`}
                        disabled={draft.sending}
                        onClick={() => annotating.remove(held.id)}
                      >
                        删除
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ol>
          <SendBox annotating={annotating} />
        </section>
      ) : null}
      {sent.map((group) => (
        <section
          key={group.entry}
          ref={group.entry === entry ? wanted : undefined}
          className={`an-group sent${group.entry === entry ? ' wanted' : ''}`}
          aria-label="已发的批注"
        >
          <h4>
            已发的 <span className="n">{group.annotations.length}</span>
          </h4>
          <p className="when">
            {sentLabel(group.at, now)}
            {annotating.onThread ? (
              <button type="button" onClick={() => annotating.onThread!(group.entry)}>
                在 Thread 里看
              </button>
            ) : null}
          </p>
          <ol>
            {group.annotations.map(({ id, quote, text }, at) => (
              <li key={id} data-annotation={id}>
                <span className="num">{at + 1}</span>
                {passage(id, quote)}
                <p className="said">{text}</p>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {sentError ? (
        <p className="an-lost" role="status">
          已发的批注没读出来：{sentError}
          <button type="button" onClick={annotating.onReadSent}>
            再读一次
          </button>
        </p>
      ) : null}
    </>
  );
}

/** The words to go along, and the button that sends them all. */
function SendBox({ annotating }: { annotating: Annotating }) {
  const { draft, ended } = annotating;
  if (ended)
    return (
      <div className="an-send">
        <p className="an-note">这个 Coordinator 已经 End，Reopen 之后才能发</p>
      </div>
    );
  const hold = annotationHold(draft.words);
  const count = goingNow(draft.annotations).length;
  const left = draft.annotations.length - count;
  return (
    <div className="an-send">
      {left > 0 ? <p className="an-note">{`一次最多发 ${count} 条，剩下 ${left} 条留着，发完这次再发`}</p> : null}
      <textarea
        aria-label="另外想说的话"
        placeholder="另外想说的话，和批注一起发（可不填）"
        value={draft.words}
        disabled={draft.sending}
        onChange={(event) => annotating.write(event.target.value)}
      />
      {(hold ?? draft.failure) ? (
        <p className="an-hold" role="status">
          {hold ?? draft.failure}
        </p>
      ) : null}
      <button
        type="button"
        className="an-go"
        disabled={draft.sending || hold !== undefined}
        onClick={() => void annotating.send()}
      >
        {draft.sending ? '正在发送' : `发送 ${count} 条批注给 Coordinator`}
      </button>
    </div>
  );
}

/** The list beside the text on the desktop. */
export function AnnotationPanel({
  annotating,
  now,
  unplaced,
  onJump,
}: {
  annotating: Annotating;
  now: Date;
  unplaced: ReadonlySet<string>;
  onJump: (id: string) => void;
}) {
  return (
    <aside className="an-side" aria-label="批注" data-annotation-ui>
      <div className="an-head">
        批注 <span className="sub">{annotating.artifact}</span>
        <HoverTip tip="收起">
          <button type="button" aria-label="收起批注" onClick={() => annotating.setPanel(false)}>
            <X size={15} aria-hidden />
          </button>
        </HoverTip>
      </div>
      <AnnotationList
        annotating={annotating}
        now={now}
        device="这台设备"
        empty={
          annotating.ended ? '这一版没有批注' : '选中正文里的一段文字就能写批注。写好的先存在这台设备上，攒几条一起发。'
        }
        unplaced={unplaced}
        onJump={onJump}
      />
    </aside>
  );
}
