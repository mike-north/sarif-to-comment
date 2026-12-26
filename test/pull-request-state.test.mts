/**
 * Reading a pull request's state for an assessment (src/pull-request-state.cts),
 * against a fake of its two reads. Nothing here contacts GitHub.
 *
 * The items carry the fields GitHub documents for each listing.
 *
 * @see https://docs.github.com/en/rest/issues/comments#list-issue-comments
 * @see https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request
 * @see https://docs.github.com/en/rest/pulls/comments#list-review-comments-on-a-pull-request
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { PullRequestStateError, readPullRequestState } from '../dist/pull-request-state.cjs';
import type { IPullRequestStateReads } from '../dist/pull-request-state.cjs';

const BASE = '1'.repeat(40);
const FIRST = '2'.repeat(40);
const HEAD = '3'.repeat(40);
const MOVED = '4'.repeat(40);

const AUTHOR = { login: 'octocat', type: 'User' };

const CONVERSATION = {
  id: 10, user: AUTHOR, author_association: 'MEMBER', body: '/inspected', html_url: 'https://github.com/o/r/pull/7#issuecomment-10',
  created_at: '2026-12-26T02:00:03Z', updated_at: '2026-12-26T02:09:00Z',
};
const REVIEW = {
  id: 20, user: { login: 'review-bot', type: 'Bot' }, author_association: 'NONE', body: 'Two findings.', state: 'COMMENTED',
  html_url: 'https://github.com/o/r/pull/7#pullrequestreview-20', submitted_at: '2026-12-26T02:00:01Z', commit_id: FIRST,
};
const INLINE = {
  id: 30, user: { login: 'review-bot', type: 'Bot' }, author_association: 'NONE', body: 'Unused variable.',
  html_url: 'https://github.com/o/r/pull/7#discussion_r30', created_at: '2026-12-26T02:00:01Z', updated_at: '2026-12-26T02:00:01Z',
  path: 'src/a.ts', pull_request_review_id: 20, commit_id: HEAD, original_commit_id: FIRST,
};
const REPLY = {
  ...INLINE, id: 31, user: AUTHOR, author_association: 'MEMBER', body: 'Applied by hand.', in_reply_to_id: 30, pull_request_review_id: 21,
  html_url: 'https://github.com/o/r/pull/7#discussion_r31', created_at: '2026-12-26T02:00:02Z', updated_at: '2026-12-26T02:00:02Z',
};
const COMMITS = [
  { sha: FIRST, parents: [{ sha: BASE }], commit: { message: 'First' } },
  { sha: HEAD, parents: [{ sha: FIRST }], commit: { message: '' } },
];

interface IFakeListings {
  readonly conversation?: readonly unknown[];
  readonly reviews?: readonly unknown[];
  readonly inline?: readonly unknown[];
  readonly commits?: readonly unknown[];
}

/** The module's reads over fixed listings; `heads` answers successive head reads, the last one repeating. */
function fakeReads(listings: IFakeListings = {}, heads: readonly string[] = [HEAD]): IPullRequestStateReads {
  const bySuffix = new Map<string, readonly unknown[]>([
    ['/issues/7/comments', listings.conversation ?? []],
    ['/pulls/7/reviews', listings.reviews ?? []],
    ['/pulls/7/comments', listings.inline ?? []],
    ['/pulls/7/commits', listings.commits ?? COMMITS],
  ]);
  let headReads = 0;
  return {
    readPullRequest: (pullNumber) => {
      assert.equal(pullNumber, 7);
      const head = heads[Math.min(headReads, heads.length - 1)];
      headReads += 1;
      assert.ok(head !== undefined, 'the fake has a head');
      return Promise.resolve({ headCommit: head, author: 'author' });
    },
    listAll: (suffix) => {
      const items = bySuffix.get(suffix);
      assert.ok(items !== undefined, `unexpected listing ${suffix}`);
      return Promise.resolve(items);
    },
  };
}

/** Asserts that the read is refused with `code` and a message matching `message`. */
async function assertRefused(reads: IPullRequestStateReads, code: string, message: RegExp): Promise<void> {
  await assert.rejects(readPullRequestState(7, reads), (err: unknown) => {
    assert.ok(err instanceof PullRequestStateError);
    assert.equal(err.code, code);
    assert.match(err.message, message);
    return true;
  });
}

