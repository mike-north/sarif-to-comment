/**
 * assessReview: the pass/warn/fail result for one SARIF document, on its own
 * or with what people have said on its pull request (private internal module).
 * Proposed contract: docs/merge-preview-assess-contract.md.
 *
 * It connects modules that each own one part and know nothing of each other:
 *   src/finding-disposition.cts  is the finding new, suppressed or debt?
 *   src/finding-identity.cts     the key a comment names it by
 *   src/pull-request-state.cts   the pull request's comments
 *   src/assess-findings.cts      the outcome
 *
 * It only reads. Three things stop it from reporting a pass it can't support:
 *   - a run that says its tool failed makes the result `incomplete`, unless it
 *     already fails: a missing finding would otherwise read as a fixed one;
 *   - a finding whose routing the design leaves undecided is refused;
 *   - with a pull request, the analyzed commit must be its head.
 *
 * What it can't see yet is in `notChecked`. Publication does not record which
 * findings a comment presents (src/findings-marker.cts), so a reply to an
 * inline comment, and a bypass limited to what was published before it, reach
 * nothing: a finding stays failing rather than being cleared by mistake.
 * Whether a grouped fix was applied only in part is not checked either.
 */

import { assessFindings, PROVISIONAL_POLICY } from './assess-findings.cjs';
import type {
  AssessmentOutcome, IAssessedFinding, IAssessmentBypass, IAssessmentPolicy, IAssessmentSignal, IFindingAssessment, IIgnoredCommand,
} from './assess-findings.cjs';
import { findingDisposition } from './finding-disposition.cjs';
import type { FindingBaselineState, IFindingSuppression, UndecidedReason, UpdatedFindingPolicy } from './finding-disposition.cjs';
import { identifyFindings } from './finding-identity.cjs';
import type { IFindingIdentity } from './finding-identity.cjs';
import { codeSpan } from './presentation/markdown.cjs';
import type { DiagnosticSeverity, IDiagnostic } from './public-types.cjs';
import type { IPullRequestStateReads } from './pull-request-state.cjs';
import { readPullRequestState } from './pull-request-state.cjs';
import { isPlainObject, resolveRule } from './sarif-common.cjs';
import type { ISarifResult, ISarifRun } from './sarif-common.cjs';
import { inspectSarifWithUntypedInput } from './sarif-inspection.cjs';
import type { IInspectionFinding } from './sarif-inspection.cjs';

/** The reads an assessment of a pull request makes. */
export interface IAssessReviewReads extends IPullRequestStateReads {
  /** The login of the pull request's author; null when the account no longer exists. */
  readonly readAuthor: (pullNumber: number) => Promise<string | null>;
  /** Whether an account may write to the repository. */
  readonly mayWrite: (login: string) => Promise<boolean>;
}

/** The choices the caller can make. */
export interface IAssessReviewPolicy extends Pick<IAssessmentPolicy, 'pullRequestBypass' | 'silentFindings'> {
  /** Without it, a document with an `updated` finding is refused. */
  readonly updatedFindings?: UpdatedFindingPolicy | undefined;
}

/** Provisional: chosen for the first draft, not by the owner. */
export const PROVISIONAL_REVIEW_POLICY: IAssessReviewPolicy = {
  pullRequestBypass: 'published-before',
  silentFindings: PROVISIONAL_POLICY.silentFindings,
};

/** Input to {@link assessReview}. */
export interface IAssessReviewInput {
  /** The parsed SARIF log of a complete analysis. */
  readonly sarif: unknown;
  /** The full commit the document is about. */
  readonly commit: string;
  readonly sourceRootUri?: string | undefined;
  readonly policy: IAssessReviewPolicy;
  /** Leave it out to assess the document alone. */
  readonly pullRequest?: { readonly number: number; readonly reads: IAssessReviewReads } | undefined;
}

/** One finding that affects the result, or would without what people said. */
export interface IReportedFinding {
  readonly key: string;
  /** `commit` when the key, and so an acknowledgment, ends with the next push. */
  readonly scope: IFindingIdentity['scope'];
  readonly tool: string;
  readonly ruleId: string | null;
  readonly path: string | null;
  readonly line: number | null;
  readonly message: string;
  readonly kind: IAssessedFinding['kind'];
  readonly level: IAssessedFinding['level'];
  /** Before any bypass. */
  readonly outcome: AssessmentOutcome;
  readonly acknowledgedBy: IAssessmentSignal | null;
  readonly bypasses: readonly IAssessmentBypass[];
}

