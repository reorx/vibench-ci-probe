import { Fragment, useContext, useState } from 'react';
import type { CoordinatorQuestion } from '../../lib/api/types.ts';
import { cancelWords, proposalOf, proposedState, waitingRows } from '../../lib/coordinator-question.ts';
import { shortSpan } from '../../lib/coordinator-work.ts';
import { useEntryState } from '../../app/entry-memory.ts';
import { GoQuestion, Ic, Section } from './parts.tsx';
import { OptionWords } from './QuestionCard.tsx';

// Questions a Worker proposed (kb/docs/coordinator/ui/02-work.md「Worker 提的题」): a tag under the reply of
// the turn that proposed them, and the read-only words of each. Until the Coordinator sends them nothing here
// answers; once all are sent the tag opens their group on the answer panel.

/** Under a Worker's reply: what the turn proposed and where it stands. Nothing while the page has none of them. */
export function ProposalTag({
  seq,
  ids,
  questions,
}: {
  seq: number;
  ids: readonly string[] | undefined;
  questions: readonly CoordinatorQuestion[];
}) {
  const goQuestion = useContext(GoQuestion);
  const [open, setOpen] = useEntryState(`proposal:${seq}`, false);
  const proposal = proposalOf(ids, questions);
  if (!proposal) return null;
  const go = proposal.go;
  const reads = go === null || !goQuestion;
  return (
    <div className="th-files th-prop">
      <button
        type="button"
        className={`achip prop${go === null ? ' held' : ''}`}
        aria-expanded={reads ? open : undefined}
        onClick={() => (reads ? setOpen(!open) : goQuestion(go))}
      >
        <Ic name="ask" />
        <span className="at">{proposal.words}</span>
      </button>
      {reads && open ? (
        <ul className="prop-list" aria-label="Worker 提的题">
          {proposal.questions.map((question) => (
            <ProposedQuestion key={question.n} question={question} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The left column's Questions: what waits for the user, then what a Worker proposed and the Coordinator has not
 * sent. A waiting one opens the answer panel; one not sent opens in place, read only. Neither, no section.
 */
export function QuestionSection({ questions, now }: { questions: readonly CoordinatorQuestion[]; now: Date }) {
  const goQuestion = useContext(GoQuestion);
  const [shown, setShown] = useState<number | null>(null);
  const rows = waitingRows(questions);
  if (rows.length === 0) return null;
  return (
    <Section title="Questions" count={rows.length}>
      <div className="rows">
        {rows.map(({ question, held, words }) => {
          const open = held && shown === question.n;
          return (
            <Fragment key={question.n}>
              <button
                type="button"
                className="row"
                data-question={`Q${question.n}`}
                aria-expanded={held ? open : undefined}
                onClick={() => (held ? setShown(open ? null : question.n) : goQuestion?.(question.n))}
              >
                <span className="ico">
                  <span className={held ? 'si si-todo' : 'si si-waiting_user'} aria-hidden="true" />
                </span>
                <span className="main">
                  <span className="t1">
                    <span className="id">Q{question.n}</span>
                    {question.question}
                  </span>
                  <span className="t2">{words}</span>
                </span>
                <span className="tm">{shortSpan(held ? question.createdAt : question.statusSince, now)}</span>
              </button>
              {open ? (
                <ul className="prop-list in-col" aria-label={`Q${question.n} 的内容`}>
                  <ProposedQuestion question={question} state={false} />
                </ul>
              ) : null}
            </Fragment>
          );
        })}
      </div>
    </Section>
  );
}

/** One proposed Question as the Worker wrote it, read only. */
export function ProposedQuestion({ question, state = true }: { question: CoordinatorQuestion; state?: boolean }) {
  const why = cancelWords(question);
  return (
    <li className="prop-q" data-question={question.n}>
      <p className="prop-head">
        <span className="id">Q{question.n}</span>
        <span className="g-q">{question.question}</span>
        {state ? <span className="prop-state">{proposedState(question)}</span> : null}
      </p>
      {why ? <p className="g-why">{why}</p> : null}
      {question.impact ? <p className="prop-impact">{question.impact}</p> : null}
      <ul className="prop-opts" aria-label="选项">
        {question.options.map((option, index) => (
          <li key={option.name} className="opt">
            <OptionWords question={question} index={index} />
          </li>
        ))}
      </ul>
    </li>
  );
}
