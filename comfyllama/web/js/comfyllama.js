import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { ComfyWidgets } from "../../scripts/widgets.js";
import { keepOutOfWorkflow, repairNullsOnConfigure, showWidget } from "./workflowWidgets.js";
import { anyImageLinked, fitImageInputs, growsImages, imageNumber } from "./imageInputs.js";
import { repairAppModeIds } from "./appModeIds.js";
import { DIRECTOR_NODE, DIRECTOR_NODES, FETCH_MODELS, fitDirector } from "./mediaDirector.js";

// Nodes that return {"ui": {"text": [...]}} get a read-only textarea widget so
// the generated text is visible in the graph without opening the console.
const TEXT_OUTPUT_NODES = new Set(["LlamaCppPreviewText"]);

function setDisplayText(node, value) {
	const text = Array.isArray(value) ? value.join("") : String(value ?? "");
	let widget = node.widgets?.find((w) => w.name === "llamacpp_output");

	if (!widget) {
		widget = ComfyWidgets["STRING"](
			node,
			"llamacpp_output",
			["STRING", { multiline: true }],
			app,
		).widget;
		widget.inputEl.readOnly = true;
		widget.inputEl.style.opacity = 0.75;
		widget.serializeValue = () => undefined; // keep it out of the workflow json
	}

	widget.value = text;
	// Grow the node once so short captions are readable straight away.
	const size = node.computeSize();
	node.setSize([Math.max(node.size[0], size[0]), Math.max(node.size[1], size[1])]);
	app.graph.setDirtyCanvas(true, false);
}

app.registerExtension({
	name: "comfyllama.textPreview",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (!TEXT_OUTPUT_NODES.has(nodeData.name)) {
			return;
		}

		const onExecuted = nodeType.prototype.onExecuted;
		nodeType.prototype.onExecuted = function (message) {
			onExecuted?.apply(this, arguments);
			if (message?.text !== undefined) {
				setDisplayText(this, message.text);
			}
		};
	},
});

// --- One slider across temperature, top_p and top_k -------------------------
// The arithmetic is `comfyllama/scale.py`, reproduced here so the fields on the
// node always show what the node is about to send. The node computes it again
// when it runs, which is what makes the slider mean the same thing in a front
// end that never loads this file.
const SCALED = ["temperature", "top_p", "top_k"];
const INTEGER_SCALED = new Set(["top_k"]);
const DEFAULT_RANGES = {
	temperature: [0.1, 1.4],
	top_p: [0.5, 1.0],
	top_k: [10, 100],
};
const INTENSITY_BOUNDS = SCALED.flatMap((name) => [`${name}_min`, `${name}_max`]);

const clamp01 = (position) => {
	const value = Number(position);
	return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
};

function boundsOf(node, name) {
	const [low, high] = DEFAULT_RANGES[name];
	const min = Number(readWidget(node, `${name}_min`, low));
	const max = Number(readWidget(node, `${name}_max`, high));
	return [Number.isFinite(min) ? min : low, Number.isFinite(max) ? max : high];
}

function scaledValue(node, name, position) {
	const [low, high] = boundsOf(node, name);
	const value = low + clamp01(position) * (high - low);
	// `top_k` is a count of tokens; the rest are rounded because they are shown
	// in a widget, and 0.7499999999999999 is not a temperature anyone typed.
	return INTEGER_SCALED.has(name) ? Math.round(value) : Math.round(value * 1e4) / 1e4;
}

function positionFor(node, name, value) {
	const [low, high] = boundsOf(node, name);
	// A range with no width has no answer; a slider that cannot move reads as
	// being at its start.
	return high === low ? 0 : clamp01((Number(value) - low) / (high - low));
}

/*
 * Writing to widgets triggers the very callbacks that write to widgets, so the
 * two halves would otherwise chase each other around. One flag, held for the
 * length of one synchronisation.
 */
let syncing = false;

function setWidget(node, name, value) {
	const widget = widgetByName(node, name);
	if (!widget || widget.value === value) {
		return;
	}
	widget.value = value;
	// Some widget types keep their own DOM element in step this way.
	widget.callback?.(value, app.canvas, node);
}