export type AssessReviewOutcome =
  | {
    readonly status: AssessmentOutcome | 'incomplete';
    /** The outcome of the findings that are there. */
    readonly outcome: AssessmentOutcome;
    readonly outcomeWithoutBypass: AssessmentOutcome;
    readonly findings: readonly IReportedFinding[];
    readonly ignoredCommands: readonly IIgnoredCommand[];
    /** What this assessment did not look at, one sentence each. */
    readonly notChecked: readonly string[];
    readonly markdown: string;
    readonly diagnostics: readonly IDiagnostic[];
  }
  | { readonly status: 'refused'; readonly markdown: string; readonly diagnostics: readonly IDiagnostic[] };

/** They belong in src/diagnostic-catalog.cts and docs/diagnostics.md once the operation is public. */
const DIAGNOSTICS = {
  'assess-commit-mismatch': { severity: 'error', title: 'A run is about another commit' },
  'assess-finding-undecided': { severity: 'error', title: 'It is not decided how this finding counts' },
  'assess-rule-unresolved': { severity: 'error', title: 'A finding\'s rule cannot be resolved, so its level is not known' },
  'assess-analysis-incomplete': { severity: 'warning', title: 'A tool did not complete its analysis' },
} as const satisfies Readonly<Record<string, { readonly severity: DiagnosticSeverity; readonly title: string }>>;

function diagnose(code: keyof typeof DIAGNOSTICS, message: string, pointer: string): IDiagnostic {
  return { severity: DIAGNOSTICS[code].severity, code, title: DIAGNOSTICS[code].title, message, location: { pointer } };
}

const UNDECIDED: Readonly<Record<UndecidedReason, string>> = {
  'updated-policy-missing': 'The finding is marked `updated`. Choose whether such findings count as new or as unchanged.',
  'suppression-not-accepted': 'The finding has a suppression that is under review or was rejected.',
  'suppression-kinds-mixed': 'The finding is suppressed both in the source and externally.',
  'external-suppression-on-unchanged': 'The finding is unchanged and suppressed externally.',
};

// ---------------------------------------------------------------------------
// Reading the document. It has passed the SARIF schema by then, which fixes the
// types these guards narrow to; they check only what tells the cases apart.

/** The parts of a schema-valid run that assessment reads. */
interface IRunFacts extends ISarifRun {
  readonly results?: readonly ISarifResult[] | null;
  readonly automationDetails?: { readonly id?: string };
  readonly invocations?: readonly { readonly executionSuccessful: boolean }[];
  readonly versionControlProvenance?: readonly { readonly repositoryUri: string; readonly revisionId?: string }[];
}

function isRunList(value: unknown): value is readonly IRunFacts[] {
  return Array.isArray(value);
}

function isSuppressionList(value: unknown): value is readonly IFindingSuppression[] {
  return Array.isArray(value);
}

function isTextRecord(value: unknown): value is Readonly<Record<string, string>> {
  return isPlainObject(value) && Object.values(value).every((text) => typeof text === 'string');
}

const LEVELS = ['none', 'note', 'warning', 'error'] as const;
const KINDS = ['fail', 'review', 'open', 'pass', 'informational', 'notApplicable'] as const;
const BASELINE_STATES = ['new', 'unchanged', 'updated', 'absent'] as const satisfies readonly FindingBaselineState[];

/** The value as one of the words the schema allows for it. */
function word<T extends string>(value: unknown, words: readonly T[]): T {
  const match = words.find((candidate) => candidate === value);
  if (match === undefined) throw new Error(`Internal error: ${JSON.stringify(value)} passed validation.`);
  return match;
}

function item<T>(items: readonly T[] | null | undefined, index: number): T {
  const value = items?.[index];
  if (value === undefined) throw new Error(`Internal error: there is no item ${String(index)}.`);
  return value;
}

/**
 * The level that counts: the result's own, else its rule's default, else
 * SARIF's default (3.27.10). Policies and per-invocation overrides are not
 * read: the design leaves them for later.
 */
function effectiveLevel(finding: IInspectionFinding, run: IRunFacts): IAssessedFinding['level'] | null {
  const kind = finding.kind ?? 'fail';
  if (kind !== 'fail') return 'none';
  if (finding.level !== undefined) return word(finding.level, LEVELS);
  const resolution = resolveRule(item(run.results, finding.resultIndex), run);
  if (resolution.error !== undefined) return null;
  const configuration: unknown = resolution.rule === undefined ? undefined : Reflect.get(resolution.rule, 'defaultConfiguration');
  const level = isPlainObject(configuration) ? configuration['level'] : undefined;
  return level === undefined ? 'warning' : word(level, LEVELS);
}

function messageOf({ message }: IInspectionFinding): string {
  return message.text ?? message.markdown ?? (message.id === undefined ? '' : `message ${message.id}`);
}

// ---------------------------------------------------------------------------
// Presentation

const HEADINGS = {
  pass: '# Pass',
  warn: '# Pass, with warnings',
  fail: '# Fail',
  incomplete: '# Incomplete',
} as const;

