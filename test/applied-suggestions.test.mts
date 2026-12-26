/**
 * Detecting which suggested changes were applied (src/applied-suggestions.cts),
 * over in-memory file versions.
 *
 * A blob id is written out as `git hash-object` gives it.
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { commitsToRead, detectAppliedChanges } from '../dist/applied-suggestions.cjs';
import type { AppliedState, FileVersion, ISuggestedChange } from '../dist/applied-suggestions.cjs';

const PATH = 'src/a.ts';
const REVIEWED = ['one', 'two', 'three', 'four', 'five'];
const ABSENT: FileVersion = { kind: 'absent' };
const UNREADABLE: FileVersion = { kind: 'unreadable' };

type Version = readonly string[] | FileVersion;

function asFile(version: Version): FileVersion {
  return 'kind' in version ? version : { kind: 'text', text: `${version.join('\n')}\n` };
}

/** The state of each change when the reviewed file goes through `later`, one commit each. */
function states(changes: readonly ISuggestedChange[], reviewed: Version, later: readonly Version[], rewritten = false): AppliedState[] {
  const versions = new Map([['reviewed', asFile(reviewed)], ...later.map((version, index) => [`c${String(index)}`, asFile(version)] as const)]);
  const commits = later.map((_, index) => `c${String(index)}`);
  return detectAppliedChanges({
    changes,
    reviewedCommit: 'reviewed',
    commits: rewritten ? commits : ['earlier', 'reviewed', ...commits],
    fileAt: (commit, path) => {
      assert.equal(path, PATH);
      const version = versions.get(commit);
      assert.ok(version !== undefined, `unexpected read of ${commit}`);
      return version;
    },
  }).map(({ state }) => state);
}

function replace(startLine: number, endLine: number, replacement: string): ISuggestedChange {
  return { kind: 'replacement', id: `${String(startLine)}-${String(endLine)}`, path: PATH, startLine, endLine, replacement };
}

describe('a suggested replacement', () => {
  const suggestion = replace(3, 3, 'THREE\n');
  const cases: readonly (readonly [string, ISuggestedChange, Version, readonly Version[], AppliedState])[] = [
    ['nothing was pushed since', suggestion, REVIEWED, [], 'not-applied'],
    ['applied', suggestion, REVIEWED, [['one', 'two', 'THREE', 'four', 'five']], 'applied'],
    ['applied, then reworked', suggestion, REVIEWED, [['one', 'two', 'THREE', 'four', 'five'], ['one', 'two', 'other', 'four', 'five']], 'applied'],
    ['applied, then the file was deleted', suggestion, REVIEWED, [['one', 'two', 'THREE', 'four', 'five'], ABSENT], 'applied'],
    ['applied with other indentation', suggestion, REVIEWED, [['one', 'two', '    THREE', 'four', 'five']], 'applied'],
    ['applied after lines were added above', suggestion, REVIEWED,
      [['zero', 'zero', 'one', 'two', 'three', 'four', 'five'], ['zero', 'zero', 'one', 'two', 'THREE', 'four', 'five']], 'applied'],
    ['only other lines changed', suggestion, REVIEWED, [['one', 'TWO', 'three', 'four', 'FIVE']], 'not-applied'],
    ['the lines were changed differently', suggestion, REVIEWED, [['one', 'two', '3', 'four', 'five']], 'not-applied'],
    ['its text appeared elsewhere only', suggestion, REVIEWED, [['one', 'two', 'three', 'four', 'five', 'THREE']], 'not-applied'],
    ['its text was elsewhere at review time', suggestion, [...REVIEWED, 'THREE'], [[...REVIEWED, 'THREE', 'six']], 'not-applied'],
    ['a version could not be read', suggestion, REVIEWED, [UNREADABLE, REVIEWED], 'unknown'],
    ['a version could not be read, but a later one shows it', suggestion, REVIEWED, [UNREADABLE, ['one', 'two', 'THREE', 'four', 'five']], 'applied'],
    ['the reviewed file could not be read', suggestion, UNREADABLE, [['one', 'two', 'THREE', 'four', 'five']], 'unknown'],
    ['the file is gone, perhaps renamed', suggestion, REVIEWED, [ABSENT], 'unknown'],
    ['the lines are not in the reviewed file', replace(90, 91, 'x'), REVIEWED, [REVIEWED], 'unknown'],
  ];
  for (const [what, change, reviewed, later, expected] of cases) {
    test(`${what}: ${expected}`, () => { assert.deepEqual(states([change], reviewed, later), [expected]); });
  }

  test('members with the same text are told apart by their place, whichever was applied', () => {
    const calls = ['old()', 'a', 'old()', 'b', 'old()'];
    const members = [replace(1, 1, 'new()'), replace(3, 3, 'new()'), replace(5, 5, 'new()')];
    assert.deepEqual(states(members, calls, [['new()', 'a', 'old()', 'b', 'new()']]), ['applied', 'not-applied', 'applied']);
    assert.deepEqual(states(members, calls, [['old()', 'a', 'new()', 'b', 'old()']]), ['not-applied', 'applied', 'not-applied']);
  });
});

