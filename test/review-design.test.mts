/**
 * Cases from the SARIF review design (test/fixtures/review-design).
 *
 * Every repository, tool and finding in these fixtures is synthetic. Each case
 * is one SARIF document with the review the design expects for it, authored
 * from the design and the snapshots in repository.json, never from program
 * output. What the design leaves undecided is listed under `open` and is not
 * asserted.
 *
 * The integrity tests prove that the fixtures agree with each other: the
 * documents are valid SARIF, the patches are what git produces, every region
 * selects its stated snippet, and every expected comment is on its finding's
 * line, inside the diff. The review tests then run whole-review preparation.
 * A case the product refuses today runs as a `todo`, which reports the gap
 * without failing the suite. Remove its `blockedToday` when it is supported.
 *
 * The composites have no review test: the checks they need (duplicate runs,
 * mixed revisions, a missing revision) do not exist in the product yet.
 */

import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';

import { prepareReview } from '../dist/prepare-review.cjs';
import { validateSarif } from '../dist/sarif-common.cjs';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  expectType,
  isArrayOf,
  isBoolean,
  isNumber,
  isOptional,
  isRecord,
  isRecordOf,
  isShape,
  isString,
  readJson,
} from './support/runtime-types.mts';

const FIXTURE_DIR = path.join(import.meta.dirname, 'fixtures', 'review-design');
const loadJson = (name: string): unknown => readJson(path.join(FIXTURE_DIR, name));

const repository = expectType(loadJson('repository.json'), isShape({
  commits: isShape({ base: isString, head: isString, secondHead: isString }),
  destination: isShape({ owner: isString, repo: isString, pullNumber: isNumber }),
  snapshots: isRecordOf(isRecordOf(isArrayOf(isString))),
  diffs: isArrayOf(isShape({ baseCommit: isString, headCommit: isString, files: isArrayOf(isShape({ path: isString, patch: isArrayOf(isString) })) })),
}), 'the review-design repository fixture');

const isPlace = isShape({ result: isString, path: isString, line: isNumber, outsideDiff: isOptional(isBoolean) });
const isOpenQuestion = isShape({ result: isOptional(isString), question: isString, design: isString });
const { cases, composites } = expectType(loadJson('cases.json'), isShape({
  cases: isArrayOf(isShape({
    name: isString,
    commit: isString,
    statement: isString,
    check: isString,
    inline: isArrayOf(isPlace),
    sites: isOptional(isArrayOf(isPlace)),
    body: isArrayOf(isShape({ result: isString, shows: isString })),
    silent: isArrayOf(isString),
    open: isArrayOf(isOpenQuestion),
    routing: isOptional(isShape({ updated: isOptional(isString) })),
    blockedToday: isOptional(isString),
  })),
  composites: isArrayOf(isShape({ name: isString, verdict: isString, statement: isString, open: isArrayOf(isOpenQuestion) })),
}), 'the review-design cases');

function linesOf(commit: string, file: string): readonly string[] {
  const lines = repository.snapshots[commit]?.[file];
  assert.ok(lines, `the fixture has ${file} at ${commit}`);
  return lines;
}

function diffTo(commit: string): (typeof repository.diffs)[number] {
  const diff = repository.diffs.find((d) => d.headCommit === commit);
  assert.ok(diff, `the fixture has a diff to ${commit}`);
  return diff;
}

/** The result a `/runs/R/results/N` pointer names. */
function resultAt(sarif: unknown, pointer: string): Record<string, unknown> {
  const match = /^\/runs\/(\d+)\/results\/(\d+)$/.exec(pointer);
  assert.ok(match, `${pointer} names a result`);
  const run = asRecord(asArray(asRecord(sarif)['runs'])[Number(match[1])]);
  return asRecord(asArray(run['results'])[Number(match[2])]);
}

/** A result's message up to its first link, which is what every rendering keeps. */
const messageOf = (result: Record<string, unknown>): string => asString(asRecord(result['message'])['text']).split('[')[0] ?? '';

/** Every physical location anywhere below `value`. */
function physicalLocations(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(physicalLocations);
  if (!isRecord(value)) return [];
  const own = value['physicalLocation'];
  return [...(own === undefined ? [] : [asRecord(own)]), ...Object.values(value).flatMap(physicalLocations)];
}

const placeOf = (physical: Record<string, unknown>): string =>
  `${asString(asRecord(physical['artifactLocation'])['uri'])}:${String(asNumber(asRecord(physical['region'])['startLine']))}`;

