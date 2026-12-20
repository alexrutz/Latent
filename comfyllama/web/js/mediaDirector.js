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

/** Show the LLM's settings while it is on, hide them while it is off. */
export function fitDirector(node, show) {
	const on = llmOn(node);
	for (const widget of node.widgets ?? []) {
		if (LLM_WIDGETS.includes(widget.name) || widget.name === FETCH_MODELS) {
			show(widget, on);
		}
	}
	if (node.computeSize && node.setSize && node.size) {
		node.setSize([node.size[0], node.computeSize()[1]]);
	}
}
