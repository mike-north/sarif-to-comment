/**
 * previewSarifReview: the planned review as Markdown, prepared from a local
 * checkout. Proposed contract: docs/merge-preview-assess-contract.md. Private
 * until that contract is accepted: neither the package entry nor the CLI
 * exports it yet.
 *
 * The publisher's own preparation (src/prepare-review.cts) decides what the
 * review says and where each comment goes. This module only supplies, from Git
 * objects, what the GitHub client supplies to publication: the reviewed diff
 * (merge base of `base` and the reviewed commit, to the reviewed commit) and
 * the source of both sides. It contacts nothing, takes no token and writes
 * nothing.
 *
 * It answers "what would the review say?", not "would GitHub take it?", which
 * is validateSarifReview's question. What only GitHub knows is not checked:
 *   - whether the reviewed commit belongs to the pull request;
 *   - patches GitHub omits from its file list because they are too large;
 *   - the repository's delivery configuration (the default policy is used);
 *   - a pending review of the account.
 */

import { prepareReview, withoutWarnings } from './prepare-review.cjs';
import type { IPreparedReview, PreparedComment } from './prepare-review.cjs';
import type { IDiagnostic } from './diagnostics.cjs';
import { orderDiagnostics } from './diagnostics.cjs';
import type { IPlacementDiffFile } from './placement.cjs';
import { MODE, gitOutput, openRepository, readBlobs, readTree } from './staged-git.cjs';
import type { IGitRepository, ITreeEntry } from './staged-git.cjs';

/** Input to {@link previewSarifReview}. */
export interface IPreviewSarifReviewInput {
  /** The SARIF 2.1.0 log as a parsed JSON object. */
  readonly sarif: Readonly<Record<string, unknown>>;
  /** The pull request the review is planned for; it is named in the review, never contacted. */
  readonly destination: { readonly owner: string; readonly repo: string; readonly pullNumber: number };
  /** Full 40-character commit SHA the review is about; it must exist in the local repository. */
  readonly reviewedCommit: string;
  /** The pull request's base: a commit or ref in the local repository. The diff starts at its merge base with the reviewed commit. */
  readonly base: string;
  /** A directory in the local checkout. Only committed objects are read. */
  readonly worktree: string;
  /** Repository root in the SARIF producer's file system, as publication takes it. */
  readonly sourceRootUri?: string | undefined;
  /** As publication takes it. */
  readonly ignoreApprovalHold?: boolean | undefined;
}

/** The complete review publication would prepare from the same diff. */
export interface IReadyPreview {
  readonly status: 'ready';
  readonly review: IPreparedReview;
  readonly markdown: string;
  readonly diagnostics: readonly IDiagnostic[];
}

/** The document cannot be published faithfully, so there is no review to show. */
export interface IBlockedPreview {
  readonly status: 'blocked';
  readonly markdown: string;
  readonly diagnostics: readonly IDiagnostic[];
}

export type PreviewSarifReviewOutcome = IReadyPreview | IBlockedPreview;

/** The commit `ref` names, rejecting with an operational error when there is none. */
async function commitOf(repo: IGitRepository, ref: string): Promise<string> {
  const output = await gitOutput(repo.cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], `find the base ${ref}`);
  return output.toString('utf8').trim();
}

/** The merge base a pull request's diff starts at. */
async function mergeBaseOf(repo: IGitRepository, base: string, reviewed: string): Promise<string> {
  let output;
  try {
    output = await gitOutput(repo.cwd, ['merge-base', base, reviewed], 'find a merge base');
  } catch (err) {
    throw new Error(
      `The base ${base} and the reviewed commit ${reviewed} have no common ancestor in the local repository. In a shallow clone, fetch the full history (actions/checkout: fetch-depth: 0).`,
      { cause: err },
    );
  }
  return output.toString('utf8').trim();
}

/**
 * The changed files between two commits, in the shape placement reads. One
 * `git diff` gives the paths and another the patches, in the same order; the
 * settings are fixed so the caller's Git configuration cannot change them.
 */
async function changedFiles(repo: IGitRepository, from: string, to: string): Promise<IPlacementDiffFile[]> {
  const settings = [
    'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '--ignore-submodules=none',
    '-O/dev/null', '--find-renames', '--diff-algorithm=myers', '--unified=3', '--inter-hunk-context=0',
  ];
  const names = (await gitOutput(repo.cwd, [...settings, '--name-status', '-z', from, to], 'list the changed files')).toString('utf8').split('\0');
  const files: { path: string; previousPath?: string }[] = [];
  for (let i = 0; i + 1 < names.length;) {
    const status = names[i] ?? '';
    const first = names[i + 1] ?? '';
    if (/^[RC]/.test(status)) {
      files.push({ path: names[i + 2] ?? '', previousPath: first });
      i += 3;
    } else {
      files.push({ path: first });
      i += 2;
    }
  }
  const patches = (await gitOutput(repo.cwd, [...settings, '--patch', from, to], 'read the diff')).toString('utf8');
  // Every line inside a hunk begins with " ", "+", "-" or "\", so a line
  // beginning "diff --git " can only start the next file.
  const sections = patches === '' ? [] : patches.split(/^(?=diff --git )/m);
  if (sections.length !== files.length) {
    throw new Error(`Git listed ${String(files.length)} changed files but ${String(sections.length)} patches.`);
  }
  return files.map((file, index) => {
    const section = sections[index] ?? '';
    const hunks = section.search(/^@@ /m);
    return hunks === -1 ? file : { ...file, patch: section.slice(hunks) };
  });
}

