import { visibleToRouter } from '../entries.ts';
import { entryId } from '../entry-id.ts';
import { and, desc, eq, isNotNull, max, min } from 'drizzle-orm';
import { CoordinatorsError, type Tx } from '../host.ts';
import { refuse } from '../refusal.ts';
import {
  crdQuestions,
  crdRouterSessions,
  crdBatchAttempts,
  crdEntries,
  type QuestionRow,
  type Answer,
} from '../schema.ts';
import type { QuestionAnswer, QuestionAnswerInput } from '../types.ts';
import { type AttemptKey, insertQuestion, patchQuestion, recordQuestionNotice } from '../store.ts';

export function questions(tx: Tx, id: string) {
  return tx.select().from(crdQuestions).where(eq(crdQuestions.coordinatorId, id)).orderBy(crdQuestions.n).all();
}
export function openWorkerQuestionIds(tx: Tx, id: string, name: string) {
  return questions(tx, id)
    .filter((q) => q.forWorker === name && (q.status === 'open' || q.status === 'proposed'))
    .map((q) => 'Q' + q.n);
}
export function questionRow(tx: Tx, id: string, n: number) {
  return tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.n, n)))
    .get();
}
export function waitingSince(tx: Tx, id: string, name: string) {
  return tx
    .select({ at: min(crdQuestions.statusSince) })
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.forWorker, name), eq(crdQuestions.status, 'open')))
    .get()?.at;
}
type DeliveryEvidence = (tx: Tx, sessionId: string, inputId: string) => boolean;
function sourceLinks(tx: Tx, id: string, worker: string | null, delivered: DeliveryEvidence) {
  if (worker === null) return [];
  // An entry may already have a batch even when delivery never obtained a Router input.
  const candidates = tx
    .select({ seq: crdEntries.seq, input: crdBatchAttempts.inputId, session: crdRouterSessions.sessionId })
    .from(crdEntries)
    .innerJoin(
      crdBatchAttempts,
      and(eq(crdBatchAttempts.coordinatorId, crdEntries.coordinatorId), eq(crdBatchAttempts.batch, crdEntries.inBatch)),
    )
    .innerJoin(
      crdRouterSessions,
      and(
        eq(crdRouterSessions.coordinatorId, crdBatchAttempts.coordinatorId),
        eq(crdRouterSessions.n, crdBatchAttempts.routerSession),
      ),
    )
    .where(
      and(
        eq(crdEntries.coordinatorId, id),
        eq(crdEntries.kind, 'worker.turn_end'),
        eq(crdEntries.from, worker),
        isNotNull(crdBatchAttempts.inputId),
        visibleToRouter(),
      ),
    )
    .orderBy(desc(crdEntries.seq))
    .all();
  const reply = candidates.find((row) => row.input !== null && delivered(tx, row.session, row.input));
  return reply ? [worker, entryId(reply.seq)] : [worker];
}

type QuestionInput = Pick<QuestionRow, 'question' | 'impact' | 'options' | 'recommend'>;

function validateQuestion(input: QuestionInput): void {
  const names = input.options.map((o) => o.name);
  if (
    !input.question.trim() ||
    !input.impact.trim() ||
    names.length < 2 ||
    names.some((n) => !n.trim()) ||
    new Set(names).size !== names.length ||
    !names.includes(input.recommend)
  )
    refuse({ kind: 'invalid_question' });
}

export function askQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  forWorker: string | null,
  entry: number,
  at: string,
  delivered: DeliveryEvidence,
): string[] {
  return createQuestions(tx, id, inputs, forWorker, entry, at, 'open', sourceLinks(tx, id, forWorker, delivered));
}

export function proposeQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  worker: string,
  entry: number,
  at: string,
) {
  return createQuestions(tx, id, inputs, worker, entry, at, 'proposed', [worker]);
}

function createQuestions(
  tx: Tx,
  id: string,
  inputs: QuestionInput[],
  forWorker: string | null,
  entry: number,
  at: string,
  status: 'open' | 'proposed',
  links: string[],
) {
  for (const input of inputs) validateQuestion(input);
  const last = tx
    .select({ n: max(crdQuestions.n) })
    .from(crdQuestions)
    .where(eq(crdQuestions.coordinatorId, id))
    .get();
  const first = (last?.n ?? 0) + 1;
  const rows = inputs.map(
    (input, index): QuestionRow => ({
      coordinatorId: id,
      n: first + index,
      ...input,
      forWorker,
      askedEntry: entry,
      links,
      proposedEntry: status === 'proposed' ? entry : null,
      status,
      statusSince: at,
      answer: null,
      answeredBy: null,
      cancelledBy: null,
      cancelReason: null,
      createdAt: at,
      updatedAt: at,
    }),
  );
  for (const row of rows) insertQuestion(tx, row);
  if (status === 'open') recordQuestionNotice(tx, rows);
  return rows.map(({ n }) => `Q${n}`);
}

function proposalLinks(tx: Tx, id: string, worker: string, entry: number, delivered: DeliveryEvidence) {
  const call = tx
    .select({ sessionId: crdEntries.sessionId, turn: crdEntries.turn })
    .from(crdEntries)
    .where(and(eq(crdEntries.coordinatorId, id), eq(crdEntries.seq, entry), visibleToRouter()))
    .get();
  if (call?.sessionId && call.turn !== null) {
    const reply = tx
      .select({ seq: crdEntries.seq })
      .from(crdEntries)
      .where(
        and(
          eq(crdEntries.coordinatorId, id),
          eq(crdEntries.kind, 'worker.turn_end'),
          eq(crdEntries.sessionId, call.sessionId),
          eq(crdEntries.turn, call.turn),
          visibleToRouter(),
        ),
      )
      .get();
    if (reply) return [worker, entryId(reply.seq)];
  }
  return sourceLinks(tx, id, worker, delivered);
}