/** One line of plain text; producer text can't add structure to the report. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}

function findingLines(finding: IReportedFinding): string[] {
  const where = finding.path === null ? 'no location' : codeSpan(`${finding.path}${finding.line === null ? '' : `:${String(finding.line)}`}`);
  const rule = finding.ruleId === null ? finding.tool : `${finding.tool} ${finding.ruleId}`;
  const what = finding.kind === 'fail' ? finding.level : finding.kind;
  return [
    `- **${finding.outcome}** (${what}), ${where}, ${codeSpan(oneLine(rule))}: ${codeSpan(oneLine(messageOfReported(finding)))}`,
    `  - Key: ${codeSpan(finding.key)}${finding.scope === 'commit' ? ' (until the next push)' : ''}`,
    ...finding.bypasses.map(({ author, reason }) => `  - Bypassed by ${codeSpan(author)}: ${codeSpan(oneLine(reason))}`),
    ...(finding.acknowledgedBy === null ? [] : [`  - Inspected by ${codeSpan(finding.acknowledgedBy.author)}`]),
  ];
}

function messageOfReported({ message }: IReportedFinding): string {
  return message.trim() === '' ? '(no message)' : message;
}

function report(
  status: keyof typeof HEADINGS, findings: readonly IReportedFinding[], total: number, notChecked: readonly string[],
): string {
  const needsAcknowledgment = findings.some((f) => f.kind === 'review' && f.outcome === 'fail' && f.bypasses.length === 0);
  const incomplete = status === 'incomplete'
    ? ['A tool did not complete its analysis, so findings may be missing.', ''] : [];
  return [
    HEADINGS[status], '', ...incomplete,
    `${String(findings.length)} of ${String(total)} findings listed. The rest don't affect the result. Nothing was posted.`, '',
    ...(findings.length === 0 ? [] : [...findings.flatMap(findingLines), '']),
    ...(needsAcknowledgment
      ? [`To acknowledge a \`review\` finding, comment \`${PROVISIONAL_POLICY.commands.acknowledge} KEY\` on the pull request.`, ''] : []),
    ...(notChecked.length === 0 ? [] : ['Not checked:', '', ...notChecked.map((line) => `- ${line}`), '']),
  ].join('\n');
}

function refused(diagnostics: readonly IDiagnostic[]): AssessReviewOutcome {
  return {
    status: 'refused',
    markdown: ['# Not assessed', '', ...diagnostics.map(({ message, location }) => `- ${location?.pointer === undefined ? '' : `\`${location.pointer}\`: `}${message}`), ''].join('\n'),
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// The operation

/** What the pull request adds, or nothing when there is none. */
async function pullRequestFacts({ pullRequest, commit }: IAssessReviewInput): Promise<{
  readonly comments: Awaited<ReturnType<typeof readPullRequestState>>['comments'];
  readonly author: string | null;
  readonly trusted: ReadonlySet<string>;
}> {
  if (pullRequest === undefined) return { comments: [], author: null, trusted: new Set() };
  const { number, reads } = pullRequest;
  const { headCommit, comments } = await readPullRequestState(number, reads);
  if (headCommit !== commit) {
    throw new Error(`Pull request #${String(number)} is at ${headCommit}, but the document is about ${commit}. Analyze the current head and assess that.`);
  }
  const author = await reads.readAuthor(number);
  // Only an account whose comment could be a command is looked up.
  const { acknowledge, appliedByHand, bypass } = PROVISIONAL_POLICY.commands;
  const commenters = new Set(comments.flatMap((comment) =>
    comment.author !== null && [acknowledge, appliedByHand, bypass].some((command) => comment.body.startsWith(command)) ? [comment.author] : []));
  const trusted = new Set<string>();
  for (const login of commenters) {
    if (await reads.mayWrite(login)) trusted.add(login);
  }
  return { comments, author, trusted };
}

/**
 * Assesses a document (see the module documentation). Rejects when the pull
 * request can't be read completely or its head is another commit, and with a
 * TypeError when `sarif` is not plain JSON.
 */
