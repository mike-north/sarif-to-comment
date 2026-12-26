/**
 * Unit tests for finding disposition (src/finding-disposition.cts).
 *
 * Expected answers are written by hand from the design's rules: new findings
 * are shown; unchanged and absent ones are silent; updated ones follow the
 * caller, with no default; accepted in-source suppressions are silent and
 * accepted external ones are debt with their justification; one under review
 * or rejected suppresses nothing. Every case the
 * design leaves open must come back as `undecided` with its own reason.
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { findingDisposition } from '../dist/finding-disposition.cjs';
import type { FindingBaselineState, IFindingSuppression, UpdatedFindingPolicy } from '../dist/finding-disposition.cjs';

const IN_SOURCE: IFindingSuppression = { kind: 'inSource', status: 'accepted', justification: 'the parser needs it' };
const EXTERNAL: IFindingSuppression = { kind: 'external', status: 'accepted', justification: 'grandfathered in March' };
const POLICIES: readonly (UpdatedFindingPolicy | undefined)[] = [undefined, 'as-new', 'as-unchanged'];

describe('finding disposition', () => {
  describe('baseline state alone', () => {
    test('a finding with no baseline state, or a new one, is presented', () => {
      assert.deepEqual(findingDisposition({}), { disposition: 'present' });
      assert.deepEqual(findingDisposition({ suppressions: [] }), { disposition: 'present' });
      assert.deepEqual(findingDisposition({ baselineState: 'new' }), { disposition: 'present' });
    });

    test('unchanged and absent findings are silent, each for its own reason', () => {
      assert.deepEqual(findingDisposition({ baselineState: 'unchanged' }), { disposition: 'silent', reason: 'unchanged' });
      assert.deepEqual(findingDisposition({ baselineState: 'absent' }), { disposition: 'silent', reason: 'absent' });
    });

    test('an updated finding follows the caller, and has no default', () => {
      assert.deepEqual(findingDisposition({ baselineState: 'updated' }, 'as-new'), { disposition: 'present' });
      assert.deepEqual(findingDisposition({ baselineState: 'updated' }, 'as-unchanged'), { disposition: 'silent', reason: 'unchanged' });
      assert.deepEqual(findingDisposition({ baselineState: 'updated' }), { disposition: 'undecided', reason: 'updated-policy-missing' });
    });

    test('the policy for updated findings changes no other baseline state', () => {
      const states: readonly (FindingBaselineState | undefined)[] = [undefined, 'new', 'unchanged', 'absent'];
      for (const baselineState of states) {
        const expected = findingDisposition({ baselineState });
        for (const policy of POLICIES) assert.deepEqual(findingDisposition({ baselineState }, policy), expected);
      }
    });
  });

  describe('accepted suppressions', () => {
    test('an in-source suppression is silent, whatever the baseline of a finding that still exists', () => {
      const states: readonly (FindingBaselineState | undefined)[] = [undefined, 'new', 'unchanged', 'updated'];
      for (const baselineState of states) {
        assert.deepEqual(findingDisposition({ baselineState, suppressions: [IN_SOURCE] }), {
          disposition: 'silent',
          reason: 'suppressed-in-source',
        });
      }
    });

    test('an external suppression is debt, with every justification given, in order', () => {
      assert.deepEqual(findingDisposition({ suppressions: [EXTERNAL] }), {
        disposition: 'debt',
        justifications: ['grandfathered in March'],
      });
      const several: readonly IFindingSuppression[] = [EXTERNAL, { kind: 'external' }, { kind: 'external', justification: 'tracked separately' }];
      assert.deepEqual(findingDisposition({ baselineState: 'new', suppressions: several }), {
        disposition: 'debt',
        justifications: ['grandfathered in March', 'tracked separately'],
      });
    });

    test('a suppression without a status is read as accepted', () => {
      assert.deepEqual(findingDisposition({ suppressions: [{ kind: 'inSource' }] }), { disposition: 'silent', reason: 'suppressed-in-source' });
      assert.deepEqual(findingDisposition({ suppressions: [{ kind: 'external' }] }), { disposition: 'debt', justifications: [] });
    });

    test('an updated finding with an external suppression follows the lane the caller chose', () => {
      const finding = { baselineState: 'updated', suppressions: [EXTERNAL] } as const;
      assert.deepEqual(findingDisposition(finding, 'as-new'), { disposition: 'debt', justifications: ['grandfathered in March'] });
      assert.deepEqual(findingDisposition(finding, 'as-unchanged'), { disposition: 'undecided', reason: 'external-suppression-on-unchanged' });
      assert.deepEqual(findingDisposition(finding), { disposition: 'undecided', reason: 'updated-policy-missing' });
    });
  });

  test('a suppression under review or rejected suppresses nothing, also beside an accepted one', () => {
    for (const status of ['underReview', 'rejected'] as const) {
      for (const kind of ['inSource', 'external'] as const) {
        const open: IFindingSuppression = { kind, status };
        for (const suppressions of [[open], [IN_SOURCE, open], [open, EXTERNAL]]) {
          assert.deepEqual(findingDisposition({ suppressions }), { disposition: 'present' });
          assert.deepEqual(findingDisposition({ baselineState: 'unchanged', suppressions }), { disposition: 'silent', reason: 'unchanged' });
        }
      }
    }
  });

  describe('cases the design leaves open', () => {
    test('an external suppression on an unchanged finding', () => {
      assert.deepEqual(findingDisposition({ baselineState: 'unchanged', suppressions: [EXTERNAL] }), {
        disposition: 'undecided',
        reason: 'external-suppression-on-unchanged',
      });
    });

    test('in-source and external suppressions together, in either order', () => {
      for (const suppressions of [[IN_SOURCE, EXTERNAL], [EXTERNAL, IN_SOURCE]]) {
        assert.deepEqual(findingDisposition({ suppressions }), { disposition: 'undecided', reason: 'suppression-kinds-mixed' });
      }
    });
  });

  test('an absent finding is silent whatever its suppressions say, because it is gone', () => {
    const cases: readonly (readonly IFindingSuppression[])[] = [[IN_SOURCE], [EXTERNAL], [IN_SOURCE, EXTERNAL], [{ kind: 'external', status: 'rejected' }]];
    for (const suppressions of cases) {
      assert.deepEqual(findingDisposition({ baselineState: 'absent', suppressions }), { disposition: 'silent', reason: 'absent' });
    }
  });
});
