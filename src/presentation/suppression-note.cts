/**
 * The suppression note component (private internal module).
 *
 * A suppression that is still under review, or was rejected, does not
 * suppress anything: its finding is shown, with this note saying that someone
 * asked for the exception and why. An accepted suppression has no note here.
 *
 * Rendering:
 *
 *   note = "**Suppression " ( "under review" | "rejected" ) ( ":** " justification | "**" )
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.35 suppression)
 */

import { escapePlainInline } from './markdown.cjs';

/** A suppression that has not been accepted. */
export interface IUnsettledSuppression {
  readonly status: 'underReview' | 'rejected';
  /** Why the exception was asked for, as plain text. */
  readonly justification: string | undefined;
}

/** The note on one line. */
export function renderSuppressionNote({ status, justification }: IUnsettledSuppression): string {
  const lead = `**Suppression ${status === 'rejected' ? 'rejected' : 'under review'}`;
  return justification === undefined ? `${lead}**` : `${lead}:** ${escapePlainInline(justification)}`;
}
