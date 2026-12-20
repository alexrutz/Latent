/**
 * The Media Director's settings that only matter some of the time.
 *
 * The node carries an LLM's whole set of controls — where the server is, which
 * model, how it samples — and with the LLM switched off none of them do
 * anything. They are hidden then, with the "fetch models" button, and come
 * back when it is switched on. Nothing is removed: the values stay in the
 * workflow, in their places, and an export sends them as before.
 *
 * Not an extension itself: helpers, imported by `comfyllama.js`, kept apart so
 * they can be tested without ComfyUI.
 */

export const DIRECTOR_NODE = "MediaDirector";

/** Kept in step with `LLM_INPUTS` in `comfyllama/nodes/director.py`. */
export const LLM_WIDGETS = [
	"system", "base_url", "model", "thinking", "max_tokens", "temperature",
	"top_p", "llm_seed", "video_mode", "video_frames", "image_max_size",
	"timeout", "auth", "api_key", "username", "password",
];

/** The model picker's button, added by `comfyllama.js`. */
export const FETCH_MODELS = "⟳ fetch models";

/** Whether the node's LLM is on; a node without the switch counts as on. */
export function llmOn(node) {
	const toggle = node.widgets?.find((w) => w.name === "use_llm");
	return toggle === undefined || toggle.value !== false;
}

/** How many segments the node is set to, 1 when it has no such setting. */
export function segmentCount(node) {
	const widget = node.widgets?.find((w) => w.name === "segments");
	const count = Math.round(Number(widget?.value ?? 1));
	return Number.isFinite(count) ? Math.min(4, Math.max(1, count)) : 1;
}

/** `prompt_3` → 3; anything else → null. */
export function segmentOf(name) {
	const match = /^prompt_(\d+)$/.exec(name ?? "");
	return match ? Number(match[1]) : null;
}

/**
 * Show the LLM's settings while it is on, and the segment prompts up to the
 * number of segments; hide the rest.
 */
export function fitDirector(node, show) {
	const on = llmOn(node);
	const count = segmentCount(node);
	for (const widget of node.widgets ?? []) {
		if (LLM_WIDGETS.includes(widget.name) || widget.name === FETCH_MODELS) {
			show(widget, on);
		}
		const segment = segmentOf(widget.name);
		if (segment !== null) {
			show(widget, segment <= count);
		}
	}
	if (node.computeSize && node.setSize && node.size) {
		node.setSize([node.size[0], node.computeSize()[1]]);
	}
}
