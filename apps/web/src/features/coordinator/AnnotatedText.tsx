import { MessageSquarePlus, MessageSquareText, X } from 'lucide-react';
import { flushSync } from 'react-dom';
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet.tsx';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import {
  annotationHold,
  goingNow,
  inTextOrder,
  type Placed,
  placeDrafts,
  placeSent,
  quoteHold,
  sentLabel,
} from '@/lib/coordinator-annotations.ts';
import { isBlank } from '@/lib/forms.ts';
import { type AnnotationMarks, attachMarks, type Mark, type Spot } from './annotation-marks.ts';
import { AnnotationEditor, AnnotationList, AnnotationPanel, Quote } from './AnnotationPanel.tsx';
import type { Annotating } from './use-annotating.ts';
import './annotations.css';

// The text of a Markdown Artifact in the viewer, with what the user says of it (kb/docs/coordinator/ui/02-work.md
// 「批注一份 Artifact」). A passage selected gets a button under it, never the box at once: the viewer is for reading
// and copying too. On the desktop the box opens at the passage and the list stands beside the text; on the phone both
// are sheets, and a strip under the text says what is not sent.

/** What is open: a passage being written on, or an annotation that was pressed. */
type Opened = { kind: 'new'; passage: Placed; spot: Spot } | { kind: 'held'; id: string; spot: Spot };

/** How long a mark stays forward after the list went to it. */
const LIT_MS = 1600;
/** How long the strip says it was sent. */
const SENT_MS = 4000;
/** How long the selection rests before the button goes under it: its ends are dragged on a phone. */
const REST_MS = 180;
const NEW = 'new';

