import { quoteBlock } from '../blocks/plan-review.ts';

type Reference = { to: string; from: string; excerpt: string } | { to: string; quote: string; text: string };

/** Only the reference labels and quoted context are generated. Keep both kinds of user text verbatim. */
export function composePointedMessage(text: string, refs: readonly Reference[] = []): string {
  if (!refs.length) return text;
  const parts = text ? [text] : [];
  for (const ref of refs) {
    parts.push(
      'quote' in ref
        ? `[System: annotation on ${ref.to}, selected text below]\n${quoteBlock(ref.quote)}\n${ref.text}`
        : `[System: reply to ${ref.to} from ${ref.from}, excerpt below]\n${quoteBlock(ref.excerpt)}`,
    );
  }
  return parts.join('\n\n');
}
