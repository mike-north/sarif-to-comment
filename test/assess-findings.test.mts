/**
 * Unit tests for the assessment of findings on a pull request
 * (src/assess-findings.cts).
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { PROVISIONAL_POLICY, assessFindings } from '../dist/assess-findings.cjs';
import type {
  IAssessFindingsInput,
  IAssessedComment,
  IAssessedFinding,
  IAssessment,
  IAssessmentPolicy,
  IAtomicGroup,
  IAtomicGroupMember,
  IReviewThread,
} from '../dist/assess-findings.cjs';

const POLICY: IAssessmentPolicy = { ...PROVISIONAL_POLICY, updatedFindings: 'new' };
const THREAD = 100;

const ERROR: IAssessedFinding = { id: 'error', kind: 'fail', level: 'error' };
const WARNING: IAssessedFinding = { id: 'warning', kind: 'fail', level: 'warning' };
const REVIEW: IAssessedFinding = { id: 'review', kind: 'review', level: 'none' };

function assess(input: Partial<IAssessFindingsInput>): IAssessment {
  return assessFindings({ findings: [], groups: [], comments: [], threads: new Map(), policy: POLICY, ...input });
}

function conversation(body: string, overrides: Partial<IAssessedComment> = {}): IAssessedComment {
  return {
    kind: 'conversation', id: 1, author: 'dev', authorAssociation: 'MEMBER', body,
    url: 'https://github.com/acme/widgets/pull/7#issuecomment-1', inReplyTo: null, ...overrides,
  };
}

function reply(body: string): IAssessedComment {
  return conversation(body, { kind: 'inline', inReplyTo: THREAD });
}

function threadOf(thread: Partial<IReviewThread>): ReadonlyMap<number, IReviewThread> {
  return new Map([[THREAD, { findings: [], members: [], ...thread }]]);
}

function group(states: readonly IAtomicGroupMember['state'][], memberCount = states.length): IAtomicGroup {
  return { id: 'g', memberCount, members: states.map((state, i) => ({ id: String(i), state })) };
}

describe('findings', () => {
  test('the worst outcome wins, whatever the order', () => {
    assert.equal(assess({}).outcome, 'pass');
    assert.equal(assess({ findings: [{ ...ERROR, level: 'note' }] }).outcome, 'pass');
    assert.equal(assess({ findings: [WARNING] }).outcome, 'warn');
    assert.equal(assess({ findings: [WARNING, ERROR] }).outcome, 'fail');
    assert.equal(assess({ findings: [ERROR, WARNING] }).outcome, 'fail');
  });

  test('a suppression counts only when accepted', () => {
    assert.equal(assess({ findings: [{ ...ERROR, suppressions: [{ kind: 'inSource' }] }] }).outcome, 'pass');
    assert.equal(
      assess({ findings: [{ ...ERROR, suppressions: [{ kind: 'external', status: 'rejected' }] }] }).outcome, 'fail',
    );
  });

  test('the caller decides whether an updated finding counts', () => {
    const findings: IAssessedFinding[] = [{ ...ERROR, baselineState: 'updated' }];
    assert.equal(assess({ findings }).outcome, 'fail');
    assert.equal(assess({ findings, policy: { ...POLICY, updatedFindings: 'unchanged' } }).outcome, 'pass');
  });
});

describe('acknowledgment', () => {
  test('a review finding fails until someone inspects it', () => {
    const input = { findings: [REVIEW], threads: threadOf({ findings: ['review'] }) };
    assert.equal(assess(input).outcome, 'fail');
    assert.equal(assess({ ...input, comments: [reply('/inspected')] }).outcome, 'pass');
  });

  test('a conversation comment has to name the finding', () => {
    assert.equal(assess({ findings: [REVIEW], comments: [conversation('/inspected review')] }).outcome, 'pass');
    const bare = assess({ findings: [REVIEW], comments: [conversation('/inspected')] });
    assert.equal(bare.outcome, 'fail');
    assert.deepEqual(bare.ignoredCommands, [{ commentId: 1, reason: 'names-no-finding' }]);
  });

  test('it does not clear an error', () => {
    assert.equal(
      assess({ findings: [ERROR], threads: threadOf({ findings: ['error'] }), comments: [reply('/inspected')] }).outcome,
      'fail',
    );
  });

  for (const body of ['Use /inspected review', ' /inspected review', '> /inspected review', '/inspected-review review']) {
    test(`${JSON.stringify(body)} is not a command`, () => {
      const result = assess({ findings: [REVIEW], comments: [conversation(body)] });
      assert.equal(result.outcome, 'fail');
      assert.deepEqual(result.ignoredCommands, []);
    });
  }
});

describe('bypass', () => {
  test('it changes the check and keeps every outcome on record', () => {
    const result = assess({ findings: [ERROR, WARNING], comments: [conversation('BYPASS_SARIF_REVIEW: outage fix')] });
    assert.equal(result.outcome, 'pass');
    assert.equal(result.outcomeWithoutBypass, 'fail');
    assert.deepEqual(
      result.bypassed.map(({ outcome, bypasses }) => [outcome, bypasses.map(({ reason }) => reason)]),
      [['fail', ['outage fix']], ['warn', ['outage fix']]],
    );
  });

  test('in a thread it covers only what the thread presents', () => {
    const result = assess({
      findings: [ERROR, { ...ERROR, id: 'other' }],
      threads: threadOf({ findings: ['error'] }),
      comments: [reply('BYPASS_SARIF_REVIEW: input is trusted')],
    });
    assert.equal(result.outcome, 'fail');
    assert.equal(result.bypassed.length, 1);
  });

  test('it is refused without a reason, from an untrusted author, or in an unrelated thread', () => {
    const cases = [
      [conversation('BYPASS_SARIF_REVIEW'), 'missing-reason'],
      [conversation('BYPASS_SARIF_REVIEW: x', { authorAssociation: 'NONE' }), 'untrusted-author'],
      [reply('BYPASS_SARIF_REVIEW: x'), 'unknown-thread'],
    ] as const;
    for (const [comment, reason] of cases) {
      const result = assess({ findings: [ERROR], comments: [comment] });
      assert.equal(result.outcome, 'fail', reason);
      assert.deepEqual(result.ignoredCommands, [{ commentId: 1, reason }]);
    }
  });
});

describe('atomic groups', () => {
  const cases = [
    ['declined in full', group(['not-applied', 'not-applied']), 'none', 'pass'],
    ['applied in full', group(['applied', 'applied']), 'complete', 'pass'],
    ['applied in part', group(['applied', 'not-applied']), 'partial', 'fail'],
    ['applied, with a published member missing', group(['applied'], 2), 'partial', 'fail'],
    ['not applied, with a published member missing', group(['not-applied'], 2), 'unverified', 'warn'],
  ] as const;
  for (const [label, input, status, outcome] of cases) {
    test(label, () => {
      const result = assess({ groups: [input] });
      assert.equal(result.groups[0]?.status, status);
      assert.equal(result.outcome, outcome);
    });
  }

  test('a member marked as applied by hand counts as applied', () => {
    const result = assess({
      groups: [group(['applied', 'not-applied'])],
      threads: threadOf({ members: [{ groupId: 'g', memberId: '1' }] }),
      comments: [reply('/applied-by-hand')],
    });
    assert.equal(result.groups[0]?.status, 'complete');
  });
});