/** Push the slider out into the three fields it stands for. */
function applyIntensity(node) {
	// Nothing while the slider is not the thing deciding — otherwise loading a
	// workflow whose three values were set by hand would overwrite all of them
	// with whatever position the slider happened to be left at.
	if (syncing || readWidget(node, "use_intensity", false) !== true) {
		return;
	}
	syncing = true;
	try {
		const position = readWidget(node, "intensity", 0.5);
		for (const name of SCALED) {
			setWidget(node, name, scaledValue(node, name, position));
			// The slider is meaningless if the values it sets are not sent, so
			// turning it on turns their own switches on with it.
			setWidget(node, `use_${name}`, true);
		}
	} finally {
		syncing = false;
	}
	applySamplingSwitches(node);
}

/**
 * Pull the slider back to wherever a value that was typed sits in its range,
 * and bring the other two along with it.
 *
 * This is the half that makes the two one control rather than two. Typing a
 * temperature is a statement about intensity, and the other two parameters
 * following it there is the whole point of them moving together.
 */
function intensityFromField(node, name) {
	if (syncing || readWidget(node, "use_intensity", false) !== true) {
		return;
	}
	syncing = true;
	try {
		// Snapped to the slider's own step first, and the other two computed
		// from where the slider actually lands. Reading them off the unrounded
		// position would leave three values the slider cannot reproduce, and
		// the next nudge of it would jump.
		const position = Math.round(positionFor(node, name, readWidget(node, name, 0)) * 100) / 100;
		setWidget(node, "intensity", position);
		for (const other of SCALED) {
			if (other !== name) {
				setWidget(node, other, scaledValue(node, other, position));
			}
		}
	} finally {
		syncing = false;
	}
	node.setDirtyCanvas?.(true, false);
}

// Each sampler setting has a switch in front of it; the value widgets it
// controls are greyed out while the switch is off, because they are then left
// out of the request entirely.
const SAMPLING_SWITCHES = {
	use_temperature: ["temperature"],
	use_top_p: ["top_p"],
	use_top_k: ["top_k"],
	use_min_p: ["min_p"],
	use_typical_p: ["typical_p"],
	use_repeat_penalty: ["repeat_penalty"],
	use_presence_penalty: ["presence_penalty"],
	use_frequency_penalty: ["frequency_penalty"],
	use_mirostat: ["mirostat_mode", "mirostat_tau", "mirostat_eta"],
	use_stop_sequences: ["stop_sequences"],
	use_intensity: ["intensity", ...INTENSITY_BOUNDS],
};

function applySamplingSwitches(node) {
	for (const [switchName, targets] of Object.entries(SAMPLING_SWITCHES)) {
		const toggle = node.widgets?.find((w) => w.name === switchName);
		if (!toggle) {
			continue;
		}
		for (const name of targets) {
			const widget = node.widgets.find((w) => w.name === name);
			if (!widget) {
				continue;
			}
			widget.disabled = !toggle.value;
			if (widget.inputEl) {
				widget.inputEl.style.opacity = toggle.value ? "" : "0.4";
			}
		}
	}

	/*
	 * While the slider is driving, the three switches it forces on are not
	 * decisions any more. The value fields themselves stay live — typing into
	 * one is the other way of moving the slider — but their switches are
	 * greyed, because a switch that flips itself back on is worse than one
	 * that says plainly it is not yours to flip.
	 */
	const driven = node.widgets?.find((w) => w.name === "use_intensity")?.value === true;
	for (const name of SCALED) {
		const widget = node.widgets?.find((w) => w.name === `use_${name}`);
		if (!widget) {
			continue;
		}
		widget.disabled = driven;
		if (widget.inputEl) {
			widget.inputEl.style.opacity = driven ? "0.4" : "";
		}
	}

	node.setDirtyCanvas?.(true, false);
}

// --- Polling a llama-server for its model list -----------------------------
// The list lives on the remote server, so it cannot come from INPUT_TYPES.
// The button asks the backend route, which makes the same /v1/models request
// the nodes make when they run.
const CONNECT_NODE = "LlamaServerConnect";
// The all-in-one node carries its own address and credentials, and only
// borrows a connect node's when one is wired to its `server` input.
const ALL_IN_ONE_NODE = "LlamaServerLLM";
// Nodes that carry their own address, like the all-in-one.
const OWN_ADDRESS_NODES = new Set([ALL_IN_ONE_NODE, ...DIRECTOR_NODES]);
const MODEL_PICKER_NODES = new Set([
	CONNECT_NODE,
	ALL_IN_ONE_NODE,
	...DIRECTOR_NODES,
	"LlamaServerChat",
	"LlamaServerVisionChat",
	"LlamaServerComplete",
	"LlamaServerPresetChat",
]);

