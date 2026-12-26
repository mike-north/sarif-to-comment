/**
 * Keys that name the same finding on every analysis of one pull request, so
 * that an acknowledgment or a bypass can outlive a push (private internal
 * module).
 *
 * Pure logic over the findings of one analysis. The same finding is
 * recognized by computing the same key again; nothing is stored or compared.
 *
 *   - With a fingerprint from the tool, the key survives a push. `fingerprints`
 *     identify a finding by themselves. `partialFingerprints` only contribute
 *     to its identity (GitHub's, for one, hash the lines around it), so the
 *     path of its first location is added: moving the file changes the key.
 *   - Without one, the key holds for the analyzed commit only, and is made of
 *     what a reader sees: message and locations. This module never guesses
 *     that findings at two commits are the same.
 *   - Different findings of one analysis that share a fingerprint also get
 *     keys for the commit only. Otherwise acknowledging one would clear the
 *     others.
 *
 * Every doubt therefore costs a repeated acknowledgment, never a finding
 * cleared unseen. One case can't be noticed: a tool that gives a new finding
 * the fingerprint of one that is gone.
 *
 * A key is one word, so a comment can name it after a command. It is a hash,
 * so it reveals nothing about the finding and is safe in a hidden marker.
 *
 * Nothing in the package calls this module yet.
 */

import { createHash } from 'node:crypto';

/** One place a finding is reported at; null for what the tool did not give. */
export interface IIdentifiedLocation {
  readonly path: string | null;
  readonly startLine: number | null;
  readonly startColumn: number | null;
  readonly endLine: number | null;
  readonly endColumn: number | null;
}

/** The facts of a SARIF result that its identity can rest on. */
export interface IIdentifiableFinding {
  /** The name of the tool's driver, without its version: an upgrade keeps the key. */
  readonly toolName: string;
  /** The run's `automationDetails.id`. */
  readonly automationId: string | null;
  readonly ruleId: string | null;
  /** The result's `fingerprints`; empty when it has none. */
  readonly fingerprints: Readonly<Record<string, string>>;
  /** The result's `partialFingerprints`; empty when it has none. */
  readonly partialFingerprints: Readonly<Record<string, string>>;
  /** The message as a reader sees it, placeholders filled in. */
  readonly message: string;
  readonly locations: readonly IIdentifiedLocation[];
}

/** A finding's key, and how long it names that finding. */
export interface IFindingIdentity {
  readonly key: string;
  /** `pull-request`: also after a push. `commit`: only while the analyzed commit is the same. */
  readonly scope: 'pull-request' | 'commit';
}

/** 128 bits of a SHA-256: too many to collide by accident, short enough to paste. */
const HASH_LENGTH = 32;

function hash(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, HASH_LENGTH);
}

/**
 * GitHub's category of a run: its automation id up to the last `/`. The rest
 * may differ on every run, so it cannot be part of a lasting key.
 *
 * @see https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning
 */
function category(automationId: string | null): string {
  return automationId === null ? '' : automationId.slice(0, Math.max(automationId.lastIndexOf('/'), 0));
}

/** The non-empty entries in an order that does not depend on how the tool wrote them. */
function entriesOf(fingerprints: Readonly<Record<string, string>>): readonly (readonly [string, string])[] {
  return Object.entries(fingerprints)
    .filter(([, value]) => value !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The key that rests on the tool's fingerprints, or null when it gave none. */
function lastingKey(finding: IIdentifiableFinding): string | null {
  const origin = [finding.toolName, category(finding.automationId), finding.ruleId];
  const full = entriesOf(finding.fingerprints);
  if (full.length > 0) return `finding-${hash(['full', origin, full])}`;
  const partial = entriesOf(finding.partialFingerprints);
  if (partial.length > 0) return `finding-${hash(['partial', origin, partial, finding.locations[0]?.path ?? null])}`;
  return null;
}

/** The key for one commit. Findings that share it look the same to a reader. */
function commitKey(finding: IIdentifiableFinding, commit: string): string {
  const locations = finding.locations.map((location) => [
    location.path, location.startLine, location.startColumn, location.endLine, location.endColumn,
  ]);
  return `commit-finding-${hash([
    commit, finding.toolName, category(finding.automationId), finding.ruleId, finding.message, locations,
  ])}`;
}

/**
 * The identity of each finding, in the order given (see the module
 * documentation). `findings` must be every finding of the analysis of
 * `commit`: a shared fingerprint is noticed only among them.
 */
export function identifyFindings(findings: readonly IIdentifiableFinding[], commit: string): readonly IFindingIdentity[] {
  const candidates = findings.map((finding) => ({ lasting: lastingKey(finding), forCommit: commitKey(finding, commit) }));
  const sharing = new Map<string, Set<string>>();
  for (const { lasting, forCommit } of candidates) {
    if (lasting === null) continue;
    const alike = sharing.get(lasting) ?? new Set<string>();
    sharing.set(lasting, alike.add(forCommit));
  }
  return candidates.map(({ lasting, forCommit }): IFindingIdentity =>
    lasting !== null && sharing.get(lasting)?.size === 1
      ? { key: lasting, scope: 'pull-request' }
      : { key: forCommit, scope: 'commit' });
}
