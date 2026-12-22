import type { ApiWorkflow, NodeInputValue, ObjectInfo, WidgetValue } from './comfyTypes.js';
import { CUSTOM_COMBO_CLASS, customComboInputs } from './customCombo.js';
import { CHOICE_INPUT, SWITCHES_CLASS } from './workflowSwitches.js';
import type { SwitchEffect, SwitchItem, SwitchPanel } from './workflowSwitches.js';

/**
 * Converting ComfyUI's *editor* format into the API format Latent runs.
 *
 * The two are different files. "Export (API)" produces the flat
 * `{ nodeId: { class_type, inputs } }` graph the `/prompt` endpoint takes;
 * everything ComfyUI saves by itself — including every workflow already sitting
 * in `user/default/workflows` — is the editor's own format, which describes
 * nodes, links and a *positional* list of widget values with no field names in
 * it at all.
 *
 * Reading a folder of workflows without asking anyone to re-export them means
 * doing that mapping here: `/object_info` says which inputs a node has and in
 * what order, and the positional list is walked against it.
 */

interface UiLink {
  0: number; // link id
  1: number; // origin node id
  2: number; // origin output slot
  3: number; // target node id
  4: number; // target input slot
  5: string; // type
}

/** How a link is written inside a subgraph: an object rather than a tuple. */
interface UiLinkObject {
  id: number;
  origin_id: number;
  origin_slot: number;
  target_id: number;
  target_slot: number;
  type?: string;
}

interface UiInput {
  name: string;
  type: string;
  link: number | null;
  /** Present when a widget was converted into an input socket. */
  widget?: { name: string };
}

interface UiNode {
  id: number;
  type: string;
  title?: string;
  /** 0 normal, 2 muted, 4 bypassed. */
  mode?: number;
  inputs?: UiInput[];
  widgets_values?: unknown;
  properties?: Record<string, unknown>;
  /** Top-left on the canvas, `[x, y]` — or `{0: x, 1: y}` in older files. */
  pos?: unknown;
  /** Width and height on the canvas, in the same two shapes. */
  size?: unknown;
}

/** A group: the titled, coloured box drawn around nodes on the canvas. */
interface UiGroup {
  id?: number;
  title?: string;
  /** `[x, y, width, height]`. */
  bounding?: number[];
  color?: string;
}

/**
 * A subgraph's definition: a graph of its own, used by every node whose `type`
 * is its id. Its inputs arrive at the pseudo-node `-10` and its outputs leave
 * through `-20`, each by position in `inputs` and `outputs`.
 */
interface UiSubgraph {
  id: string;
  name?: string;
  inputs?: { name: string; type?: string }[];
  outputs?: { name: string; type?: string }[];
  nodes?: UiNode[];
  links?: (UiLink | UiLinkObject | number[])[];
}

export interface UiWorkflow {
  nodes: UiNode[];
  links?: (UiLink | number[])[];
  groups?: UiGroup[];
  definitions?: { subgraphs?: UiSubgraph[] };
  /** `linearData` is ComfyUI's App Mode: see `pinAppInputs`. */
  extra?: { linearData?: { inputs?: unknown[] } } & Record<string, unknown>;
  /** The root graph's id, which App Mode's widget ids begin with. */
  id?: string;
  [key: string]: unknown;
}

/** True for a file that is ComfyUI's editor format rather than an API export. */
export function isUiWorkflow(value: unknown): value is UiWorkflow {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { nodes?: unknown };
  return Array.isArray(candidate.nodes);
}

export class UiWorkflowError extends Error {
  override name = 'UiWorkflowError';
}

/**
 * Node types that carry no work and are dropped rather than converted.
 *
 * Notes are comments; a reroute is wiring, already followed through above; a
 * primitive node is the editor's way of typing a value into somebody else's
 * widget, and by this point that value has been read from the widget itself.
 */
const DECORATIVE = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode']);

/**
 * rgthree's nodes that live only in the editor.
 *
 * They switch other nodes on and off, label things, or jump the canvas about;
 * ComfyUI's server has never heard of them, and an export leaves them out. The
 * one whose effect has to survive — the Relay that bypasses nodes when the one
 * it watches is bypassed — is read for that first (see `relayFollowers`).
 */
const EDITOR_ONLY = new Set([
  'Mute / Bypass Relay (rgthree)',
  'Mute / Bypass Repeater (rgthree)',
  'Fast Groups Bypasser (rgthree)',
  'Fast Groups Muter (rgthree)',
  'Fast Bypasser (rgthree)',
  'Fast Muter (rgthree)',
  'Fast Actions Button (rgthree)',
  'Bookmark (rgthree)',
  'Label (rgthree)',
  'Image Comparer (rgthree)',
]);
const RELAY = 'Mute / Bypass Relay (rgthree)';
const REPEATER = 'Mute / Bypass Repeater (rgthree)';

/**
 * The extra widget ComfyUI adds after a seed, which the API format has no field for.
 *
 * `increment-wrap` is offered only after a combo, which cycles through its
 * options instead of counting.
 */
const SEED_CONTROLS = new Set(['fixed', 'increment', 'decrement', 'randomize', 'increment-wrap']);

/** Where a subgraph's inputs come in, and its outputs go out. */
const SUBGRAPH_IN = -10;
const SUBGRAPH_OUT = -20;
/** Deeper than any real workflow nests; a definition that uses itself stops here. */
const MAX_NESTING = 8;

