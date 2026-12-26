/**
 * The `merge` and `preview` commands (docs/merge-preview-assess-contract.md)
 * through the built executable: what is written, printed and returned. The
 * rules of merging and placement are tested with their own modules.
 */

import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, test } from 'node:test';

import { createFixtureRepo, removeFixtureRepo } from './fixtures/staged-changes/git-fixture.mts';
import { asArray, asRecord } from './support/runtime-types.mts';

const BIN = path.resolve(import.meta.dirname, '..', 'dist', 'sarif-to-comment.cjs');
const repo = createFixtureRepo({ before: { 'a.txt': 'one\ntwo\n' }, reviewed: { 'a.txt': 'one\nTWO\n' }, staged: {} });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarif-merge-'));
after(() => {
  removeFixtureRepo(repo);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs the executable in `dir` with no credential in its environment. */
function cli(...args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env['PATH'] } });
}

/** Writes a one-finding SARIF file about the reviewed commit, and answers its name. */
function tool(name: string, message: string, commit = repo.reviewedCommit): string {
  const file = `${name}.sarif`;
  fs.writeFileSync(path.join(dir, file), JSON.stringify({
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'ESLint' } },
      versionControlProvenance: [{ repositoryUri: 'https://github.com/acme/widgets', revisionId: commit }],
      results: [{ message: { text: message }, locations: [{ physicalLocation: { artifactLocation: { uri: 'a.txt' }, region: { startLine: 2 } } }] }],
    }],
  }));
  return file;
}

const runsIn = (file: string): Record<string, unknown>[] => asArray(asRecord(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))['runs']).map((run) => asRecord(run));
const previewArgs = (sarif: string, ...rest: readonly string[]): string[] => [
  'preview', '--sarif', sarif, '--repo', 'acme/widgets', '--pull', '7', '--commit', repo.reviewedCommit,
  '--base', repo.parentCommit ?? '', '--worktree', repo.dir, ...rest,
];

describe('merge, then preview', () => {
  test('two runs of one tool become one review, with no token', () => {
    const merged = cli('merge', '--source', `app=${tool('app', 'From app.')}`, '--source', `tests=${tool('tests', 'From tests.')}`, '--output', 'both.sarif');
    assert.equal(merged.status, 0, merged.stderr);
    assert.match(merged.stdout, /^Wrote .*both\.sarif\.\n {2}app: reported\n {2}tests: reported\n$/);
    assert.deepEqual(runsIn('both.sarif').map((run) => asRecord(run['automationDetails'])['id']), ['app/', 'tests/']);

    const shown = cli(...previewArgs('both.sarif'));
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /^# Planned review\n/);
    assert.match(shown.stdout, /From app\.[^]*From tests\./);

    const document = asRecord(JSON.parse(cli(...previewArgs('both.sarif', '--format', 'json')).stdout));
    assert.deepEqual([document['command'], document['status'], document['diagnostics']], ['preview', 'ready', []]);
    assert.equal(asArray(asRecord(document['review'])['comments']).length, 2);
  });
});

describe('merge', () => {
  test('writes what it has and exits 3 when a source\'s file is missing', () => {
    const result = cli('merge', '--source', `app=${tool('app', 'x')}`, '--source', 'tsc=absent.sarif', '--output', 'partial.sarif');
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stdout, /^ {2}app: reported\n {2}tsc: missing$/m);
    assert.match(result.stderr, /absent\.sarif/);
    assert.equal(asArray(runsIn('partial.sarif')[0]?.['results']).length, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'partial.sarif'), 'utf8').includes(dir), false, 'the document names no local directory');
  });

  test('refuses runs about different commits, writing nothing', () => {
    const result = cli('merge', '--source', `app=${tool('app', 'x')}`, '--source', `old=${tool('old', 'x', repo.parentCommit)}`, '--output', 'mixed.sarif');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unify-commit-mismatch/);
    assert.equal(fs.existsSync(path.join(dir, 'mixed.sarif')), false);
  });

  test('gives a run that names no commit the one the caller names, and refuses it without one', () => {
    const file = tool('bare', 'x');
    const log = asRecord(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
    delete asRecord(asArray(log['runs'])[0])['versionControlProvenance'];
    fs.writeFileSync(path.join(dir, file), JSON.stringify(log));
    assert.equal(cli('merge', '--source', `bare=${file}`, '--output', 'unbound.sarif').status, 2);
    const bound = cli('merge', '--source', `bare=${file}`, '--repo', 'acme/widgets', '--commit', repo.reviewedCommit, '--output', 'bound.sarif');
    assert.equal(bound.status, 0, bound.stderr);
    assert.deepEqual(runsIn('bound.sarif')[0]?.['versionControlProvenance'], [{ repositoryUri: 'https://github.com/acme/widgets', revisionId: repo.reviewedCommit }]);
  });

  test('never overwrites an existing file', () => {
    fs.writeFileSync(path.join(dir, 'kept.sarif'), 'mine');
    const result = cli('merge', '--source', `app=${tool('app', 'x')}`, '--output', 'kept.sarif');
    assert.equal(result.status, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'kept.sarif'), 'utf8'), 'mine');
  });

  for (const [what, sources, message] of [
    ['a source without a name', ['=a.sarif'], /--source must be NAME=FILE/],
    ['a source without a file', ['app'], /--source must be NAME=FILE/],
    ['one name twice', ['app=a.sarif', 'app=b.sarif'], /same name/],
  ] as const) {
    test(`${what} is a usage error`, () => {
      const result = cli('merge', ...sources.flatMap((source) => ['--source', source]), '--output', 'never.sarif');
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.equal(fs.existsSync(path.join(dir, 'never.sarif')), false);
    });
  }
});

describe('preview', () => {
  test('exits 2 for a document publish would refuse, and 1 when the checkout lacks the commit', () => {
    fs.writeFileSync(path.join(dir, 'bad.sarif'), '{"version":"2.1.0","runs":[{}]}');
    const blocked = cli(...previewArgs('bad.sarif'));
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /sarif-schema-invalid/);

    const absent = cli(...previewArgs(tool('app', 'x')).map((arg) => (arg === repo.reviewedCommit ? '0'.repeat(40) : arg)));
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /is not a commit in the local repository/);
  });
});
