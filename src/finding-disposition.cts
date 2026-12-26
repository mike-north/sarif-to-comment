/**
 * Finding disposition (private internal module).
 *
 * Decides how much of a reader's attention one SARIF result asks for, from
 * two properties its producer supplies: `baselineState` (is it new?) and
 * `suppressions` (has someone already set it aside?). It never judges the
 * finding, reads GitHub or a file, or remembers an earlier run.
 *
 * The answer is one of:
 *
 *   present    show the finding in full
 *   silent     leave it out of the comments; `reason` lets a caller count it
 *   debt       list it quietly as known debt, with its justifications
 *   undecided  the design has no answer for this case; `reason` names it, so
 *              a caller can stop or report it and never guesses
 *
 * Rules, in the order they apply:
 *
 * 1. An `absent` finding is gone, so it is silent whatever else it carries.
 * 2. A finding with a suppression that is `underReview` or `rejected` is not
 *    suppressed, even beside an accepted one: the rules below read it as if
 *    it had none. (Provisional, not yet confirmed by the owner.) A
 *    suppression without a status is read as accepted.
 * 3. Accepted `inSource` and `external` suppressions together are undecided.
 * 4. An accepted `inSource` suppression is silent: the directive was in
 *    all likelihood reviewed with the code that carries it.
 * 5. `updated` follows the caller's policy, as new or as unchanged. There is
 *    deliberately no default, so without a policy it is undecided.
 * 6. An `unchanged` finding is silent, unless an accepted `external`
 *    suppression also asks for it to be listed as debt: that collision is
 *    undecided.
 * 7. Otherwise an accepted `external` suppression is debt, and every other
 *    finding is presented.
 *
 * Nothing in the package calls this module yet: publication still refuses a
 * result with suppressions and presents every baseline state.
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.27.23 suppressions, 3.27.24 baselineState, 3.35 suppression)
 */

/** SARIF result baseline state (3.27.24). */
export type FindingBaselineState = 'new' | 'unchanged' | 'updated' | 'absent';

/** SARIF suppression (3.35), as far as disposition reads it. */
export interface IFindingSuppression {
  readonly kind: 'inSource' | 'external';
  readonly status?: 'accepted' | 'underReview' | 'rejected' | undefined;
  readonly justification?: string | undefined;
}

/** The two result properties a disposition depends on. */
export interface IDispositionInput {
  readonly baselineState?: FindingBaselineState | undefined;
  readonly suppressions?: readonly IFindingSuppression[] | undefined;
}

/**
 * What to do with a finding on code the change touched but did not
 * introduce: `as-new` asks the author to leave it better than they found it,
 * `as-unchanged` keeps the review to what the change introduced.
 */
export type UpdatedFindingPolicy = 'as-new' | 'as-unchanged';

/** Why a finding is left out of the comments. */
export type SilentReason = 'absent' | 'unchanged' | 'suppressed-in-source';

/** Which case the design leaves open. */
export type UndecidedReason =
  | 'suppression-kinds-mixed'
  | 'updated-policy-missing'
  | 'external-suppression-on-unchanged';

/** How much attention a finding asks for (see the module documentation). */
export type FindingDisposition =
  | { readonly disposition: 'present' }
  | { readonly disposition: 'silent'; readonly reason: SilentReason }
  | { readonly disposition: 'debt'; readonly justifications: readonly string[] }
  | { readonly disposition: 'undecided'; readonly reason: UndecidedReason };

/** Whether a baseline state is treated as new or as unchanged; undefined when the caller has not chosen. */
function baselineLane(
  state: Exclude<FindingBaselineState, 'absent'> | undefined,
  updated: UpdatedFindingPolicy | undefined,
): 'new' | 'unchanged' | undefined {
  switch (state) {
    case undefined:
    case 'new':
      return 'new';
    case 'unchanged':
      return 'unchanged';
    case 'updated':
      if (updated === undefined) return undefined;
      return updated === 'as-new' ? 'new' : 'unchanged';
  }
}

/** The disposition of one finding (see the module documentation). */
export function findingDisposition(finding: IDispositionInput, updated?: UpdatedFindingPolicy): FindingDisposition {
  const { baselineState, suppressions: stated = [] } = finding;
  if (baselineState === 'absent') return { disposition: 'silent', reason: 'absent' };

  const suppressions = stated.some((s) => s.status === 'underReview' || s.status === 'rejected') ? [] : stated;
  const external = suppressions.filter((s) => s.kind === 'external');
  const hasInSource = external.length < suppressions.length;
  if (hasInSource && external.length > 0) return { disposition: 'undecided', reason: 'suppression-kinds-mixed' };
  if (hasInSource) return { disposition: 'silent', reason: 'suppressed-in-source' };

  const lane = baselineLane(baselineState, updated);
  if (lane === undefined) return { disposition: 'undecided', reason: 'updated-policy-missing' };
  if (lane === 'unchanged') {
    return external.length > 0
      ? { disposition: 'undecided', reason: 'external-suppression-on-unchanged' }
      : { disposition: 'silent', reason: 'unchanged' };
  }
  if (external.length === 0) return { disposition: 'present' };
  return {
    disposition: 'debt',
    justifications: external.flatMap((s) => (s.justification === undefined ? [] : [s.justification])),
  };
}