type Link = { origin: number; slot: number; target: number; targetSlot: number };

/**
 * One graph being read: the workflow itself, or one use of a subgraph.
 *
 * `prefix` is what its node ids are written with in the result — `151:` for
 * the nodes inside the subgraph node 151, the way ComfyUI's own API export
 * writes them — so two uses of one subgraph are two sets of nodes.
 */
interface Scope {
  prefix: string;
  nodes: Map<number, UiNode>;
  links: Map<number, Link>;
  /** The subgraph node this is the inside of, and the graph that node is in. */
  parent?: { scope: Scope; instance: UiNode; definition: UiSubgraph };
  /** The subgraph node, or one around it, is bypassed: so is all of this. */
  bypassed: boolean;
  depth: number;
}

/** What feeds an input: another node's output, a value, or nothing. */
type Source = { node: string; slot: number } | { value: WidgetValue } | null;

function readLinks(raw: unknown[] | undefined): Map<number, Link> {
  const links = new Map<number, Link>();
  for (const entry of raw ?? []) {
    if (Array.isArray(entry)) {
      const [id, origin, slot, target, targetSlot] = entry as number[];
      if (typeof id === 'number') {
        links.set(id, { origin: origin!, slot: slot!, target: target!, targetSlot: targetSlot! });
      }
    } else if (entry && typeof entry === 'object') {
      const link = entry as UiLinkObject;
      if (typeof link.id === 'number') {
        links.set(link.id, {
          origin: link.origin_id,
          slot: link.origin_slot,
          target: link.target_id,
          targetSlot: link.target_slot,
        });
      }
    }
  }
  return links;
}

/**
 * Turn an editor-format workflow into the API format.
 *
 * Throws rather than guessing when a node's type is unknown to this ComfyUI:
 * a graph with a silently dropped node produces a confusing failure at submit
 * time, and "this workflow needs a node you do not have" is a far better thing
 * to be told while importing.
 *
 * Subgraphs are opened up, as ComfyUI's own API export does: a subgraph node
 * is replaced by the nodes inside it, wired straight to whatever the subgraph
 * node was wired to, and a value typed into one of its widgets is handed to
 * the input inside that it stands for.
 */
