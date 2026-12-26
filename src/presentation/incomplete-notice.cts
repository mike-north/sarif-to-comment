/**
 * The incomplete-review notice: what a reader of a review merged from several
 * tools must know before trusting its silence. It comes first in the review
 * body and names each tool whose analysis failed or reported trouble, with
 * the reasons the tool gave (docs/review-presentation-contract.md §5.1).
 */

import { escapePlainInline, listItem } from './markdown.cjs';

/** One tool whose analysis cannot be relied on to be whole. */
export interface IAnalysisGap {
  readonly tool: string;
  /** `failed`: it did not complete. `caveated`: it completed, and reported trouble. */
  readonly kind: 'failed' | 'caveated';
  /** What the tool said about it, as plain text; empty when it said nothing. */
  readonly reasons: readonly string[];
}

const LEADS = {
  failed: 'did not complete its analysis',
  caveated: 'reported trouble with its own analysis',
} as const satisfies Readonly<Record<IAnalysisGap['kind'], string>>;

/** The notice for `gaps`, which must not be empty. */
export function renderIncompleteNotice(gaps: readonly IAnalysisGap[]): string {
  const lead = gaps.some(({ kind }) => kind === 'failed')
    ? '**⚠️ This review is incomplete.** Not every tool finished, so problems may exist that it does not mention.'
    : '**⚠️ This review may be incomplete.** Every tool finished, but some reported trouble, so problems may exist that it does not mention.';
  const items = gaps.map(({ tool, kind, reasons }) => {
    const reason = reasons.length === 0 ? '. It gave no reason.' : `: ${reasons.map(escapePlainInline).join('; ')}`;
    return listItem(`**${escapePlainInline(tool)}** ${LEADS[kind]}${reason}`);
  });
  return `${lead}\n\n${items.join('\n')}`;
}
