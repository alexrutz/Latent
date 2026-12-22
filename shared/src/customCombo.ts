import type { ApiWorkflow, ApiWorkflowNode, NodeInputValue } from './comfyTypes.js';
import { isNodeLink } from './paramSchema.js';

/**
 * ComfyUI's Custom Combo: a dropdown whose choices the workflow's author typed.
 *
 * `/object_info` declares it with one `choice` and no choices, because they are
 * on the node itself, as `option1`, `option2` and on. It hands out the choice
 * and, on a second output, the *position* of that choice in the list — and the
 * position is not worked out where the node runs. ComfyUI's page does it and
 * sends it along as `index`. Sent without one, every choice is the first.
 */
export const CUSTOM_COMBO_CLASS = 'CustomCombo';

const OPTION = /^option(\d+)$/;

/** Everything on the node but the choice itself is the page's business. */
export function isCustomComboInternal(classType: string, inputName: string): boolean {
  return classType === CUSTOM_COMBO_CLASS && inputName !== 'choice';
}

/** What the author typed, in order, blanks and all: a position counts those. */
function optionsOf(node: ApiWorkflowNode): string[] {
  return Object.entries(node.inputs ?? {})
    .map(([name, value]) => ({ at: Number(OPTION.exec(name)?.[1] ?? 0), value }))
    .filter(({ at, value }) => at > 0 && !isNodeLink(value))
    .sort((a, b) => a.at - b.at)
    .map(({ value }) => String(value ?? ''));
}

/** The choices to offer, or null for any other node. */
export function customComboChoices(node: ApiWorkflowNode): string[] | null {
  if (node.class_type !== CUSTOM_COMBO_CLASS) return null;
  return optionsOf(node).filter((option) => option !== '');
}

/**
 * The node's inputs from the editor's list of widget values, which holds the
 * choice, its position, then the options: more than the node declares, so
 * reading only what is declared lost all but the choice.
 */
export function customComboInputs(values: unknown[]): Record<string, NodeInputValue> {
  const inputs: Record<string, NodeInputValue> = {};
  values.slice(2).forEach((option, at) => {
    if (typeof option === 'string' || typeof option === 'number') {
      inputs[`option${at + 1}`] = String(option);
    }
  });
  return inputs;
}

/**
 * Work the position out again from the choice, as the page does before it
 * sends a workflow. Changes the graph in place.
 *
 * Left alone when the choice is wired in, as it is not known here, and when
 * the choice is none of the options: whatever was saved is the better guess.
 */
export function placeCustomCombos(workflow: ApiWorkflow): void {
  for (const node of Object.values(workflow)) {
    if (node.class_type !== CUSTOM_COMBO_CLASS || isNodeLink(node.inputs?.index)) continue;
    const { choice } = node.inputs;
    if (isNodeLink(choice)) continue;
    const at = optionsOf(node).indexOf(String(choice ?? ''));
    if (at >= 0) node.inputs.index = at;
  }
}
