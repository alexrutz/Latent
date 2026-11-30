import type { ApiWorkflow, ApiWorkflowNode, WidgetValue } from './comfyTypes.js';
import type { ParamValues } from './paramTypes.js';

/**
 * A workflow's own control panel: AusBoss's Workflow Switches, kept as Latent
 * controls.
 *
 * In the editor a switch panel is a card of named switches — "Edit a picture",
 * "Upscale the result", "Size: 4 MP | 8 MP | 16 MP" — and flipping one does two
 * kinds of thing: it bypasses or brings back nodes, and it writes values into
 * other nodes' widgets (a step count, an expression, a model file). It is the
 * whole interface the workflow's author built, and none of it exists on
 * ComfyUI's server: the node has no inputs and no outputs and never runs.
 *
 * So the import reads each panel into a node of its own in the converted graph
 * — `SWITCHES_CLASS`, never sent to ComfyUI — whose inputs are the switches'
 * states as they were saved, and whose `_meta` holds what each switch does,
 * already resolved into the converted graph's node ids. Its inputs become form
 * fields like any other node's, and on the way to ComfyUI every switch that
 * differs from how it was saved does what flipping it in the editor does:
 * the switches you did not touch leave the workflow as its author saved it.
 *
 * "Differs from how it was saved" rather than "is on" because that is how the
 * panel behaves. Flipping a switch applies its effects once, at that moment;
 * two switches that write the same widget are not reconciled, the later click
 * wins. Replaying every switch's state on every run would turn "Edit a picture"
 * on and "Upscale a photo" off into a fight over the same widget that the
 * editor never has.
 */

/** The converted node that holds a panel. Never submitted. */
export const SWITCHES_CLASS = 'Latent.WorkflowSwitches';

/** One value a switch writes: `input` of node `node`, in the converted graph. */
export interface SwitchEffect {
  node: string;
  input: string;
  value: WidgetValue;
}

export interface SwitchItem {
  title: string;
  /** Nodes on while the switch is on, bypassed while it is off. */
  nodes: string[];
  /** Nodes bypassed while the switch is on, on while it is off. */
  nodesOff: string[];
  /** Written when the switch is turned on. */
  on: SwitchEffect[];
  /** Written when the switch is turned off. */
  off: SwitchEffect[];
}

export interface SwitchPanel {
  /** The panel's name, as its node was titled. */
  title: string;
  /** One of the switches is on at a time: a choice rather than toggles. */
  exclusive: boolean;
  items: SwitchItem[];
}

/** The input a choice panel's selection is kept under. */
export const CHOICE_INPUT = 'choice';

export function isSwitchNode(node: ApiWorkflowNode | undefined): boolean {
  return node?.class_type === SWITCHES_CLASS;
}

export function switchPanelOf(node: ApiWorkflowNode | undefined): SwitchPanel | null {
  if (!isSwitchNode(node)) return null;
  const panel = (node!._meta as { switches?: SwitchPanel } | undefined)?.switches;
  return panel && Array.isArray(panel.items) ? panel : null;
}

/** "Workflow Switches - Size" is "Size" on a form that is all switches already. */
export function panelLabel(panel: SwitchPanel): string {
  return panel.title.replace(/^workflow switches\s*[-–—:·]\s*/i, '').trim() || panel.title;
}

/**
 * The switches a set of form values has moved from where they were saved, in
 * the order the panel lists them, each with the way it went.
 */
export function switchChanges(
  graph: ApiWorkflow,
  values: ParamValues,
): { item: SwitchItem; on: boolean }[] {
  const changes: { item: SwitchItem; on: boolean }[] = [];
  for (const [nodeId, node] of Object.entries(graph)) {
    const panel = switchPanelOf(node);
    if (!panel) continue;
    const saved = node.inputs ?? {};

    if (panel.exclusive) {
      const id = `${nodeId}.${CHOICE_INPUT}`;
      const before = saved[CHOICE_INPUT];
      const now = id in values ? values[id] : before;
      if (now === before) continue;
      // What was chosen goes off, then what is chosen comes on — the order
      // the panel does it in, so a value both write ends as the new one's.
      const previous = panel.items.find((item) => item.title === before);
      const next = panel.items.find((item) => item.title === now);
      if (previous) changes.push({ item: previous, on: false });
      if (next) changes.push({ item: next, on: true });
      continue;
    }

    for (const item of panel.items) {
      const id = `${nodeId}.${item.title}`;
      const before = saved[item.title] === true;
      const now = id in values ? values[id] === true : before;
      if (now !== before) changes.push({ item, on: now });
    }
  }
  return changes;
}

/**
 * Write what the moved switches write, and take the panels out of the graph.
 *
 * Called on the graph about to go to ComfyUI, after the form's own values are
 * in it: a switch is the more deliberate of the two, and it wins.
 */
export function applySwitchValues(
  workflow: ApiWorkflow,
  values: ParamValues,
  /** The graph as stored, whose panels say how each switch was saved. */
  saved: ApiWorkflow = workflow,
): ApiWorkflow {
  const changes = switchChanges(saved, values);
  for (const { item, on } of changes) {
    for (const effect of on ? item.on : item.off) {
      const node = workflow[effect.node];
      if (node?.inputs) node.inputs[effect.input] = effect.value;
    }
  }
  for (const [nodeId, node] of Object.entries(workflow)) {
    if (isSwitchNode(node)) delete workflow[nodeId];
  }
  return workflow;
}

/**
 * The nodes the moved switches bypass (`true`) or bring back (`false`).
 *
 * Read by `bypassedNodes`, so the form, the workflow view and the run all
 * agree about what a switch has left out.
 */
export function switchBypass(graph: ApiWorkflow, values: ParamValues): Map<string, boolean> {
  const decided = new Map<string, boolean>();
  for (const { item, on } of switchChanges(graph, values)) {
    for (const nodeId of item.nodes) decided.set(nodeId, !on);
    for (const nodeId of item.nodesOff) decided.set(nodeId, on);
  }
  return decided;
}
