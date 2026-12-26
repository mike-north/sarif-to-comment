/**
 * Unit tests for the presentation components of richer findings
 * (src/presentation/): the rule title, trust signals, code flows, stacks,
 * graphs, and the disclosure they share.
 *
 * Expected Markdown is written by hand from
 * docs/review-presentation-contract.md §8. The collapsed components are also
 * read back with the package's own conformant parser, which is what the core
 * applies to every composed text before publishing.
 *
 * @see ../docs/review-presentation-contract.md
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html
 * @see https://mermaid.js.org/syntax/flowchart.html
 */

import * as assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import { renderCodeFlow } from '../dist/presentation/code-flow.cjs';
import type { ICodeFlowStep, ISourceReference } from '../dist/presentation/code-flow.cjs';
import { renderFindingSection } from '../dist/presentation/finding.cjs';
import { renderKindCounts } from '../dist/presentation/kind-counts.cjs';
import { renderDisclosure } from '../dist/presentation/disclosure.cjs';
import { graphProblem, renderGraph } from '../dist/presentation/graph.cjs';
import type { IGraph } from '../dist/presentation/graph.cjs';
import { fenceProblem, loadMarkdownParser, unbalancedHtml } from '../dist/presentation/markdown-tree.cjs';
import { renderRuleTitle } from '../dist/presentation/rule-title.cjs';
import { renderStack } from '../dist/presentation/stack.cjs';
import { renderSuppressionNote } from '../dist/presentation/suppression-note.cjs';
import { rankBucket, renderTrustSignals } from '../dist/presentation/trust-signals.cjs';

const PERMALINK = 'https://github.com/o/r/blob/0123456789012345678901234567890123456789/src/a.ts?plain=1#L3-L5';
const SOURCE: ISourceReference = { label: 'src/a.ts lines 3-5', url: PERMALINK, hasLines: true };

before(loadMarkdownParser);

/** The composed text leaves nothing open that could swallow what follows it. */
function assertSelfContained(markdown: string): void {
  assert.equal(unbalancedHtml(markdown), null);
  assert.equal(fenceProblem(markdown), null);
}

describe('rule title', () => {
  const base = { ruleId: 'no-unused-vars', level: 'error', kind: 'fail', helpUrl: undefined } as const;

  test('every severity shows its own emoji, and the rule links to its help', () => {
    const helpUrl = 'https://eslint.org/docs/latest/rules/no-unused-vars';
    assert.equal(renderRuleTitle({ ...base, helpUrl }), `❌ [\`no-unused-vars\`](${helpUrl})`);
    assert.equal(renderRuleTitle({ ...base, level: 'warning' }), '⚠️ `no-unused-vars`');
    assert.equal(renderRuleTitle({ ...base, level: 'note' }), 'ℹ️ `no-unused-vars`');
    assert.equal(renderRuleTitle({ ...base, level: 'none' }), '`no-unused-vars`');
  });

  test('a result that makes no claim shows no severity, even when a level is present', () => {
    assert.equal(renderRuleTitle({ ...base, kind: 'review' }), '**Needs a look:** `no-unused-vars`');
    assert.equal(renderRuleTitle({ ...base, kind: 'open' }), '`no-unused-vars`');
  });

  test('help that is not an absolute web address is not linked', () => {
    for (const helpUrl of ['javascript:alert(1)', 'docs/rule.md', '']) {
      assert.equal(renderRuleTitle({ ...base, helpUrl }), '❌ `no-unused-vars`');
    }
  });

  test('a help address cannot end its link early', () => {
    assert.equal(renderRuleTitle({ ...base, helpUrl: 'https://e.example/a_(b) c' }), '❌ [`no-unused-vars`](https://e.example/a_%28b%29%20c)');
  });
});

