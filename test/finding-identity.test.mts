/**
 * Unit tests for the keys that name a finding across pushes
 * (src/finding-identity.cts).
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { identifyFindings } from '../dist/finding-identity.cjs';
import type { IFindingIdentity, IIdentifiableFinding, IIdentifiedLocation } from '../dist/finding-identity.cjs';

const FIRST_PUSH = 'b'.repeat(40);
const SECOND_PUSH = 'c'.repeat(40);

function at(path: string, startLine: number): IIdentifiedLocation {
  return { path, startLine, startColumn: 3, endLine: null, endColumn: 17 };
}

const UNMARKED: IIdentifiableFinding = {
  toolName: 'synthetic-lint',
  automationId: 'synthetic-lint/src',
  ruleId: 'no-explicit-any',
  fingerprints: {},
  partialFingerprints: {},
  message: 'Unexpected any',
  locations: [at('src/orders.ts', 3)],
};
const PARTIAL: IIdentifiableFinding = { ...UNMARKED, partialFingerprints: { 'synthetic/v1': 'stays' } };
const FULL: IIdentifiableFinding = { ...UNMARKED, fingerprints: { 'synthetic/v1': 'stays' } };

/** The identity of a finding that is the only one of its analysis. */
function identify(finding: IIdentifiableFinding, commit = FIRST_PUSH): IFindingIdentity {
  const [identity] = identifyFindings([finding], commit);
  assert.ok(identity !== undefined);
  return identity;
}

describe('a finding with a fingerprint', () => {
  test('keeps its key after a push that moves and rewords it, beside other findings', () => {
    const before = identify(PARTIAL);
    const moved = { ...PARTIAL, message: 'Unexpected any here', locations: [at('src/orders.ts', 40)] };
    const other = { ...PARTIAL, partialFingerprints: { 'synthetic/v1': 'new' } };
    const after = identifyFindings([other, moved], SECOND_PUSH);
    assert.equal(before.scope, 'pull-request');
    assert.deepEqual(after[1], before);
    assert.notEqual(after[0]?.key, before.key);
  });

  test('keeps its key when only the run part of the automation id differs', () => {
    assert.deepEqual(identify({ ...PARTIAL, automationId: 'synthetic-lint/run-2' }), identify(PARTIAL));
  });

  test('has the same key however the tool orders its fingerprints', () => {
    const ordered = { ...PARTIAL, partialFingerprints: { a: '1', b: '2' } };
    const reversed = { ...PARTIAL, partialFingerprints: { b: '2', a: '1' } };
    assert.deepEqual(identify(reversed), identify(ordered));
  });

  test('is told apart by file only when the fingerprint is partial', () => {
    const locations = [at('src/renamed.ts', 3)];
    assert.notEqual(identify({ ...PARTIAL, locations }).key, identify(PARTIAL).key);
    assert.equal(identify({ ...FULL, locations }).key, identify(FULL).key);
  });

  const differences: readonly (readonly [string, Partial<IIdentifiableFinding>])[] = [
    ['tool', { toolName: 'other-lint' }],
    ['category', { automationId: 'other/src' }],
    ['rule', { ruleId: 'no-unused-vars' }],
    ['fingerprint name', { fingerprints: { 'synthetic/v2': 'stays' } }],
  ];
  for (const [what, difference] of differences) {
    test(`is a different finding when the ${what} differs`, () => {
      assert.notEqual(identify({ ...FULL, ...difference }).key, identify(FULL).key);
    });
  }
});

describe('a finding without a fingerprint', () => {
  test('has a key that holds for its commit only', () => {
    const first = identify(UNMARKED);
    assert.equal(first.scope, 'commit');
    assert.deepEqual(identify(UNMARKED), first);
    assert.notEqual(identify(UNMARKED, SECOND_PUSH).key, first.key);
  });

  test('is told apart by message and by any of its locations', () => {
    const keys = [
      UNMARKED,
      { ...UNMARKED, message: 'Another message' },
      { ...UNMARKED, locations: [at('src/orders.ts', 4)] },
      { ...UNMARKED, locations: [at('src/orders.ts', 3), at('src/names.ts', 3)] },
    ].map((finding) => identify(finding).key);
    assert.equal(new Set(keys).size, keys.length);
  });

  test('an empty fingerprint counts as none', () => {
    assert.deepEqual(identify({ ...UNMARKED, partialFingerprints: { 'synthetic/v1': '' } }), identify(UNMARKED));
  });
});

describe('findings that share a fingerprint', () => {
  test('get separate keys for their commit, so acknowledging one leaves the other', () => {
    const [first, second] = identifyFindings([PARTIAL, { ...PARTIAL, locations: [at('src/orders.ts', 9)] }], FIRST_PUSH);
    assert.equal(first?.scope, 'commit');
    assert.equal(second?.scope, 'commit');
    assert.notEqual(first.key, second.key);
  });

  test('are one finding when nothing a reader sees differs', () => {
    assert.deepEqual(identifyFindings([PARTIAL, PARTIAL], FIRST_PUSH), [identify(PARTIAL), identify(PARTIAL)]);
  });
});

test('every key is a single word, as a command in a comment needs', () => {
  for (const finding of [UNMARKED, PARTIAL, FULL]) assert.match(identify(finding).key, /^[a-z0-9-]+$/);
});