export function AnnotatedText({
  annotating,
  area,
  escape,
  children,
}: {
  annotating: Annotating;
  /** The stretch of the viewer the text scrolls in. */
  area: (content: ReactNode) => ReactNode;
  /** Answers Esc before the viewer closes on it: whether something here took it. */
  escape: RefObject<(() => boolean) | null>;
  children: ReactNode;
}) {
  const { draft, sent, ended, focus } = annotating;
  const wide = useMediaQuery(WIDE_SCREEN);
  const now = new Date(useNow());
  const container = useRef<HTMLDivElement>(null);
  const library = useRef<AnnotationMarks>(null);
  /** The text as drawn, which the offsets count; read once it is. */
  const [text, setText] = useState<string>();
  const [selected, setSelected] = useState<Spot | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [listing, setListing] = useState(focus?.entry !== undefined);
  const [lit, setLit] = useState<string | null>(null);
  /** Words in the box that are not saved: closing it would lose them, a turned phone moves them to the other box. */
  const unsaved = useRef<string | null>(null);
  /** The press now going on is on something in the text that opens itself (a link). */
  const pressedThrough = useRef(false);

  const open = (next: Opened | null) => {
    unsaved.current = null;
    setOpened(next);
  };
  const letGo = () => {
    library.current?.release();
    setSelected(null);
  };

  const onSelect = useEffectEvent((passage: Placed | undefined) => {
    if (passage && opened) {
      if (unsaved.current !== null || !wide) return library.current?.release();
      open(null);
    }
    setSelected((passage && library.current?.spotOfSelection()) ?? null);
  });
  const onOpen = useEffectEvent((id: string) => {
    if (pressedThrough.current || unsaved.current !== null) return;
    setSelected(null);
    open({ kind: 'held', id, spot: library.current?.spotOf(id) ?? { top: 0, left: 0 } });
  });
  const editable = !ended;
  const editableAtFirst = useRef(editable);
  useEffect(() => {
    const held = attachMarks(container.current!, {
      editable: editableAtFirst.current,
      onSelect: (passage) => onSelect(passage),
      onOpen: (id) => onOpen(id),
    });
    library.current = held;
    setText(held.text());
    return () => {
      library.current = null;
      held.destroy();
    };
  }, []);
  useEffect(() => {
    library.current?.setEditable(editable);
  }, [editable]);

  const { annotations, placed } = draft;
  // The last written over the others: it is the one a press opens.
  const marks = useMemo<Mark[]>(
    () =>
      text === undefined
        ? []
        : [
            ...placeSent(sent.toReversed(), placed, text).map((each) => ({ ...each, kind: 'sent' as const })),
            ...placeDrafts(annotations, text).map((each) => ({ ...each, kind: 'draft' as const })),
          ],
    [text, sent, placed, annotations],
  );
  const writing = opened?.kind === 'new' ? opened.passage : undefined;
  useEffect(() => {
    library.current?.show(writing ? [...marks, { ...writing, id: NEW, kind: 'new' }] : marks);
  }, [marks, writing]);
  const forward = opened?.kind === 'held' ? opened.id : lit;
  useEffect(() => {
    library.current?.light(forward);
  }, [forward]);
  useEffect(() => {
    if (lit === null) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);
  const unplaced = useMemo(() => {
    if (text === undefined) return new Set<string>();
    const there = new Set(marks.map(({ id }) => id));
    const all = [...annotations, ...sent.flatMap((group) => group.annotations)];
    return new Set(all.flatMap(({ id }) => (there.has(id) ? [] : [id])));
  }, [text, marks, annotations, sent]);

  // A press anywhere else lets go of the passage selected, and closes the box unless that would lose words.
  const onPress = useEffectEvent((target: Element) => {
    const inText = container.current!.contains(target);
    pressedThrough.current = inText && target.closest('a, button') !== null;
    if (target.closest('[data-annotation-ui]')) return;
    if (wide && opened && unsaved.current === null) open(null);
    if (selected && !inText) letGo();
  });
  // The button follows the ends of the selection, which on a phone are moved after it is there.
  const onSelection = useEffectEvent(() => {
    if (!selected) return;
    const spot = library.current?.spotOfSelection();
    if (spot) setSelected(spot);
    // On a phone the browser may let go of the selection as the button is pressed.
    else if (wide) letGo();
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const press = (event: PointerEvent) => event.target instanceof Element && onPress(event.target);
    const selection = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onSelection(), REST_MS);
    };
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('selectionchange', selection);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('selectionchange', selection);
    };
  }, []);

  useEffect(() => {
    escape.current = () => {
      // The box takes its own Esc.
      if (document.activeElement?.closest('.an-editor')) return true;
      if (opened) open(null);
      else if (selected) letGo();
      else return false;
      return true;
    };
    return () => {
      escape.current = null;
    };
  });

  const write = () => {
    const passage = library.current?.selected();
    const spot = library.current?.spotOfSelection() ?? selected;
    // iOS opens the keyboard only for a field focused within the tap itself, so the box is there before it ends.
    flushSync(() => {
      letGo();
      if (passage && spot) open({ kind: 'new', passage, spot });
    });
    document.querySelector<HTMLElement>('.an-editor textarea[data-new]')?.focus();
  };
  const jump = (id: string) => {
    setListing(false);
    open(null);
    library.current?.scrollTo(id);
    setLit(id);
  };

  const boxed = opened && content(opened, annotating, now);
  const editor = boxed && (
    <OpenedBox
      key={opened.kind === 'new' ? NEW : opened.id}
      boxed={boxed}
      wide={wide}
      annotating={annotating}
      unsaved={unsaved}
      onClose={() => open(null)}
    />
  );
  return (
    <div className={`an an-view${wide ? '' : ' phone'}`}>
      {area(
        <div className="an-text">
          <div ref={container}>{children}</div>
          {selected ? (
            <button
              type="button"
              data-annotation-ui
              className="an-pick not-annotatable"
              style={{ top: selected.top + (wide ? 6 : 10), left: `clamp(0px, ${selected.left}px, calc(100% - 96px))` }}
              // The selection stays the browser's: ⌘C copies it.
              onMouseDown={(event) => event.preventDefault()}
              onClick={write}
            >
              <MessageSquarePlus aria-hidden />
              批注
            </button>
          ) : null}
          {wide && opened && boxed ? (
            <Popover spot={opened.spot} sent={boxed.kind === 'sent'}>
              {editor}
            </Popover>
          ) : null}
        </div>,
      )}
      {wide ? (
        annotating.panel ? (
          <AnnotationPanel annotating={annotating} now={now} unplaced={unplaced} onJump={jump} />
        ) : null
      ) : (
        <>
          <Strip annotating={annotating} onList={() => setListing(true)} />
          <PhoneSheet
            title={boxed ? boxed.title : '批注'}
            sub={boxed ? boxed.sub : annotating.artifact}
            open={boxed !== null || listing}
            onClose={() => (opened ? open(null) : setListing(false))}
            typing={opened?.kind === 'new'}
            guarded={() => unsaved.current !== null}
          >
            {editor ??
              (listing ? (
                <AnnotationList
                  annotating={annotating}
                  now={now}
                  device="这台手机"
                  empty={
                    ended
                      ? '这一版没有批注'
                      : '还没有批注。长按选中正文里的一段文字，点「批注」就能写。写好的先存在这台手机上，攒几条一起发。'
                  }
                  unplaced={unplaced}
                  onJump={jump}
                  onEdit={(id) => open({ kind: 'held', id, spot: { top: 0, left: 0 } })}
                />
              ) : null)}
          </PhoneSheet>
        </>
      )}
    </div>
  );
}

