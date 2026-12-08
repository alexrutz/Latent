import { groupByNode, groupBySection } from './formRuns.js';
import type { FieldOverride, FieldOverrides, FormSection, ParamField } from './paramTypes.js';

/**
 * The form editor's helpers for a big workflow.
 *
 * A graph with eighty dials cannot be arranged one row at a time. This
 * finds dials by name or by node, shows which ones have been touched, and
 * changes many at once. These functions do the work and the sheet only
 * draws it.
 */

/** Which dials the outline shows. */
export type EditorFilter = 'all' | 'changed' | 'hidden' | 'app';

/** How the outline is cut up. */
export type EditorView = 'screen' | 'sections' | 'nodes';

/**
 * Whether the form editor has changed this dial.
 *
 * A position does not count. Dragging one row writes an order for every row
 * in its group, so if it counted, one drag would mark the whole group as
 * changed.
 */
export function isChanged(override: FieldOverride | undefined): boolean {
  if (!override) return false;
  return Object.entries(override).some(([key, value]) => key !== 'order' && value !== undefined);
}

/**
 * Whether a dial matches what was typed in the search box.
 *
 * Every word has to appear somewhere: in the label, the input's own name,
 * the node's title, class or id, or the section. So "sampler steps" finds
 * the KSampler's steps, and "#12" finds node 12.
 */
export function matchesSearch(field: ParamField, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    field.label,
    field.inputName,
    field.nodeTitle,
    field.classType,
    `#${field.nodeId}`,
    field.section?.title ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export function filterFields(
  fields: ParamField[],
  overrides: FieldOverrides,
  { query = '', filter = 'all' }: { query?: string; filter?: EditorFilter },
): ParamField[] {
  return fields.filter((field) => {
    if (!matchesSearch(field, query)) return false;
    switch (filter) {
      case 'changed':
        return isChanged(overrides[field.id]);
      case 'hidden':
        return field.hidden;
      case 'app':
        return field.pinned !== undefined;
      default:
        return true;
    }
  });
}

/** One heading of the outline and the dials under it. */
export interface OutlineGroup {
  key: string;
  title: string;
  /** The ComfyUI group's colour, for a section. */
  color?: string;
  /** What the heading adds under its title: a node's class, a group's count. */
  hint?: string;
  fields: ParamField[];
}

/**
 * The outline in one of its three cuts.
 *
 * `screen` is where each dial shows up: the main form first, then
 * Advanced. This is the only cut where rows can be dragged, because the
 * order there is the order on the phone. `sections` groups dials by their
 * ComfyUI group, and `nodes` by the node they come from.
 */
export function outline(fields: ParamField[], view: EditorView): OutlineGroup[] {
  if (view === 'sections') {
    return groupBySection(fields).map(({ section, fields: inside }) => ({
      key: section?.id ?? 'none',
      title: section?.title ?? 'In no group',
      ...(section?.color ? { color: section.color } : {}),
      fields: inside,
    }));
  }
  if (view === 'nodes') {
    return groupByNode(fields).map((group) => ({
      key: group.nodeId,
      title: group.title,
      hint: `${group.fields[0]?.classType ?? ''} · #${group.nodeId}`,
      fields: group.fields,
    }));
  }
  return (['main', 'advanced'] as const)
    .map((group) => ({
      key: group,
      title: group === 'main' ? 'On the main screen' : 'Under Advanced',
      fields: fields.filter((field) => field.group === group),
    }))
    .filter((group) => group.fields.length > 0);
}

/** The same change, written to every dial named. */
export function patchMany(
  overrides: FieldOverrides,
  ids: Iterable<string>,
  change: FieldOverride,
): FieldOverrides {
  const next = { ...overrides };
  for (const id of ids) next[id] = { ...next[id], ...change };
  return next;
}

/**
 * Every dial named, back to what the workflow says.
 *
 * A dial keeps its position. The other rows in its group were numbered
 * around it, so clearing that one number would move it to a place nobody
 * chose.
 */
export function resetMany(overrides: FieldOverrides, ids: Iterable<string>): FieldOverrides {
  const next = { ...overrides };
  for (const id of ids) {
    const order = next[id]?.order;
    if (order === undefined) delete next[id];
    else next[id] = { order };
  }
  return next;
}

/**
 * The section titles a dial can be moved to: the workflow's ComfyUI groups,
 * in canvas order, and then the ones made up in the editor.
 */
export function sectionTitles(fields: ParamField[]): string[] {
  const seen = new Map<string, FormSection>();
  for (const field of fields) {
    if (field.section && !seen.has(field.section.title))
      seen.set(field.section.title, field.section);
  }
  return [...seen.values()].sort((a, b) => a.order - b.order).map((section) => section.title);
}

/**
 * Whether the form editor has placed any dial itself: moved it between the
 * main screen and Advanced, or put the rows in an order. Either beats what
 * ComfyUI's App Mode says.
 */
export function hasOwnPlacement(overrides: FieldOverrides): boolean {
  return Object.values(overrides).some(
    (override) => override?.group !== undefined || override?.order !== undefined,
  );
}

/**
 * Every dial back where App Mode puts it.
 *
 * Only the placement goes: which screen a dial is on and the order of the
 * rows. Labels, widths, hidden dials and groups stay as they were set.
 */
export function clearPlacement(overrides: FieldOverrides): FieldOverrides {
  const next: FieldOverrides = {};
  for (const [id, override] of Object.entries(overrides)) {
    const { group: _group, order: _order, ...rest } = override ?? {};
    if (Object.values(rest).some((value) => value !== undefined)) next[id] = rest;
  }
  return next;
}
