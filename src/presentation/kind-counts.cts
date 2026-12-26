/**
 * The kind counts component (private internal module).
 *
 * Results of kind "pass", "informational" and "notApplicable" ask nothing of
 * the reader, so they are counted in the review body rather than shown one by
 * one, and never dropped without a trace.
 *
 * Rendering:
 *
 *   counts = "**Not shown as comments:** " count { ", " count }     (undefined when every count is zero)
 *   count  = N " passed" | N " informational" | N " not applicable"
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.27.9 kind)
 */

/** How many results of each quiet kind there are. */
export interface IKindCounts {
  readonly pass: number;
  readonly informational: number;
  readonly notApplicable: number;
}

/** The counts of the kinds that occurred, on one line, or undefined when none did. */
export function renderKindCounts({ pass, informational, notApplicable }: IKindCounts): string | undefined {
  const counts: readonly (readonly [count: number, words: string])[] = [[pass, 'passed'], [informational, 'informational'], [notApplicable, 'not applicable']];
  const stated = counts.filter(([count]) => count > 0).map(([count, words]) => `${String(count)} ${words}`);
  return stated.length === 0 ? undefined : `**Not shown as comments:** ${stated.join(', ')}`;
}
