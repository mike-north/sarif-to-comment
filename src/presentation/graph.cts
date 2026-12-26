/**
 * The graph component (private internal module).
 *
 * A SARIF `graph` as a Mermaid flowchart, which GitHub draws itself: nodes
 * become nodes, nested nodes subgraphs, and edges labelled arrows. The result
 * is an ordinary fenced `mermaid` block, exactly what a producer that writes
 * its own Mermaid would put in a message.
 *
 * A traversal is a walk along the graph's edges that may carry state. It is
 * drawn by highlighting its edges, followed by the walk step by step. With
 * several traversals each gets its own diagram, because highlights sharing
 * one diagram could not be told apart.
 *
 * Rendering:
 *
 *   graph   = disclosure of summary holding diagram, or each traversal's diagram and walk
 *   diagram = fence "mermaid\nflowchart TD\n" nodes edges [ "  linkStyle " i,… " stroke:#d73a49,stroke-width:3px\n" ] fence
 *   node    = id '["' label '"]' | 'subgraph ' id '["' label '"]' nodes "end"
 *   edge    = id " --> " id | id ' -->|"' label '"| ' id
 *   walk    = [ "**" description "**\n\n" ] [ "Start: " state "\n\n" ] { n ". " from " → " to [ " — " message ] [ " (" state ")" ] "\n" }
 *   state   = code spans of name " = " value, joined by ", "
 *
 * Producer ids are never written into the diagram: nodes are n0, n1, … in
 * document order and producer text appears only inside quoted labels, so no
 * id or label can be read as Mermaid syntax.
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.39 graph, 3.42 graphTraversal)
 * @see https://mermaid.js.org/syntax/flowchart.html
 * @see https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams
 */

import { renderDisclosure } from './disclosure.cjs';
import { codeSpan, fenced } from './markdown.cjs';

/** A node, holding any nodes nested in it. */
export interface IGraphNode {
  readonly id: string;
  /** Its label as plain text; its id is shown when it has none. */
  readonly label: string | undefined;
  readonly children: readonly IGraphNode[];
}

/** A directed edge between two nodes at any depth. */
export interface IGraphEdge {
  readonly id: string;
  readonly label: string | undefined;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
}

/** Named values at one point of a walk, in the order they are shown. */
export type GraphState = readonly (readonly [name: string, value: string])[];

/** One edge followed by a traversal. */
export interface IEdgeTraversal {
  readonly edgeId: string;
  /** What happens on this edge, as Markdown. */
  readonly message: string | undefined;
  /** The state after the edge. */
  readonly finalState: GraphState;
}

/** A walk along the graph's edges. */
export interface IGraphTraversal {
  /** What the walk shows, as inline Markdown. */
  readonly description: string | undefined;
  readonly initialState: GraphState;
  readonly edges: readonly IEdgeTraversal[];
}

/** One graph and the walks along it. */
export interface IGraph {
  /** What the graph shows, as plain text. */
  readonly summary: string | undefined;
  readonly nodes: readonly IGraphNode[];
  readonly edges: readonly IGraphEdge[];
  readonly traversals: readonly IGraphTraversal[];
}

/** Characters that could end a quoted Mermaid label, start markup in it, or start a Mermaid entity. */
const MERMAID_SPECIAL = /["#&<>`\\]/g;

/** Plain text as a quoted Mermaid label. */
function mermaidLabel(text: string): string {
  return `"${text.replace(/\s*[\r\n]\s*/g, ' ').replace(MERMAID_SPECIAL, (c) => `#${String(c.charCodeAt(0))};`)}"`;
}

/** Every node of a forest, each before the nodes nested in it. */
function flatten(nodes: readonly IGraphNode[]): IGraphNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

/** What makes a graph impossible to draw, or null: ids that repeat or that name nothing. */
export function graphProblem({ nodes, edges, traversals }: IGraph): string | null {
  const nodeIds = new Set<string>();
  for (const { id } of flatten(nodes)) {
    if (nodeIds.has(id)) return `two nodes have the id ${JSON.stringify(id)}`;
    nodeIds.add(id);
  }
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) return `two edges have the id ${JSON.stringify(edge.id)}`;
    edgeIds.add(edge.id);
    for (const end of [edge.sourceNodeId, edge.targetNodeId]) {
      if (!nodeIds.has(end)) return `edge ${JSON.stringify(edge.id)} names the node ${JSON.stringify(end)}, which the graph does not have`;
    }
  }
  for (const { edgeId } of traversals.flatMap((traversal) => traversal.edges)) {
    if (!edgeIds.has(edgeId)) return `a traversal follows the edge ${JSON.stringify(edgeId)}, which the graph does not have`;
  }
  return null;
}

