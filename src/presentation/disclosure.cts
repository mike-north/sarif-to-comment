/**
 * The disclosure component (private internal module).
 *
 * Content a reader opens on purpose: an always-visible one-line summary and
 * the full detail behind it, collapsed by default. Code flows, stacks and
 * graphs use it, so a verbose construct never crowds the rest of a review.
 *
 * Rendering:
 *
 *   disclosure = "<details>\n<summary>" summary "</summary>\n\n" detail "\n\n</details>"
 *
 * The blank lines are significant: without them GitHub shows the detail as
 * raw text instead of rendering it as Markdown (CommonMark §4.6).
 *
 * @see https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/organizing-information-with-collapsed-sections
 * @see https://spec.commonmark.org/0.31.2/#html-blocks
 */

import { splitMentions } from './markdown.cjs';

/** Plain text as literal HTML text on one line; an @mention becomes code, so it never notifies anyone. */
export function htmlText(text: string): string {
  return splitMentions(text.replace(/\s*[\r\n]\s*/g, ' ').trim())
    .map((part, i) => {
      const literal = part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return i % 2 === 1 ? `<code>${literal}</code>` : literal;
    })
    .join('');
}

/** A collapsed section: `summary` is plain text, shown literally; `detail` is Markdown. */
export function renderDisclosure(summary: string, detail: string): string {
  return `<details>\n<summary>${htmlText(summary)}</summary>\n\n${detail}\n\n</details>`;
}