describe('readPullRequestState', () => {
  test('gathers all three kinds of comment in time order, a review before its own inline comments', async () => {
    const state = await readPullRequestState(7, fakeReads({ conversation: [CONVERSATION], reviews: [REVIEW], inline: [REPLY, INLINE] }));
    assert.equal(state.pullNumber, 7);
    assert.equal(state.headCommit, HEAD);
    assert.equal(state.author, 'author');
    assert.deepEqual(state.comments, [
      {
        kind: 'review', id: 20, author: 'review-bot', authorType: 'Bot', authorAssociation: 'NONE', body: 'Two findings.',
        createdAt: '2026-12-26T02:00:01Z', updatedAt: '2026-12-26T02:00:01Z', url: 'https://github.com/o/r/pull/7#pullrequestreview-20',
        inReplyTo: null, path: null, reviewId: 20, reviewState: 'COMMENTED', commit: FIRST,
      },
      {
        kind: 'inline', id: 30, author: 'review-bot', authorType: 'Bot', authorAssociation: 'NONE', body: 'Unused variable.',
        createdAt: '2026-12-26T02:00:01Z', updatedAt: '2026-12-26T02:00:01Z', url: 'https://github.com/o/r/pull/7#discussion_r30',
        inReplyTo: null, path: 'src/a.ts', reviewId: 20, reviewState: null, commit: FIRST,
      },
      {
        kind: 'inline', id: 31, author: 'octocat', authorType: 'User', authorAssociation: 'MEMBER', body: 'Applied by hand.',
        createdAt: '2026-12-26T02:00:02Z', updatedAt: '2026-12-26T02:00:02Z', url: 'https://github.com/o/r/pull/7#discussion_r31',
        inReplyTo: 30, path: 'src/a.ts', reviewId: 21, reviewState: null, commit: FIRST,
      },
      {
        kind: 'conversation', id: 10, author: 'octocat', authorType: 'User', authorAssociation: 'MEMBER', body: '/inspected',
        createdAt: '2026-12-26T02:00:03Z', updatedAt: '2026-12-26T02:09:00Z', url: 'https://github.com/o/r/pull/7#issuecomment-10',
        inReplyTo: null, path: null, reviewId: null, reviewState: null, commit: null,
      },
    ]);
  });

  test('gives the commits in GitHub\'s order, an empty message included', async () => {
    const state = await readPullRequestState(7, fakeReads());
    assert.deepEqual(state.commits, [
      { sha: FIRST, parents: [BASE], message: 'First' },
      { sha: HEAD, parents: [FIRST], message: '' },
    ]);
    assert.deepEqual(state.comments, []);
  });

  test('leaves out a pending review and its inline comments, which only their author can see', async () => {
    const pending = { ...REVIEW, id: 22, state: 'PENDING', submitted_at: undefined };
    const state = await readPullRequestState(7, fakeReads({
      reviews: [REVIEW, pending],
      inline: [INLINE, { ...INLINE, id: 32, pull_request_review_id: 22 }],
    }));
    assert.deepEqual(state.comments.map(({ kind, id }) => [kind, id]), [['review', 20], ['inline', 30]]);
  });

  test('keeps a comment whose account GitHub no longer names, and a review without a body or commit', async () => {
    const state = await readPullRequestState(7, fakeReads({
      conversation: [{ ...CONVERSATION, user: null }],
      reviews: [{ ...REVIEW, body: null, commit_id: null }],
    }));
    assert.deepEqual(
      state.comments.map(({ kind, author, authorType, body, commit }) => ({ kind, author, authorType, body, commit })),
      [
        { kind: 'review', author: 'review-bot', authorType: 'Bot', body: '', commit: null },
        { kind: 'conversation', author: null, authorType: null, body: '/inspected', commit: null },
      ],
    );
  });

  test('a failed listing rejects with its own error instead of giving a partial state', async () => {
    const failure = new Error('GitHub answered 502');
    const reads = fakeReads({ conversation: [CONVERSATION] });
    await assert.rejects(readPullRequestState(7, {
      ...reads,
      listAll: (suffix, what) => (suffix === '/pulls/7/comments' ? Promise.reject(failure) : reads.listAll(suffix, what)),
    }), (err: unknown) => err === failure);
  });

  test('a head that moves during the read is refused', async () => {
    await assertRefused(fakeReads({}, [HEAD, MOVED]), 'head-moved', new RegExp(`from ${HEAD} to ${MOVED}`));
  });

  test('a commit list without the head is refused', async () => {
    await assertRefused(fakeReads({ commits: COMMITS.slice(0, 1) }), 'malformed-response', /does not contain its head commit/);
  });

  test('249 commits are read, and 250 are refused because GitHub lists no more than that', async () => {
    const commits = (count: number): unknown[] => Array.from({ length: count }, (_, index) => ({
      sha: index === count - 1 ? HEAD : (index + 1).toString(16).padStart(40, 'a'), parents: [{ sha: BASE }], commit: { message: 'm' },
    }));
    assert.equal((await readPullRequestState(7, fakeReads({ commits: commits(249) }))).commits.length, 249);
    await assertRefused(fakeReads({ commits: commits(250) }), 'too-many-commits', /lists 250 commits/);
  });

  const malformed: readonly (readonly [string, IFakeListings, RegExp])[] = [
    ['a comment that is not an object', { conversation: ['text'] }, /conversation comment that is not an object/],
    ['a comment without an id', { conversation: [{ ...CONVERSATION, id: 0 }] }, /conversation comment without a valid id/],
    ['a comment whose body is not text', { conversation: [{ ...CONVERSATION, body: 7 }] }, /conversation comment without a valid body/],
    ['a comment with a time that does not sort as text', { conversation: [{ ...CONVERSATION, created_at: '26 Dec 2026' }] }, /without a valid created_at/],
    ['a comment without its author\'s relation', { conversation: [{ ...CONVERSATION, author_association: undefined }] }, /without a valid author_association/],
    ['a submitted review without a submission time', { reviews: [{ ...REVIEW, submitted_at: undefined }] }, /review without a valid submitted_at/],
    ['an inline comment without a path', { inline: [{ ...INLINE, path: undefined }] }, /review comment without a valid path/],
    ['an inline comment on an abbreviated commit', { inline: [{ ...INLINE, original_commit_id: FIRST.slice(0, 7) }] }, /without a valid original_commit_id/],
    ['a commit without parents', { commits: [{ sha: HEAD, commit: { message: 'm' } }] }, /commit without a valid parents list/],
  ];
  for (const [what, listings, message] of malformed) {
    test(`a malformed answer is refused: ${what}`, async () => {
      await assertRefused(fakeReads(listings), 'malformed-response', message);
    });
  }
});
