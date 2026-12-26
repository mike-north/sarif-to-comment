/**
 * Which suggested changes were applied to a pull request after its review
 * (private internal module).
 *
 * Pure logic: the caller supplies the pull request's commits and the content
 * of each file at each of them. The result says, for one change at a time,
 * whether it was applied, was not, or cannot be told; the assessment decides
 * what a partly applied group means.
 *
 * - The commits after the reviewed one are walked one at a time, not compared
 *   with the head alone. A change seen in any of them stays applied, because
 *   whoever edited or removed it afterwards carried it further.
 * - A suggestion is looked for only where it was made: the replaced lines are
 *   followed from version to version by a line diff, so the same text
 *   appearing elsewhere proves nothing.
 * - Text is compared without its whitespace. No other equivalence is
 *   recognized: a change made in another way is `not-applied`.
 * - A replacement already contained in the text it replaces or borders (a
 *   deletion, a shortened block) is recognized only between its unchanged
 *   neighbouring lines, and is `not-applied` only while the original text is
 *   there. A change that differs in whitespace alone is never recognized.
 * - `not-applied` is a finding, not a default. Anything unreadable or
 *   ambiguous is `unknown`, and so is a suggestion in a file that is missing
 *   later, because it may have been renamed.
 *
 * After a force-push the reviewed commit is not among the commits, so it is
 * not known which of them followed the review. All are read, and a change
 * that only an earlier commit contains is `unknown`.
 */

import * as crypto from 'node:crypto';

import { diffHunks } from './three-way-merge.cjs';

/** A suggested change published in a review, with where and how it is verified. */
export type ISuggestedChange =
  | {
    readonly kind: 'replacement';
    readonly id: string;
    readonly path: string;
    /** The replaced lines in the reviewed commit, counted from 1; both are included. */
    readonly startLine: number;
    readonly endLine: number;
    /** The suggested text; empty to delete the lines. */
    readonly replacement: string;
  }
  | {
    readonly kind: 'file-creation';
    readonly id: string;
    readonly path: string;
    /** The Git blob id of the proposed content. */
    readonly blob: string;
  }
  | { readonly kind: 'file-deletion'; readonly id: string; readonly path: string }
  | {
    readonly kind: 'pull-request';
    readonly id: string;
    readonly state: 'open' | 'closed' | 'merged' | 'unreadable';
  };

/** A file at one commit. Failing to read it is not evidence that it is absent. */
export type FileVersion =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' };

export type AppliedState = 'applied' | 'not-applied' | 'unknown';

export interface IDetectAppliedChangesInput {
  readonly changes: readonly ISuggestedChange[];
  /** The commit the review was about. */
  readonly reviewedCommit: string;
  /** The pull request's commits, oldest first; the last is its head. */
  readonly commits: readonly string[];
  /** The content of `path` at the reviewed commit or at any of commitsToRead. */
  readonly fileAt: (commit: string, path: string) => FileVersion;
}

/** Lines of a file: `start` is included, `end` is not, and both count from 0. */
interface ILineRange {
  readonly start: number;
  readonly end: number;
}

/** Stand for the file's ends, where a neighbouring line is missing. Neither is whitespace. */
const FILE_START = '\u0000';
const FILE_END = '\u0001';

/** The commits, oldest first, in which a change suggested on `reviewedCommit` may have been applied. */
export function commitsToRead(commits: readonly string[], reviewedCommit: string): readonly string[] {
  // Not found after a force-push: index -1 keeps them all.
  return commits.slice(commits.indexOf(reviewedCommit) + 1);
}

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

/** The file's lines, each without its whitespace. */
function comparableLines(text: string): readonly string[] {
  return text.split('\n').map(withoutWhitespace);
}

/**
 * Where `range` of `before` is in `after`. Lines inserted at either edge are
 * included, because a diff may show an applied change on either side of an
 * equal line.
 */
function followRange(range: ILineRange, before: readonly string[], after: readonly string[]): ILineRange {
  let { start, end } = range;
  let shift = 0;
  let touched = false;
  for (const hunk of diffHunks(before.join('\n'), after.join('\n'), 0)) {
    // An empty side is given as the line before it, so its count from 1 is already the index after that line.
    const oldStart = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const oldEnd = oldStart + hunk.oldLines;
    const newStart = hunk.newLines === 0 ? hunk.newStart : hunk.newStart - 1;
    const touches = hunk.oldLines === 0
      ? oldStart >= range.start && oldStart <= range.end
      : oldStart < range.end && oldEnd > range.start;
    if (!touches && oldStart >= range.end) break;
    if (touches) {
      if (!touched) start = oldStart <= range.start ? newStart : range.start + shift;
      touched = true;
    }
    shift += hunk.newLines - hunk.oldLines;
    end = touches && oldEnd >= range.end ? newStart + hunk.newLines : range.end + shift;
    if (!touched) start = range.start + shift;
  }
  return { start, end };
}

