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
 *   present; a fixed finding is absent from the fresh analysis. An absent
 *   finding is therefore read as fixed, which holds only for a complete
 *   analysis; completeness is the caller's responsibility.
 * - Acknowledgment. A `review` finding fails until someone says they
 *   inspected it. Acknowledging never clears an error or a warning.
 * - Atomic groups. Only a partly applied group fails. One applied in full, or
 *   not at all, passes: declining a suggestion is allowed.
 * - Bypass. It needs a reason and changes only the check's outcome. Every
 *   finding keeps its own outcome, and everything bypassed is listed.
 *
 * A command counts only as the very first characters of a comment, so
 * mentioning or quoting one does nothing. Questions the design leaves open
 * are members of IAssessmentPolicy rather than choices buried here.
 */

/** What the check, a finding or a group reports. */
export type AssessmentOutcome = 'pass' | 'warn' | 'fail';

/** One entry of a SARIF result's `suppressions`. */
export interface IAssessedSuppression {
  readonly kind: 'inSource' | 'external';
  /** Absent means accepted, as in SARIF. */
  readonly status?: 'accepted' | 'underReview' | 'rejected';
}

/** A SARIF result with its effective kind and level already resolved. */
export interface IAssessedFinding {
  /** The finding's fingerprint: the same on every pass over this pull request. */
  readonly id: string;
  readonly kind: 'fail' | 'review' | 'open' | 'pass' | 'informational' | 'notApplicable';
  readonly level: 'error' | 'warning' | 'note' | 'none';
  readonly baselineState?: 'new' | 'unchanged' | 'updated' | 'absent';
  readonly suppressions?: readonly IAssessedSuppression[];
}

/** One change of an atomic group; `unknown` when it could not be verified. */
export interface IAtomicGroupMember {
  readonly id: string;
  readonly state: 'applied' | 'not-applied' | 'unknown';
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
  /** GitHub's `author_association`, such as `MEMBER`. */
  readonly authorAssociation: string;
  readonly body: string;
  readonly url: string;
  /** The thread's first comment, for a reply to an inline comment. */
  readonly inReplyTo: number | null;
}

/** What a published inline comment presents. */
export interface IReviewThread {
  readonly findings: readonly string[];
  readonly members: readonly { readonly groupId: string; readonly memberId: string }[];
}

/** The exact words that act as commands. */
export interface IAssessmentCommands {
  readonly acknowledge: string;
  readonly appliedByHand: string;
  readonly bypass: string;
}

/** The choices the assessment does not make itself. */
export interface IAssessmentPolicy {
  readonly commands: IAssessmentCommands;
  /** The author associations whose commands count. */
  readonly trustedAssociations: readonly string[];
  /**
   * Whether a finding the pull request touched is treated as `new` (leave it
   * better than you found it) or as `unchanged` (stay narrow). There is no
   * right answer in general, so the caller always chooses.
   */
  readonly updatedFindings: 'new' | 'unchanged';
  readonly unchangedFindings: 'assess' | 'ignore';
  readonly openFindings: AssessmentOutcome;
  /** For a group with no member seen applied and one that is unknown. */
  readonly unverifiedGroups: AssessmentOutcome;
}

/** Provisional answers to questions the design leaves open. */
export const PROVISIONAL_POLICY: Omit<IAssessmentPolicy, 'updatedFindings'> = {
  commands: { acknowledge: '/inspected', appliedByHand: '/applied-by-hand', bypass: 'BYPASS_SARIF_REVIEW' },
  trustedAssociations: ['OWNER', 'MEMBER', 'COLLABORATOR'],
  unchangedFindings: 'ignore',
  openFindings: 'warn',
  unverifiedGroups: 'warn',
};

/** A comment whose command was accepted. */
export interface IAssessmentSignal {
  readonly commentId: number;
  readonly author: string | null;
  readonly url: string;
}

/** An accepted bypass; `thread` is null when it covers the whole pull request. */
export interface IAssessmentBypass extends IAssessmentSignal {
  readonly reason: string;
  readonly thread: IReviewThread | null;
}

/** A command that had no effect, and why. */
export interface IIgnoredCommand {
  readonly commentId: number;
  readonly reason: 'untrusted-author' | 'missing-reason' | 'unknown-thread' | 'names-no-finding' | 'names-no-change';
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
  /** What each published inline comment presents, by comment id. */
  readonly threads: ReadonlyMap<number, IReviewThread>;
  readonly policy: IAssessmentPolicy;
}