function readWidget(node, name, fallback = "") {
	const widget = node?.widgets?.find((w) => w.name === name);
	return widget === undefined ? fallback : widget.value;
}

// The URL and credentials live on the connect node, which for a generation
// node sits on the other end of its `server` input.
function findConnectNode(node) {
	if (node.type === CONNECT_NODE) {
		return node;
	}
	const slot = node.inputs?.findIndex((input) => input.name === "server");
	if (OWN_ADDRESS_NODES.has(node.type) && (slot === undefined || slot < 0 || node.inputs[slot].link == null)) {
		return node;
	}
	if (slot === undefined || slot < 0) {
		return null;
	}
	let origin = node.getInputNode?.(slot);
	// Step through reroute nodes, which pass the link straight through.
	for (let hops = 0; origin && origin.type !== CONNECT_NODE && hops < 8; hops++) {
		origin = origin.getInputNode?.(0);
	}
	return origin?.type === CONNECT_NODE ? origin : null;
}

async function pollModels(node) {
	const connect = findConnectNode(node);
	if (!connect) {
		return { models: [], error: "Connect this node to a 'Connect to llama-server' node first." };
	}
	try {
		const response = await api.fetchApi("/comfyllama/models", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				base_url: readWidget(connect, "base_url"),
				auth: readWidget(connect, "auth", "auto"),
				api_key: readWidget(connect, "api_key"),
				username: readWidget(connect, "username"),
				password: readWidget(connect, "password"),
				timeout: 15,
			}),
		});
		return await response.json();
	} catch (error) {
		return { models: [], error: String(error) };
	}
}

// Which widget a picked model should be written into.
function modelTargetWidget(node) {
	if (node.type !== "LlamaServerPresetChat") {
		return node.widgets?.find((w) => w.name === "model");
	}
	// On the preset node each preset has its own model; target the active one.
	const activeWidget = node.widgets?.find((w) => w.name === "active");
	const slotCount = Number(readWidget(node, "slot_count", 1)) || 1;
	const names = presetNames(node, Math.min(slotCount, MAX_PRESET_SLOTS));
	const index = names.indexOf(activeWidget?.value) + 1;
	return node.widgets?.find((w) => w.name === `model_${index || 1}`);
}

async function showModelMenu(node, event) {
	const target = modelTargetWidget(node);
	if (!target) {
		return;
	}
	const result = await pollModels(node);
	const entries = result.models?.length
		? ["auto", ...result.models]
		: [`⚠ ${result.error || "no models reported"}`];

	new LiteGraph.ContextMenu(entries, {
		event,
		title: result.models?.length ? `Models on ${result.base_url}` : "Could not list models",
		callback: (value) => {
			if (typeof value !== "string" || value.startsWith("⚠")) {
				return;
			}
			target.value = value;
			target.callback?.(value);
			node.setDirtyCanvas?.(true, true);
		},
	});
}

function addModelPicker(nodeType) {
	const onNodeCreated = nodeType.prototype.onNodeCreated;
	nodeType.prototype.onNodeCreated = function () {
		onNodeCreated?.apply(this, arguments);
		// Never serialised: it would shift every saved widget value.
		keepOutOfWorkflow(
			this.addWidget(
				"button",
				FETCH_MODELS,
				null,
				(_value, _widget, node, _pos, event) => showModelMenu(node ?? this, event),
			),
		);
	};
}

// --- Chat with Prompt Presets ---------------------------------------------
// The node carries a fixed number of system prompt slots. Only `slot_count` of
// them are in use, so the rest are hidden, and the `active` dropdown is filled
// from whatever the slots were renamed to.
const MAX_PRESET_SLOTS = 6;
const PASSTHROUGH = "passthrough";
function widgetByName(node, name) {
	return node.widgets?.find((w) => w.name === name);
}

function presetNames(node, slotCount) {
	const names = [];
	for (let index = 1; index <= slotCount; index++) {
		const widget = widgetByName(node, `name_${index}`);
		const name = String(widget?.value ?? "").trim();
		names.push(name || `Preset ${index}`);
	}
	return names;
}