export function uiToApiWorkflow(ui: UiWorkflow, objectInfo: ObjectInfo): ApiWorkflow {
  const definitions = new Map<string, UiSubgraph>();
  for (const definition of ui.definitions?.subgraphs ?? []) {
    if (definition && typeof definition.id === 'string') definitions.set(definition.id, definition);
  }

  const scopeOf = (
    nodes: UiNode[],
    links: unknown[] | undefined,
    prefix: string,
    bypassed: boolean,
    depth: number,
    parent?: Scope['parent'],
  ): Scope => ({
    prefix,
    nodes: new Map(nodes.map((node) => [node.id, node])),
    links: readLinks(links),
    parent,
    bypassed,
    depth,
  });

  const root = scopeOf(ui.nodes, ui.links as unknown[] | undefined, '', false, 0);
  /** The inside of each subgraph node, by the subgraph node's full id. */
  const insides = new Map<string, Scope>();
  const scopes: Scope[] = [];
  const open = (scope: Scope): void => {
    scopes.push(scope);
    for (const node of scope.nodes.values()) {
      const definition = definitions.get(node.type);
      // A muted subgraph node is switched off, inside and all.
      if (!definition || node.mode === 2) continue;
      if (scope.depth >= MAX_NESTING) {
        throw new UiWorkflowError(
          `The subgraph "${definition.name ?? node.type}" contains itself.`,
        );
      }
      const inside = scopeOf(
        definition.nodes ?? [],
        definition.links as unknown[] | undefined,
        `${scope.prefix}${node.id}:`,
        scope.bypassed || node.mode === 4,
        scope.depth + 1,
        { scope, instance: node, definition },
      );
      insides.set(`${scope.prefix}${node.id}`, inside);
      open(inside);
    }
  };
  open(root);

  const resolveLink = (scope: Scope, linkId: number, depth = 0): Source => {
    const link = scope.links.get(linkId);
    if (!link || depth > 64) return null;
    if (link.origin === SUBGRAPH_IN) return resolveBoundary(scope, link.slot, depth + 1);
    return resolveOutput(scope, link.origin, link.slot, depth + 1);
  };

  /**
   * What a node's output really is.
   *
   * Reroutes are wiring, not work, and are followed back; a subgraph node's
   * output is whatever inside it reaches that output. A muted node gives
   * nothing, and a primitive node is not a connection at all — it is the
   * editor's way of typing one value into other nodes' widgets, and it writes
   * that value into each of them, so the widget's own entry is the value.
   */
  const resolveOutput = (scope: Scope, nodeId: number, slot: number, depth: number): Source => {
    const node = scope.nodes.get(nodeId);
    if (!node || node.mode === 2) return null;
    if (node.type === 'Reroute') {
      const upstream = node.inputs?.[0]?.link;
      return upstream === null || upstream === undefined
        ? null
        : resolveLink(scope, upstream, depth);
    }
    if (node.type === 'PrimitiveNode' || EDITOR_ONLY.has(node.type)) return null;
    const inside = insides.get(`${scope.prefix}${nodeId}`);
    if (inside) {
      for (const [id, link] of inside.links) {
        if (link.target === SUBGRAPH_OUT && link.targetSlot === slot) {
          return resolveLink(inside, id, depth);
        }
      }
      return null;
    }
    return { node: `${scope.prefix}${nodeId}`, slot };
  };

  /**
   * What arrives at a subgraph's input: whatever the subgraph node is wired to
   * there, or else the value in the subgraph node's own widget for it.
   *
   * The widget values are listed in the order of the subgraph node's widget
   * inputs. Only a widget that is not wired reads one.
   */
  const resolveBoundary = (scope: Scope, index: number, depth: number): Source => {
    const parent = scope.parent;
    if (!parent) return null;
    const declared = parent.definition.inputs?.[index];
    const inputs = parent.instance.inputs ?? [];
    const input =
      (declared && inputs.find((candidate) => candidate.name === declared.name)) ?? inputs[index];
    if (!input) return null;
    if (input.link !== null && input.link !== undefined) {
      const wired = resolveLink(parent.scope, input.link, depth);
      if (wired) return wired;
    }
    if (input.widget) {
      const values = parent.instance.widgets_values;
      const at = inputs.filter((candidate) => candidate.widget).indexOf(input);
      const value = Array.isArray(values) ? values[at] : undefined;
      if (isWidgetValue(value)) return { value };
    }
    return null;
  };

  const api: ApiWorkflow = {};
  const missing = new Set<string>();

  for (const scope of scopes) {
    for (const node of scope.nodes.values()) {
      /*
       * A muted node is switched off in the editor and produces nothing, so it
       * is left out, and so is every link from it (see `resolveOutput`).
       *
       * A bypassed one is kept, marked. ComfyUI's own API export drops it and
       * rewires around it, which bakes the bypass in: from a phone it could never
       * be switched back on. Kept, it arrives with its Bypass switch on, and is
       * cut out on the way to ComfyUI for as long as that stays so.
       */
      if (node.mode === 2) continue;
      if (DECORATIVE.has(node.type) || EDITOR_ONLY.has(node.type)) continue;
      // Its inside is converted in its own scope; the node itself is only a frame.
      if (definitions.has(node.type)) continue;

      const definition = objectInfo[node.type];
      if (!definition) {
        missing.add(node.type);
        continue;
      }
      /*
       * A node with no outputs that is not an output node can never run:
       * ComfyUI only executes what an output needs. Packs register their
       * callouts, notes and switch panels this way so the editor can draw
       * them; converted, they were a form full of note text.
       */
      if ((definition.output ?? []).length === 0 && definition.output_node !== true) continue;

      const inputs: Record<string, NodeInputValue> = {};
      const connected = new Set<string>();
      /** Values a subgraph node's widgets hand to the inputs inside it. */
      const handed: Record<string, WidgetValue> = {};

      for (const input of node.inputs ?? []) {
        if (input.link === null || input.link === undefined) continue;
        const source = resolveLink(scope, input.link);
        if (!source) continue;
        if ('value' in source) {
          handed[input.name] = source.value;
          continue;
        }
        inputs[input.name] = [source.node, source.slot];
        connected.add(input.name);
      }

      assignWidgets(node, definition, inputs, connected);
      Object.assign(inputs, handed);

      const id = `${scope.prefix}${node.id}`;
      api[id] = {
        class_type: node.type,
        inputs,
        _meta: {
          title: node.title ?? definition.display_name ?? node.type,
          ...(node.mode === 4 || scope.bypassed ? { bypassed: true } : {}),
          ...(Object.keys(handed).length > 0 ? { promoted: Object.keys(handed) } : {}),
        },
      };
    }
  }

  if (missing.size > 0) {
    throw new UiWorkflowError(
      `This workflow uses nodes this ComfyUI does not have: ${[...missing].join(', ')}`,
    );
  }
  if (Object.keys(api).length === 0) {
    throw new UiWorkflowError('That workflow has no runnable nodes in it.');
  }

  for (const scope of scopes) relayFollowers(scope, api, resolveLink);
  for (const scope of scopes) switchPanels(scope, api, insides);
  placeInGroups(ui, root, api);
  pinAppInputs(ui, root, insides, api);

  /*
   * A graph with nothing that saves or previews an image produces no output at
   * all, and ComfyUI rejects it. Catching that here means the message names the
   * problem instead of arriving as a validation error at the first submit.
   */
  const produces = Object.values(api).some(
    (node) => objectInfo[node.class_type]?.output_node === true,
  );
  if (!produces) {
    throw new UiWorkflowError('That workflow has no output node — nothing in it saves an image.');
  }

  return api;
}

