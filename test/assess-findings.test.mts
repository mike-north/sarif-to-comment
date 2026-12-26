/**
 * Unit tests for the assessment of findings on a pull request
 * (src/assess-findings.cts).
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { PROVISIONAL_POLICY, assessFindings } from '../dist/assess-findings.cjs';
import type {
  AssessedLevel,
  IAssessFindingsInput,
  IAssessedComment,
  IAssessedFinding,
  IAssessment,
  IAssessmentPolicy,
  IAtomicGroup,
  IAtomicGroupMember,
  IPublishedComment,
} from '../dist/assess-findings.cjs';

const POLICY: IAssessmentPolicy = { ...PROVISIONAL_POLICY, pullRequestBypass: 'published-before' };
const THREAD = 100;

const PRESENT = { disposition: 'present' } as const;
const ERROR: IAssessedFinding = { key: 'error', kind: 'fail', level: 'error', routing: PRESENT };
const WARNING: IAssessedFinding = { key: 'warning', kind: 'fail', level: 'warning', routing: PRESENT };
const REVIEW: IAssessedFinding = { key: 'review', kind: 'review', level: 'none', routing: PRESENT };

function assess(input: Partial<IAssessFindingsInput>): IAssessment {
  return assessFindings({
    findings: [], groups: [], comments: [], published: [], pullRequestAuthor: 'author',
    trustedAuthors: new Set(['dev', 'author']), policy: POLICY, ...input,
  });
}

/** A comment written at 12:00, an hour after what `published` returns. */
function conversation(body: string, overrides: Partial<IAssessedComment> = {}): IAssessedComment {
  return {
    kind: 'conversation', id: 1, author: 'dev', authorType: 'User', body, createdAt: '2026-01-01T12:00:00Z',
    url: 'https://github.com/acme/widgets/pull/7#issuecomment-1', inReplyTo: null, ...overrides,
  };
}

function reply(body: string): IAssessedComment {
  return conversation(body, { kind: 'inline', inReplyTo: THREAD });
}

function published(overrides: Partial<IPublishedComment>): IPublishedComment {
  return { kind: 'inline', id: THREAD, createdAt: '2026-01-01T11:00:00Z', findings: [], members: [], ...overrides };
}

function group(
  states: readonly IAtomicGroupMember['state'][], memberCount = states.length, level: AssessedLevel = 'warning',
): IAtomicGroup {
  return { id: 'g', memberCount, members: states.map((state, i) => ({ id: String(i), state, level })) };
}

describe('findings', () => {
  test('the worst outcome wins, whatever the order', () => {
    assert.equal(assess({}).outcome, 'pass');
    assert.equal(assess({ findings: [{ ...ERROR, level: 'note' }] }).outcome, 'pass');
    assert.equal(assess({ findings: [WARNING] }).outcome, 'warn');
    assert.equal(assess({ findings: [WARNING, ERROR] }).outcome, 'fail');
    assert.equal(assess({ findings: [ERROR, WARNING] }).outcome, 'fail');
  });

  test('the caller decides whether silent findings count; absent ones and debt never do', () => {
    const outcome = (routing: IAssessedFinding['routing'], silentFindings: IAssessmentPolicy['silentFindings']): string =>
      assess({ findings: [{ ...ERROR, routing }], policy: { ...POLICY, silentFindings } }).outcome;
    assert.equal(outcome({ disposition: 'silent', reason: 'unchanged' }, 'ignore'), 'pass');
    assert.equal(outcome({ disposition: 'silent', reason: 'unchanged' }, 'assess'), 'fail');
    assert.equal(outcome({ disposition: 'silent', reason: 'absent' }, 'assess'), 'pass');
    assert.equal(outcome({ disposition: 'debt' }, 'assess'), 'pass');
  });
});

