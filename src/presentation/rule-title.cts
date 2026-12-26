/**
 * The rule title component (private internal module).
 *
 * The line a finding leads with: how bad the claim is, and the rule that
 * makes it. The rule is named by the identifier its tool's own suppression
 * syntax takes, so the title is both the name a reader recognizes and the
 * token a disable comment needs. It links to the rule's help, where meaning
 * and exceptions are documented, so the rule's descriptions and taxonomies
 * are never repeated on each finding.
 *
 * Severity belongs only to a result that makes a claim (SARIF `kind` "fail").
 * For any other kind SARIF's level is "none", and no emoji is shown. A
 * "review" result, which points at something without claiming a problem, says
 * so in words instead.
 *
 * Rendering:
 *
 *   title    = [ severity " " | "**Needs a look:** " ] rule      (the words for kind "review")
 *   severity = "❌" (error) | "⚠️" (warning) | "ℹ️" (note)
 *   rule     = "[" code span of ruleId "](" help URL ")" | code span of ruleId
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.27.5 ruleId, 3.27.9 kind, 3.27.10 level, 3.49.12 helpUri)
 */

import { codeSpan } from './markdown.cjs';

/** SARIF's result levels. */
export type SeverityLevel = 'error' | 'warning' | 'note' | 'none';

/** SARIF's result kinds. */
export type ResultKind = 'fail' | 'pass' | 'open' | 'review' | 'informational' | 'notApplicable';

/** What a rule title states. */
export interface IRuleTitle {
  readonly ruleId: string;
  /** The result's effective level: its own, else its rule's default, else "warning". */
  readonly level: SeverityLevel;
  /** The result's kind; SARIF's default is "fail". */
  readonly kind: ResultKind;
  /** The rule's help: its `helpUri`, or the address of a comment holding its help text. */
  readonly helpUrl: string | undefined;
}

const SEVERITY_EMOJI: Readonly<Record<SeverityLevel, string | undefined>> = {
  error: '❌',
  warning: '⚠️',
  note: 'ℹ️',
  none: undefined,
};

/**
 * `url` as a Markdown link destination, or undefined when it is not an
 * absolute http(s) URL. The parser percent-encodes spaces, quotes and angle
 * brackets; parentheses are encoded here because they could end the link.
 */
export function webLinkDestination(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  return parsed.href.replace(/[()\\<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The emoji of a result's severity, or undefined when it carries none. */
export function severityEmoji(level: SeverityLevel, kind: ResultKind): string | undefined {
  return kind === 'fail' ? SEVERITY_EMOJI[level] : undefined;
}

/** The title line of one finding (see the module documentation). */
export function renderRuleTitle({ ruleId, level, kind, helpUrl }: IRuleTitle): string {
  const lead = kind === 'review' ? '**Needs a look:**' : severityEmoji(level, kind);
  const name = codeSpan(ruleId);
  const destination = helpUrl === undefined ? undefined : webLinkDestination(helpUrl);
  return `${lead === undefined ? '' : `${lead} `}${destination === undefined ? name : `[${name}](${destination})`}`;
}