/** A point or a size as ComfyUI writes it: `[a, b]`, or `{0: a, 1: b}` in older files. */
function pair(value: unknown): [number, number] | null {
  const raw = value as Record<number, unknown> | null | undefined;
  const a = Number(raw?.[0]);
  const b = Number(raw?.[1]);
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

/**
 * Sections, from the groups drawn around nodes on the canvas.
 *
 * A big workflow is already organised — by its author, in ComfyUI, into boxes
 * called "Upscale", "Face fix", "LoRAs". That is the structure a long form
 * needs, and it was thrown away on import. Each node now remembers the group it
 * sits in, and where it sits, and the form is built from those.
 *
 * A node is in the smallest group that contains its middle — a group inside a
 * group is the more specific of the two. Everything inside a subgraph is in the
 * group its subgraph node sits in, since the inside has no place on the canvas
 * the form could follow. Groups are numbered as the canvas reads: top to
 * bottom, and left to right along a row of them.
 */
function placeInGroups(ui: UiWorkflow, root: Scope, api: ApiWorkflow): void {
  const groups = (ui.groups ?? [])
    .map((group, index) => {
      const box = group?.bounding;
      if (!Array.isArray(box) || box.length < 4 || !box.slice(0, 4).every(Number.isFinite)) {
        return null;
      }
      const [x, y, width, height] = box as [number, number, number, number];
      return {
        id: `group-${group.id ?? index}`,
        title: String(group.title ?? '').trim() || 'Group',
        ...(typeof group.color === 'string' && group.color ? { color: group.color } : {}),
        x,
        y,
        width,
        height,
      };
    })
    .filter((group): group is NonNullable<typeof group> => group !== null);

  // Reading order: rows of groups whose tops are close, each row left to right.
  const ROW = 120;
  const ordered = [...groups].sort((a, b) => (Math.abs(a.y - b.y) <= ROW ? a.x - b.x : a.y - b.y));
  const order = new Map(ordered.map((group, index) => [group.id, index]));

  for (const [id, node] of Object.entries(api)) {
    const rootId = Number(id.split(':')[0]);
    const ui = root.nodes.get(rootId);
    const pos = pair(ui?.pos);
    if (!ui || !pos) continue;
    const size = pair(ui.size) ?? [0, 0];
    const middle = [pos[0] + size[0] / 2, pos[1] + size[1] / 2];
    node._meta = { ...(node._meta ?? {}), position: pos };

    const home = groups
      .filter(
        (group) =>
          middle[0]! >= group.x &&
          middle[0]! <= group.x + group.width &&
          middle[1]! >= group.y &&
          middle[1]! <= group.y + group.height,
      )
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];
    if (home) {
      node._meta.section = {
        id: home.id,
        title: home.title,
        ...(home.color ? { color: home.color } : {}),
        order: order.get(home.id) ?? 0,
      };
    }
  }
}

/**
 * The dials chosen in ComfyUI's App Mode, pinned to the top of the form.
 *
 * App Mode is ComfyUI's own answer to "which of these dials matter": you click
 * the inputs on the canvas, in the order you want them, and the workflow keeps
 * the list in `extra.linearData.inputs` as `[node, widget]` pairs. Exactly the
 * choice a long form needs made, made where the graph is.
 *
 * The node is named three ways, depending on how new the frontend that saved
 * it was: a plain id on the canvas; a widget id, `graph:node:widget`, whose
 * graph is the workflow itself or a subgraph definition; or a node inside a
 * subgraph as `subgraph:node`. A dial on a subgraph node is the input inside
 * that its value is handed to — each of them, if it feeds several.
 */