describe('a replacement that its original already contains', () => {
  const deletion = replace(3, 3, '');
  const shortened = replace(2, 3, 'two\n');
  const cases: readonly (readonly [string, ISuggestedChange, Version, readonly Version[], AppliedState])[] = [
    ['a deletion was applied', deletion, REVIEWED, [['one', 'two', 'four', 'five']], 'applied'],
    ['a deletion was not applied', deletion, REVIEWED, [['one', 'two', 'three', 'four', 'FIVE']], 'not-applied'],
    ['the lines were changed instead of deleted', deletion, REVIEWED, [['one', 'two', '3', 'four', 'five']], 'unknown'],
    ['the lines went together with a neighbour', deletion, REVIEWED, [['one', 'four', 'five']], 'unknown'],
    ['a deletion of the first line was applied', replace(1, 1, ''), REVIEWED, [['two', 'three', 'four', 'five']], 'applied'],
    ['a deletion of the last line was applied', replace(5, 5, ''), REVIEWED, [['one', 'two', 'three', 'four']], 'applied'],
    ['a shortened block was applied', shortened, REVIEWED, [['one', 'two', 'four', 'five']], 'applied'],
    ['a shortened block was not applied', shortened, REVIEWED, [[...REVIEWED, 'six']], 'not-applied'],
    ['text equal to a neighbouring line was applied, with lines added above', replace(3, 3, 'two'), REVIEWED,
      [['zero', 'one', 'two', 'two', 'four', 'five']], 'applied'],
    ['only whitespace differs', replace(3, 3, '  three'), REVIEWED, [['one', 'two', '  three', 'four', 'five']], 'unknown'],
  ];
  for (const [what, change, reviewed, later, expected] of cases) {
    test(`${what}: ${expected}`, () => { assert.deepEqual(states([change], reviewed, later), [expected]); });
  }
});

describe('after a force-push', () => {
  const suggestion = replace(3, 3, 'THREE');
  const applied = ['one', 'two', 'THREE', 'four', 'five'];

  test('the head decides, because the order of the review and the other commits is lost', () => {
    assert.deepEqual(states([suggestion], REVIEWED, [REVIEWED, applied], true), ['applied']);
    assert.deepEqual(states([suggestion], REVIEWED, [applied, REVIEWED], true), ['unknown']);
    assert.deepEqual(states([suggestion], REVIEWED, [REVIEWED], true), ['not-applied']);
  });

  test('every commit is to be read, and otherwise only those after the reviewed one', () => {
    assert.deepEqual(commitsToRead(['a', 'b', 'c'], 'b'), ['c']);
    assert.deepEqual(commitsToRead(['a', 'b', 'c'], 'c'), []);
    assert.deepEqual(commitsToRead(['a', 'b', 'c'], 'gone'), ['a', 'b', 'c']);
  });
});

describe('changes that are not suggestions in a comment', () => {
  // printf 'hello\n' | git hash-object --stdin
  const creation: ISuggestedChange = { kind: 'file-creation', id: 'new', path: PATH, blob: 'ce013625030ba8dba906f756967f9e9ca394464a' };
  const deletion: ISuggestedChange = { kind: 'file-deletion', id: 'gone', path: PATH };

  test('a file creation is applied once the path holds exactly the proposed content', () => {
    assert.deepEqual(states([creation], ABSENT, [['hello']]), ['applied']);
    assert.deepEqual(states([creation], ABSENT, [['hello'], ['hello', 'more']]), ['applied']);
    assert.deepEqual(states([creation], ABSENT, [['other']]), ['not-applied']);
    assert.deepEqual(states([creation], ABSENT, [ABSENT]), ['not-applied']);
    assert.deepEqual(states([creation], ABSENT, [UNREADABLE]), ['unknown']);
  });

  test('a file deletion is applied once the path is absent, and an unreadable path is not absent', () => {
    assert.deepEqual(states([deletion], REVIEWED, [ABSENT]), ['applied']);
    assert.deepEqual(states([deletion], REVIEWED, [REVIEWED]), ['not-applied']);
    assert.deepEqual(states([deletion], REVIEWED, [UNREADABLE]), ['unknown']);
  });

  test('a companion pull request is applied when it is merged', () => {
    const members = (['merged', 'open', 'closed', 'unreadable'] as const).map((state): ISuggestedChange => ({ kind: 'pull-request', id: state, state }));
    assert.deepEqual(states(members, REVIEWED, []), ['applied', 'not-applied', 'not-applied', 'unknown']);
  });
});
