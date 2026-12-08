/**
 * Repair for App Mode inputs in a workflow that was saved as a copy.
 *
 * App Mode stores each chosen input as `graphId:nodeId:widget`, where the
 * graph id is the id of the workflow it was chosen in. "Save As" and
 * duplicating a workflow give the workflow a new id but leave that list as
 * it was. ComfyUI then matches none of the entries to a widget: App Mode
 * shows no inputs, the builder lists them but cannot remove them, and the
 * nodes behind them cannot be deleted. Reported upstream as
 * Comfy-Org/ComfyUI_frontend#14838; the fix (#24136) is not merged yet.
 *
 * This rewrites, before the graph is built, each entry whose graph id is
 * neither the workflow's own nor one of its subgraphs', when the node it
 * names is on the canvas. That is the entry ComfyUI's own fallback would
 * pick. Everything else is left exactly as it was.
 *
 * Not an extension itself: a helper, imported by `comfyllama.js`.
 */

/**
 * Point stale App Mode entries at this workflow's own graph id.
 *
 * Changes `graphData` in place and returns how many entries were rewritten.
 */
export function repairAppModeIds(graphData) {
	const inputs = graphData?.extra?.linearData?.inputs;
	const rootId = graphData?.id;
	if (!Array.isArray(inputs) || typeof rootId !== "string" || !rootId) return 0;

	const known = new Set([rootId]);
	for (const subgraph of graphData.definitions?.subgraphs ?? []) {
		if (typeof subgraph?.id === "string") known.add(subgraph.id);
	}
	const onCanvas = new Set((graphData.nodes ?? []).map((node) => String(node?.id)));

	let fixed = 0;
	for (const entry of inputs) {
		if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
		const parts = entry[0].split(":");
		if (parts.length !== 3) continue;
		const [graph, node, widget] = parts;
		// All digits is an execution path (`10:101:5`), not a graph id.
		if (known.has(graph) || /^\d+$/.test(graph)) continue;
		if (!onCanvas.has(decode(node))) continue;
		entry[0] = `${rootId}:${node}:${widget}`;
		fixed += 1;
	}
	return fixed;
}

function decode(part) {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}