function applyPresetState(node) {
	const slotCountWidget = widgetByName(node, "slot_count");
	const activeWidget = widgetByName(node, "active");
	if (!slotCountWidget || !activeWidget) {
		return;
	}
	const slotCount = Math.max(1, Math.min(Number(slotCountWidget.value) || 1, MAX_PRESET_SLOTS));
	const names = presetNames(node, slotCount);

	/*
	 * The dropdown is a preset picker and nothing else.
	 *
	 * `passthrough` used to sit at the top of it, so turning the model off
	 * meant opening a list of six system prompts and choosing the entry that
	 * is not one. The `use_model` switch says it directly, so the list holds
	 * only things that are actually system prompts. The node still understands
	 * a stored `passthrough` — that is how a workflow saved before the switch
	 * existed keeps working — and it lands here as the switch being off.
	 */
	const useModel = widgetByName(node, "use_model");
	const options = useModel ? [...names] : [PASSTHROUGH, ...names];

	if (useModel && String(activeWidget.value).toLowerCase() === PASSTHROUGH) {
		useModel.value = false;
		activeWidget.value = names[0] ?? PASSTHROUGH;
	}

	activeWidget.options = { ...(activeWidget.options ?? {}), values: options };
	if (!options.includes(activeWidget.value)) {
		activeWidget.value = options[0] ?? PASSTHROUGH;
	}

	/*
	 * Greyed rather than hidden while the model is off: it still says which
	 * preset would run, and a control that vanishes when you switch something
	 * off is a control you have to switch back on to find again.
	 */
	const running = !useModel || useModel.value !== false;
	activeWidget.disabled = !running;
	if (activeWidget.inputEl) {
		activeWidget.inputEl.style.opacity = running ? "" : "0.4";
	}

	const activeIndex = running ? names.indexOf(activeWidget.value) + 1 : 0;

	for (let index = 1; index <= MAX_PRESET_SLOTS; index++) {
		const inUse = index <= slotCount;
		showWidget(widgetByName(node, `name_${index}`), inUse);
		showWidget(widgetByName(node, `system_${index}`), inUse);
		showWidget(widgetByName(node, `model_${index}`), inUse);

		// The matching extra input is only read while its slot is the active
		// one; say so in the label rather than dropping the connection.
		const input = node.inputs?.find((i) => i.name === `extra_${index}`);
		if (input) {
			input.label = index === activeIndex
				? `extra_${index}`
				: `extra_${index} (inactive)`;
		}
	}

	node.setSize([node.size[0], node.computeSize()[1]]);
	node.setDirtyCanvas?.(true, true);
}

// --- The image input: clearing it, and switching it off --------------------
// A graph is a fixed set of links, so "the same workflow, this time without a
// picture" used to mean dragging the link off and dragging it back on later.
// Two things replace that: `use_image`, which ignores the image without
// unplugging it (and, because the input is lazy, without running the branch
// that produces it), and a button that unplugs it in one click when you do
// want it gone for good.
const IMAGE_NODES = new Set([
	"LlamaServerLLM",
	"LlamaCppChat",
	"LlamaCppVisionChat",
	"LlamaServerChat",
	"LlamaServerVisionChat",
	"LlamaServerPresetChat",
]);

// Which controls only mean something while an image is actually being sent.
const IMAGE_ENCODING_WIDGETS = ["image_max_size", "image_quality"];

const CLEAR_IMAGE_LABEL = "✕ clear image";
const NO_IMAGE_LABEL = "no image connected";

function hasImageLink(node) {
	// Any picture, not only the first: `image_2` onwards count the same.
	return anyImageLinked(node);
}

/** Unplug every picture. The highest slot first: each one moves the rest. */
function clearImage(node) {
	const wired = (node.inputs ?? [])
		.map((input, slot) => ({ input, slot }))
		.filter(({ input }) => imageNumber(input.name) !== null && input.link != null)
		.map(({ slot }) => slot)
		.sort((a, b) => b - a);
	if (wired.length === 0) {
		return;
	}
	for (const slot of wired) {
		// Looked up again each time: the spare-socket fit can run in between.
		if (node.inputs[slot]?.link != null) {
			node.disconnectInput(slot);
		}
	}
	applyImageState(node);
	app.graph.setDirtyCanvas(true, true);
}

