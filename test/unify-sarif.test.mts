/**
 * Unit tests of merging several tools' SARIF (src/unify-sarif.cts).
 *
 * Hand-authored expectations, from the project's SARIF conventions: runs are
 * kept whole, a contributor that produced nothing degrades the composite and
 * is recorded in it, and a run that breaks a convention blocks the merge.
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html
 * @see https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { validateSarif } from '../dist/sarif-common.cjs';
import { unifySarif } from '../dist/unify-sarif.cjs';
import type { IUnifyOptions, IUnifySource, UnifyOutcome } from '../dist/unify-sarif.cjs';

const COMMIT = '1111111111111111111111111111111111111111';
const OTHER_COMMIT = '2222222222222222222222222222222222222222';
const PROVENANCE = { repositoryUri: 'https://github.com/octo/gadgets', revisionId: COMMIT };

type JsonObject = Record<string, unknown>;

/** A run of `tool` with one rule and one result that refers to it by index. */
function run(tool: string, id: string, extra: JsonObject = {}): JsonObject {
  return {
    tool: { driver: { name: tool, rules: [{ id: `${tool}-rule` }] } },
    automationDetails: { id },
    versionControlProvenance: [PROVENANCE],
    results: [{ ruleIndex: 0, message: { text: `found by ${tool}` } }],
    ...extra,
  };
}

function log(...runs: readonly JsonObject[]): JsonObject {
  return { version: '2.1.0', runs };
}

function source(name: string, ...runs: readonly JsonObject[]): IUnifySource {
  return { name, sarif: log(...runs) };
}

/** The outcome of a merge that must succeed, with a schema-valid composite. */
function unified(sources: readonly IUnifySource[], options?: IUnifyOptions): Extract<UnifyOutcome, { status: 'unified' }> {
  const outcome = unifySarif(sources, options);
  if (outcome.status !== 'unified') throw new Error(`expected a composite, got:\n${outcome.markdown}`);
  assert.equal(validateSarif(outcome.sarif), null);
  return outcome;
}

/** The error codes and subjects of a merge that must be blocked. */
function blockedBy(sources: readonly IUnifySource[], options?: IUnifyOptions): string[] {
  const outcome = unifySarif(sources, options);
  assert.equal(outcome.status, 'blocked');
  return outcome.diagnostics.filter(({ severity }) => severity === 'error')
    .map(({ code, subject }) => (subject === undefined ? code : `${code}: ${subject}`));
}

function codes(outcome: UnifyOutcome): string[] {
  return outcome.diagnostics.map(({ code }) => code);
}

describe('unifySarif: merging', () => {
  test('every run is kept whole, in source order, and the composite says it is complete', () => {
    const eslint = run('eslint', 'eslint/app/');
    const tests = run('eslint', 'eslint/test/');
    const tsc = run('tsc', 'tsc/app/');
    const outcome = unified([source('lint', eslint, tests), source('types', tsc)], { expected: ['lint', 'types'] });
    assert.deepEqual(outcome.sarif.runs, [eslint, tests, tsc]);
    assert.equal(outcome.completeness, 'complete');
    assert.deepEqual(outcome.diagnostics, []);
    assert.deepEqual(outcome.sarif['properties'], {
      sarifToComment: {
        composition: { completeness: 'complete', contributors: [{ name: 'lint', status: 'reported' }, { name: 'types', status: 'reported' }] },
      },
    });
  });

  test('the input is not changed, and later changes to it do not reach the composite', () => {
    const input = run('eslint', 'eslint/app/');
    const before = structuredClone(input);
    const outcome = unified([source('lint', input)]);
    assert.deepEqual(input, before);
    input['results'] = [];
    assert.deepEqual(outcome.sarif.runs, [before]);
  });

  test('document-level properties are left out, with a note', () => {
    const outcome = unified([{ name: 'lint', sarif: { ...log(run('eslint', 'eslint/app/')), properties: { team: 'web' } } }]);
    assert.deepEqual(codes(outcome), ['unify-log-properties-dropped']);
  });

  test('two sources with one name are a caller mistake', () => {
    assert.throws(() => unifySarif([source('lint', run('a', 'a/')), source('lint', run('b', 'b/'))]), TypeError);
  });
});

