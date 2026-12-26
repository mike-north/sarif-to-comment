/**
 * The state of a pull request that an assessment of its findings reads: what
 * people and tools have said on it, and the commits it consists of (private
 * internal module).
 *
 * There is no external store: the pull request itself is the state. This
 * module gathers that state as facts and interprets none of it. Whether a
 * comment acknowledges a finding, bypasses the check or carries a marker, and
 * whose comment counts, is the assessment's decision.
 *
 * Boundaries:
 *   - It only reads, through the two functions the caller injects: the pull
 *     request itself, and complete REST listings. Transport, authentication,
 *     pagination and retries belong to them.
 *   - The state is complete or the read rejects. A failed listing
 *     propagates; a malformed item, a listing GitHub may have cut short, or a
 *     head that moved during the read is a PullRequestStateError. A partial
 *     state could hide an acknowledgment or a half-applied group.
 *   - Pending reviews, and their inline comments, are left out: GitHub shows
 *     them only to their author, so counting them would make the result
 *     depend on whose token reads.
 *
 * @see https://docs.github.com/en/rest/issues/comments#list-issue-comments
 * @see https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request
 * @see https://docs.github.com/en/rest/pulls/comments#list-review-comments-on-a-pull-request
 * @see https://docs.github.com/en/rest/pulls/pulls#list-commits-on-a-pull-request
 */

/**
 * Where a comment was made: in the pull request's conversation, on a line or
 * file of its diff, or as the body of a submitted review.
 */
export type PullRequestCommentKind = 'conversation' | 'inline' | 'review';

/** One comment on the pull request, as GitHub reports it. */
export interface IPullRequestComment {
  readonly kind: PullRequestCommentKind;
  /** Unique among comments of the same kind only. */
  readonly id: number;
  /** The author's login, or null when GitHub names no account. */
  readonly author: string | null;
  /** The author's account type (`User`, `Bot`), or null when GitHub names no account. */
  readonly authorType: string | null;
  /** The author's relation to the repository (`OWNER`, `MEMBER`, `NONE`, ...). */
  readonly authorAssociation: string;
  /** The comment's Markdown; empty when it has none (a review may consist of inline comments only). */
  readonly body: string;
  readonly createdAt: string;
  /** When it was last edited. GitHub reports no edit time for a review, so a review's is its submission time. */
  readonly updatedAt: string;
  readonly url: string;
  /** The inline comment this one replies to; null for any other comment. */
  readonly inReplyTo: number | null;
  /** The file an inline comment is on; null for the other kinds. */
  readonly path: string | null;
  /** The review an inline comment belongs to, or a review's own id; null for a conversation comment. */
  readonly reviewId: number | null;
  /** A review's state (`COMMENTED`, `APPROVED`, ...); null for the other kinds. */
  readonly reviewState: string | null;
  /**
   * The commit the feedback was given on: a review's commit, or an inline
   * comment's original commit (GitHub may move its current one). Null for a
   * conversation comment, and when GitHub names none.
   */
  readonly commit: string | null;
}

/** One commit of the pull request. */
export interface IPullRequestCommit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly message: string;
}

/** Everything an assessment reads from a pull request. */
export interface IPullRequestState {
  readonly pullNumber: number;
  /** The head commit, the same before and after everything else was read. */
  readonly headCommit: string;
  /** The login of the pull request's author, or null when GitHub names no account. */
  readonly author: string | null;
  /** Ordered by creation time, then kind (conversation, review, inline), then id. */
  readonly comments: readonly IPullRequestComment[];
  /** In the order GitHub lists them. */
  readonly commits: readonly IPullRequestCommit[];
}

/** The reads this module makes, all on the repository of the pull request. */
export interface IPullRequestStateReads {
  /** The pull request's current head commit, and its author's login. */
  readonly readPullRequest: (pullNumber: number) => Promise<Pick<IPullRequestState, 'headCommit' | 'author'>>;
  /**
   * Every item of a paginated REST listing, given its path below the
   * repository (`/pulls/7/reviews`) and what it is called in an error.
   */
  readonly listAll: (suffix: string, what: string) => Promise<readonly unknown[]>;
}

