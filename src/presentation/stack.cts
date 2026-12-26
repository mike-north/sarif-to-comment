/**
 * The stack component (private internal module).
 *
 * How execution arrived at a finding: the frames of a SARIF `stack`, in the
 * producer's order. Most frames are only passed through, so the shape of the
 * chain is the point rather than the code: frames are a linked outline and
 * never figures.
 *
 * Rendering:
 *
 *   stack = disclosure of summary ", " N " frames deep" holding frames joined by "\n"
 *   frame = n ". " ( "[" call "](" url ")" | call ) [ " (" code span of module ")" ]
 *   call  = code span of function name [ "(" arguments joined by ", " ")" ]
 *         | location label             (a frame that names no function)
 *         | "unknown frame"            (a frame with neither)
 *
 * @see https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/sarif-v2.1.0-errata01-os-complete.html (3.44 stack, 3.45 stackFrame)
 */

import type { ISourceReference } from './code-flow.cjs';
import { renderDisclosure } from './disclosure.cjs';
import { codeSpan, escapePlainInline } from './markdown.cjs';

/** One frame of a stack. */
export interface IStackFrame {
  readonly functionName: string | undefined;
  /** The argument values, when the frame carries them (SARIF `parameters`). */
  readonly parameters: readonly string[] | undefined;
  readonly module: string | undefined;
  readonly source: ISourceReference | undefined;
}

/** One call stack. */
export interface IStack {
  /** What the stack shows, as plain text, such as "NullReferenceException in processOrder". */
  readonly summary: string | undefined;
  readonly frames: readonly IStackFrame[];
}

function renderFrame({ functionName, parameters, module, source }: IStackFrame, number: number): string {
  const call = functionName !== undefined
    ? codeSpan(parameters === undefined ? functionName : `${functionName}(${parameters.join(', ')})`)
    : source === undefined ? 'unknown frame' : escapePlainInline(source.label);
  return `${String(number)}. ${source === undefined ? call : `[${call}](${source.url})`}${module === undefined ? '' : ` (${codeSpan(module)})`}`;
}

/** One stack, collapsed (see the module documentation). */
export function renderStack({ summary, frames }: IStack): string {
  const depth = `${String(frames.length)} ${frames.length === 1 ? 'frame' : 'frames'} deep`;
  return renderDisclosure(`${summary ?? 'Call stack'}, ${depth}`, frames.map((frame, i) => renderFrame(frame, i + 1)).join('\n'));
}