export async function assessReview(input: IAssessReviewInput): Promise<AssessReviewOutcome> {
  const { commit, policy } = input;
  const inspected = inspectSarifWithUntypedInput(input.sarif, input.sourceRootUri === undefined ? {} : { sourceRootUri: input.sourceRootUri });
  if (inspected.status === 'invalid') return refused(inspected.diagnostics);
  const declared = isPlainObject(input.sarif) ? input.sarif['runs'] : undefined;
  const runs = isRunList(declared) ? declared : [];
  const { view } = inspected;

  const errors: IDiagnostic[] = [];
  const warnings: IDiagnostic[] = [];
  for (const [index, run] of runs.entries()) {
    const pointer = `/runs/${String(index)}`;
    const other = (run.versionControlProvenance ?? []).find(({ revisionId }) => revisionId !== undefined && revisionId !== commit);
    if (other !== undefined) {
      errors.push(diagnose('assess-commit-mismatch', `The run is about \`${String(other.revisionId)}\`, not \`${commit}\`.`, pointer));
    }
    if ((run.invocations ?? []).some(({ executionSuccessful }) => !executionSuccessful)) {
      warnings.push(diagnose('assess-analysis-incomplete', `${run.tool.driver.name} says it did not complete, so its findings may be partial.`, pointer));
    }
  }

  const identities = identifyFindings(view.findings.map((finding) => {
    const run = item(runs, finding.runIndex);
    const { fingerprints, partialFingerprints } = finding.otherContent;
    return {
      toolName: run.tool.driver.name,
      automationId: run.automationDetails?.id ?? null,
      ruleId: finding.ruleId ?? null,
      fingerprints: isTextRecord(fingerprints) ? fingerprints : {},
      partialFingerprints: isTextRecord(partialFingerprints) ? partialFingerprints : {},
      message: messageOf(finding),
      locations: finding.locations.map((location) => ({
        // An unresolved path is still told apart from another by its URI.
        path: location.path ?? location.uri ?? null,
        startLine: location.startLine ?? null,
        startColumn: location.startColumn ?? null,
        endLine: location.endLine ?? null,
        endColumn: location.endColumn ?? null,
      })),
    };
  }), commit);

  const sources = new Map<IAssessedFinding, { readonly finding: IInspectionFinding; readonly identity: IFindingIdentity }>();
  for (const [index, finding] of view.findings.entries()) {
    const { suppressions } = finding.otherContent;
    const routing = findingDisposition({
      baselineState: finding.baselineState === undefined ? undefined : word(finding.baselineState, BASELINE_STATES),
      suppressions: isSuppressionList(suppressions) ? suppressions : undefined,
    }, policy.updatedFindings);
    if (routing.disposition === 'undecided') {
      errors.push(diagnose('assess-finding-undecided', UNDECIDED[routing.reason], finding.ref));
      continue;
    }
    const level = effectiveLevel(finding, item(runs, finding.runIndex));
    if (level === null) {
      errors.push(diagnose('assess-rule-unresolved', 'The finding has no level of its own, and its rule reference can\'t be resolved.', finding.ref));
      continue;
    }
    const identity = item(identities, index);
    sources.set({ key: identity.key, kind: word(finding.kind ?? 'fail', KINDS), level, routing }, { finding, identity });
  }
  if (errors.length > 0) return refused([...errors, ...warnings]);

  const { comments, author, trusted } = await pullRequestFacts(input);
  const assessment = assessFindings({
    findings: [...sources.keys()],
    groups: [],
    comments,
    published: [],
    pullRequestAuthor: author,
    trustedAuthors: trusted,
    policy: { ...PROVISIONAL_POLICY, pullRequestBypass: policy.pullRequestBypass, silentFindings: policy.silentFindings },
  });

  const describe = ({ finding: assessed, outcome, acknowledgedBy, bypasses }: IFindingAssessment): IReportedFinding => {
    const source = sources.get(assessed);
    if (source === undefined) throw new Error('Internal error: an assessed finding has no source.');
    const { finding, identity } = source;
    const [first] = finding.locations;
    return {
      key: identity.key,
      scope: identity.scope,
      tool: item(view.runs, finding.runIndex).tool.name,
      ruleId: finding.ruleId ?? null,
      path: first?.path ?? first?.uri ?? null,
      line: first?.startLine ?? null,
      message: messageOf(finding),
      kind: assessed.kind,
      level: assessed.level,
      outcome,
      acknowledgedBy,
      bypasses,
    };
  };
  const findings = assessment.findings.filter(({ outcome, acknowledgedBy }) => outcome !== 'pass' || acknowledgedBy !== null).map(describe);
  const notChecked = [
    ...(input.pullRequest === undefined ? ['Comments on a pull request: none was named.'] : [
      'Replies to inline comments: published comments don\'t record their findings yet.',
      ...(policy.pullRequestBypass === 'published-before' && assessment.outcome !== 'pass'
        ? ['A bypass of the whole pull request: it can\'t yet be told what was published before it.'] : []),
    ]),
    ...(view.findings.some(({ suggestionGroup }) => suggestionGroup !== undefined) ? ['Whether a grouped fix was applied only in part.'] : []),
  ];
  const status = warnings.length > 0 && assessment.outcome !== 'fail' ? 'incomplete' : assessment.outcome;
  return {
    status,
    outcome: assessment.outcome,
    outcomeWithoutBypass: assessment.outcomeWithoutBypass,
    findings,
    ignoredCommands: assessment.ignoredCommands,
    notChecked,
    markdown: report(status, findings, view.findings.length, notChecked),
    diagnostics: warnings,
  };
}