function applyImageState(node) {
	const connected = hasImageLink(node);
	// The vision nodes have no switch: an image is what they are for.
	const toggle = widgetByName(node, "use_image");
	const sending = connected && (toggle === undefined || toggle.value !== false);

	for (const name of IMAGE_ENCODING_WIDGETS) {
		const widget = widgetByName(node, name);
		if (!widget) {
			continue;
		}
		widget.disabled = !sending;
		if (widget.inputEl) {
			widget.inputEl.style.opacity = sending ? "" : "0.4";
		}
	}

	// Say on the inputs themselves why a connected picture is not being used,
	// rather than leaving a live-looking link that quietly goes nowhere.
	for (const input of node.inputs ?? []) {
		if (imageNumber(input.name) === null) {
			continue;
		}
		input.label = input.link != null && !sending ? `${input.name} (off)` : undefined;
	}

	const button = node.widgets?.find((w) => w.name === CLEAR_IMAGE_LABEL || w.name === NO_IMAGE_LABEL);
	if (button) {
		button.name = connected ? CLEAR_IMAGE_LABEL : NO_IMAGE_LABEL;
	}

	node.setDirtyCanvas?.(true, false);
}


function addImageControls(nodeType, grows) {
	const onNodeCreated = nodeType.prototype.onNodeCreated;
	nodeType.prototype.onNodeCreated = function () {
		onNodeCreated?.apply(this, arguments);
		// One picture socket and one spare, not all eight (see imageInputs.js).
		if (grows) {
			fitImageInputs(this);
		}

		// Never serialised: it would shift every saved widget value.
		keepOutOfWorkflow(
			this.addWidget(
				"button",
				NO_IMAGE_LABEL,
				null,
				(_value, _widget, node) => clearImage(node ?? this),
			),
		);

		const toggle = widgetByName(this, "use_image");
		if (toggle) {
			const original = toggle.callback;
			toggle.callback = (...args) => {
				const result = original?.apply(toggle, args);
				applyImageState(this);
				return result;
			};
		}
		applyImageState(this);
	};

	const onConfigure = nodeType.prototype.onConfigure;
	nodeType.prototype.onConfigure = function () {
		onConfigure?.apply(this, arguments);
		// A saved workflow brings its own sockets; fit them to its links.
		if (grows) {
			fitImageInputs(this);
		}
		applyImageState(this);
	};

	// Plugging an image in or pulling it out is the other half of the state —
	// and, for a node that grows, what adds or drops the spare socket.
	const onConnectionsChange = nodeType.prototype.onConnectionsChange;
	nodeType.prototype.onConnectionsChange = function () {
		onConnectionsChange?.apply(this, arguments);
		if (grows) {
			fitImageInputs(this);
		}
		applyImageState(this);
	};
}

// --- Empty Latent (Aspect Ratio + Megapixels) ------------------------------
// The size can come from a connected picture instead of from the widgets, and
// which widgets still decide anything depends on how.
const FROM_IMAGE_OFF = "off";
const FROM_IMAGE_RESOLUTION = "resolution";

/**
 * Grey what the picture has taken over, and say so on the input.
 *
 * Greyed rather than hidden, like the encoding controls beside a switched-off
 * image: the value is still what the node would fall back to, and a widget that
 * vanishes is one you have to switch something back on to find again.
 *
 * `megapixels` is the interesting case — it keeps deciding under *aspect
 * ratio*, which is the whole difference between the two modes, and stops under
 * *resolution*, where the picture's own size is the answer.
 */
function applyLatentSizeState(node) {
	const mode = widgetByName(node, "from_image");
	const from = mode ? String(mode.value ?? FROM_IMAGE_OFF) : FROM_IMAGE_OFF;
	const fromImage = from !== FROM_IMAGE_OFF;

	const grey = (name, deciding) => {
		const widget = widgetByName(node, name);
		if (!widget) {
			return;
		}
		widget.disabled = !deciding;
		if (widget.inputEl) {
			widget.inputEl.style.opacity = deciding ? "" : "0.4";
		}
	};

	grey("aspect_ratio", !fromImage);
	grey("megapixels", from !== FROM_IMAGE_RESOLUTION);

	// A mode that wants a picture with none wired is the one mistake worth
	// catching before the graph is queued rather than after.
	const slot = node.inputs?.findIndex((input) => input.name === "image");
	if (slot !== undefined && slot >= 0) {
		const connected = node.inputs[slot].link != null;
		node.inputs[slot].label =
			fromImage && !connected ? "image (needed)" : fromImage ? undefined : "image (off)";
	}

	node.setDirtyCanvas?.(true, false);
}

