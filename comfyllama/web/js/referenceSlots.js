/**
 * Reference slots that grow as they are filled.
 *
 * The reference picker carries nine pictures, three videos and three audio
 * clips, each with a path, a Browse button and an on/off switch: forty-five
 * widgets, nearly all of them empty on any one workflow. So only the slots in
 * use are shown, plus one empty slot of each kind after the last filled one:
 * choose a picture for it and the next empty one appears, clear the last and
 * the spare ones go again.
 *
 * Only the drawing changes. The node still has every slot, in the same order,
 * so saved workflows, the API and Latent read it exactly as before.
 *
 * Not an extension itself: helpers, imported by `browser.js`, kept apart so
 * they can be tested without ComfyUI.
 */

export const SLOT_KINDS = ["picture", "video", "audio"];

const SLOT = /^(picture|video|audio)_(\d+)$/;

/** `video_2` → { kind: "video", number: 2 }; anything else → null. */
export function slotOf(name) {
	const match = SLOT.exec(name ?? "");
	return match ? { kind: match[1], number: Number(match[2]) } : null;
}

/** The label of the Browse button `browser.js` adds for a slot. */
export function browseLabel(name) {
	return `Browse ${name}…`;
}

/** Whether a node has slots that grow: more than one of some kind. */
export function growsSlots(names) {
	return names.some((name) => slotOf(name)?.number === 2);
}

/**
 * Whether a slot holds something.
 *
 * A path counts, and so does a wire into the slot's socket: a path built by
 * another node is as much a reference as one chosen with Browse.
 */
function isFilled(node, widget) {
	if (String(widget.value ?? "").trim() !== "") return true;
	return (node.inputs ?? []).some(
		(input) => input.link != null && (input.widget?.name ?? input.name) === widget.name,
	);
}

/**
 * The highest slot shown for each kind.
 *
 * One past the last filled slot, never past the last slot there is, and at
 * least the first. An empty slot between two filled ones stays, so nothing
 * moves under a reference that is still there.
 */
export function shownUpTo(node) {
	const filled = Object.fromEntries(SLOT_KINDS.map((kind) => [kind, 0]));
	const count = Object.fromEntries(SLOT_KINDS.map((kind) => [kind, 0]));
	for (const widget of node.widgets ?? []) {
		const slot = slotOf(widget.name);
		if (!slot) continue;
		count[slot.kind] = Math.max(count[slot.kind], slot.number);
		if (isFilled(node, widget)) filled[slot.kind] = Math.max(filled[slot.kind], slot.number);
	}
	return Object.fromEntries(
		SLOT_KINDS.map((kind) => [kind, Math.min(count[kind], filled[kind] + 1)]),
	);
}

/**
 * Show the filled slots and one empty one per kind; hide the rest.
 *
 * `show(widget, visible)` does the hiding, so the frontend-specific part stays
 * with the caller. A slot's path, switch and Browse button go together. The
 * first-frame switch only means something with a video, so it goes with them.
 *
 * The node gets taller or shorter by the slots that came or went, so the room
 * somebody gave the text boxes stays. `loading` keeps the height as saved: that
 * one was already measured with these slots on screen.
 */
export function fitReferenceSlots(node, show, loading = false) {
	if (!node.widgets) return;
	const before = node.computeSize?.()[1];
	const upTo = shownUpTo(node);
	const byName = new Map(node.widgets.map((widget) => [widget.name, widget]));
	for (const widget of node.widgets) {
		const slot = slotOf(widget.name);
		if (!slot) continue;
		const visible = slot.number <= upTo[slot.kind];
		show(widget, visible);
		show(byName.get(`use_${widget.name}`), visible);
		show(byName.get(browseLabel(widget.name)), visible);
	}
	const anyVideo = node.widgets.some(
		(widget) => slotOf(widget.name)?.kind === "video" && isFilled(node, widget),
	);
	show(byName.get("first_frame_as_picture"), anyVideo);

	if (node.computeSize && node.setSize && node.size) {
		const needed = node.computeSize()[1];
		const change = loading ? 0 : needed - before;
		node.setSize([node.size[0], Math.max(needed, node.size[1] + change)]);
	}
}
