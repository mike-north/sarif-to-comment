/**
 * previewSarifReview (docs/merge-preview-assess-contract.md): the planned
 * review prepared from a local checkout, with no network and no token. The
 * expected placements are worked out by hand from each fixture's two commits.
 */

import * as assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { previewSarifReview } from '../dist/preview-sarif-review.cjs';
import type { IPreviewSarifReviewInput, IReadyPreview } from '../dist/preview-sarif-review.cjs';
import { createFixtureRepo, removeFixtureRepo } from './fixtures/staged-changes/git-fixture.mts';
import type { IFixtureRepo } from './fixtures/staged-changes/git-fixture.mts';

const repos: IFixtureRepo[] = [];
after(() => { repos.forEach(removeFixtureRepo); });

const LINES = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`);
const text = (lines: readonly string[]): string => `${lines.join('\n')}\n`;
/** The lines with line 5 changed, so the diff's one hunk covers lines 2 to 8. */
const CHANGED = LINES.map((l, i) => (i === 4 ? 'changed 5' : l));

function fixture(before: Record<string, string>, reviewed: Record<string, string>): IFixtureRepo {
  const repo = createFixtureRepo({ before, reviewed, staged: reviewed });
  repos.push(repo);
  return repo;
}

interface IFindingSpec {
  readonly path: string;
  readonly line: number;
  readonly message: string;
  readonly fix?: string;
}

function sarif(...findings: readonly IFindingSpec[]): Record<string, unknown> {
  const results = findings.map(({ path, line, message, fix }) => ({
    message: { text: message },
    locations: [{ physicalLocation: { artifactLocation: { uri: path }, region: { startLine: line } } }],
    ...(fix === undefined ? {} : {
      fixes: [{ artifactChanges: [{ artifactLocation: { uri: path }, replacements: [{ deletedRegion: { startLine: line }, insertedContent: { text: fix } }] }] }],
    }),
  }));
  return { version: '2.1.0', runs: [{ tool: { driver: { name: 'Lint' } }, columnKind: 'utf16CodeUnits', results }] };
}

function input(repo: IFixtureRepo, log: Record<string, unknown>, extra: Partial<IPreviewSarifReviewInput> = {}): IPreviewSarifReviewInput {
  return {
    sarif: log,
    destination: { owner: 'acme', repo: 'widgets', pullNumber: 7 },
    reviewedCommit: repo.reviewedCommit,
    base: repo.parentCommit ?? '',
    worktree: repo.dir,
    ...extra,
  };
}

async function ready(value: IPreviewSarifReviewInput): Promise<IReadyPreview> {
  const outcome = await previewSarifReview(value);
  assert.equal(outcome.status, 'ready', outcome.markdown);
  return outcome;
}

describe('previewSarifReview', () => {
  test('puts a finding inside the diff inline and one outside it in the review body', async () => {
    const repo = fixture({ 'a.txt': text(LINES) }, { 'a.txt': text(CHANGED) });
    const { review, markdown } = await ready(input(repo, sarif(
      { path: 'a.txt', line: 5, message: 'Inside the hunk.' },
      { path: 'a.txt', line: 25, message: 'Outside the hunk.' },
    )));
    assert.equal(review.commitId, repo.reviewedCommit);
    assert.deepEqual(review.comments.map((c) => [c.path, c.side, c.line]), [['a.txt', 'RIGHT', 5]]);
    assert.match(review.comments[0]?.body ?? '', /Inside the hunk\./);
    assert.match(review.body, /Outside the hunk\./);
    assert.match(markdown, /Nothing was posted\./);
    assert.match(markdown, /^### `a\.txt`, line 5$/m);
    assert.ok(markdown.indexOf('Outside the hunk.') < markdown.indexOf('## Inline comments (1)'), 'the body comes before the inline comments');
  });

  test('shows a fix as the native suggestion publication would send', async () => {
    const repo = fixture({ 'a.txt': text(LINES) }, { 'a.txt': text(CHANGED) });
    const { markdown } = await ready(input(repo, sarif({ path: 'a.txt', line: 5, message: 'Fix me.', fix: 'fixed 5' })));
    assert.match(markdown, /^```suggestion\nfixed 5\n```$/m);
  });

  test('matches each patch to its file when several change, one is deleted and one line looks like a diff header', async () => {
    const repo = fixture(
      { 'a.txt': text(LINES), 'gone.txt': 'old\n', 'z ü.txt': text(LINES) },
      { 'a.txt': text(['diff --git a/x b/x', ...LINES]), 'new.txt': 'one\ntwo\n', 'z ü.txt': text(CHANGED) },
    );
    const { review } = await ready(input(repo, sarif(
      { path: 'a.txt', line: 1, message: 'A.' },
      { path: 'new.txt', line: 2, message: 'N.' },
      { path: 'z%20%C3%BC.txt', line: 5, message: 'Z.' },
    )));
    assert.deepEqual(review.comments.map((c) => [c.path, c.line]).sort(), [['a.txt', 1], ['new.txt', 2], ['z ü.txt', 5]]);
  });

  test('diffs from the merge base, so commits added to the base afterwards are not reviewed', async () => {
    const repo = fixture({ 'a.txt': text(LINES), 'b.txt': text(LINES) }, { 'a.txt': text(CHANGED), 'b.txt': text(LINES) });
    // The base branch moves on by changing b.txt line 5; the pull request never touched b.txt.
    const blob = repo.git(['hash-object', '-w', '--stdin'], text(CHANGED)).toString('utf8').trim();
    repo.git(['read-tree', repo.parentCommit ?? '']);
    repo.git(['update-index', '--cacheinfo', `100644,${blob},b.txt`]);
    const tree = repo.git(['write-tree']).toString('utf8').trim();
    const base = repo.git(['commit-tree', tree, '-p', repo.parentCommit ?? '', '-m', 'base moves on']).toString('utf8').trim();
    const { review } = await ready(input(repo, sarif({ path: 'b.txt', line: 5, message: 'Untouched here.' }), { base }));
    assert.deepEqual(review.comments, []);
    assert.match(review.body, /Untouched here\./);
  });

  test('is not changed by the checkout\'s own diff settings', async () => {
    const repo = fixture({ 'a.txt': text(LINES) }, { 'a.txt': text(CHANGED) });
    const value = input(repo, sarif({ path: 'a.txt', line: 2, message: 'Context line.' }));
    const expected = await ready(value);
    for (const [key, setting] of [['diff.context', '0'], ['diff.noprefix', 'true'], ['color.ui', 'always'], ['diff.external', 'false']] as const) {
      repo.git(['config', key, setting]);
    }
    assert.deepEqual((await ready(value)).review, expected.review);
  });

  test('reports a document publication would refuse as blocked, with its diagnostics', async () => {
    const repo = fixture({ 'a.txt': text(LINES) }, { 'a.txt': text(CHANGED) });
    const outcome = await previewSarifReview(input(repo, { version: '2.1.0', runs: [{ results: [] }] }));
    assert.equal(outcome.status, 'blocked');
    assert.deepEqual(outcome.diagnostics.map((d) => d.code), ['sarif-schema-invalid']);
    assert.match(outcome.markdown, /Nothing was posted\./);
  });

  test('rejects a base that is missing, or that shares no history, saying which', async () => {
    const repo = fixture({ 'a.txt': text(LINES) }, { 'a.txt': text(CHANGED) });
    const log = sarif({ path: 'a.txt', line: 5, message: 'x' });
    await assert.rejects(previewSarifReview(input(repo, log, { base: 'no-such-ref' })), /find the base no-such-ref/);
    await assert.rejects(previewSarifReview(input(repo, log, { base: '--all' })), /find the base --all/);
    const tree = repo.git(['write-tree']).toString('utf8').trim();
    const orphan = repo.git(['commit-tree', tree, '-m', 'orphan']).toString('utf8').trim();
    await assert.rejects(previewSarifReview(input(repo, log, { base: orphan })), /no common ancestor.*fetch-depth: 0/s);
  });
});