/** Why a pull request's state could not be established although GitHub answered. */
export type PullRequestStateErrorCode = 'malformed-response' | 'too-many-commits' | 'head-moved';

/** GitHub answered, but its answers do not establish one complete state. */
export class PullRequestStateError extends Error {
  readonly code: PullRequestStateErrorCode;

  constructor(code: PullRequestStateErrorCode, message: string) {
    super(message);
    this.name = 'PullRequestStateError';
    this.code = code;
  }
}

/**
 * GitHub lists at most this many commits of a pull request, without saying
 * whether there are more, so a listing this long may be incomplete.
 */
const COMMIT_LISTING_CAP = 250;

/** A full lowercase commit id. */
const COMMIT = /^[0-9a-f]{40}$/;

/** GitHub's timestamps: UTC to the second, so they sort as text. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const KIND_ORDER: Readonly<Record<PullRequestCommentKind, number>> = { conversation: 0, review: 1, inline: 2 };

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function malformed(what: string, problem: string): PullRequestStateError {
  return new PullRequestStateError('malformed-response', `GitHub returned a ${what} ${problem}.`);
}

function objectItem(value: unknown, what: string): JsonObject {
  if (!isObject(value)) throw malformed(what, 'that is not an object');
  return value;
}

function textField(item: JsonObject, key: string, what: string): string {
  const value = item[key];
  if (typeof value !== 'string' || value === '') throw malformed(what, `without a valid ${key}`);
  return value;
}

function matchingField(item: JsonObject, key: string, pattern: RegExp, what: string): string {
  const value = textField(item, key, what);
  if (!pattern.test(value)) throw malformed(what, `without a valid ${key}`);
  return value;
}

function idField(item: JsonObject, key: string, what: string): number {
  const value = item[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw malformed(what, `without a valid ${key}`);
  return value;
}

/** An id GitHub may leave out or set to null. */
function optionalIdField(item: JsonObject, key: string, what: string): number | null {
  return item[key] === undefined || item[key] === null ? null : idField(item, key, what);
}

/** A commit GitHub may leave out or set to null. */
function optionalCommitField(item: JsonObject, key: string, what: string): string | null {
  return item[key] === undefined || item[key] === null ? null : matchingField(item, key, COMMIT, what);
}

/** A Markdown body; GitHub may answer null for an empty one. */
function bodyField(item: JsonObject, what: string): string {
  const value = item['body'];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw malformed(what, 'without a valid body');
  return value;
}

/** The fields every kind of comment has in common. */
function commonFields(item: JsonObject, what: string): Pick<IPullRequestComment, 'id' | 'author' | 'authorType' | 'authorAssociation' | 'body' | 'url'> {
  const user = item['user'];
  const account = user === undefined || user === null ? null : objectItem(user, `${what} author`);
  return {
    id: idField(item, 'id', what),
    author: account === null ? null : textField(account, 'login', `${what} author`),
    authorType: account === null ? null : textField(account, 'type', `${what} author`),
    authorAssociation: textField(item, 'author_association', what),
    body: bodyField(item, what),
    url: textField(item, 'html_url', what),
  };
}

function conversationComment(value: unknown): IPullRequestComment {
  const what = 'conversation comment';
  const item = objectItem(value, what);
  return {
    kind: 'conversation',
    ...commonFields(item, what),
    createdAt: matchingField(item, 'created_at', TIMESTAMP, what),
    updatedAt: matchingField(item, 'updated_at', TIMESTAMP, what),
    inReplyTo: null,
    path: null,
    reviewId: null,
    reviewState: null,
    commit: null,
  };
}

