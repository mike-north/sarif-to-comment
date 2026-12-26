/**
 * The trust signals component (private internal module).
 *
 * A reader assumes anything a review raises is worth attention and probably
 * right, as from a competent human reviewer. This component speaks only when
 * that assumption does not hold:
 *
 *   - rank (what to do first) speaks in both directions, and is silent for
 *     the ordinary "medium";
 *   - precision (how good the rule is as a class) and confidence (whether
 *     this finding is real) only ever lower trust, never raise it.
 *
 * An absent value is omitted entirely. In particular an absent rank is no
 * priority information, not a low priority. Numbers are for tools and are
 * never shown: a reader cannot act on "rank 73".
 *
 * Rendering:
 *
 *   signals   = signal { " · " signal }           (undefined when all are silent)
 *   rank      = "**Top priority**" | "**Do this first**" | "Lower priority than usual"
 *   precision = "Often needs your judgment" (medium) | "Rough check, may be nothing" (low)
 *   confidence = "This one is a guess, look carefully" (below the caution threshold)
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.27.25 rank)
 * @see https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning (precision)
 */

/** GitHub code scanning's precision scale, which a rule states in its `properties.precision`. */
export type RulePrecision = 'very-high' | 'high' | 'medium' | 'low';

/** The coarse priority a reader can act on. */
export type RankBucket = 'low' | 'medium' | 'high' | 'critical';

/** The signals of one finding, each only when the SARIF document states it. */
export interface ITrustSignals {
  /** SARIF rank, 0 to 100: the result's, else its rule's default. SARIF's -1 means absent. */
  readonly rank?: number;
  readonly precision?: RulePrecision;
  /** The producer's calibrated confidence in this finding, 0 to 1. */
  readonly confidence?: number;
}

/** Where the signals change what they say. */
export interface ITrustThresholds {
  /** The lowest ranks that are medium, high and critical, ascending. */
  readonly rank: readonly [medium: number, high: number, critical: number];
  /** Confidence below this shows the caution. */
  readonly cautionBelow: number;
}

/** Ranks split into quarters. The confidence threshold is provisional: the design sets no number. */
export const DEFAULT_TRUST_THRESHOLDS: ITrustThresholds = { rank: [25, 50, 75], cautionBelow: 0.5 };

const RANK_TEXT: Readonly<Record<RankBucket, string | undefined>> = {
  critical: '**Top priority**',
  high: '**Do this first**',
  medium: undefined,
  low: 'Lower priority than usual',
};

const PRECISION_TEXT: Readonly<Record<RulePrecision, string | undefined>> = {
  'very-high': undefined,
  high: undefined,
  medium: 'Often needs your judgment',
  low: 'Rough check, may be nothing',
};

/** The bucket of a rank, or undefined when there is no rank (absent, or outside 0 to 100 as SARIF's -1 is). */
export function rankBucket(rank: number | undefined, [medium, high, critical]: ITrustThresholds['rank'] = DEFAULT_TRUST_THRESHOLDS.rank): RankBucket | undefined {
  if (rank === undefined || !(rank >= 0 && rank <= 100)) return undefined;
  return rank >= critical ? 'critical' : rank >= high ? 'high' : rank >= medium ? 'medium' : 'low';
}

/** The signals that break silence, on one line, or undefined when none does. */
export function renderTrustSignals(signals: ITrustSignals, thresholds: ITrustThresholds = DEFAULT_TRUST_THRESHOLDS): string | undefined {
  const bucket = rankBucket(signals.rank, thresholds.rank);
  const spoken = [
    bucket === undefined ? undefined : RANK_TEXT[bucket],
    signals.precision === undefined ? undefined : PRECISION_TEXT[signals.precision],
    signals.confidence !== undefined && signals.confidence < thresholds.cautionBelow ? 'This one is a guess, look carefully' : undefined,
  ].filter((text): text is string => text !== undefined);
  return spoken.length === 0 ? undefined : spoken.join(' · ');
}