/** The text of a range, marked where it reaches an end of the file. */
function rangeText(lines: readonly string[], { start, end }: ILineRange): string {
  return `${start === 0 ? FILE_START : ''}${lines.slice(start, end).join('')}${end === lines.length ? FILE_END : ''}`;
}

/** What one version of the file shows about a suggestion. */
type Sighting = 'seen' | 'not-seen' | 'unclear';

/** The versions a change is looked for in, oldest first. */
interface IHistory {
  readonly reviewed: FileVersion;
  readonly later: readonly FileVersion[];
}

/** How a suggestion shows in each later version, or null when it cannot be looked for. */
function sightReplacement(change: ISuggestedChange & { kind: 'replacement' }, { reviewed, later }: IHistory): readonly Sighting[] | null {
  if (reviewed.kind !== 'text') return null;
  let lines = comparableLines(reviewed.text);
  if (change.startLine < 1 || change.endLine < change.startLine || change.endLine > lines.length) return null;

  const replaced: ILineRange = { start: change.startLine - 1, end: change.endLine };
  const original = lines.slice(replaced.start, replaced.end).join('');
  const wanted = withoutWhitespace(change.replacement);

  // The nearest lines with text on either side hold a change in place when its own text is no evidence.
  const above = lines.slice(0, replaced.start).map((line) => line !== '').lastIndexOf(true);
  const below = lines.findIndex((line, index) => index >= replaced.end && line !== '');
  const before = lines[above] ?? FILE_START;
  const after = lines[below] ?? FILE_END;
  const inPlace = `${before}${wanted}${after}`;
  const distinctive = !`${before}${original}${after}`.includes(wanted);

  let range = distinctive ? replaced : { start: above === -1 ? 0 : above, end: below === -1 ? lines.length : below + 1 };
  if (!distinctive && rangeText(lines, range).includes(inPlace)) return null;

  return later.map((version): Sighting => {
    if (version.kind !== 'text') return 'unclear';
    const next = comparableLines(version.text);
    range = followRange(range, lines, next);
    lines = next;
    const text = rangeText(lines, range);
    if (distinctive) return text.includes(wanted) ? 'seen' : 'not-seen';
    if (text.includes(inPlace)) return 'seen';
    // The original's presence shows it was left alone. Without it, the suggestion may be there beside another edit.
    return original !== '' && text.includes(original) ? 'not-seen' : 'unclear';
  });
}

/** The id Git gives a file's content. */
function blobId(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update(`blob ${String(bytes.length)}\0`).update(bytes).digest('hex');
}

/** How a whole-file change shows in each later version, or null when the reviewed commit already had it. */
function sightFile({ reviewed, later }: IHistory, isApplied: (version: FileVersion) => boolean): readonly Sighting[] | null {
  if (reviewed.kind === 'unreadable' || isApplied(reviewed)) return null;
  return later.map((version) => {
    if (version.kind === 'unreadable') return 'unclear';
    return isApplied(version) ? 'seen' : 'not-seen';
  });
}

function sight(change: Exclude<ISuggestedChange, { kind: 'pull-request' }>, history: IHistory): readonly Sighting[] | null {
  switch (change.kind) {
    case 'replacement':
      return sightReplacement(change, history);
    case 'file-creation':
      return sightFile(history, (version) => version.kind === 'text' && blobId(version.text) === change.blob);
    case 'file-deletion':
      return sightFile(history, (version) => version.kind === 'absent');
  }
}

/** The state of each change, in the order given (see the module documentation). */
export function detectAppliedChanges(input: IDetectAppliedChangesInput): readonly { readonly id: string; readonly state: AppliedState }[] {
  const { commits, reviewedCommit, fileAt } = input;
  const followed = commits.includes(reviewedCommit);
  const later = commitsToRead(commits, reviewedCommit);

  const stateOf = (change: ISuggestedChange): AppliedState => {
    if (change.kind === 'pull-request') {
      if (change.state === 'unreadable') return 'unknown';
      return change.state === 'merged' ? 'applied' : 'not-applied';
    }
    if (later.length === 0) return followed ? 'not-applied' : 'unknown';
    const sightings = sight(change, {
      reviewed: fileAt(reviewedCommit, change.path),
      later: later.map((commit) => fileAt(commit, change.path)),
    });
    if (sightings === null) return 'unknown';
    if (sightings.includes('seen')) return followed || sightings.at(-1) === 'seen' ? 'applied' : 'unknown';
    return sightings.includes('unclear') ? 'unknown' : 'not-applied';
  };
  return input.changes.map((change) => ({ id: change.id, state: stateOf(change) }));
}