function inlineComment(value: unknown): IPullRequestComment {
  const what = 'review comment';
  const item = objectItem(value, what);
  return {
    kind: 'inline',
    ...commonFields(item, what),
    createdAt: matchingField(item, 'created_at', TIMESTAMP, what),
    updatedAt: matchingField(item, 'updated_at', TIMESTAMP, what),
    inReplyTo: optionalIdField(item, 'in_reply_to_id', what),
    path: textField(item, 'path', what),
    reviewId: optionalIdField(item, 'pull_request_review_id', what),
    reviewState: null,
    commit: optionalCommitField(item, 'original_commit_id', what),
  };
}

function reviewComment(item: JsonObject, reviewState: string): IPullRequestComment {
  const what = 'review';
  const common = commonFields(item, what);
  const submittedAt = matchingField(item, 'submitted_at', TIMESTAMP, what);
  return {
    kind: 'review',
    ...common,
    createdAt: submittedAt,
    updatedAt: submittedAt,
    inReplyTo: null,
    path: null,
    reviewId: common.id,
    reviewState,
    commit: optionalCommitField(item, 'commit_id', what),
  };
}

function pullRequestCommit(value: unknown): IPullRequestCommit {
  const what = 'commit';
  const item = objectItem(value, what);
  const details = objectItem(item['commit'], 'commit description');
  const message = details['message'];
  // A commit's message may be empty, unlike the fields textField reads.
  if (typeof message !== 'string') throw malformed(what, 'without a valid message');
  const parents = item['parents'];
  if (!Array.isArray(parents)) throw malformed(what, 'without a valid parents list');
  return {
    sha: matchingField(item, 'sha', COMMIT, what),
    parents: parents.map((parent: unknown) => matchingField(objectItem(parent, 'commit parent'), 'sha', COMMIT, 'commit parent')),
    message,
  };
}

function compareComments(a: IPullRequestComment, b: IPullRequestComment): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id - b.id;
}

/**
 * Reads the comments, submitted reviews and commits of one pull request (see
 * the module documentation). Rejects with the read's own error when a read
 * fails, and with a PullRequestStateError when the answers do not establish
 * one complete state.
 */
export async function readPullRequestState(pullNumber: number, reads: IPullRequestStateReads): Promise<IPullRequestState> {
  const { headCommit, author } = await reads.readPullRequest(pullNumber);
  const pull = `/pulls/${String(pullNumber)}`;

  const conversation = (await reads.listAll(`/issues/${String(pullNumber)}/comments`, 'conversation comment list')).map(conversationComment);

  const reviews: IPullRequestComment[] = [];
  const pendingReviews = new Set<number>();
  for (const value of await reads.listAll(`${pull}/reviews`, 'review list')) {
    const item = objectItem(value, 'review');
    const state = textField(item, 'state', 'review');
    if (state === 'PENDING') pendingReviews.add(idField(item, 'id', 'review'));
    else reviews.push(reviewComment(item, state));
  }

  const inline = (await reads.listAll(`${pull}/comments`, 'review comment list'))
    .map(inlineComment)
    .filter((comment) => comment.reviewId === null || !pendingReviews.has(comment.reviewId));

  const commits = (await reads.listAll(`${pull}/commits`, 'commit list')).map(pullRequestCommit);
  if (commits.length >= COMMIT_LISTING_CAP) {
    throw new PullRequestStateError('too-many-commits',
      `Pull request #${String(pullNumber)} lists ${String(commits.length)} commits. GitHub lists at most ${String(COMMIT_LISTING_CAP)}, so some may be missing.`);
  }

  const { headCommit: headAfter } = await reads.readPullRequest(pullNumber);
  if (headAfter !== headCommit) {
    throw new PullRequestStateError('head-moved',
      `Pull request #${String(pullNumber)} moved from ${headCommit} to ${headAfter} while its state was read. Read it again.`);
  }
  if (!commits.some((commit) => commit.sha === headCommit)) {
    throw new PullRequestStateError('malformed-response',
      `GitHub's commit list for pull request #${String(pullNumber)} does not contain its head commit ${headCommit}.`);
  }

  return { pullNumber, headCommit, author, comments: [...conversation, ...reviews, ...inline].sort(compareComments), commits };
}