/** Reads regular files of any commit from the object database, listing each commit's tree once. */
class SnapshotSource {
  private readonly trees = new Map<string, Promise<Map<string, ITreeEntry>>>();
  private readonly repo: IGitRepository;

  constructor(repo: IGitRepository) {
    this.repo = repo;
  }

  private async entry(commit: string, path: string): Promise<ITreeEntry | undefined> {
    let tree = this.trees.get(commit);
    if (tree === undefined) {
      tree = readTree(this.repo, commit);
      this.trees.set(commit, tree);
    }
    const found = (await tree).get(Buffer.from(path, 'utf8').toString('latin1'));
    return found !== undefined && (found.mode === MODE.REGULAR || found.mode === MODE.EXECUTABLE) ? found : undefined;
  }

  readonly exists = async (commit: string, path: string): Promise<boolean> => (await this.entry(commit, path)) !== undefined;

  readonly read = async (commit: string, path: string): Promise<string | null> => {
    const entry = await this.entry(commit, path);
    if (entry === undefined) return null;
    const bytes = (await readBlobs(this.repo, [entry.oid])).get(entry.oid);
    if (bytes === undefined) throw new Error(`${path} could not be read at ${commit}.`);
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (err) {
      throw new Error(`${path} is not valid UTF-8 text.`, { cause: err });
    }
  };
}

/** Where a comment goes, as a heading. */
function commentHeading(comment: PreparedComment): string {
  const lines = 'startLine' in comment ? `lines ${String(comment.startLine)}–${String(comment.line)}` : `line ${String(comment.line)}`;
  const side = comment.side === 'LEFT' ? ' (before the change)' : '';
  // A path may hold any character; a code span cannot hold its own backtick.
  return `### \`${comment.path.replace(/`/g, "'")}\`, ${lines}${side}`;
}

/** The review as one page: its body, then each inline comment under where it goes. */
function readyMarkdown(input: IPreviewSarifReviewInput, review: IPreparedReview): string {
  const { owner, repo, pullNumber } = input.destination;
  const count = review.comments.length;
  return [
    '# Planned review',
    '',
    `For ${owner}/${repo}#${String(pullNumber)} at commit \`${review.commitId}\`. Nothing was posted.`,
    '',
    '## Review body',
    '',
    review.body.trim() === '' ? '_Empty._' : review.body.trim(),
    '',
    `## Inline comments (${String(count)})`,
    '',
    ...(count === 0 ? ['_None._', ''] : review.comments.flatMap((c) => [commentHeading(c), '', c.body.trim(), ''])),
  ].join('\n');
}

/**
 * Prepares the review from the local checkout and renders it. Rejects for an
 * operational failure (not a repository, a missing commit, no merge base) and
 * for input preparation refuses.
 */
export async function previewSarifReview(input: IPreviewSarifReviewInput): Promise<PreviewSarifReviewOutcome> {
  const repo = await openRepository(input.worktree, input.reviewedCommit);
  const mergeBase = await mergeBaseOf(repo, await commitOf(repo, input.base), input.reviewedCommit);
  const source = new SnapshotSource(repo);
  const prepared = await prepareReview({
    sarif: input.sarif,
    context: {
      ...input.destination,
      reviewedCommit: input.reviewedCommit,
      diff: { baseCommit: mergeBase, headCommit: input.reviewedCommit, files: await changedFiles(repo, mergeBase, input.reviewedCommit) },
      ...(input.sourceRootUri === undefined ? {} : { sourceRootUri: input.sourceRootUri }),
    },
    readSource: source.read,
    fileExists: source.exists,
    ...(input.ignoreApprovalHold === undefined ? {} : { options: { ignoreApprovalHold: input.ignoreApprovalHold } }),
  });
  if (prepared.status === 'blocked') {
    return {
      status: 'blocked',
      markdown: `# No review planned\n\nNothing was posted.\n\n${withoutWarnings(prepared).trim()}\n`,
      diagnostics: orderDiagnostics([...prepared.diagnostics, ...prepared.warnings]),
    };
  }
  return { status: 'ready', review: prepared.review, markdown: readyMarkdown(input, prepared.review), diagnostics: prepared.warnings };
}