interface ISignals {
  readonly acknowledged: ReadonlyMap<string, IAssessmentSignal>;
  readonly appliedByHand: ReadonlySet<string>;
  readonly bypasses: readonly IAssessmentBypass[];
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
  const match = /^([^\s:]+)(?::|\s|$)([\s\S]*)$/.exec(body);
  const text = (match?.[2] ?? '').trim();
  switch (match?.[1]) {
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

function readSignals({ comments, threads, policy }: IAssessFindingsInput): ISignals {
  const acknowledged = new Map<string, IAssessmentSignal>();
  const appliedByHand = new Set<string>();
  const bypasses: IAssessmentBypass[] = [];
  const ignored: IIgnoredCommand[] = [];

  for (const comment of comments) {
    const command = parseCommand(comment.body, policy.commands);
    if (command === null) continue;
    const ignore = (reason: IIgnoredCommand['reason']): void => {
      ignored.push({ commentId: comment.id, reason });
    };
    if (!policy.trustedAssociations.includes(comment.authorAssociation)) {
      ignore('untrusted-author');
      continue;
    }
    const thread = comment.kind === 'inline' ? threads.get(comment.inReplyTo ?? comment.id) : null;
    if (thread === undefined) {
      // An inline comment is about its own lines: never widen it to the whole pull request.
      ignore('unknown-thread');
      continue;
    }
    const signal: IAssessmentSignal = { commentId: comment.id, author: comment.author, url: comment.url };

    switch (command.name) {
      case 'acknowledge': {
        const ids = thread === null ? command.text.split(/\s+/).filter((id) => id !== '') : thread.findings;
        if (ids.length === 0) ignore('names-no-finding');
        for (const id of ids) {
          if (!acknowledged.has(id)) acknowledged.set(id, signal);
        }
        break;
      }
      case 'appliedByHand': {
        const members = thread?.members ?? [];
        if (members.length === 0) ignore('names-no-change');
        for (const { groupId, memberId } of members) appliedByHand.add(memberKey(groupId, memberId));
        break;
      }
      case 'bypass':
        if (command.text === '') ignore('missing-reason');
        else bypasses.push({ ...signal, reason: command.text, thread });
        break;
    }
  }
  return { acknowledged, appliedByHand, bypasses, ignored };
}

function isSuppressed({ suppressions = [] }: IAssessedFinding): boolean {
  return suppressions.length > 0 && suppressions.every(({ status = 'accepted' }) => status === 'accepted');
}

function isOutOfScope({ baselineState }: IAssessedFinding, policy: IAssessmentPolicy): boolean {
  if (baselineState === 'absent') return true;
  const state = baselineState === 'updated' ? policy.updatedFindings : baselineState;
  return state === 'unchanged' && policy.unchangedFindings === 'ignore';
}

function findingOutcome(finding: IAssessedFinding, acknowledged: boolean, policy: IAssessmentPolicy): AssessmentOutcome {
  if (isSuppressed(finding) || isOutOfScope(finding, policy)) return 'pass';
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

function groupStatus(group: IAtomicGroup, appliedByHand: ReadonlySet<string>): AtomicGroupStatus {
  const states = group.members.map(({ id, state }) => (appliedByHand.has(memberKey(group.id, id)) ? 'applied' : state));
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

/** Assesses one pass over a pull request (see the module documentation). */
export function assessFindings(input: IAssessFindingsInput): IAssessment {
  const { policy } = input;
  const signals = readSignals(input);

  const findings = input.findings.map((finding): IFindingAssessment => {
    const acknowledgedBy = signals.acknowledged.get(finding.id) ?? null;
    return {
      kind: 'finding',
      finding,
      outcome: findingOutcome(finding, acknowledgedBy !== null, policy),
      acknowledgedBy,
      bypasses: signals.bypasses.filter(({ thread }) => thread === null || thread.findings.includes(finding.id)),
    };
  });
  const groups = input.groups.map((group): IGroupAssessment => {
    const status = groupStatus(group, signals.appliedByHand);
    return {
      kind: 'group',
      group,
      status,
      outcome: groupOutcome(status, policy),
      bypasses: signals.bypasses.filter(
        ({ thread }) => thread === null || thread.members.some(({ groupId }) => groupId === group.id),
      ),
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