export function releaseQuestions(
  tx: Tx,
  id: string,
  numbers: number[],
  entry: number,
  at: string,
  delivered: DeliveryEvidence,
) {
  if (new Set(numbers).size !== numbers.length) refuse({ kind: 'invalid_release' });
  // All group readers use Question number order, including the first ID of the notification.
  const rows = numbers
    .toSorted((a, b) => a - b)
    .map((n) => {
      const row = questionRow(tx, id, n);
      if (row?.status !== 'proposed' || !row.forWorker || row.proposedEntry === null)
        refuse({ kind: 'invalid_release' });
      return { ...row, forWorker: row.forWorker, proposedEntry: row.proposedEntry };
    });
  if (rows.some((q) => q.forWorker !== rows[0]!.forWorker)) refuse({ kind: 'mixed_workers' });
  const released = rows.map((row) => {
    const fields = {
      status: 'open' as const,
      askedEntry: entry,
      statusSince: at,
      updatedAt: at,
      links: proposalLinks(tx, id, row.forWorker, row.proposedEntry, delivered),
    };
    patchQuestion(tx, id, row.n, fields);
    return { ...row, ...fields };
  });
  recordQuestionNotice(tx, released);
  return released.map(({ n }) => 'Q' + n);
}

/**
 * Whether the Router asked the user any Question in this attempt (its ask_user's router.call is credited
 * to the attempt when it is made); refused calls asked nothing. The user's call of 2026-12-14: the reply
 * ending such a turn is not told, the Question's notice is. Only this attempt: an earlier one of the batch
 * that asked and failed ended its own turn, its retry is a new turn. Not by the call's turn number, which
 * can lag (coordinator-loop.md「Router 的运行」).
 */
export function askedInAttempt(tx: Tx, key: AttemptKey): boolean {
  return !!tx
    .select({ n: crdQuestions.n })
    .from(crdQuestions)
    .innerJoin(crdEntries, and(eq(crdEntries.coordinatorId, crdQuestions.coordinatorId), eq(crdEntries.seq, crdQuestions.askedEntry)))
    .where(and(eq(crdQuestions.coordinatorId, key.coordinatorId), eq(crdEntries.byBatch, key.batch), eq(crdEntries.byAttempt, key.n)))
    .get();
}

/** by: the Router's cancel_question, or the system's when the user talks with the Worker it was asked for. */
export function cancelQuestion(
  tx: Tx,
  id: string,
  n: number,
  reason: string,
  at: string,
  by: 'router' | 'system' = 'router',
) {
  if (!reason.trim()) refuse({ kind: 'missing_cancel_reason' });
  const status = questionRow(tx, id, n)?.status;
  if (status !== 'open' && status !== 'proposed') refuse({ kind: 'question_not_open' });
  patchQuestion(tx, id, n, {
    status: 'cancelled',
    cancelledBy: by,
    cancelReason: reason,
    statusSince: at,
    updatedAt: at,
  });
}

/**
 * The user talks with the Worker in its session (D248): every proposed or open Question asked for it is cancelled by
 * the system, with the reason given. Their short ids, in order; none: nothing was open.
 */
export function cancelWorkerQuestions(tx: Tx, id: string, name: string, reason: string, at: string): string[] {
  const refs = openWorkerQuestionIds(tx, id, name);
  for (const ref of refs) cancelQuestion(tx, id, Number(ref.slice(1)), reason, at, 'system');
  return refs;
}

function acceptedAnswer(row: QuestionRow, input: Answer): Answer {
  const answer: Answer = {};
  if (input.option !== undefined) {
    if (!row.options.some((o) => o.name === input.option))
      throw new CoordinatorsError('invalid_answer', 'Choose an option from this Question');
    answer.option = input.option;
  }
  if (input.text?.trim()) answer.text = input.text;
  if (!answer.option && !answer.text)
    throw new CoordinatorsError('invalid_answer', 'Choose an option or supply non-blank text');
  return answer;
}

export function saveGroupAnswer(
  tx: Tx,
  id: string,
  group: number,
  inputs: readonly QuestionAnswerInput[],
  by: string,
  at: string,
): { links: string[]; answers: QuestionAnswer[] } {
  const rows = tx
    .select()
    .from(crdQuestions)
    .where(and(eq(crdQuestions.coordinatorId, id), eq(crdQuestions.askedEntry, group)))
    .orderBy(crdQuestions.n)
    .all();
  if (!rows.length) throw new CoordinatorsError('question_not_found', 'Question group does not exist');
  const open = rows.filter((row) => row.status === 'open');
  if (!open.length) throw new CoordinatorsError('question_not_open', 'Question group is closed');
  const byNumber = new Map(rows.map((row) => [row.n, row]));
  const seen = new Set<number>();
  const accepted = new Map<number, Answer>();
  for (const item of inputs) {
    const row = byNumber.get(item.n);
    if (!row || seen.has(item.n))
      throw new CoordinatorsError('invalid_answer', 'Choose a different Question from this group for each answer');
    seen.add(item.n);
    if (row.status === 'open') accepted.set(item.n, acceptedAnswer(row, item));
  }

  const answers = open.map(({ n }): QuestionAnswer => {
    const answer = accepted.get(n);
    patchQuestion(tx, id, n, {
      status: answer ? 'answered' : 'skipped',
      answer: answer ?? null,
      answeredBy: by,
      statusSince: at,
      updatedAt: at,
    });
    return answer ? { n, ...answer } : { n, skipped: true };
  });
  return { links: open.map(({ n }) => `Q${n}`), answers };
}
