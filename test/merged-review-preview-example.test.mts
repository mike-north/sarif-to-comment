/**
 * The example workflow docs/examples/merged-review-preview.workflow.yml: the
 * properties that make it safe to copy. It is documentation and never runs
 * here.
 *
 * @see https://docs.github.com/en/actions/reference/security/secure-use
 */

import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { parse } from 'yaml';

import { asArray, asRecord } from './support/runtime-types.mts';

const FILE = path.resolve(import.meta.dirname, '..', 'docs', 'examples', 'merged-review-preview.workflow.yml');
const BIN = path.resolve(import.meta.dirname, '..', 'dist', 'sarif-to-comment.cjs');
const TEXT = fs.readFileSync(FILE, 'utf8');
const WORKFLOW = asRecord(parse(TEXT));
const JOBS = asRecord(WORKFLOW['jobs']);
const stepsOf = (job: string): Record<string, unknown>[] => asArray(asRecord(JOBS[job])['steps']).map((s) => asRecord(s));
/** A step's `key` when it is text, otherwise empty. */
const textOf = (step: Record<string, unknown> | undefined, key: string): string => {
  const value = step?.[key];
  return typeof value === 'string' ? value : '';
};
const ALL_STEPS = Object.keys(JOBS).flatMap(stepsOf);

describe('the merged review preview example', () => {
  test('runs on pull_request only, with a read-only token and no secret', () => {
    assert.deepEqual(Object.keys(asRecord(WORKFLOW['on'])), ['pull_request']);
    assert.deepEqual(WORKFLOW['permissions'], { contents: 'read' });
    for (const job of Object.values(JOBS)) assert.equal(Object.hasOwn(asRecord(job), 'permissions'), false);
    assert.doesNotMatch(TEXT, /secrets\.|github\.token/);
  });

  test('never publishes', () => {
    const commands = ALL_STEPS.flatMap((s) => [...textOf(s, 'run').matchAll(/sarif-to-comment@\S+\s+(\S+)/g)].map((m) => m[1]));
    assert.deepEqual(commands, ['merge', 'preview']);
  });

  test('pins every action to a full commit and interpolates nothing into a script', () => {
    for (const step of ALL_STEPS) {
      if (step['uses'] !== undefined) assert.match(textOf(step, 'uses'), /@[0-9a-f]{40}$/);
      assert.doesNotMatch(textOf(step, 'run'), /\$\{\{/);
    }
  });

  test('checks out the pull request\'s head in both jobs, without leaving a credential behind', () => {
    for (const job of ['analyze', 'preview']) {
      const checkout = stepsOf(job).find((s) => textOf(s, 'uses').startsWith('actions/checkout@'));
      const options = asRecord(checkout?.['with']);
      assert.equal(options['ref'], '${{ github.event.pull_request.head.sha }}');
      assert.equal(options['persist-credentials'], false);
    }
  });

  test('uses only options the CLI documents', () => {
    for (const command of ['merge', 'preview']) {
      const run = stepsOf('preview').map((s) => textOf(s, 'run')).find((text) => text.includes(`sarif-to-comment@0.4.0 ${command} `)) ?? '';
      const options = [...run.slice(run.indexOf(` ${command} `)).matchAll(/ (--[a-z-]+)/g)].map((m) => m[1] ?? '');
      assert.ok(options.length > 0, command);
      const help = spawnSync(process.execPath, [BIN, command, '--help'], { encoding: 'utf8' }).stdout;
      for (const option of options) assert.match(help, new RegExp(`^ {2}${option}\\b`, 'm'), `${command} ${option}`);
    }
  });

  test('expects exactly the slices it analyzes', () => {
    const matrix = asRecord(asRecord(asRecord(JOBS['analyze'])['strategy'])['matrix']);
    const slices = asArray(matrix['include']).map((entry) => String(asRecord(entry)['slice']));
    const merge = stepsOf('preview').map((s) => textOf(s, 'run')).find((run) => run.includes(' merge ')) ?? '';
    assert.deepEqual([...merge.matchAll(/--source eslint-(\S+)=/g)].map((m) => m[1]), slices);
  });
});
