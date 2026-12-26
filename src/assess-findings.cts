/**
 * The pass/warn/fail assessment of findings on a pull request (private
 * internal module).
 *
 * Pure logic: it reads nothing and writes nothing. The caller supplies the
 * findings of a fresh, complete analysis of the pull request's head, the
 * atomic groups with what is known about each member, and the pull request's
 * comments. The pull request is the only store: every signal is read again
 * from its comments on each pass, so editing or deleting a comment changes or
 * withdraws what it said.
 *
 * - Worst wins. The check reports the most severe outcome of any finding or
 *   atomic group.
 * - Resolution. An error fails and a warning warns while the finding is
 *   present; a fixed finding is missing from the fresh analysis. A missing
 *   finding is therefore read as fixed, which holds only for a complete
 *   analysis; completeness is the caller's responsibility.
 * - Acknowledgment. A `review` finding fails until someone says they
 *   inspected it. Acknowledging never clears an error or a warning.
 * - Atomic groups. Only a partly applied group fails. One applied in full, or
 *   not at all, passes: declining a suggestion is allowed. Acknowledging the
 *   thread of a change that was made differently settles that change, unless
 *   it was offered for an error, which takes a bypass.
 * - Bypass. It needs a reason and changes only the check's outcome. Every
 *   finding keeps its own outcome, and everything bypassed is listed.
 *
 * A command counts only as the very first characters of a comment, so
 * mentioning or quoting one does nothing.
 *
 * Whether a finding is new, suppressed or known debt is decided before it
 * gets here. A finding whose disposition is undecided cannot be passed in:
 * the caller has to resolve it first.
 *
 * Nothing in the package calls this module yet.
 */

/** What the check, a finding or a group reports. */
export type AssessmentOutcome = 'pass' | 'warn' | 'fail';

export type AssessedLevel = 'error' | 'warning' | 'note' | 'none';

/** How the finding is routed; debt never affects the check. */
export type AssessedDisposition =
  | { readonly disposition: 'present' }
  | { readonly disposition: 'silent'; readonly reason: 'absent' | 'unchanged' | 'suppressed-in-source' }
  | { readonly disposition: 'debt' };

/** A SARIF result with its effective kind and level already resolved. */
export interface IAssessedFinding {
  /**
   * Names the same finding on every pass over this pull request. Null when
   * nothing does: no comment can then acknowledge or bypass it by itself.
   */
  readonly key: string | null;
  readonly kind: 'fail' | 'review' | 'open' | 'pass' | 'informational' | 'notApplicable';
  readonly level: AssessedLevel;
  readonly routing: AssessedDisposition;
}

/** One change of an atomic group. */
export interface IAtomicGroupMember {
  readonly id: string;
  /** `unknown` when it could not be verified. */
  readonly state: 'applied' | 'not-applied' | 'unknown';
  /**
   * The highest level of the findings it was offered for, as published: they
   * may be gone from the fresh analysis.
   */
  readonly level: AssessedLevel;
}

/** Changes that only make sense together. */
export interface IAtomicGroup {
  readonly id: string;
  /** How many members were published, so that a missing one is noticed. */
  readonly memberCount: number;
  readonly members: readonly IAtomicGroupMember[];
}

/** The facts of a pull request comment that the assessment uses. */
export interface IAssessedComment {
  readonly kind: 'conversation' | 'inline' | 'review';
  readonly id: number;
  /** Null when the account no longer exists. */
  readonly author: string | null;
  /** GitHub's account type, such as `User` or `Bot`. */
  readonly authorType: string | null;
  readonly body: string;
  /** As GitHub gives it: UTC, ISO 8601, to the second. */
  readonly createdAt: string;
  readonly url: string;
  /** The thread's first comment, for a reply to an inline comment. */
  readonly inReplyTo: number | null;
}

/** What a comment this tool published presents. */
export interface IPublishedComment {
  readonly kind: IAssessedComment['kind'];
  readonly id: number;
  readonly createdAt: string;
  /** The keys of its findings. */
  readonly findings: readonly string[];
  readonly members: readonly { readonly groupId: string; readonly memberId: string }[];
}

