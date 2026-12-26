/**
 * The known-debt section (private internal module): findings whose exception
 * was accepted outside the source, listed once in the review body so that the
 * debt stays visible and asks for nothing
 * (docs/review-presentation-contract.md §5.2).
 *
 * Rendering:
 *
 *   section = "**Known debt:** ..." "\n\n" item { "\n" item }
 *   item    = "- **Accepted exception" ( ":** " justification { "; " justification } | "**" )
 *             [ " · [" path [ " " lines ] " at " short commit "](" permalink ")" ] "\n\n" finding
 */

import { escapePlainInline, listItem } from './markdown.cjs';

/** One finding on the list. */
export interface IKnownDebtEntry {
  /** Why each exception was accepted, as plain text; empty when none says. */
  readonly justifications: readonly string[];
  /** Its source's link, when it has a location. */
  readonly source: { readonly text: string; readonly url: string } | undefined;
  /** The finding as presented. */
  readonly finding: string;
}

/** The section listing `entries`, which must not be empty. */
export function renderKnownDebt(entries: readonly IKnownDebtEntry[]): string {
  const items = entries.map(({ justifications, source, finding }) => {
    const lead = justifications.length === 0 ? '**Accepted exception**'
      : `**Accepted exception:** ${justifications.map(escapePlainInline).join('; ')}`;
    const link = source === undefined ? '' : ` · [${escapePlainInline(source.text)}](${source.url})`;
    return listItem(`${lead}${link}\n\n${finding}`);
  });
  return `**Known debt:** these findings have an accepted exception. They are listed for information.\n\n${items.join('\n')}`;
}