/** A value the graph's own checks guarantee is present. */
function known<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`internal error: ${what} is not in the graph`);
  return value;
}

function renderNodes(nodes: readonly IGraphNode[], names: ReadonlyMap<string, string>, indent: string): string[] {
  return nodes.flatMap((node) => {
    const declared = `${known(names.get(node.id), 'a node')}[${mermaidLabel(node.label ?? node.id)}]`;
    if (node.children.length === 0) return [`${indent}${declared}`];
    return [`${indent}subgraph ${declared}`, ...renderNodes(node.children, names, `${indent}  `), `${indent}end`];
  });
}

/** The Mermaid block, with the edges `walked` follows highlighted. */
function renderDiagram(graph: IGraph, walked: IGraphTraversal | undefined): string {
  const names = new Map(flatten(graph.nodes).map((node, i) => [node.id, `n${String(i)}`]));
  const followed = new Set(walked?.edges.map((edge) => edge.edgeId));
  const highlighted = graph.edges.flatMap((edge, i) => (followed.has(edge.id) ? [String(i)] : []));
  const lines = [
    'flowchart TD',
    ...renderNodes(graph.nodes, names, '  '),
    ...graph.edges.map((edge) => `  ${known(names.get(edge.sourceNodeId), 'an edge source')} -->${edge.label === undefined || edge.label === '' ? '' : `|${mermaidLabel(edge.label)}|`} ${known(names.get(edge.targetNodeId), 'an edge target')}`),
    ...(highlighted.length === 0 ? [] : [`  linkStyle ${highlighted.join(',')} stroke:#d73a49,stroke-width:3px`]),
  ];
  return fenced(lines.join('\n'), 'mermaid');
}

function renderState(state: GraphState): string {
  return state.map(([name, value]) => codeSpan(`${name} = ${value}`)).join(', ');
}

/** The walk in words: where it starts, then each edge it follows. */
function renderWalk(graph: IGraph, walk: IGraphTraversal): string {
  const labels = new Map(flatten(graph.nodes).map((node) => [node.id, codeSpan(node.label ?? node.id)]));
  const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
  const steps = walk.edges.map(({ edgeId, message, finalState }, i) => {
    const edge = known(edges.get(edgeId), 'a followed edge');
    const ends = `${known(labels.get(edge.sourceNodeId), 'an edge source')} → ${known(labels.get(edge.targetNodeId), 'an edge target')}`;
    return `${String(i + 1)}. ${ends}${message === undefined ? '' : ` — ${message}`}${finalState.length === 0 ? '' : ` (${renderState(finalState)})`}`;
  });
  return [
    ...(walk.description === undefined ? [] : [`**${walk.description}**`]),
    ...(walk.initialState.length === 0 ? [] : [`Start: ${renderState(walk.initialState)}`]),
    ...(steps.length === 0 ? [] : [steps.join('\n')]),
  ].join('\n\n');
}

/** One graph, collapsed (see the module documentation). Throws for a graph {@link graphProblem} refuses. */
export function renderGraph(graph: IGraph): string {
  const problem = graphProblem(graph);
  if (problem !== null) throw new Error(`internal error: ${problem}`);
  const detail = graph.traversals.length === 0
    ? renderDiagram(graph, undefined)
    : graph.traversals.map((walk) => [renderDiagram(graph, walk), renderWalk(graph, walk)].filter((part) => part !== '').join('\n\n')).join('\n\n');
  return renderDisclosure(graph.summary ?? 'Graph', detail);
}