/** The exact words that act as commands. */
export interface IAssessmentCommands {
  readonly acknowledge: string;
  readonly appliedByHand: string;
  readonly bypass: string;
}

/** Who, among the trusted authors, may acknowledge. */
export interface IAcknowledgers {
  readonly pullRequestAuthor: boolean;
  /**
   * Bot accounts. An agent that comments through a person's account cannot
   * be told from that person.
   */
  readonly bots: boolean;
}

/** The choices the assessment does not make itself. */
export interface IAssessmentPolicy {
  /**
   * Whether a bypass of the whole pull request also covers what appears
   * later, or only what had been published when it was written.
   */
  readonly pullRequestBypass: 'includes-later' | 'published-before';
  readonly acknowledgers: IAcknowledgers;
  /** Whether unchanged and suppressed findings affect the check. */
  readonly silentFindings: 'assess' | 'ignore';
  readonly commands: IAssessmentCommands;
  readonly openFindings: AssessmentOutcome;
  /** For a group with no member seen applied and one that is unknown. */
  readonly unverifiedGroups: AssessmentOutcome;
}

/** Provisional answers; the question left out has no default. */
export const PROVISIONAL_POLICY: Omit<IAssessmentPolicy, 'pullRequestBypass'> = {
  acknowledgers: { pullRequestAuthor: true, bots: false },
  silentFindings: 'ignore',
  commands: { acknowledge: '/inspected', appliedByHand: '/applied-by-hand', bypass: 'BYPASS_SARIF_REVIEW' },
  openFindings: 'warn',
  unverifiedGroups: 'warn',
};

/** A comment whose command was accepted. */
export interface IAssessmentSignal {
  readonly commentId: number;
  readonly author: string;
  readonly url: string;
}

/** An accepted bypass. */
export interface IAssessmentBypass extends IAssessmentSignal {
  readonly reason: string;
  readonly scope: 'thread' | 'pull-request';
}

/** A command that had no effect, and why. */
export interface IIgnoredCommand {
  readonly commentId: number;
  readonly reason:
    | 'untrusted-author'
    | 'own-pull-request'
    | 'bot'
    | 'missing-reason'
    | 'unknown-thread'
    | 'names-no-finding'
    | 'names-no-change';
}

export interface IFindingAssessment {
  readonly kind: 'finding';
  readonly finding: IAssessedFinding;
  /** The outcome before any bypass. */
  readonly outcome: AssessmentOutcome;
  readonly acknowledgedBy: IAssessmentSignal | null;
  readonly bypasses: readonly IAssessmentBypass[];
}

export type AtomicGroupStatus = 'none' | 'partial' | 'complete' | 'unverified';

export interface IGroupAssessment {
  readonly kind: 'group';
  readonly group: IAtomicGroup;
  /** Its status with every settled member counted as applied. */
  readonly status: AtomicGroupStatus;
  /** The outcome before any bypass. */
  readonly outcome: AssessmentOutcome;
  readonly bypasses: readonly IAssessmentBypass[];
}

export interface IAssessment {
  /** What the check reports. */
  readonly outcome: AssessmentOutcome;
  /** What it would report with no bypass. */
  readonly outcomeWithoutBypass: AssessmentOutcome;
  readonly findings: readonly IFindingAssessment[];
  readonly groups: readonly IGroupAssessment[];
  /** Every item that would warn or fail but for a bypass. */
  readonly bypassed: readonly (IFindingAssessment | IGroupAssessment)[];
  readonly ignoredCommands: readonly IIgnoredCommand[];
}

export interface IAssessFindingsInput {
  readonly findings: readonly IAssessedFinding[];
  readonly groups: readonly IAtomicGroup[];
  readonly comments: readonly IAssessedComment[];
  readonly published: readonly IPublishedComment[];
  /** The login of the pull request's author; null when the account no longer exists. */
  readonly pullRequestAuthor: string | null;
  /** The logins whose commands count. */
  readonly trustedAuthors: ReadonlySet<string>;
  readonly policy: IAssessmentPolicy;
}