function pinAppInputs(
  ui: UiWorkflow,
  root: Scope,
  insides: Map<string, Scope>,
  api: ApiWorkflow,
): void {
  const entries = ui.extra?.linearData?.inputs;
  if (!Array.isArray(entries)) return;

  const pin = (nodeId: string, input: string, at: number, depth = 0): void => {
    const node = api[nodeId];
    const value = node?.inputs?.[input];
    if (!node || value === undefined) return;
    /*
     * A dial wired from a constant — a Primitive Float, an INT Constant — is
     * set on that constant, so that is what gets pinned: the value the dial
     * shows lives there.
     */
    if (Array.isArray(value) && typeof value[0] === 'string') {
      const source = api[value[0]];
      const own =
        source &&
        Object.keys(source.inputs ?? {}).find((name) => {
          const candidate = source.inputs[name];
          return !Array.isArray(candidate);
        });
      if (own && depth < 4) pin(value[0], own, at, depth + 1);
      return;
    }
    const pinned = { ...(node._meta?.pinned ?? {}) };
    if (pinned[input] === undefined) pinned[input] = at;
    node._meta = { ...(node._meta ?? {}), pinned };
  };

  /** The inputs inside a subgraph node that one of its own inputs feeds. */
  const through = (
    prefix: string,
    instance: UiNode,
    name: string,
    depth = 0,
  ): [string, string][] => {
    const inside = insides.get(`${prefix}${instance.id}`);
    const definition = inside?.parent?.definition;
    if (!inside || !definition || depth > MAX_NESTING) return [];
    const index = (definition.inputs ?? []).findIndex((input) => input.name === name);
    if (index < 0) return [];
    const found: [string, string][] = [];
    for (const node of inside.nodes.values()) {
      for (const input of node.inputs ?? []) {
        if (input.link === null || input.link === undefined) continue;
        const link = inside.links.get(input.link);
        if (!link || link.origin !== SUBGRAPH_IN || link.slot !== index) continue;
        if (insides.has(`${inside.prefix}${node.id}`)) {
          found.push(...through(inside.prefix, node, input.name, depth + 1));
        } else {
          found.push([`${inside.prefix}${node.id}`, input.name]);
        }
      }
    }
    return found;
  };

  /** A node on the root canvas: itself, or what a subgraph node hands its value to. */
  const onCanvas = (nodeId: number, name: string): [string, string][] => {
    const node = root.nodes.get(nodeId);
    if (!node) return [];
    if (insides.has(String(nodeId))) {
      const handed = through('', node, name);
      if (handed.length > 0) return handed;
      /*
       * Promoted the older way: `properties.proxyWidgets` on the subgraph
       * node lists `[inner node, widget]` pairs, and the dial is that widget
       * on that node inside.
       */
      const proxies = node.properties?.proxyWidgets;
      if (Array.isArray(proxies)) {
        return proxies
          .filter((proxy): proxy is [unknown, string] => Array.isArray(proxy) && proxy[1] === name)
          .map((proxy): [string, string] => [`${nodeId}:${String(proxy[0])}`, name]);
      }
      return [];
    }
    /*
     * A Primitive node is the editor's way of typing one value into other
     * nodes' widgets, and is not converted: its dial is the widgets it feeds.
     */
    if (node.type === 'PrimitiveNode') {
      const fed: [string, string][] = [];
      for (const link of root.links.values()) {
        if (link.origin !== nodeId) continue;
        const target = root.nodes.get(link.target);
        const input = target?.inputs?.[link.targetSlot];
        if (target && input) fed.push(...onCanvas(target.id, input.widget?.name ?? input.name));
      }
      return fed;
    }
    return [[String(nodeId), name]];
  };

  /** A node inside a subgraph definition: that node in every use of it. */
  const inDefinition = (definitionId: string, nodeId: string, name: string): [string, string][] =>
    [...insides.values()]
      .filter((scope) => scope.parent?.definition.id === definitionId)
      .map((scope): [string, string] => [`${scope.prefix}${nodeId}`, name]);

  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };

  entries.forEach((entry, at) => {
    if (!Array.isArray(entry)) return;
    const [stored, named] = entry as [unknown, unknown];
    let name = typeof named === 'string' ? named : '';
    let targets: [string, string][] = [];

    if (typeof stored === 'number' || (typeof stored === 'string' && /^\d+$/.test(stored))) {
      targets = onCanvas(Number(stored), name);
    } else if (typeof stored === 'string' && stored.includes(':')) {
      const parts = stored.split(':');
      const [graph, node] = [parts[0]!, decode(parts[1] ?? '')];
      if (parts.length === 3) name = decode(parts[2]!);
      if (graph === ui.id || !ui.id) {
        targets = /^\d+$/.test(node) ? onCanvas(Number(node), name) : [];
      }
      if (targets.length === 0) targets = inDefinition(graph, node, name);
      /*
       * A graph id that is neither this workflow's nor a subgraph's.
       *
       * The workflow's own id changes when it is saved as a copy or
       * re-exported, but the App Mode list keeps the id it was made under.
       * ComfyUI then falls back to the node with that id on the canvas
       * (`appModeStore.upgradeAndValidateInput`), so Latent does too.
       */
      const known = (ui.definitions?.subgraphs ?? []).some((sub) => sub?.id === graph);
      if (targets.length === 0 && !known && /^\d+$/.test(node)) {
        targets = onCanvas(Number(node), name);
      }
      // An execution path, `10:101`: already a converted id.
      if (targets.length === 0 && parts.every((part) => /^\d+$/.test(part))) {
        targets = [[stored, name]];
      }
    }

    for (const [nodeId, input] of targets) pin(nodeId, input, at);
  });
}

/** AusBoss's switch panel: drawn in the editor, never run. See `workflowSwitches`. */
const SWITCH_PANEL = 'AUSBOSS_NODES_WorkflowSwitches';

interface AusBossSwitch {
  id?: number;
  title?: string;
  nodes?: number[];
  nodes_off?: number[];
  on?: Record<string, Record<string, unknown>>;
  off?: Record<string, Record<string, unknown>>;
}

/**
 * Each AusBoss Workflow Switches panel, as a node Latent keeps for the form.
 *
 * What a switch names — node ids, and widgets by name — is resolved here into
 * the converted graph: a subgraph node's widget becomes the inputs inside it
 * that the widget feeds, and a subgraph node switched on or off is everything
 * inside it. Its state is read off the graph as saved: a switch with nodes of
 * its own is on when they are, one without is on when what it writes is what
 * is there, and a choice is the first option that fits.
 */
