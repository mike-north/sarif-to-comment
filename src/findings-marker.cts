/**
 * The hidden line that records which findings and grouped changes a published
 * comment presents, so that a later run can tell what a reply to it is about
 * (private internal module).
 *
 *   <!-- sarif-to-comment:findings {"version":1,"findings":[…],"members":[{"groupId":…,"memberId":…}]} -->
 *
 * It shares the `sarif-to-comment:` prefix of the review's publication marker
 * (src/publication.cts), which presentation callbacks may not write, and the
 * canonical one-line JSON of the suggestion marker (src/suggestion-marker.cts):
 * exactly these members, in this order, with no whitespace. A second hyphen in
 * a row is written `\u002d`, because `--` ends an HTML comment or stops it
 * from being one; no id can therefore close the line early.
 *
 * Reading is strict in the same way as for the suggestion marker. Exactly one
 * line may begin with the marker's prefix, and it must be the canonical line.
 * A changed or repeated marker is never guessed at. A marker in a block quote,
 * as in a quoted reply, does not begin its line and is not counted.
 *
 * The marker is not a secret and proves nothing about who wrote it: anyone can
 * copy one into a comment. The caller must read it only from comments by the
 * account that publishes the reviews.
 *
 * Nothing in the package calls this module yet.
 */

/** One change of an atomic group. Member ids are unique only within their group. */
export interface IPresentedMember {
  readonly groupId: string;
  readonly memberId: string;
}

/** What one comment presents. */
export interface IPresentedFindings {
  /** The keys of its findings (src/finding-identity.cts). */
  readonly findings: readonly string[];
  readonly members: readonly IPresentedMember[];
}

/** What a comment's marker lines establish; `several` and `malformed` are never read. */
export type FindingsMarkerReading =
  | { readonly kind: 'none' }
  | { readonly kind: 'several' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'marker'; readonly presented: IPresentedFindings };

const MARKER_VERSION = 1;

/** The start of every marker line. */
const MARKER_PREFIX = '<!-- sarif-to-comment:findings ';

const MARKER_SUFFIX = ' -->';

/** The marker line of one comment. */
export function formatFindingsMarker({ findings, members }: IPresentedFindings): string {
  const json = JSON.stringify({
    version: MARKER_VERSION,
    findings,
    members: members.map(({ groupId, memberId }) => ({ groupId, memberId })),
  });
  // Hyphens occur only inside the JSON's strings, where the escape means the same.
  return `${MARKER_PREFIX}${json.replaceAll('--', '-\\u002d')}${MARKER_SUFFIX}`;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isMember(value: unknown): value is IPresentedMember {
  return isObject(value) && isId(value['groupId']) && isId(value['memberId']);
}

/** Whether a value is a list whose every item passes `check`. */
function isListOf<T>(value: unknown, check: (item: unknown) => item is T): value is readonly T[] {
  return Array.isArray(value) && value.every((item: unknown) => check(item));
}

/** What a canonical marker line records, or null when the line is anything else. */
function parseMarkerLine(line: string): IPresentedFindings | null {
  if (!line.endsWith(MARKER_SUFFIX)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const { findings, members } = parsed;
  if (!isListOf(findings, isId) || !isListOf(members, isMember)) return null;
  const presented: IPresentedFindings = { findings, members };
  // Another version, extra or reordered members and whitespace all make the
  // line differ from its canonical form.
  return formatFindingsMarker(presented) === line ? presented : null;
}

/** What the comment with this body presents (see the module documentation). */
export function findFindingsMarker(body: string): FindingsMarkerReading {
  const [line, ...others] = body.split(/\r?\n/).filter((candidate) => candidate.startsWith(MARKER_PREFIX));
  if (line === undefined) return { kind: 'none' };
  if (others.length > 0) return { kind: 'several' };
  const presented = parseMarkerLine(line);
  return presented === null ? { kind: 'malformed' } : { kind: 'marker', presented };
}