/** A bypass with the published comments it reaches; null when it reaches everything. */
interface IBypassReach {
  readonly bypass: IAssessmentBypass;
  readonly reach: readonly IPublishedComment[] | null;
}

/** Members are named by memberKey. */
interface ISignals {
  readonly acknowledged: ReadonlyMap<string, IAssessmentSignal>;
  readonly acknowledgedMembers: ReadonlySet<string>;
  readonly appliedByHand: ReadonlySet<string>;
  readonly bypasses: readonly IBypassReach[];
  readonly ignored: readonly IIgnoredCommand[];
}

const SEVERITY = { pass: 0, warn: 1, fail: 2 } as const;

function worst(outcomes: readonly AssessmentOutcome[]): AssessmentOutcome {
  return outcomes.reduce<AssessmentOutcome>((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), 'pass');
}

/** Member ids are unique only within their group. */
function memberKey(groupId: string, memberId: string): string {
  return JSON.stringify([groupId, memberId]);
}

/** The command a comment begins with and the text after it, or null. */
function parseCommand(
  body: string, commands: IAssessmentCommands,
): { readonly name: keyof IAssessmentCommands; readonly text: string } | null {
  const [, word = '', rest = ''] = /^([^\s:]+)(?::|\s|$)([\s\S]*)$/.exec(body) ?? [];
  const text = rest.trim();
  switch (word) {
    case commands.acknowledge:
      return { name: 'acknowledge', text };
    case commands.appliedByHand:
      return { name: 'appliedByHand', text };
    case commands.bypass:
      return { name: 'bypass', text };
    default:
      return null;
  }
}

function readSignals(input: IAssessFindingsInput): ISignals {
  const { published, policy } = input;
  const threads = new Map<number, IPublishedComment>();
  for (const comment of published) {
    if (comment.kind === 'inline') threads.set(comment.id, comment);
  }
  const acknowledged = new Map<string, IAssessmentSignal>();
  const acknowledgedMembers = new Set<string>();
  const appliedByHand = new Set<string>();
  const bypasses: IBypassReach[] = [];
  const ignored: IIgnoredCommand[] = [];

  for (const comment of input.comments) {
    const command = parseCommand(comment.body, policy.commands);
    if (command === null) continue;
    const { author } = comment;
    const ignore = (reason: IIgnoredCommand['reason']): void => {
      ignored.push({ commentId: comment.id, reason });
    };
    if (author === null || !input.trustedAuthors.has(author)) {
      ignore('untrusted-author');
      continue;
    }
    const thread = comment.kind === 'inline' ? threads.get(comment.inReplyTo ?? comment.id) : null;
    if (thread === undefined) {
      // An inline comment is about its own lines: never widen it to the whole pull request.
      ignore('unknown-thread');
      continue;
    }
    const members = (thread?.members ?? []).map(({ groupId, memberId }) => memberKey(groupId, memberId));
    const signal: IAssessmentSignal = { commentId: comment.id, author, url: comment.url };

    switch (command.name) {
      case 'acknowledge': {
        if (author === input.pullRequestAuthor && !policy.acknowledgers.pullRequestAuthor) {
          ignore('own-pull-request');
          break;
        }
        if (comment.authorType === 'Bot' && !policy.acknowledgers.bots) {
          ignore('bot');
          break;
        }
        const keys = thread === null ? command.text.split(/\s+/).filter((key) => key !== '') : thread.findings;
        if (keys.length === 0 && members.length === 0) ignore('names-no-finding');
        for (const key of keys) {
          if (!acknowledged.has(key)) acknowledged.set(key, signal);
        }
        for (const member of members) acknowledgedMembers.add(member);
        break;
      }
      case 'appliedByHand':
        if (members.length === 0) ignore('names-no-change');
        for (const member of members) appliedByHand.add(member);
        break;
      case 'bypass':
        if (command.text === '') {
          ignore('missing-reason');
        } else if (thread !== null) {
          bypasses.push({ bypass: { ...signal, reason: command.text, scope: 'thread' }, reach: [thread] });
        } else {
          bypasses.push({
            bypass: { ...signal, reason: command.text, scope: 'pull-request' },
            reach: policy.pullRequestBypass === 'includes-later'
              ? null
              // GitHub's timestamps share one fixed-width UTC form, so they compare as text.
              : published.filter(({ createdAt }) => createdAt <= comment.createdAt),
          });
        }
        break;
    }
  }
  return { acknowledged, acknowledgedMembers, appliedByHand, bypasses, ignored };
}