function switchPanels(scope: Scope, api: ApiWorkflow, insides: Map<string, Scope>): void {
  for (const panel of scope.nodes.values()) {
    if (panel.type !== SWITCH_PANEL || panel.mode === 2) continue;
    const config = panel.properties?.ausboss_workflow_switches as
      { exclusive?: boolean; switches?: AusBossSwitch[] } | undefined;
    const switches = Array.isArray(config?.switches) ? config.switches : [];
    if (switches.length === 0) continue;

    const nodesOf = (local: number): string[] => {
      const id = `${scope.prefix}${local}`;
      if (api[id]) return [id];
      return Object.keys(api).filter((candidate) => candidate.startsWith(`${id}:`));
    };
    const effectsOf = (table: AusBossSwitch['on']): SwitchEffect[] => {
      const effects: SwitchEffect[] = [];
      for (const [local, widgets] of Object.entries(table ?? {})) {
        for (const [name, value] of Object.entries(widgets ?? {})) {
          if (!isWidgetValue(value)) continue;
          for (const target of widgetTargets(scope, Number(local), name, api, insides)) {
            effects.push({ ...target, value });
          }
        }
      }
      return effects;
    };

    const seen = new Set<string>();
    const items: SwitchItem[] = switches.map((entry, index) => {
      // Titles name the fields, so two alike would be one field.
      let title = String(entry.title ?? '').trim() || `Switch ${index + 1}`;
      while (seen.has(title)) title = `${title} (${index + 1})`;
      seen.add(title);
      return {
        title,
        nodes: (entry.nodes ?? []).flatMap(nodesOf),
        nodesOff: (entry.nodes_off ?? []).flatMap(nodesOf),
        on: effectsOf(entry.on),
        off: effectsOf(entry.off),
      };
    });

    const isOn = (ids: string[]) =>
      ids.length > 0 && ids.every((id) => api[id] && api[id]!._meta?.bypassed !== true);
    const written = (effects: SwitchEffect[]) =>
      effects.length > 0 &&
      effects.every((effect) => sameValue(api[effect.node]?.inputs?.[effect.input], effect.value));
    const savedOn = (item: SwitchItem) =>
      item.nodes.length > 0 ? isOn(item.nodes) : written(item.on);

    const exclusive = config?.exclusive === true;
    const inputs: Record<string, WidgetValue> = {};
    if (exclusive) {
      const chosen =
        items.find((item) => written(item.on) && (item.nodes.length === 0 || isOn(item.nodes))) ??
        items.find((item) => item.nodes.length > 0 && isOn(item.nodes)) ??
        items[0]!;
      inputs[CHOICE_INPUT] = chosen.title;
    } else {
      for (const item of items) inputs[item.title] = savedOn(item);
    }

    const switchesPanel: SwitchPanel = {
      title: panel.title ?? 'Workflow Switches',
      exclusive,
      items,
    };
    api[`switches-${scope.prefix.replace(/:/g, '-')}${panel.id}`] = {
      class_type: SWITCHES_CLASS,
      inputs,
      _meta: {
        title: switchesPanel.title,
        switches: switchesPanel,
      } as ApiWorkflow[string]['_meta'],
    };
  }
}

/**
 * Where a widget a switch names actually is in the converted graph.
 *
 * On an ordinary node, that widget. On a subgraph node, the inputs inside that
 * its widget of that name feeds — through any subgraphs inside that one too.
 */
function widgetTargets(
  scope: Scope,
  local: number,
  name: string,
  api: ApiWorkflow,
  insides: Map<string, Scope>,
  depth = 0,
): { node: string; input: string }[] {
  const id = `${scope.prefix}${local}`;
  const inside = insides.get(id);
  if (!inside) return api[id] ? [{ node: id, input: name }] : [];
  if (depth > MAX_NESTING) return [];

  const slot = (inside.parent?.definition.inputs ?? []).findIndex((input) => input.name === name);
  if (slot < 0) return [];
  const targets: { node: string; input: string }[] = [];
  for (const link of inside.links.values()) {
    if (link.origin !== SUBGRAPH_IN || link.slot !== slot) continue;
    const input = inside.nodes.get(link.target)?.inputs?.[link.targetSlot]?.name;
    if (!input) continue;
    targets.push(...widgetTargets(inside, link.target, input, api, insides, depth + 1));
  }
  return targets;
}

function sameValue(current: unknown, wanted: WidgetValue): boolean {
  if (typeof current === 'number' && typeof wanted === 'number') {
    return Math.abs(current - wanted) < 1e-9;
  }
  return current === wanted;
}

/**
 * rgthree's Relay, kept as what it does.
 *
 * A Relay watches the nodes wired into it; the Repeaters wired from it hold the
 * nodes wired into *them*. When everything watched is bypassed, those nodes are
 * bypassed too, and when anything watched is back on, so are they — a starting
 * picture switched off taking the guides that use it along. The Relay itself
 * only exists in the editor, so the rule is written onto each follower as
 * `_meta.followsBypass`, the nodes it follows, and `bypassedNodes` applies it.
 *
 * Only that rule is carried. A Relay set up to mute rather than bypass is read
 * as bypassing, which leaves the graph runnable where a mute would cut it.
 */
function relayFollowers(
  scope: Scope,
  api: ApiWorkflow,
  resolveLink: (scope: Scope, linkId: number) => Source,
): void {
  for (const relay of scope.nodes.values()) {
    if (relay.type !== RELAY || relay.mode === 2) continue;
    const onActive = relay.properties?.on_any_active_inputs;
    if (onActive !== undefined && onActive !== 'ACTIVE') continue;

    const watched = new Set<string>();
    for (const input of relay.inputs ?? []) {
      if (input.link === null || input.link === undefined) continue;
      const source = resolveLink(scope, input.link);
      if (source && 'node' in source && api[source.node]) watched.add(source.node);
    }
    if (watched.size === 0) continue;

    // Repeaters fed by this relay; the rest of their inputs are what they hold.
    for (const repeater of scope.nodes.values()) {
      if (repeater.type !== REPEATER || repeater.mode === 2) continue;
      const inputs = repeater.inputs ?? [];
      const fromRelay = inputs.some((input) => {
        if (input.link === null || input.link === undefined) return false;
        return scope.links.get(input.link)?.origin === relay.id;
      });
      if (!fromRelay) continue;

      for (const input of inputs) {
        if (input.link === null || input.link === undefined) continue;
        const origin = scope.links.get(input.link)?.origin;
        if (origin === undefined || origin === relay.id) continue;
        const id = `${scope.prefix}${origin}`;
        // A subgraph node held by a repeater holds everything inside it.
        const held = api[id]
          ? [id]
          : Object.keys(api).filter((candidate) => candidate.startsWith(`${id}:`));
        for (const follower of held) {
          if (watched.has(follower)) continue;
          const meta = (api[follower]!._meta ??= {});
          meta.followsBypass = [...new Set([...(meta.followsBypass ?? []), ...watched])];
        }
      }
    }
  }
}

