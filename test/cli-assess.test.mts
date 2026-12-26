/**
 * The `assess` command (docs/merge-preview-assess-contract.md) through the
 * built CLI: which facts reach the outcome, and that it only reads. The rules
 * of outcomes, dispositions and keys are tested with their own modules.
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, test } from 'node:test';

import { createGitHubClient } from '../dist/github.cjs';
import { main } from '../dist/sarif-to-comment.cjs';
import { asArray, asRecord } from './support/runtime-types.mts';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sarif-assess-'));
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

type Json = Readonly<Record<string, unknown>>;

/** A result about line 3 of src/a.ts. */
function result(facts: Json): Json {
  return {
    ruleId: 'R1',
    message: { text: 'Look here.' },
    locations: [{ physicalLocation: { artifactLocation: { uri: 'src/a.ts' }, region: { startLine: 3 } } }],
    ...facts,
  };
}

function sarif(results: readonly Json[], run: Json = {}): string {
  const file = path.join(dir, `${String(fs.readdirSync(dir).length)}.sarif`);
  fs.writeFileSync(file, JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { name: 'Lint' } }, results, ...run }] }));
  return file;
}

interface IHost {
  readonly head?: string;
  readonly comments?: readonly { readonly author: string; readonly body: string }[];
  /** GitHub's `permission` by login; an account left out is unknown. */
  readonly permissions?: Readonly<Record<string, string>>;
}

interface IRun { readonly status: number; readonly out: string; readonly err: string; readonly requests: readonly string[] }