describe('trust signals', () => {
  test('absent and ordinary signals are silent', () => {
    assert.equal(renderTrustSignals({}), undefined);
    assert.equal(renderTrustSignals({ rank: 50 - 1, precision: 'high', confidence: 0.99 }), undefined);
    assert.equal(renderTrustSignals({ precision: 'very-high' }), undefined);
  });

  test('SARIF\'s absent rank is no information, not a low priority', () => {
    assert.equal(rankBucket(-1), undefined);
    assert.equal(rankBucket(Number.NaN), undefined);
    assert.equal(renderTrustSignals({ rank: -1 }), undefined);
    assert.equal(renderTrustSignals({ rank: 0 }), 'Lower priority than usual');
  });

  test('each quarter includes its lower bound', () => {
    assert.deepEqual([0, 24.9, 25, 49.9, 50, 74.9, 75, 100].map((rank) => rankBucket(rank)),
      ['low', 'low', 'medium', 'medium', 'high', 'high', 'critical', 'critical']);
  });

  test('independent signals are combined in one line', () => {
    assert.equal(renderTrustSignals({ rank: 90, precision: 'low', confidence: 0.2 }),
      '**Top priority** · Rough check, may be nothing · This one is a guess, look carefully');
    assert.equal(renderTrustSignals({ rank: 60, precision: 'medium' }), '**Do this first** · Often needs your judgment');
  });

  test('a caller can move the thresholds', () => {
    const thresholds = { rank: [10, 20, 30], cautionBelow: 0.9 } as const;
    assert.equal(renderTrustSignals({ rank: 25, confidence: 0.8 }, thresholds), '**Do this first** · This one is a guess, look carefully');
  });
});

describe('kind counts', () => {
  test('only kinds that occurred are counted, and none at all is silent', () => {
    assert.equal(renderKindCounts({ pass: 12, informational: 1, notApplicable: 3 }), '**Not shown as comments:** 12 passed, 1 informational, 3 not applicable');
    assert.equal(renderKindCounts({ pass: 0, informational: 1, notApplicable: 0 }), '**Not shown as comments:** 1 informational');
    assert.equal(renderKindCounts({ pass: 0, informational: 0, notApplicable: 0 }), undefined);
  });
});

describe('suppression note', () => {
  test('an unsettled suppression states its status and justification', () => {
    assert.equal(renderSuppressionNote({ status: 'underReview', justification: 'Legacy *code*' }), '**Suppression under review:** Legacy \\*code\\*');
    assert.equal(renderSuppressionNote({ status: 'rejected', justification: undefined }), '**Suppression rejected**');
  });
});

describe('quoted source language', () => {
  const quote = (language: string): string => renderFindingSection('F', { path: 'a.ts', commit: '0'.repeat(40), url: PERMALINK, lines: { startLine: 3, endLine: 3, text: 'x', language } });

  test('a stated language labels the quote, but can never make it a suggestion or a diagram', () => {
    assert.match(quote('typescript'), /\n\n```typescript\nx\n```\n/);
    for (const language of ['suggestion', 'Suggestion', 'mermaid', 'a b', '`']) assert.match(quote(language), /\n\n```\nx\n```\n/);
  });
});

describe('disclosure', () => {
  test('the summary is literal text on one line and cannot notify anyone', () => {
    const markdown = renderDisclosure('a </summary><b>\n@octocat & co', 'detail');
    assert.equal(markdown, '<details>\n<summary>a &lt;/summary&gt;&lt;b&gt; <code>@octocat</code> &amp; co</summary>\n\ndetail\n\n</details>');
    assertSelfContained(markdown);
  });
});