/**
 * Walk the positional widget list against the node's declared inputs.
 *
 * The editor stores widget values as a bare array in input order, so the only
 * way to know that `20` is `steps` is to know what came before it. Two things
 * make that walk non-obvious: a seed contributes *two* entries because ComfyUI
 * puts its "after generate" control next to it, and a widget that was
 * connected to another node still has its entry.
 *
 * That second one used to be read the other way round — a connected widget
 * taken to be missing from the list — which shifted every value after it onto
 * the wrong input: `cfg` got the steps, the sampler got the cfg. The editor
 * keeps a connected widget in its widget list and saves it like any other
 * (only `serialize: false` leaves one out). A file written the other way is
 * still read correctly: the walk that accounts for the list exactly is the
 * one used, and when neither does, the editor's own layout wins.
 */
function assignWidgets(
  node: UiNode,
  definition: ObjectInfo[string],
  inputs: Record<string, NodeInputValue>,
  connected: Set<string>,
): void {
  const values = node.widgets_values;

  // Some nodes save widgets by name; nothing to walk in that case.
  if (values && !Array.isArray(values) && typeof values === 'object') {
    for (const [name, value] of Object.entries(values as Record<string, unknown>)) {
      if (!connected.has(name) && isWidgetValue(value)) inputs[name] = value;
    }
    // A required widget the node did not save — one added in a later version
    // of it — takes its declared default, or ComfyUI refuses the prompt.
    for (const [name, spec] of widgetSpecs({ required: definition.input?.required })) {
      if (name in inputs || connected.has(name)) continue;
      const fallback = declaredDefault(spec);
      if (fallback !== undefined) inputs[name] = fallback;
    }
    return;
  }
  if (!Array.isArray(values)) return;

  const specs = widgetSpecs(definition.input as InputSection | undefined);

  const withConnected = walkWidgets(specs, values, connected, true);
  const without = walkWidgets(specs, values, connected, false);
  const fits = (reading: { consumed: number; short: number }) =>
    reading.consumed === values.length && reading.short === 0;
  const chosen = !fits(withConnected) && fits(without) ? without : withConnected;
  Object.assign(inputs, chosen.assigned);
  if (node.type === CUSTOM_COMBO_CLASS) Object.assign(inputs, customComboInputs(values));

  /*
   * LoRA rows, as rgthree's Power Lora Loader and the H3 Power LoRA Stack keep
   * them: one `{ on, lora, strength }` per row in the widget list, past the
   * node's declared widgets, read on the server from inputs named `lora_1`,
   * `lora_2` and on. Not widgets in the walk's sense, so the walk leaves them,
   * and without this every row was dropped and the stack loaded nothing.
   */
  let row = 0;
  for (const value of values) {
    if (!isLoraRow(value) || connected.has(`lora_${row + 1}`)) continue;
    row += 1;
    inputs[`lora_${row}`] = { ...value };
  }
}

/** One row of a Power LoRA node: an object naming the LoRA it loads. */
function isLoraRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'lora' in value;
}

/**
 * One reading of the positional list.
 *
 * `consumed` is how much of it that reading used and `short` how many inputs
 * it ran out before; a reading fits when it uses all of it and runs out of
 * nothing.
 */