/** The head-side lines a file's patch shows. */
function shownLines(patch: readonly string[]): Set<number> {
  const shown = new Set<number>();
  let next = 0;
  for (const line of patch) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(line);
    if (hunk) next = Number(hunk[1]);
    else if (line.startsWith('+') || line.startsWith(' ')) shown.add(next++);
  }
  return shown;
}

describe('review-design fixtures agree with each other', () => {
  for (const diff of repository.diffs) {
    for (const file of diff.files) {
      test(`git diff reproduces ${file.path} at ${diff.headCommit.slice(0, 7)}`, () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-design-'));
        fs.writeFileSync(path.join(dir, 'base'), linesOf(diff.baseCommit, file.path).join(''));
        fs.writeFileSync(path.join(dir, 'head'), linesOf(diff.headCommit, file.path).join(''));
        const run = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', 'base', 'head'], { cwd: dir, encoding: 'utf8' });
        assert.equal(run.status, 1, run.stderr);
        const hunks = run.stdout.slice(run.stdout.indexOf('@@')).replace(/^(@@ .*? @@).*$/gm, '$1');
        assert.equal(file.patch.join(''), hunks);
      });
    }
  }

  test('every SARIF file belongs to exactly one case', () => {
    const files = fs.readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.sarif.json')).sort();
    assert.deepEqual([...cases, ...composites].map((c) => `${c.name}.sarif.json`).sort(), files);
  });

  for (const { name } of [...cases, ...composites]) {
    test(`${name} is valid SARIF, and marked synthetic`, () => {
      const sarif = asRecord(loadJson(`${name}.sarif.json`));
      assert.equal(validateSarif(sarif), null);
      assert.equal(asRecord(sarif['properties'])['synthetic'], true);
    });
  }

  for (const c of cases) {
    test(`${c.name}: every region selects its snippet`, () => {
      for (const physical of physicalLocations(loadJson(`${c.name}.sarif.json`))) {
        const region = asRecord(physical['region']);
        const line = linesOf(c.commit, asString(asRecord(physical['artifactLocation'])['uri']))[asNumber(region['startLine']) - 1] ?? '';
        assert.equal(line.slice(asNumber(region['startColumn']) - 1, asNumber(region['endColumn']) - 1), asRecord(region['snippet'])['text']);
      }
    });

    test(`${c.name}: every expected place is its finding's, and inside the diff unless stated`, () => {
      const sarif = loadJson(`${c.name}.sarif.json`);
      for (const place of [...c.inline, ...(c.sites ?? [])]) {
        const own = physicalLocations(resultAt(sarif, place.result)['locations']).map(placeOf);
        assert.ok(own.includes(`${place.path}:${String(place.line)}`), `${place.result} is at ${own.join(', ')}`);
        const patch = diffTo(c.commit).files.find((f) => f.path === place.path)?.patch ?? [];
        assert.equal(shownLines(patch).has(place.line), place.outsideDiff !== true, `${place.path}:${String(place.line)}`);
      }
      for (const { result } of c.body) resultAt(sarif, result);
      for (const result of c.silent) resultAt(sarif, result);
    });
  }
});

describe('review-design cases produce the expected review', () => {
  for (const c of cases) {
    const options = c.blockedToday === undefined ? {} : { todo: `refused today: ${c.blockedToday}` };
    test(c.name, options, async () => {
      const sarif = loadJson(`${c.name}.sarif.json`);
      const diff = diffTo(c.commit);
      const outcome = await prepareReview({
        sarif,
        context: {
          ...repository.destination,
          reviewedCommit: c.commit,
          diff: { ...diff, files: diff.files.map((f) => ({ path: f.path, patch: f.patch.join('') })) },
        },
        readSource: (commit: string, file: string) => Promise.resolve(repository.snapshots[commit]?.[file]?.join('') ?? null),
        ...(c.routing === undefined ? {} : { options: { routing: c.routing } }),
      });
      assert.ok(outcome.status === 'ready', JSON.stringify(outcome));
      const { body, comments } = outcome.review;
      for (const place of c.inline) {
        const message = messageOf(resultAt(sarif, place.result));
        const found = comments.filter((comment) => comment.body.includes(message));
        assert.deepEqual(found.map((comment) => `${comment.path}:${String(comment.line)}`), [`${place.path}:${String(place.line)}`], message);
      }
      for (const { shows } of c.body) assert.ok(body.includes(shows), `the review body shows ${shows}`);
      for (const pointer of c.silent) {
        const message = messageOf(resultAt(sarif, pointer));
        assert.equal([body, ...comments.map((comment) => comment.body)].some((text) => text.includes(message)), false, `${message} is not shown`);
      }
    });
  }
});