function findingOutcome(finding: IAssessedFinding, acknowledged: boolean, policy: IAssessmentPolicy): AssessmentOutcome {
  const { routing } = finding;
  if (routing.disposition === 'debt') return 'pass';
  if (routing.disposition === 'silent' && (routing.reason === 'absent' || policy.silentFindings === 'ignore')) return 'pass';
  switch (finding.kind) {
    case 'fail':
      if (finding.level === 'error') return 'fail';
      return finding.level === 'warning' ? 'warn' : 'pass';
    case 'review':
      return acknowledged ? 'pass' : 'fail';
    case 'open':
      return policy.openFindings;
    case 'pass':
    case 'informational':
    case 'notApplicable':
      return 'pass';
  }
}

function groupStatus(group: IAtomicGroup, signals: ISignals): AtomicGroupStatus {
  const states = group.members.map(({ id, state, level }) => {
    const member = memberKey(group.id, id);
    const settled = signals.appliedByHand.has(member) || (level !== 'error' && signals.acknowledgedMembers.has(member));
    return settled ? 'applied' : state;
  });
  const total = Math.max(group.memberCount, states.length);
  const applied = states.filter((state) => state === 'applied').length;
  if (applied === total) return 'complete';
  if (applied > 0) return 'partial';
  return states.filter((state) => state === 'not-applied').length === total ? 'none' : 'unverified';
}

function groupOutcome(status: AtomicGroupStatus, policy: IAssessmentPolicy): AssessmentOutcome {
  switch (status) {
    case 'partial':
      return 'fail';
    case 'unverified':
      return policy.unverifiedGroups;
    case 'none':
    case 'complete':
      return 'pass';
  }
}

/** The bypasses that reach a published comment presenting the item. */
function bypassesOf(
  bypasses: readonly IBypassReach[], presents: (comment: IPublishedComment) => boolean,
): readonly IAssessmentBypass[] {
  return bypasses.filter(({ reach }) => reach === null || reach.some(presents)).map(({ bypass }) => bypass);
}

/** Assesses one pass over a pull request (see the module documentation). */
export function assessFindings(input: IAssessFindingsInput): IAssessment {
  const { policy } = input;
  const signals = readSignals(input);

  const findings = input.findings.map((finding): IFindingAssessment => {
    const { key } = finding;
    const acknowledgedBy = key === null ? null : signals.acknowledged.get(key) ?? null;
    return {
      kind: 'finding',
      finding,
      outcome: findingOutcome(finding, acknowledgedBy !== null, policy),
      acknowledgedBy,
      bypasses: bypassesOf(signals.bypasses, (comment) => key !== null && comment.findings.includes(key)),
    };
  });
  const groups = input.groups.map((group): IGroupAssessment => {
    const status = groupStatus(group, signals);
    return {
      kind: 'group',
      group,
      status,
      outcome: groupOutcome(status, policy),
      bypasses: bypassesOf(signals.bypasses, (comment) => comment.members.some(({ groupId }) => groupId === group.id)),
    };
  });

  const items = [...findings, ...groups];
  return {
    outcome: worst(items.filter(({ bypasses }) => bypasses.length === 0).map(({ outcome }) => outcome)),
    outcomeWithoutBypass: worst(items.map(({ outcome }) => outcome)),
    findings,
    groups,
    bypassed: items.filter(({ outcome, bypasses }) => outcome !== 'pass' && bypasses.length > 0),
    ignoredCommands: signals.ignored,
  };
}