app.registerExtension({
	name: "comfyllama.latentSize",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData.name !== "EmptyLatentByAspectRatio") {
			return;
		}

		const onNodeCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function () {
			onNodeCreated?.apply(this, arguments);
			const widget = widgetByName(this, "from_image");
			if (widget) {
				const original = widget.callback;
				widget.callback = (...args) => {
					const result = original?.apply(widget, args);
					applyLatentSizeState(this);
					return result;
				};
			}
			applyLatentSizeState(this);
		};

		const onConfigure = nodeType.prototype.onConfigure;
		nodeType.prototype.onConfigure = function () {
			onConfigure?.apply(this, arguments);
			applyLatentSizeState(this);
		};

		// Wiring the picture up, or pulling it out, changes what the label
		// above has to say.
		const onConnectionsChange = nodeType.prototype.onConnectionsChange;
		nodeType.prototype.onConnectionsChange = function () {
			onConnectionsChange?.apply(this, arguments);
			applyLatentSizeState(this);
		};
	},
});

app.registerExtension({
	name: "comfyllama.imageInput",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (IMAGE_NODES.has(nodeData.name)) {
			addImageControls(nodeType, growsImages(nodeData));
			repairNullsOnConfigure(nodeType, nodeData);
		}
	},
});

app.registerExtension({
	name: "comfyllama.modelPicker",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (MODEL_PICKER_NODES.has(nodeData.name)) {
			addModelPicker(nodeType);
			// Until now `{ serialize: false }` went into the options, where it
			// does not reach the saved workflow, so older ones hold a null here.
			repairNullsOnConfigure(nodeType, nodeData);
		}
	},
});

app.registerExtension({
	name: "comfyllama.presetChat",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData.name !== "LlamaServerPresetChat") {
			return;
		}

		const watched = ["slot_count", "active", "use_model"];
		for (let index = 1; index <= MAX_PRESET_SLOTS; index++) {
			watched.push(`name_${index}`);
		}

		const onNodeCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function () {
			onNodeCreated?.apply(this, arguments);
			for (const name of watched) {
				const widget = widgetByName(this, name);
				if (!widget) {
					continue;
				}
				const original = widget.callback;
				widget.callback = (...args) => {
					const result = original?.apply(widget, args);
					applyPresetState(this);
					return result;
				};
			}
			applyPresetState(this);
		};

		const onConfigure = nodeType.prototype.onConfigure;
		nodeType.prototype.onConfigure = function () {
			onConfigure?.apply(this, arguments);
			// The saved `active` value may name a renamed preset, so restore the
			// options before validating it.
			applyPresetState(this);
		};

		const onConnectionsChange = nodeType.prototype.onConnectionsChange;
		nodeType.prototype.onConnectionsChange = function () {
			onConnectionsChange?.apply(this, arguments);
			applyPresetState(this);
		};
	},
});

app.registerExtension({
	name: "comfyllama.samplingSwitches",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (nodeData.name !== "LlamaCppSampling") {
			return;
		}

		/** Run `after` once the widget's own callback has been let through. */
		const watch = (node, name, after) => {
			const widget = widgetByName(node, name);
			if (!widget) {
				return;
			}
			const original = widget.callback;
			widget.callback = (...args) => {
				const result = original?.apply(widget, args);
				after(node);
				return result;
			};
		};

		const onNodeCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function () {
			onNodeCreated?.apply(this, arguments);

			for (const switchName of Object.keys(SAMPLING_SWITCHES)) {
				watch(this, switchName, applySamplingSwitches);
			}

			// The slider, and the ranges that decide what its ends mean: both
			// change what the three fields below should read.
			watch(this, "intensity", applyIntensity);
			for (const bound of INTENSITY_BOUNDS) {
				watch(this, bound, applyIntensity);
			}
			// Turning it on has to fill the fields in straight away, or they
			// sit there showing the last thing typed while the node sends
			// something else.
			watch(this, "use_intensity", applyIntensity);

			// And the other direction.
			for (const name of SCALED) {
				watch(this, name, (node) => intensityFromField(node, name));
			}

			applySamplingSwitches(this);
		};

		const onConfigure = nodeType.prototype.onConfigure;
		nodeType.prototype.onConfigure = function () {
			onConfigure?.apply(this, arguments);
			// A saved workflow carries both halves; the slider is the one that
			// decided, so the fields are brought back into line with it.
			applyIntensity(this);
			applySamplingSwitches(this);
		};
	},
});