/** What stands in the box, and in the head of the phone's sheet. */
type Boxed = { title: string; sub?: string; quote: string } & (
  | { kind: 'new'; passage: Placed; hold: string | undefined }
  | { kind: 'draft'; id: string; text: string }
  | { kind: 'sent'; text: string }
);

/** Null for an annotation that is gone meanwhile: deleted in another tab. */
function content(opened: Opened, { draft, sent }: Annotating, now: Date): Boxed | null {
  if (opened.kind === 'new') {
    const { passage } = opened;
    return {
      kind: 'new',
      title: '写批注',
      quote: passage.quote,
      passage,
      hold: quoteHold(passage.quote, draft.annotations.length),
    };
  }
  const drafts = inTextOrder(draft.annotations);
  const at = drafts.findIndex(({ id }) => id === opened.id);
  if (at >= 0) {
    const { id, quote, text } = drafts[at]!;
    return { kind: 'draft', title: `第 ${at + 1} 条批注`, sub: '还没发', id, quote, text };
  }
  for (const group of sent) {
    const held = group.annotations.find(({ id }) => id === opened.id);
    if (held) return { kind: 'sent', title: '批注', sub: sentLabel(group.at, now), quote: held.quote, text: held.text };
  }
  return null;
}

function OpenedBox({
  boxed,
  wide,
  annotating,
  unsaved,
  onClose,
}: {
  boxed: Boxed;
  wide: boolean;
  annotating: Annotating;
  unsaved: RefObject<string | null>;
  onClose: () => void;
}) {
  const { ended, draft } = annotating;
  // One not sent is read alone while it is on its way, or when nothing can be sent any more.
  const still = boxed.kind === 'draft' && (ended || draft.sending);
  if (boxed.kind === 'sent' || still)
    return (
      <>
        <Quote sent={boxed.kind === 'sent'}>{boxed.quote}</Quote>
        <p className="said">{boxed.text}</p>
        {wide ? (
          <div className="an-bar">
            <span className="an-note">{boxed.kind === 'sent' ? boxed.sub : draft.sending ? '正在发送' : '还没发'}</span>
            <span className="an-grow" />
            <button type="button" className="an-b" onClick={onClose}>
              关闭
            </button>
          </div>
        ) : null}
      </>
    );
  const done = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <>
      <Quote>{boxed.quote}</Quote>
      {boxed.kind === 'new' ? (
        <AnnotationEditor
          fresh
          hold={boxed.hold}
          saveLabel="保存批注"
          note={wide ? '先存在这台设备上，发出前可以改' : undefined}
          onSave={(text) => done(() => annotating.add(boxed.passage, text))()}
          onCancel={onClose}
          unsaved={unsaved}
        />
      ) : (
        <AnnotationEditor
          // On a phone the keyboard waits for a tap in the words: it is opened to be read first.
          autoFocus={wide}
          initial={boxed.text}
          saveLabel="保存"
          onSave={(text) => done(() => annotating.edit(boxed.id, text))()}
          onDelete={done(() => annotating.remove(boxed.id))}
          onCancel={onClose}
          unsaved={unsaved}
        />
      )}
    </>
  );
}

