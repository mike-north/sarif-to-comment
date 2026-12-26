/**
 * Unit tests for the hidden line that records what a comment presents
 * (src/findings-marker.cts).
 */

import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { findFindingsMarker, formatFindingsMarker } from '../dist/findings-marker.cjs';
import type { IPresentedFindings } from '../dist/findings-marker.cjs';
import { composedProblem, loadMarkdownParser } from '../dist/presentation/markdown-tree.cjs';

const PRESENTED: IPresentedFindings = { findings: ['finding-1', 'finding-2'], members: [{ groupId: 'g', memberId: '0' }] };
const MARKER = formatFindingsMarker(PRESENTED);

/** Ids that would end the comment, break its line or leave its JSON if written as they are. */
const HOSTILE: IPresentedFindings = {
  findings: ['a --> b', '---', '-----'],
  members: [{ groupId: '<!-- "\\u002d" -->', memberId: 'line\r\nbreak' }],
};

describe('writing', () => {
  test('the line has the documented form', () => {
    assert.equal(
      MARKER,
      '<!-- sarif-to-comment:findings {"version":1,"findings":["finding-1","finding-2"],"members":[{"groupId":"g","memberId":"0"}]} -->',
    );
  });

  test('no id can end the comment or the line early', () => {
    const marker = formatFindingsMarker(HOSTILE);
    assert.doesNotMatch(marker.slice('<!--'.length, -'-->'.length), /--|[\r\n]/);
    assert.deepEqual(findFindingsMarker(marker), { kind: 'marker', presented: HOSTILE });
  });

  test('it is a valid last block after a native suggestion', async () => {
    await loadMarkdownParser();
    const suggestionBlock = '```suggestion\nconst total = 0;\n```';
    const marker = formatFindingsMarker(HOSTILE);
    assert.equal(composedProblem(`Unexpected any\n\n${suggestionBlock}\n\n${marker}`, { suggestionBlock, marker }), null);
  });
});

describe('reading', () => {
  const expected = { kind: 'marker', presented: PRESENTED };

  test('finds the marker among other text, with either line ending', () => {
    assert.deepEqual(findFindingsMarker(`Unexpected any\n\n${MARKER}\n\nAdded later`), expected);
    assert.deepEqual(findFindingsMarker(`Unexpected any\r\n\r\n${MARKER}\r\n`), expected);
  });

  test('is not disturbed by the publication marker of a review', () => {
    const review = '<!-- sarif-to-comment:review:0b7a4c1e-0000-4000-8000-000000000001 -->';
    assert.deepEqual(findFindingsMarker(`${MARKER}\n\n${review}`), expected);
    assert.deepEqual(findFindingsMarker(review), { kind: 'none' });
  });

  test('ignores a marker in a quoted reply', () => {
    assert.deepEqual(findFindingsMarker(`> Unexpected any\n> ${MARKER}\n\n/inspected`), { kind: 'none' });
  });

  test('refuses a repeated marker', () => {
    assert.deepEqual(findFindingsMarker(`${MARKER}\n${MARKER}`), { kind: 'several' });
  });

  const changed: readonly (readonly [string, string])[] = [
    ['another version', MARKER.replace('"version":1', '"version":2')],
    ['whitespace', MARKER.replace('"version":1', '"version": 1')],
    ['an extra member', MARKER.replace('"version":1', '"version":1,"extra":true')],
    ['a finding that is not text', MARKER.replace('"finding-1"', '1')],
    ['a member without its group', MARKER.replace('"groupId":"g",', '')],
    ['cut-off JSON', MARKER.replace(']}', '')],
    ['text after it', `${MARKER} and more`],
  ];
  for (const [what, line] of changed) {
    test(`refuses a marker with ${what}`, () => {
      assert.notEqual(line, MARKER);
      assert.deepEqual(findFindingsMarker(line), { kind: 'malformed' });
    });
  }
});
