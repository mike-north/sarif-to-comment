/**
 * The code flow component (private internal module).
 *
 * How data reached a finding: the ordered steps of a SARIF `codeFlow`, from
 * source to sink. Its steps usually lie all over the repository, so it is
 * composed into the review body, never anchored inline. The code is the point
 * of a step, so a step is shown as a figure: a permalink with a line range
 * alone in its paragraph, which GitHub expands into the lines themselves.
 * The producer's `importance` decides which steps earn one.
 *
 * Rendering:
 *
 *   flow   = disclosure of summary " (" N " steps)" holding threads joined by blank lines
 *   thread = [ "**Thread " n "**" [ ": " message ] "\n\n" ] steps    (heading only with several threads)
 *   step   = "**" n ".**" [ " ❗ **Key step**" ] [ " *" kinds "*" ] [ " " link ] [ " — " message ] [ "\n\n" url ]
 *   link   = "[" label "](" url ")"      (a step without a figure)
 *
 *   importance   figure                 marked as a key step
 *   essential    yes                    yes
 *   important    yes                    no        (SARIF's default)
 *   unimportant  no, a link instead     no
 *
 * A whole-file location has no lines for GitHub to expand, so it is always a
 * link. The component shows the producer's kinds (source, sanitizer, sink,
 * acquire, release, …) and does not judge whether they make sense together.
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.36 codeFlow, 3.37 threadFlow, 3.38 threadFlowLocation)
 * @see https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-a-permanent-link-to-a-code-snippet
 */

import { renderDisclosure } from './disclosure.cjs';
import { escapePlainInline } from './markdown.cjs';

/** A place in the repository at the analyzed commit. */
export interface ISourceReference {
  /** How a link names it, as plain text: a path, with its lines when it has any. */
  readonly label: string;
  /** Its exact-revision permalink (src/github-urls.cts, blobUrl). */
  readonly url: string;
  /** Whether the permalink selects lines, without which GitHub shows no figure. */
  readonly hasLines: boolean;
}

/** One step of a flow. */
export interface ICodeFlowStep {
  readonly importance: 'essential' | 'important' | 'unimportant';
  /** The step's roles, as the producer names them. */
  readonly kinds: readonly string[];
  /** What happens at the step, as Markdown. */
  readonly message: string | undefined;
  readonly source: ISourceReference | undefined;
}

/** The steps of one thread of execution. */
export interface ICodeFlowThread {
  /** What the thread is, as Markdown. */
  readonly message: string | undefined;
  readonly steps: readonly ICodeFlowStep[];
}

/** One code flow; most have a single thread. */
export interface ICodeFlow {
  /** What the flow shows, as plain text, such as "Tainted input reaches the query". */
  readonly summary: string | undefined;
  readonly threads: readonly ICodeFlowThread[];
}

/** "1 step", "5 steps". */
function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

/** One step: its number, role, place and commentary, then its figure if it has one. */
function renderStep(step: ICodeFlowStep, number: number): string {
  const { source } = step;
  const figure = source?.hasLines === true && step.importance !== 'unimportant' ? source.url : undefined;
  const parts = [`**${String(number)}.**`];
  if (step.importance === 'essential') parts.push('❗ **Key step**');
  if (step.kinds.length > 0) parts.push(`*${step.kinds.map(escapePlainInline).join(', ')}*`);
  if (source !== undefined && figure === undefined) parts.push(`[${escapePlainInline(source.label)}](${source.url})`);
  if (step.message !== undefined) parts.push(parts.length === 1 ? step.message : `— ${step.message}`);
  return `${parts.join(' ')}${figure === undefined ? '' : `\n\n${figure}`}`;
}

/** One code flow, collapsed (see the module documentation). */
export function renderCodeFlow({ summary, threads }: ICodeFlow): string {
  const total = threads.reduce((sum, thread) => sum + thread.steps.length, 0);
  const rendered = threads.map((thread, i) => {
    const heading = threads.length === 1 ? [] : [`**Thread ${String(i + 1)}**${thread.message === undefined ? '' : `: ${thread.message}`}`];
    return [...heading, ...thread.steps.map((step, k) => renderStep(step, k + 1))].join('\n\n');
  });
  return renderDisclosure(`${summary ?? 'Code flow'} (${counted(total, 'step')})`, rendered.join('\n\n'));
}