function walkWidgets(
  specs: [string, unknown][],
  values: unknown[],
  connected: Set<string>,
  connectedHaveEntries: boolean,
): { assigned: Record<string, WidgetValue>; consumed: number; short: number } {
  const assigned: Record<string, WidgetValue> = {};
  let index = 0;
  let short = 0;

  const walk = (list: [string, unknown][], prefix: string): void => {
    for (const [own, spec] of list) {
      const name = `${prefix}${own}`;
      const linked = connected.has(name);
      if (linked && !connectedHaveEntries) continue;

      /*
       * The positional list can be shorter than the node's declared widgets.
       *
       * It happens whenever a node keeps a widget its own JavaScript manages —
       * the LoRA managers and the Ollama nodes both do — and the editor stores
       * that value somewhere other than `widgets_values`. Stopping there left
       * the remaining inputs out of the graph altogether, and ComfyUI rejects a
       * prompt with a required input missing. The declared default is not
       * necessarily what the user had, but it is a value, and the alternative
       * is a workflow that cannot run at all.
       */
      if (index >= values.length) {
        short += 1;
        const fallback = declaredDefault(spec);
        if (fallback !== undefined && !linked) assigned[name] = fallback;
        continue;
      }

      const value = values[index];
      index += 1;
      // A connected widget's entry is consumed, not used: the link supplies it.
      if (!linked) {
        if (isWidgetValue(value)) assigned[name] = value;
        else {
          const fallback = declaredDefault(spec);
          if (fallback !== undefined) assigned[name] = fallback;
        }
      }

      /*
       * A choice that brings settings of its own — ComfyUI's dynamic combo, as
       * in RTX Video Super Resolution's "scale by multiplier" and its scale.
       * The editor writes the choice and then the chosen option's own widgets,
       * and ComfyUI reads them back as `resize_type` and `resize_type.scale`.
       * Skipped as not-a-widget, it shifted every value after it one input
       * along: the quality got "scale by multiplier", the strength the scale.
       */
      const chosen = dynamicOption(spec, assigned[name] ?? value);
      if (chosen) {
        walk(widgetSpecs(chosen), `${name}.`);
        continue;
      }

      /*
       * The control that follows a seed: consume it so the next widget lines up.
       *
       * Read the way ComfyUI's editor decides to draw one. A declared
       * `control_after_generate` decides, whatever its value's type: the newer
       * node API writes the starting mode there (`"fixed"`) rather than `true`,
       * and a check for `true` alone missed it, so every value after such a
       * seed was read one input late. Only an input that declares nothing
       * falls back to its name.
       */
      const options = Array.isArray(spec)
        ? (spec[1] as Record<string, unknown> | undefined)
        : undefined;
      const declared = options?.control_after_generate;
      const hasControl =
        declared !== undefined && declared !== null
          ? Boolean(declared)
          : own === 'seed' || own === 'noise_seed';
      if (
        hasControl &&
        typeof values[index] === 'string' &&
        SEED_CONTROLS.has(values[index] as string)
      ) {
        index += 1;
        // A combo with a control also gets a filter for the values it cycles
        // through, saved straight after the control.
        if (isComboSpec(spec) && typeof values[index] === 'string') index += 1;
      }
    }
  };
  walk(specs, '');

  return { assigned, consumed: index, short };
}

/** A choice from a list: the old `[options]` form or the newer `COMBO` type. */
function isComboSpec(spec: unknown): boolean {
  return Array.isArray(spec) && (Array.isArray(spec[0]) || spec[0] === 'COMBO');
}

/** ComfyUI's dynamic combo: a choice whose options each declare inputs of their own. */
const DYNAMIC_COMBO = 'COMFY_DYNAMICCOMBO_V3';

/** The inputs of the option a dynamic combo has chosen, or null for any other input. */
function dynamicOption(spec: unknown, key: unknown): InputSection | null {
  if (!Array.isArray(spec) || spec[0] !== DYNAMIC_COMBO) return null;
  const options = (spec[1] as { options?: { key?: unknown; inputs?: InputSection }[] } | undefined)
    ?.options;
  const option = options?.find((candidate) => candidate.key === key) ?? options?.[0];
  return option?.inputs ?? {};
}

type InputSection = { required?: Record<string, unknown>; optional?: Record<string, unknown> };

/** A node's (or an option's) inputs that have an entry in the widget list, in order. */
function widgetSpecs(section: InputSection | undefined): [string, unknown][] {
  return Object.entries({ ...(section?.required ?? {}), ...(section?.optional ?? {}) }).filter(
    ([, spec]) => isWidgetInput(spec),
  );
}

/**
 * The value `/object_info` says an input takes when nothing else says otherwise.
 *
 * A combo without an explicit default takes its first option, which is what
 * ComfyUI's own editor shows when it places the node.
 */
function declaredDefault(spec: unknown): WidgetValue | undefined {
  if (!Array.isArray(spec)) return undefined;
  const type = spec[0];
  const options = spec[1] as Record<string, unknown> | undefined;

  const declared = options?.default;
  if (isWidgetValue(declared)) return declared;
  // A combo declared the V3 way, or a dynamic combo: its first choice.
  if (type === 'COMBO' && Array.isArray(options?.options)) {
    const first = (options.options as unknown[])[0];
    return isWidgetValue(first) ? first : undefined;
  }
  if (type === DYNAMIC_COMBO && Array.isArray(options?.options)) {
    const first = (options.options as { key?: unknown }[])[0]?.key;
    return isWidgetValue(first) ? first : undefined;
  }

  if (Array.isArray(type)) {
    const first = type[0];
    return isWidgetValue(first) ? first : undefined;
  }
  if (type === 'STRING') return '';
  if (type === 'INT' || type === 'FLOAT') return 0;
  if (type === 'BOOLEAN') return false;
  return undefined;
}

/**
 * Whether an input is a widget the editor stores a value for, rather than a
 * socket another node plugs into.
 *
 * A combo is declared as a list of options; everything else is a type name, and
 * only the primitive ones are widgets — `MODEL` or `LATENT` is a connection.
 */
function isWidgetInput(spec: unknown): boolean {
  if (!Array.isArray(spec)) return false;
  const type = spec[0];
  // Declared as a socket only: it never had a widget, so it has no entry.
  if ((spec[1] as Record<string, unknown> | undefined)?.forceInput === true) return false;
  if (Array.isArray(type)) return true;
  return (
    type === 'INT' ||
    type === 'FLOAT' ||
    type === 'STRING' ||
    type === 'BOOLEAN' ||
    type === 'COMBO' ||
    type === DYNAMIC_COMBO
  );
}

function isWidgetValue(value: unknown): value is WidgetValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}
