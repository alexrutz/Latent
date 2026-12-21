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

/** Every node with the Director's settings: the Director and its one-output-per-media version. */
export const DIRECTOR_NODES = new Set([DIRECTOR_NODE, "MediaDirectorSplit"]);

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

const MAX_SEGMENTS = 4;

/** Frames snapped up to H3's grid of 17 from 5. Kept in step with director.py. */
export function h3Frames(frames) {
	const whole = Math.max(5, Math.round(frames));
	return whole + ((((5 - (whole % 17)) % 17) + 17) % 17);
}

/** How long a take of `count` segments of `window` frames comes out. */
export function takeFrames(count, window) {
	if (count <= 1) return window;
	const w = Math.max(22, window);
	const extra = count - 1;
	const overlap = w === 56 && extra === 3 ? 22 : Math.min(39, w - 17);
	return w + extra * (w - overlap);
}

/** The fewest segments, each no longer than the maximum, for `duration` seconds. */
export function planTake(duration, maxSegmentSeconds) {
	const target = Math.max(0, duration) * 24;
	const longest = h3Frames(Math.max(1, maxSegmentSeconds) * 24);
	for (let count = 1; count <= MAX_SEGMENTS; count++) {
		if (takeFrames(count, longest) + 8 < target && count < MAX_SEGMENTS) continue;
		let best = null;
		for (let w = 5; w <= longest; w += 17) {
			if (count > 1 && w < 22) continue;
			const off = Math.abs(takeFrames(count, w) - target);
			if (best === null || off < best.off) best = { w, off };
		}
		return { count, window: best.w, total: takeFrames(count, best.w) };
	}
	return null;
}

function widgetValue(node, name, fallback) {
	const widget = node.widgets?.find((w) => w.name === name);
	return widget === undefined ? fallback : widget.value;
}

/**
 * How many segments the node makes: worked out from 'duration' when that is
 * set, else the 'segments' setting, else 1.
 */
export function segmentCount(node) {
	const duration = Number(widgetValue(node, "duration", 0));
	if (Number.isFinite(duration) && duration > 0) {
		const most = Number(widgetValue(node, "max_segment_seconds", 15)) || 15;
		return planTake(duration, most).count;
	}
	const count = Math.round(Number(widgetValue(node, "segments", 1)));
	return Number.isFinite(count) ? Math.min(MAX_SEGMENTS, Math.max(1, count)) : 1;
}

/** Whether 'duration' is deciding the count, which leaves 'segments' idle. */
export function durationDecides(node) {
	const duration = Number(widgetValue(node, "duration", 0));
	return Number.isFinite(duration) && duration > 0;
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
		// Set by hand only while no duration is deciding it.
		if (widget.name === "segments") {
			show(widget, !durationDecides(node));
		}
		if (widget.name === "max_segment_seconds") {
			show(widget, durationDecides(node));
		}
	}
	if (node.computeSize && node.setSize && node.size) {
		node.setSize([node.size[0], node.computeSize()[1]]);
	}
}
