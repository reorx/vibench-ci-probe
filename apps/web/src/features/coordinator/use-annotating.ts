import { useMemo, useState, useSyncExternalStore } from 'react';
import { useSentAnnotations } from '@/app/coordinator-queries.ts';
import { annotationDrafts, sync } from '@/app/runtime.ts';
import {
  annotationRefs,
  type AnnotationDraft,
  keepPanelOpen,
  type Placed,
  readPanelOpen,
  type SentGroup,
  sentGroups,
} from '@/lib/coordinator-annotations.ts';
import { annotationFailure, errorWords } from '@/lib/coordinator-error.ts';
import { localId } from '@/lib/local-id.ts';

/** What the viewer was opened for: the annotations of a version; with `entry`, those a message sent. */
export interface AnnotationFocus {
  entry?: number;
}

/** The annotations on the version shown in the viewer, and what can be done with them. */
export interface Annotating {
  /** `A3-2`. */
  artifact: string;
  draft: AnnotationDraft;
  /** False when the browser refused to keep the drafts: they are gone with the page. */
  kept: boolean;
  sent: readonly SentGroup[];
  /** Why what was sent could not be read. */
  sentError: string | null;
  onReadSent: () => void;
  /** Nothing can be written or sent once the Coordinator ended. */
  ended: boolean;
  /** Whether the list stands beside the text (the desktop). */
  panel: boolean;
  setPanel: (open: boolean) => void;
  focus: AnnotationFocus | undefined;
  add: (passage: Placed, text: string) => void;
  edit: (id: string, text: string) => void;
  remove: (id: string) => void;
  write: (words: string) => void;
  send: () => Promise<boolean>;
  /** Closes the viewer and goes to a message of the Thread; absent where no Thread is behind it. */
  onThread?: (entry: number) => void;
}

/** `artifact`: the version shown, undefined when it is not one that can be annotated. */
export function useAnnotating({
  id,
  artifact,
  ended,
  focus,
  onThread,
}: {
  id: string;
  artifact: string | undefined;
  ended: boolean;
  focus: AnnotationFocus | undefined;
  onThread?: (entry: number) => void;
}): Annotating | undefined {
  const drafts = annotationDrafts;
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(id, artifact ?? ''));
  const kept = useSyncExternalStore(drafts.subscribe, drafts.kept);
  const read = useSentAnnotations(id, artifact);
  const sent = useMemo(() => sentGroups(read.data?.annotations ?? []), [read.data]);
  const [panel, setOpen] = useState(() => focus !== undefined || readPanelOpen(window));
  const setPanel = (open: boolean) => {
    setOpen(open);
    keepPanelOpen(window, open);
  };
  if (artifact === undefined) return undefined;
  return {
    artifact,
    draft,
    kept,
    sent,
    sentError: read.error && !read.data ? errorWords(read.error) : null,
    onReadSent: () => void read.refetch(),
    ended,
    panel,
    setPanel,
    focus,
    add: ({ quote, start, end }, text) => {
      drafts.add(id, artifact, { id: localId(), quote, start, end, text });
      setPanel(true);
    },
    edit: (annotation, text) => drafts.edit(id, artifact, annotation, text),
    remove: (annotation) => drafts.remove(id, artifact, annotation),
    write: (words) => drafts.write(id, artifact, words),
    send: () =>
      drafts.send(
        id,
        artifact,
        (annotations, words) => sync.coordinators.send(id, words, [], { refs: annotationRefs(artifact, annotations) }),
        annotationFailure,
      ),
    onThread,
  };
}