describe('code flow', () => {
  const step = (over: Partial<ICodeFlowStep>): ICodeFlowStep => ({ importance: 'important', kinds: [], message: undefined, source: SOURCE, ...over });

  test('importance decides which steps show their code', () => {
    const markdown = renderCodeFlow({
      summary: 'Tainted input reaches the query',
      threads: [{
        message: undefined,
        steps: [
          step({ importance: 'essential', kinds: ['source', 'taint'], message: 'Read from the request.' }),
          step({ importance: 'unimportant', message: 'Passed along.' }),
          step({ kinds: ['sink'] }),
        ],
      }],
    });
    assert.equal(markdown, [
      '<details>\n<summary>Tainted input reaches the query (3 steps)</summary>',
      '**1.** ❗ **Key step** *source, taint* — Read from the request.',
      PERMALINK,
      '**2.** [src/a.ts lines 3-5](' + PERMALINK + ') — Passed along.',
      '**3.** *sink*',
      PERMALINK,
      '</details>',
    ].join('\n\n'));
    assertSelfContained(markdown);
  });

  test('a location without lines is linked, because GitHub would show no code for it', () => {
    const source = { ...SOURCE, label: 'src/a.ts', hasLines: false };
    assert.match(renderCodeFlow({ summary: undefined, threads: [{ message: undefined, steps: [step({ source })] }] }),
      /<summary>Code flow \(1 step\)<\/summary>\n\n\*\*1\.\*\* \[src\/a\.ts\]\(/);
  });

  test('several threads are told apart, and steps are counted across them', () => {
    const steps = [step({ source: undefined, message: 'Locks.' })];
    assert.equal(renderCodeFlow({ summary: 'Deadlock', threads: [{ message: 'writer', steps }, { message: undefined, steps }] }),
      '<details>\n<summary>Deadlock (2 steps)</summary>\n\n**Thread 1**: writer\n\n**1.** Locks.\n\n**Thread 2**\n\n**1.** Locks.\n\n</details>');
  });
});

describe('stack', () => {
  test('frames are a linked outline with their arguments, never a bare permalink', () => {
    const markdown = renderStack({
      summary: 'NullReferenceException in processOrder',
      frames: [
        { functionName: 'processOrder', parameters: ['id=7', '`x`'], module: 'orders', source: SOURCE },
        { functionName: 'main', parameters: undefined, module: undefined, source: undefined },
        { functionName: undefined, parameters: undefined, module: undefined, source: SOURCE },
        { functionName: undefined, parameters: undefined, module: undefined, source: undefined },
      ],
    });
    assert.equal(markdown, '<details>\n<summary>NullReferenceException in processOrder, 4 frames deep</summary>\n\n'
      + `1. [\`\`processOrder(id=7, \`x\`)\`\`](${PERMALINK}) (\`orders\`)\n2. \`main\`\n3. [src/a.ts lines 3-5](${PERMALINK})\n4. unknown frame\n\n</details>`);
    assertSelfContained(markdown);
  });
});

describe('graph', () => {
  const graph: IGraph = {
    summary: 'State machine',
    nodes: [
      { id: 'a b', label: 'Say "hi" #1', children: [] },
      { id: 'end', label: undefined, children: [{ id: 'inner', label: 'Inner', children: [] }] },
    ],
    edges: [
      { id: 'e1', label: 'go|now', sourceNodeId: 'a b', targetNodeId: 'inner' },
      { id: 'e2', label: undefined, sourceNodeId: 'inner', targetNodeId: 'a b' },
    ],
    traversals: [],
  };
  const DIAGRAM = '```mermaid\nflowchart TD\n  n0["Say #34;hi#34; #35;1"]\n  subgraph n1["end"]\n    n2["Inner"]\n  end\n'
    + '  n0 -->|"go|now"| n2\n  n2 --> n0\n';

  test('nested nodes are subgraphs, and producer text is only ever a quoted label', () => {
    const markdown = renderGraph(graph);
    assert.equal(markdown, `<details>\n<summary>State machine</summary>\n\n${DIAGRAM}\`\`\`\n\n</details>`);
    assertSelfContained(markdown);
  });

  test('a traversal highlights its edges and is walked with its state', () => {
    const markdown = renderGraph({
      ...graph,
      traversals: [{
        description: 'Second pass',
        initialState: [['x', '1']],
        edges: [{ edgeId: 'e2', message: 'Adds one.', finalState: [['x', '2'], ['y', '0']] }],
      }],
    });
    assert.equal(markdown, `<details>\n<summary>State machine</summary>\n\n${DIAGRAM}  linkStyle 1 stroke:#d73a49,stroke-width:3px\n\`\`\`\n\n`
      + '**Second pass**\n\nStart: `x = 1`\n\n1. `Inner` → `Say "hi" #1` — Adds one. (`x = 2`, `y = 0`)\n\n</details>');
  });

  test('each of several traversals has its own diagram', () => {
    const walk = (edgeId: string) => ({ description: undefined, initialState: [], edges: [{ edgeId, message: undefined, finalState: [] }] });
    const markdown = renderGraph({ ...graph, traversals: [walk('e1'), walk('e2')] });
    assert.deepEqual(markdown.match(/linkStyle \d/g), ['linkStyle 0', 'linkStyle 1']);
  });

  test('a graph whose ids do not resolve is refused, not drawn incompletely', () => {
    assert.equal(graphProblem(graph), null);
    const dangling: IGraph = { ...graph, edges: [{ id: 'e', label: undefined, sourceNodeId: 'inner', targetNodeId: 'gone' }] };
    assert.equal(graphProblem(dangling), 'edge "e" names the node "gone", which the graph does not have');
    assert.throws(() => renderGraph(dangling), /names the node "gone"/);
    assert.match(graphProblem({ ...graph, nodes: [...graph.nodes, { id: 'inner', label: undefined, children: [] }] }) ?? '', /two nodes have the id "inner"/);
    assert.match(graphProblem({ ...graph, edges: [...graph.edges, ...graph.edges] }) ?? '', /two edges have the id "e1"/);
    assert.match(graphProblem({ ...graph, traversals: [{ description: undefined, initialState: [], edges: [{ edgeId: 'zz', message: undefined, finalState: [] }] }] }) ?? '', /follows the edge "zz"/);
  });
});