/** The box at a passage on the desktop, under its last line and within the text. */
function Popover({ spot, sent, children }: { spot: Spot; sent: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // In braces: the browser's scrollIntoView gives a promise back, which React would take for the clean-up.
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="批注"
      data-annotation-ui
      className={`an-pop not-annotatable${sent ? ' sent' : ''}`}
      style={{ top: spot.top + 6, left: `clamp(0px, ${spot.left}px, max(0px, 100% - 380px))` }}
    >
      {children}
    </div>
  );
}

/** Under the text on the phone, always there: the list, what is not sent, and what sends it. */
function Strip({ annotating, onList }: { annotating: Annotating; onList: () => void }) {
  const { draft, sent, ended } = annotating;
  const [went, setWent] = useState(false);
  useEffect(() => {
    if (!went) return;
    const timer = setTimeout(() => setWent(false), SENT_MS);
    return () => clearTimeout(timer);
  }, [went]);
  const waiting = draft.annotations.length;
  const all = waiting + sent.reduce((sum, group) => sum + group.annotations.length, 0);
  const along = !isBlank(draft.words);
  const hold = annotationHold(draft.words);
  const problem = waiting > 0 && !ended ? (hold ?? draft.failure) : null;
  const state =
    waiting > 0
      ? // The button says as many, and there is no room beside its longer words.
        along && waiting === all && !ended
        ? ''
        : `${waiting} 条没发`
      : went
        ? '已发给 Coordinator'
        : all > 0
          ? '都已发'
          : ended
            ? '没有批注'
            : '长按选中文字就能写';
  return (
    <div className="an-foot" data-annotation-ui>
      {problem ? (
        <p className="an-hold" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="an-strip">
        <button type="button" className="an-list" onClick={onList}>
          <MessageSquareText aria-hidden />
          批注{all > 0 ? ` ${all}` : ''}
        </button>
        <span className={`an-state${waiting > 0 ? ' waiting' : ''}`} role="status">
          {state}
        </span>
        {waiting > 0 && !ended ? (
          <button
            type="button"
            className="an-go"
            disabled={draft.sending || hold !== undefined}
            onClick={() => void annotating.send().then(setWent)}
          >
            {draft.sending ? '正在发送' : `发送 ${goingNow(draft.annotations).length} 条批注${along ? '和一句话' : ''}`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function PhoneSheet({
  title,
  sub,
  open,
  onClose,
  typing,
  guarded,
  children,
}: {
  title: string;
  sub?: string;
  open: boolean;
  onClose: () => void;
  /** It opens to be written in: the focus stays in its field. Otherwise no keyboard comes over it. */
  typing: boolean;
  /** Whether a tap outside would lose words. */
  guarded: () => boolean;
  children: ReactNode;
}) {
  // What it showed stays while it slides away.
  const [shown, setShown] = useState({ title, sub, children });
  if (open && (shown.children !== children || shown.title !== title || shown.sub !== sub))
    setShown({ title, sub, children });
  const drawn = open ? { title, sub, children } : shown;
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-annotation-ui
        aria-describedby={undefined}
        className="an an-sheet"
        onOpenAutoFocus={(event) => {
          if (!typing) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).querySelector('textarea')?.focus();
        }}
        onPointerDownOutside={(event) => guarded() && event.preventDefault()}
      >
        <SheetHeader>
          <SheetTitle>
            {drawn.title}
            {drawn.sub ? <span className="sub">{drawn.sub}</span> : null}
          </SheetTitle>
          <SheetClose className="an-shut" aria-label="关闭">
            <X size={18} aria-hidden />
          </SheetClose>
        </SheetHeader>
        <div className="an-scroll">{drawn.children}</div>
      </SheetContent>
    </Sheet>
  );
}