/** Runs the CLI on a GitHub that serves pull request 7 of acme/widgets, by `author`. */
async function assess(file: string, args: readonly string[] = [], host?: IHost): Promise<IRun> {
  const requests: string[] = [];
  const head = host?.head ?? HEAD;
  const user = (login: string): Json => ({ login, type: 'User' });
  const at = '2026-01-01T00:00:00Z';
  const answers: Readonly<Record<string, unknown>> = {
    '/pulls/7': { number: 7, head: { sha: head }, user: user('author') },
    '/issues/7/comments': (host?.comments ?? []).map(({ author, body }, index) => ({
      id: index + 1, body, user: user(author), author_association: 'NONE', created_at: at, updated_at: at, html_url: `https://github.com/acme/widgets/pull/7#c${String(index)}`,
    })),
    '/pulls/7/reviews': [],
    '/pulls/7/comments': [],
    '/pulls/7/commits': [{ sha: head, parents: [], commit: { message: 'x', committer: { date: at } } }],
    ...Object.fromEntries(Object.entries(host?.permissions ?? {}).map(([login, permission]) => [`/collaborators/${login}/permission`, { permission }])),
  };
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    const answer = answers[url.pathname.replace('/repos/acme/widgets', '')];
    return Promise.resolve(answer === undefined
      ? new Response('{"message":"Not Found"}', { status: 404 })
      : new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  let out = '';
  let err = '';
  const status = await main({
    argv: ['assess', '--sarif', file, '--commit', HEAD, ...(host === undefined ? [] : ['--repo', 'acme/widgets', '--pull', '7']), ...args],
    env: host === undefined ? {} : { GH_TOKEN: 'test-token' },
    stdout: { write: (text: string) => { out += text; return true; } },
    stderr: { write: (text: string) => { err += text; return true; } },
  }, { createAssessmentClient: (options) => createGitHubClient({ ...options, fetch }) });
  return { status, out, err, requests };
}

const document = ({ out }: IRun): Record<string, unknown> => asRecord(JSON.parse(out));

/** The key the command prints for a document's only listed finding. */
async function keyIn(file: string): Promise<string> {
  const [finding] = asArray(document(await assess(file, ['--format', 'json']))['findings']);
  const key = asRecord(finding)['key'];
  assert.ok(typeof key === 'string');
  return key;
}

describe('assess, from the document alone', () => {
  test('errors fail, warnings and notes don\'t, and no token or network is used', async () => {
    const failing = await assess(sarif([result({ level: 'error' })]));
    assert.equal(failing.status, 4, failing.err);
    assert.match(failing.out, /^# Fail\n/);
    assert.match(failing.out, /src\/a\.ts:3/);
    assert.deepEqual(failing.requests, []);
    assert.equal((await assess(sarif([result({ level: 'warning' })]))).status, 0);
    const passing = await assess(sarif([result({ level: 'note' })]));
    assert.equal(passing.status, 0);
    assert.match(passing.out, /^# Pass\n/);
  });

  test('a finding without a level takes its rule\'s default', async () => {
    const driver = { name: 'Lint', rules: [{ id: 'R1', defaultConfiguration: { level: 'error' } }] };
    assert.equal((await assess(sarif([result({})], { tool: { driver } }))).status, 4);
    assert.match((await assess(sarif([result({})]))).out, /^# Pass, with warnings\n/);
  });

  test('accepted suppressions and unchanged findings count only when asked', async () => {
    const file = sarif([
      result({ level: 'error', baselineState: 'unchanged' }),
      result({ level: 'error', suppressions: [{ kind: 'inSource' }] }),
    ]);
    assert.equal((await assess(file)).status, 0);
    assert.equal((await assess(file, ['--silent-findings', 'assess'])).status, 4);
  });

  test('a suppression nobody accepted does not hide a finding', async () => {
    const file = sarif([result({ level: 'error', suppressions: [{ kind: 'external', status: 'underReview' }] })]);
    assert.equal((await assess(file)).status, 4);
  });

  test('an updated finding is refused until the caller chooses', async () => {
    const file = sarif([result({ level: 'error', baselineState: 'updated' })]);
    const refused = await assess(file);
    assert.equal(refused.status, 2);
    assert.match(refused.out + refused.err, /assess-finding-undecided|marked `updated`/);
    assert.equal((await assess(file, ['--updated-findings', 'as-new'])).status, 4);
    assert.equal((await assess(file, ['--updated-findings', 'as-unchanged'])).status, 0);
  });

  test('a failed tool never gives a pass, and never hides a failure', async () => {
    const failed = { invocations: [{ executionSuccessful: false }] };
    const incomplete = await assess(sarif([], failed), ['--format', 'json']);
    assert.equal(incomplete.status, 3);
    assert.equal(document(incomplete)['status'], 'incomplete');
    assert.equal((await assess(sarif([result({ level: 'error' })], failed))).status, 4);
  });

  test('a run about another commit is refused', async () => {
    const run = { versionControlProvenance: [{ repositoryUri: 'https://github.com/acme/widgets', revisionId: OTHER }] };
    assert.equal((await assess(sarif([], run))).status, 2);
  });

  test('a usage mistake exits 1', async () => {
    const file = sarif([]);
    assert.equal((await assess(file, ['--pull', '7'])).status, 1);
    assert.equal((await assess(file, ['--silent-findings', 'maybe'])).status, 1);
    assert.equal((await assess(file, ['--repo', 'acme/widgets', '--pull', '7'])).status, 1, 'no token');
  });
});

describe('assess, with a pull request', () => {
  const review = sarif([result({ kind: 'review' })]);
  const error = sarif([result({ level: 'error' })]);

  test('a review finding passes once someone with write access names its key', async () => {
    const comments = [{ author: 'maintainer', body: `/inspected ${await keyIn(review)}` }];
    assert.equal((await assess(review, [], { comments: [] })).status, 4);
    const cleared = await assess(review, [], { comments, permissions: { maintainer: 'write' } });
    assert.equal(cleared.status, 0, cleared.err);
    assert.match(cleared.out, /Inspected by `maintainer`/);
    assert.equal((await assess(review, [], { comments, permissions: { maintainer: 'read' } })).status, 4);
    assert.equal((await assess(review, [], { comments })).status, 4, 'an account GitHub does not know');
  });

  test('a bypass of the whole pull request reaches a finding only when it includes later ones', async () => {
    const host = { comments: [{ author: 'maintainer', body: 'BYPASS_SARIF_REVIEW: hotfix' }], permissions: { maintainer: 'admin' } };
    const kept = await assess(error, [], host);
    assert.equal(kept.status, 4);
    assert.match(kept.out, /Not checked:[^]*bypass of the whole pull request/);
    const bypassed = await assess(error, ['--pull-request-bypass', 'includes-later', '--format', 'json'], host);
    assert.equal(bypassed.status, 0, bypassed.err);
    assert.equal(document(bypassed)['outcomeWithoutBypass'], 'fail');
  });

  test('it only reads, and looks up only accounts that wrote a command', async () => {
    const { requests } = await assess(error, [], { comments: [{ author: 'passerby', body: 'Nice work.' }] });
    assert.ok(requests.length > 0);
    assert.deepEqual(requests.filter((request) => !request.startsWith('GET ') || request.includes('collaborators')), []);
  });

  test('a head other than the analyzed commit is an error, not a result', async () => {
    const moved = await assess(error, [], { head: OTHER });
    assert.equal(moved.status, 1);
    assert.match(moved.err, /is at b{40}, but the document is about a{40}/);
  });
});