describe('unifySarif: contributors that did not report', () => {
  test('an expected contributor with no source is recorded as a failed run without results', () => {
    const eslint = run('eslint', 'eslint/app/');
    const outcome = unified([source('lint', eslint)], { expected: ['lint', 'types'] });
    assert.equal(outcome.completeness, 'incomplete');
    assert.deepEqual(outcome.contributors, [{ name: 'lint', status: 'reported' }, { name: 'types', status: 'missing' }]);
    assert.deepEqual(outcome.sarif.runs, [eslint, {
      tool: { driver: { name: 'types' } },
      automationDetails: { id: 'types/not-produced/' },
      versionControlProvenance: [PROVENANCE],
      invocations: [{
        executionSuccessful: false,
        toolExecutionNotifications: [{ level: 'error', message: { text: 'It was expected, but no SARIF was found for it.' } }],
      }],
    }]);
  });

  test('invalid SARIF, a document without runs and a reported failure each leave the rest merged', () => {
    const outcome = unified([
      source('lint', run('eslint', 'eslint/app/')),
      { name: 'broken', sarif: { version: '2.1.0' } },
      source('empty'),
      { name: 'unread', failure: 'The cache entry could not be read.' },
    ]);
    assert.deepEqual(outcome.contributors.map(({ status }) => status), ['reported', 'missing', 'missing', 'missing']);
    assert.equal(outcome.sarif.runs.length, 4);
    assert.ok(outcome.markdown.includes('unread: The cache entry could not be read.'));
  });

  test('when nothing reported, the composite needs the reviewed commit from the caller', () => {
    assert.deepEqual(blockedBy([], { expected: ['lint'] }), ['unify-nothing-to-merge']);
    const outcome = unified([], { expected: ['lint'], source: { owner: 'octo', repo: 'gadgets', commit: COMMIT } });
    assert.equal(outcome.completeness, 'incomplete');
    assert.deepEqual(blockedBy([], { source: { owner: 'octo', repo: 'gadgets', commit: COMMIT } }), ['unify-nothing-to-merge']);
  });
});

describe('unifySarif: tools that report trouble', () => {
  const withInvocation = (invocation: JsonObject): JsonObject => run('api-extractor', 'api/', { invocations: [invocation] });

  test('a failed invocation, or a notification of level warning, error or none, is a caveat', () => {
    for (const invocation of [
      { executionSuccessful: false },
      { executionSuccessful: true, toolExecutionNotifications: [{ message: { text: 'tsc failed' } }] },
      { executionSuccessful: true, toolConfigurationNotifications: [{ level: 'error', message: { text: 'unknown rule' } }] },
    ]) {
      const outcome = unified([source('api', withInvocation(invocation))]);
      assert.equal(outcome.completeness, 'caveated');
      assert.deepEqual(outcome.contributors, [{ name: 'api', status: 'caveated' }]);
    }
  });

  test('a note is not a caveat', () => {
    const invocation = { executionSuccessful: true, toolExecutionNotifications: [{ level: 'note', message: { text: 'took 3 s' } }] };
    assert.equal(unified([source('api', withInvocation(invocation))]).completeness, 'complete');
  });
});