app.registerExtension({
	name: "comfyllama.appModeIds",
	// Before the graph is built from the file, so App Mode reads the repaired
	// list and the next save writes it back. See appModeIds.js.
	async beforeConfigureGraph(graphData) {
		const fixed = repairAppModeIds(graphData);
		if (fixed > 0) {
			console.info(`[comfyllama] pointed ${fixed} App Mode input(s) at this workflow's own id`);
		}
	},
});

app.registerExtension({
	name: "comfyllama.mediaDirector",
	async beforeRegisterNodeDef(nodeType, nodeData) {
		if (!DIRECTOR_NODES.has(nodeData.name)) {
			return;
		}
		// The LLM's settings, shown only while the LLM is on. See mediaDirector.js.
		const onNodeCreated = nodeType.prototype.onNodeCreated;
		nodeType.prototype.onNodeCreated = function () {
			onNodeCreated?.apply(this, arguments);
			// The LLM switch and the segment count decide what is shown.
			for (const name of ["use_llm", "segments", "duration", "max_segment_seconds"]) {
				const widget = widgetByName(this, name);
				if (!widget) continue;
				const original = widget.callback;
				widget.callback = (...args) => {
					const result = original?.apply(widget, args);
					fitDirector(this, showWidget);
					return result;
				};
			}
			fitDirector(this, showWidget);
		};
		const onConfigure = nodeType.prototype.onConfigure;
		nodeType.prototype.onConfigure = function () {
			const result = onConfigure?.apply(this, arguments);
			fitDirector(this, showWidget);
			return result;
		};

		// Right-click: rewire the workflow around this Director, in a new tab.
		// Only the Director itself: the per-media version wires up by hand.
		if (nodeData.name !== DIRECTOR_NODE) return;
		const getExtraMenuOptions = nodeType.prototype.getExtraMenuOptions;
		nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
			const result = getExtraMenuOptions?.apply(this, arguments);
			options.push({
				content: "Wire into this workflow (new tab)…",
				callback: () => wireDirector(this),
			});
			return result;
		};
	},
});

/** Tell the person something, as a toast where the frontend has them. */
function notify(severity, summary, detail) {
	const toast = app.extensionManager?.toast;
	if (toast?.add) {
		toast.add({ severity, summary, detail, life: severity === "error" ? 12000 : 20000 });
	} else {
		window.alert(`${summary}\n\n${detail}`);
	}
}

/**
 * Rewire the open workflow around a Media Director: every stock H3 node
 * becomes a Slots node fed by it, and the loaders, prompts and size nodes it
 * replaces hand over their settings and go. Done by comfyllama's server (see
 * director_wire.py); the result opens in a new tab, the original untouched.
 */
async function wireDirector(node) {
	const root = app.rootGraph ?? app.graph;
	if (node.graph && root && node.graph !== root) {
		notify("warn", "Media Director", "Put the Media Director on the top level of the workflow, not inside a subgraph, then try again.");
		return;
	}
	let workflow;
	try {
		({ workflow } = await app.graphToPrompt());
	} catch (error) {
		notify("error", "Media Director", `The workflow could not be read: ${error}`);
		return;
	}
	let result;
	try {
		const response = await api.fetchApi("/comfyllama/director/wire", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ workflow, director: node.id }),
		});
		result = await response.json();
		if (!response.ok) throw new Error(result.error || response.statusText);
	} catch (error) {
		notify("error", "Media Director", String(error.message ?? error));
		return;
	}
	const notes = [...(result.report ?? []), ...(result.unplaced ?? []).map((line) => `Not done: ${line}`)];
	if (!result.changed) {
		notify("warn", "Nothing to rewire", notes.join("\n"));
		return;
	}
	const current = app.extensionManager?.workflow?.activeWorkflow?.filename ?? "workflow";
	await app.loadGraphData(result.workflow, true, true, `${current} (Media Director)`);
	notify("success", "Wired in the Media Director", notes.join("\n"));
}