describe('acknowledgment', () => {
  test('a review finding fails until someone inspects it', () => {
    const input = { findings: [REVIEW], published: [published({ findings: ['review'] })] };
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
    const result = assess({
      findings: [ERROR], published: [published({ findings: ['error'] })], comments: [reply('/inspected')],
    });
    assert.equal(result.outcome, 'fail');
  });

  test('the policy decides whether the pull request author or a bot may give it', () => {
    const cases = [
      [{ author: 'author' }, { pullRequestAuthor: true, bots: false }, []],
      [{ author: 'author' }, { pullRequestAuthor: false, bots: true }, ['own-pull-request']],
      [{ authorType: 'Bot' }, { pullRequestAuthor: false, bots: true }, []],
      [{ authorType: 'Bot' }, { pullRequestAuthor: true, bots: false }, ['bot']],
    ] as const;
    for (const [by, acknowledgers, ignored] of cases) {
      const result = assess({
        findings: [REVIEW], comments: [conversation('/inspected review', by)], policy: { ...POLICY, acknowledgers },
      });
      assert.equal(result.outcome, ignored.length === 0 ? 'pass' : 'fail');
      assert.deepEqual(result.ignoredCommands.map(({ reason }) => reason), ignored);
    }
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
    const result = assess({
      findings: [ERROR, WARNING],
      published: [published({ kind: 'review', findings: ['error', 'warning'] })],
      comments: [conversation('BYPASS_SARIF_REVIEW: outage fix')],
    });
    assert.equal(result.outcome, 'pass');
    assert.equal(result.outcomeWithoutBypass, 'fail');
    assert.deepEqual(
      result.bypassed.map(({ outcome, bypasses }) => [outcome, bypasses.map(({ reason }) => reason)]),
      [['fail', ['outage fix']], ['warn', ['outage fix']]],
    );
  });

  test('the caller decides whether it covers a finding published later', () => {
    const input = {
      findings: [ERROR],
      published: [published({ findings: ['error'], createdAt: '2026-01-01T13:00:00Z' })],
      comments: [conversation('BYPASS_SARIF_REVIEW: outage fix')],
    };
    assert.equal(assess(input).outcome, 'fail');
    assert.equal(assess({ ...input, policy: { ...POLICY, pullRequestBypass: 'includes-later' } }).outcome, 'pass');
  });

  test('in a thread it covers only what the thread presents', () => {
    const result = assess({
      findings: [ERROR, { ...ERROR, key: 'other' }],
      published: [published({ findings: ['error'] }), published({ id: 101, findings: ['other'] })],
      comments: [reply('BYPASS_SARIF_REVIEW: input is trusted')],
    });
    assert.equal(result.outcome, 'fail');
    assert.deepEqual(result.bypassed, [result.findings[0]]);
  });

  test('it is refused without a reason, from an untrusted author, or in an unrelated thread', () => {
    const cases = [
      [conversation('BYPASS_SARIF_REVIEW'), 'missing-reason'],
      [conversation('BYPASS_SARIF_REVIEW: x', { author: 'stranger' }), 'untrusted-author'],
      [conversation('BYPASS_SARIF_REVIEW: x', { author: null }), 'untrusted-author'],
      [conversation('BYPASS_SARIF_REVIEW: x', { kind: 'inline' }), 'unknown-thread'],
    ] as const;
    for (const [comment, reason] of cases) {
      const result = assess({ findings: [ERROR], published: [published({ findings: ['error'] })], comments: [comment] });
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

  test('a reply settles a change made differently; one offered for an error needs a bypass', () => {
    const after = (body: string, level: AssessedLevel): IAssessment => assess({
      groups: [group(['applied', 'not-applied'], 2, level)],
      published: [published({ members: [{ groupId: 'g', memberId: '1' }] })],
      comments: [reply(body)],
    });
    assert.equal(after('/inspected', 'warning').outcome, 'pass');
    assert.equal(after('/inspected', 'error').outcome, 'fail');
    assert.equal(after('/applied-by-hand', 'error').outcome, 'pass');
    const bypassed = after('BYPASS_SARIF_REVIEW: stricter check instead', 'error');
    assert.equal(bypassed.outcome, 'pass');
    assert.equal(bypassed.outcomeWithoutBypass, 'fail');
  });
});