describe('unifySarif: run identity', () => {
  test('the same tool and id twice blocks the merge, across sources and within one', () => {
    const duplicate = run('eslint', 'eslint/app/');
    assert.deepEqual(blockedBy([source('a', duplicate), source('b', duplicate)]), ['unify-duplicate-run']);
    assert.deepEqual(blockedBy([source('a', duplicate, duplicate)]), ['unify-duplicate-run']);
  });

  test('two versions of one tool with one id are duplicates, as GitHub may count them', () => {
    const version = (value: string): JsonObject => run('eslint', 'eslint/app/', { tool: { driver: { name: 'eslint', version: value, rules: [{ id: 'r' }] } } });
    assert.deepEqual(blockedBy([source('a', version('9.0.0')), source('b', version('10.0.0'))]), ['unify-duplicate-run']);
  });

  test('two tools may share an id', () => {
    assert.equal(unified([source('a', run('eslint', 'app/')), source('b', run('tsc', 'app/'))]).completeness, 'complete');
  });

  test('an id that does not end in a slash blocks the merge: GitHub would read eslint/app and eslint/test as one category', () => {
    assert.deepEqual(blockedBy([source('a', run('eslint', 'eslint/app')), source('b', run('eslint', 'eslint/test'))]),
      ['unify-automation-id-unterminated: a', 'unify-automation-id-unterminated: b']);
  });

  test('a run without an id blocks the merge unless its source names one', () => {
    const anonymous = run('eslint', 'x', { automationDetails: { description: { text: 'app' } } });
    assert.deepEqual(blockedBy([source('lint', anonymous)]), ['unify-automation-id-missing: lint']);
    const outcome = unified([{ ...source('lint', anonymous), automationId: 'eslint/app/' }]);
    assert.deepEqual(outcome.sarif.runs, [{ ...anonymous, automationDetails: { description: { text: 'app' }, id: 'eslint/app/' } }]);
  });

  test('an id the source names never replaces the run\'s own', () => {
    const own = run('eslint', 'eslint/own/');
    assert.deepEqual(unified([{ ...source('lint', own), automationId: 'eslint/app/' }]).sarif.runs, [own]);
  });

  test('a generated id blocks the merge', () => {
    assert.deepEqual(blockedBy([source('lint', run('eslint', 'eslint/3F2504E0-4F89-41D3-9A0C-0305E82C3301/'))]), ['unify-automation-id-generated: lint']);
  });
});

describe('unifySarif: one reviewed commit', () => {
  const pinnedTo = (tool: string, revisionId: string): JsonObject =>
    run(tool, `${tool}/`, { versionControlProvenance: [{ ...PROVENANCE, revisionId }] });

  test('runs of different commits block the merge', () => {
    assert.deepEqual(blockedBy([source('a', pinnedTo('eslint', COMMIT)), source('b', pinnedTo('tsc', OTHER_COMMIT))]), ['unify-commit-mismatch']);
  });

  test('runs of one commit that is not the reviewed one block the merge', () => {
    const binding = { owner: 'octo', repo: 'gadgets', commit: COMMIT };
    assert.deepEqual(blockedBy([source('a', pinnedTo('eslint', OTHER_COMMIT))], { source: binding }), ['unify-commit-mismatch']);
    assert.equal(unified([source('a', pinnedTo('eslint', COMMIT))], { source: binding }).completeness, 'complete');
  });

  test('a run with no commit, or an abbreviated one, blocks the merge', () => {
    const none = run('eslint', 'eslint/', { versionControlProvenance: [{ repositoryUri: PROVENANCE.repositoryUri }] });
    assert.deepEqual(blockedBy([source('a', none), source('b', run('tsc', 'tsc/'))]), ['unify-commit-missing: a']);
    assert.deepEqual(blockedBy([source('a', pinnedTo('eslint', '1111111'))]), ['unify-commit-missing: a']);
  });

  test('a run that names no commit takes the reviewed one when the caller names it', () => {
    const bare = { repositoryUri: PROVENANCE.repositoryUri, mappedTo: { uriBaseId: 'SRCROOT' } };
    const outcome = unified([source('a', run('eslint', 'eslint/', { versionControlProvenance: [bare] }))], { source: { owner: 'octo', repo: 'gadgets', commit: COMMIT } });
    assert.deepEqual(outcome.sarif.runs, [run('eslint', 'eslint/', { versionControlProvenance: [bare, PROVENANCE] })]);
  });
});

describe('unifySarif: sarifToComment metadata', () => {
  test('valid and unknown members pass through', () => {
    const annotated = run('eslint', 'eslint/', {
      properties: { sarifToComment: { localCommand: 'CI=1 npx eslint src', later: 1 } },
      results: [{ message: { text: 'm' }, properties: { sarifToComment: { suggestionGroup: 'rename' } } }],
    });
    assert.deepEqual(unified([source('lint', annotated)]).sarif.runs, [annotated]);
  });

  test('malformed members are each reported at their own place', () => {
    const outcome = unifySarif([source('lint', run('eslint', 'eslint/', {
      properties: { sarifToComment: { localCommand: ' ' } },
      results: [
        { message: { text: 'm' }, properties: { sarifToComment: { suggestionGroup: '' } } },
        { message: { text: 'm' }, properties: { sarifToComment: 'group' } },
      ],
    }))]);
    assert.equal(outcome.status, 'blocked');
    assert.deepEqual(outcome.diagnostics.map(({ code, location }) => [code, location?.pointer]), [
      ['unify-metadata-invalid', '/runs/0/properties/sarifToComment/localCommand'],
      ['unify-metadata-invalid', '/runs/0/results/0/properties/sarifToComment/suggestionGroup'],
      ['unify-metadata-invalid', '/runs/0/results/1/properties/sarifToComment'],
    ]);
  });
});

describe('unifySarif: external property files', () => {
  const GUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const first = { message: { text: 'first' } };
  const second = { message: { text: 'second' } };
  const withoutResults = run('eslint', 'eslint/');
  delete withoutResults['results'];
  const external = (references: JsonObject): JsonObject => ({ ...withoutResults, externalPropertyFileReferences: references });

  test('lists are joined in reference order, and no reference is left', () => {
    const outcome = unified([{
      ...source('lint', external({ results: [{ location: { uri: 'one.sarif-external-properties' } }, { location: { uri: 'two.sarif-external-properties' } }] })),
      externalFiles: { 'one.sarif-external-properties': { results: [first] }, 'two.sarif-external-properties': { results: [second] } },
    }]);
    assert.deepEqual(outcome.sarif.runs, [{ ...withoutResults, results: [first, second] }]);
  });

  test('the driver, its extensions and the property bag go to their places', () => {
    const outcome = unified([{
      ...source('lint', external({
        driver: { location: { uri: 'tool' } }, extensions: [{ location: { uri: 'tool' } }], externalizedProperties: { location: { uri: 'tool' } },
      })),
      externalFiles: { tool: { driver: { name: 'eslint', version: '10.0.0' }, extensions: [{ name: 'plugin' }], externalizedProperties: { team: 'web' } } },
    }]);
    assert.deepEqual(outcome.sarif.runs, [{
      ...withoutResults,
      tool: { driver: { name: 'eslint', version: '10.0.0', rules: [{ id: 'eslint-rule' }] }, extensions: [{ name: 'plugin' }] },
      properties: { team: 'web' },
    }]);
  });

  test('a reference by GUID reads the document\'s own inline external properties', () => {
    const sarif = { ...log(external({ results: [{ guid: GUID }] })), inlineExternalProperties: [{ guid: GUID, results: [first] }] };
    assert.deepEqual(unified([{ name: 'lint', sarif }]).sarif.runs, [{ ...withoutResults, results: [first] }]);
  });

  test('a file that is absent, is another file, or does not form valid SARIF makes the contributor missing', () => {
    const binding = { owner: 'octo', repo: 'gadgets', commit: COMMIT };
    const references = { results: [{ location: { uri: 'one' }, guid: GUID }] };
    for (const externalFiles of [
      {},
      { one: { guid: '00000000-0000-4000-8000-000000000000', results: [first] } },
      { one: { guid: GUID, results: [{ message: 'not a message object' }] } },
    ]) {
      const outcome = unified([{ ...source('lint', external(references)), externalFiles }], { source: binding });
      assert.deepEqual(outcome.contributors, [{ name: 'lint', status: 'missing' }]);
    }
  });
});
