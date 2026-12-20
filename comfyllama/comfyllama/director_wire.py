"""Wiring the Media Director into a workflow made without it.

A MiniMax H3 workflow from anywhere is built around ComfyUI's stock
"MiniMax H3 Reference to Video" node, which takes each reference on its own
socket, with loaders for the pictures, clips and sounds, a prompt box, a size
node and often a starting image. The Media Director replaces all of those, but
its references come on one wire that only the Slots node takes. This rewires a
saved workflow (the JSON ComfyUI saves, subgraphs included) so that it does:

- every stock H3 node, at the top level or inside a subgraph, becomes a Slots
  node in the same place, fed by the Director's ``references``;
- references the user chose (loaders, a picker) are left to the Director;
  references the workflow computes itself, like a continuation's motion tail,
  keep their wire, and the Slots node keeps their slot;
- the prompt (one per segment, where there are several H3 nodes with prompts
  of their own), the size, the duration and the segment count come from the
  Director, taking over the settings of the nodes they replace;
- a starting image that feeds the guides goes through a Starting Image node;
- loaders, prompt boxes and size nodes left with nothing to do are removed,
  with panels left empty and App Mode pins to removed nodes.

Everything is reported, including what could not be placed. The input is not
changed; a new workflow, with a new id, comes back.
"""

from __future__ import annotations

import copy
import math
import re
import uuid
from typing import Any, Dict, Iterable, List, Optional, Tuple

DIRECTOR = "MediaDirector"
STOCK_H3 = "MiniMaxH3ReferenceToVideo"
SLOTS = "MiniMaxH3ReferencesFlat"
STARTING_IMAGE = "MiniMaxH3StartingImage"
PREVIEW_TEXT = "LlamaCppPreviewText"
PICKERS = {"MiniMaxH3ReferencePicker", "MiniMaxH3ReferencePickerCompact"}
LLM_NODES = {"LlamaServerLLM"}

#: Nodes that only bring in a file the user chose.
LOADERS = {
    "LoadImage", "LoadImageMask", "LoadImageFromFolder", "LoadAudio", "LoadVideo",
    "VHS_LoadVideo", "VHS_LoadVideoFFmpeg", "VHS_LoadAudio", "VHS_LoadAudioUpload",
    "VHS_LoadImages", "LoadImageOutput",
} | PICKERS
#: Nodes that pass a picture along, changed: followed back to find its loader.
PASS_THROUGH = {
    "ImageResizeKJv2", "ImageResizeKJ", "ImageResize+", "ImageScale", "ImageScaleBy",
    "ImageScaleToTotalPixels", "Reroute", STARTING_IMAGE, "GetVideoComponents",
    "VHS_SplitImages", "ImageFromBatch",
}
#: Nodes that only hold a value someone typed.
HOLDERS = {
    "PrimitiveString", "PrimitiveStringMultiline", "PrimitiveInt", "PrimitiveFloat",
    "PrimitiveBoolean", "PrimitiveNode", "String Literal", "StringConstant",
    "StringConstantMultiline", "INTConstant", "FloatConstant", "CustomCombo",
}
#: Nodes that only decide a size.
SIZE_NODES = {
    "ResolutionSelector", "EmptyLatentByAspectRatio", "EmptyLatentImage",
    "EmptySD3LatentImage", "EmptyHunyuanLatentVideo",
}
GUIDES = {"MiniMaxH3AddGuide"}
REF_PREFIXES = ("ref_images.", "ref_videos.", "ref_video_audios.", "ref_audios.")
SEGMENT_OUTPUTS = ["prompt", "prompt_2", "prompt_3", "prompt_4"]


# --- small helpers ---------------------------------------------------------------

def _definition(name: str) -> Dict[str, Any]:
    from .nodes import NODE_CLASS_MAPPINGS

    cls = NODE_CLASS_MAPPINGS[name]
    types = cls.INPUT_TYPES()
    return {"input": types, "output": list(cls.RETURN_TYPES), "output_name": list(cls.RETURN_NAMES)}


WIDGET_KINDS = {"STRING", "INT", "FLOAT", "BOOLEAN"}


def _widgets(definition: Dict[str, Any]) -> List[Tuple[str, Any]]:
    """The widgets of a node, in the order ComfyUI saves their values."""
    found = []
    for section in ("required", "optional"):
        for name, spec in definition["input"].get(section, {}).items():
            kind = spec[0]
            options = spec[1] if len(spec) > 1 else {}
            if (isinstance(kind, list) or kind in WIDGET_KINDS) and not options.get("forceInput"):
                found.append((name, spec))
    return found


def _default(spec) -> Any:
    options = spec[1] if len(spec) > 1 else {}
    if "default" in options:
        return options["default"]
    return spec[0][0] if isinstance(spec[0], list) and spec[0] else None


def _inputs_for(definition: Dict[str, Any], links: Dict[str, int]) -> List[Dict[str, Any]]:
    inputs = []
    for section in ("required", "optional"):
        for name, spec in definition["input"].get(section, {}).items():
            kind = spec[0]
            options = spec[1] if len(spec) > 1 else {}
            entry = {"localized_name": name, "name": name,
                     "type": "COMBO" if isinstance(kind, list) else kind,
                     "link": links.get(name)}
            if (isinstance(kind, list) or kind in WIDGET_KINDS) and not options.get("forceInput"):
                entry["widget"] = {"name": name}
            if section == "optional":
                entry["shape"] = 7
            inputs.append(entry)
    return inputs


def _natural(text: str) -> Tuple:
    return tuple(int(part) if part.isdigit() else part for part in re.split(r"(\d+)", text or ""))


class Ids:
    """Fresh node and link ids, shared by the top level and every subgraph."""

    def __init__(self, workflow: Dict[str, Any]):
        links = [l[0] if isinstance(l, list) else l["id"] for l in workflow.get("links", [])]
        nodes = [n["id"] for n in workflow.get("nodes", [])]
        for sg in workflow.get("definitions", {}).get("subgraphs", []):
            links += [l["id"] for l in sg.get("links", [])]
            nodes += [n["id"] for n in sg.get("nodes", [])]
            state = sg.get("state", {})
            links.append(state.get("lastLinkId", 0))
            nodes.append(state.get("lastNodeId", 0))
        self.link = max([workflow.get("last_link_id", 0), *links, 0]) + 1
        self.node = max([workflow.get("last_node_id", 0), *[n for n in nodes if isinstance(n, int)], 0]) + 1

    def new_link(self) -> int:
        self.link += 1
        return self.link - 1

    def new_node(self) -> int:
        self.node += 1
        return self.node - 1


class Graph:
    """The top level or one subgraph, with one way to read and change links."""

    def __init__(self, data: Dict[str, Any], ids: Ids, subgraph: bool, touched: Optional[set] = None):
        self.data, self.ids, self.subgraph = data, ids, subgraph
        # Nodes that lost a wire here, the only ones tidying may remove.
        self.touched = touched if touched is not None else set()

    # links are [id, origin, slot, target, slot, type] on top, dicts in subgraphs
    def links(self) -> Iterable[Tuple[int, Any, int, Any, int, str]]:
        for link in self.data.get("links", []):
            if isinstance(link, list):
                yield tuple(link[:6])
            else:
                yield (link["id"], link["origin_id"], link["origin_slot"], link["target_id"],
                       link["target_slot"], link.get("type", "*"))

    def link(self, lid: int):
        return next((l for l in self.links() if l[0] == lid), None)

    def nodes(self) -> List[Dict[str, Any]]:
        return self.data.setdefault("nodes", [])

    def node(self, nid) -> Optional[Dict[str, Any]]:
        return next((n for n in self.nodes() if n["id"] == nid), None)

    def _set(self, lid: int, **changes) -> None:
        keys = {"origin": (1, "origin_id"), "oslot": (2, "origin_slot"),
                "target": (3, "target_id"), "tslot": (4, "target_slot")}
        for link in self.data.get("links", []):
            if (link[0] if isinstance(link, list) else link["id"]) != lid:
                continue
            for key, value in changes.items():
                index, name = keys[key]
                if isinstance(link, list):
                    link[index] = value
                else:
                    link[name] = value

    def _outputs_of(self, origin, slot) -> List[int]:
        if origin == -10:
            return self.data["inputs"][slot].setdefault("linkIds", [])
        node = self.node(origin)
        out = node["outputs"][slot]
        if out.get("links") is None:
            out["links"] = []
        return out["links"]

    def add(self, origin, oslot: int, target, tslot: int, kind: str) -> int:
        lid = self.ids.new_link()
        if self.subgraph:
            self.data.setdefault("links", []).append(
                {"id": lid, "origin_id": origin, "origin_slot": oslot, "target_id": target,
                 "target_slot": tslot, "type": kind})
        else:
            self.data.setdefault("links", []).append([lid, origin, oslot, target, tslot, kind])
        self._outputs_of(origin, oslot).append(lid)
        if target == -20:
            self.data["outputs"][tslot].setdefault("linkIds", []).append(lid)
        else:
            self.node(target)["inputs"][tslot]["link"] = lid
        return lid

    def remove(self, lid: int) -> None:
        link = self.link(lid)
        if link is None:
            return
        _, origin, oslot, target, tslot, _ = link
        if origin != -10:
            self.touched.add(origin)
        outs = self._outputs_of(origin, oslot) if (origin == -10 or self.node(origin)) else []
        if lid in outs:
            outs.remove(lid)
        if target == -20:
            ids = self.data["outputs"][tslot].get("linkIds", [])
            if lid in ids:
                ids.remove(lid)
        else:
            node = self.node(target)
            if node and tslot < len(node.get("inputs") or []) and node["inputs"][tslot].get("link") == lid:
                node["inputs"][tslot]["link"] = None
        self.data["links"] = [l for l in self.data.get("links", [])
                              if (l[0] if isinstance(l, list) else l["id"]) != lid]

    def reorigin(self, lid: int, origin, oslot: int) -> None:
        """Make a link start somewhere else, keeping where it goes."""
        link = self.link(lid)
        if link[1] != -10:
            self.touched.add(link[1])
        outs = self._outputs_of(link[1], link[2]) if (link[1] == -10 or self.node(link[1])) else []
        if lid in outs:
            outs.remove(lid)
        self._set(lid, origin=origin, oslot=oslot)
        self._outputs_of(origin, oslot).append(lid)

    def input_link(self, node, name: str) -> Optional[int]:
        for entry in node.get("inputs") or []:
            if entry["name"] == name:
                return entry.get("link")
        return None

    def output_links(self, node) -> List[int]:
        return [lid for out in node.get("outputs") or [] for lid in (out.get("links") or [])]

    def remove_node(self, node) -> None:
        for entry in node.get("inputs") or []:
            if entry.get("link") is not None:
                self.remove(entry["link"])
        for lid in list(self.output_links(node)):
            self.remove(lid)
        self.data["nodes"] = [n for n in self.nodes() if n["id"] != node["id"]]


def widget_value(node: Dict[str, Any], name: str, order: Optional[List[str]] = None) -> Any:
    named = node.get("widgets_values_named")
    if isinstance(named, dict) and name in named:
        return named[name]
    values = node.get("widgets_values")
    if isinstance(values, dict):
        return values.get(name)
    if order is None:
        order = [e["name"] for e in node.get("inputs") or [] if e.get("widget")]
    if isinstance(values, list) and name in order and order.index(name) < len(values):
        return values[order.index(name)]
    return None


def holder_value(node: Dict[str, Any]) -> Any:
    """What a value box holds: its 'value' setting, or its only setting."""
    value = widget_value(node, "value")
    if value is None:
        values = node.get("widgets_values")
        if isinstance(values, list) and values:
            value = values[0]
    return value


# --- the rewiring ---------------------------------------------------------------------

class Wiring:
    def __init__(self, workflow: Dict[str, Any], director_id: Optional[int]):
        self.w = copy.deepcopy(workflow)
        self.ids = Ids(self.w)
        self.touched: set = set()
        self.root = Graph(self.w, self.ids, subgraph=False, touched=self.touched)
        self.report: List[str] = []
        self.unplaced: List[str] = []
        self.removed: set = set()
        # Nodes whose settings the Director took over, with renamed settings.
        self.absorbed: Dict[Any, Dict[str, str]] = {}
        self.segment_count = 1
        self.dir_def = _definition(DIRECTOR)
        self.slots_def = _definition(SLOTS)
        self.dir_widgets = [name for name, _ in _widgets(self.dir_def)]
        self.director = self._director(director_id)
        self.subgraphs = {sg["id"]: sg for sg in self.w.get("definitions", {}).get("subgraphs", [])}

    # --- the Director node ---
    def _director(self, director_id):
        node = self.root.node(director_id) if director_id is not None else None
        if node is None:
            node = next((n for n in self.root.nodes() if n["type"] == DIRECTOR), None)
        if node is None:
            xs = [n["pos"][0] for n in self.root.nodes()] or [0]
            ys = [n["pos"][1] for n in self.root.nodes()] or [0]
            node = {"id": self.ids.new_node(), "type": DIRECTOR, "title": "Media Director",
                    "pos": [min(xs) - 620, min(ys)], "size": [560, 1500], "flags": {},
                    "order": 0, "mode": 0, "inputs": [], "outputs": [],
                    "properties": {"Node name for S&R": DIRECTOR}, "widgets_values": []}
            self.root.nodes().append(node)
            self.report.append("Added a Media Director, left of the workflow.")
        self._bring_up_to_date(node)
        return node

    def _bring_up_to_date(self, node):
        """Give a Director saved by an older comfyllama its newer settings and outputs."""
        have = {e["name"] for e in node.get("inputs") or []}
        for entry in _inputs_for(self.dir_def, {}):
            if entry["name"] not in have:
                node.setdefault("inputs", []).append(entry)
        values = node.get("widgets_values")
        if not isinstance(values, list):
            values = []
        specs = _widgets(self.dir_def)
        node["widgets_values"] = values + [_default(spec) for _, spec in specs[len(values):]]
        outs = node.setdefault("outputs", [])
        for index, (name, kind) in enumerate(zip(self.dir_def["output_name"], self.dir_def["output"])):
            if index >= len(outs):
                outs.append({"localized_name": name, "name": name, "type": kind, "links": []})

    def set_director(self, name: str, value: Any) -> None:
        index = self.dir_widgets.index(name)
        self.director["widgets_values"][index] = value
        named = self.director.get("widgets_values_named")
        if isinstance(named, dict):
            named[name] = value

    def get_director(self, name: str) -> Any:
        return self.director["widgets_values"][self.dir_widgets.index(name)]

    def out_slot(self, name: str) -> int:
        return self.dir_def["output_name"].index(name)

    # --- following links back ---
    def instances(self, sg_id: str) -> List[Dict[str, Any]]:
        return [n for n in self.root.nodes() if n["type"] == sg_id]

    def origin_node(self, graph: Graph, lid: Optional[int]):
        link = graph.link(lid) if lid is not None else None
        return (link, graph.node(link[1]) if link and link[1] != -10 else None)

    def loader_behind(self, graph: Graph, lid: Optional[int], depth: int = 0):
        """The loader a picture or sound came from, through resizes and the like."""
        link, node = self.origin_node(graph, lid)
        if node is None or depth > 6:
            return None
        if node["type"] in LOADERS:
            return node
        if node["type"] in PASS_THROUGH:
            first = next((e.get("link") for e in node.get("inputs") or []
                          if e.get("link") is not None and e["type"] in ("IMAGE", "AUDIO", "VIDEO", "*")), None)
            return self.loader_behind(graph, first, depth + 1)
        return None

    def outer_links(self, graph: Graph, lid: Optional[int], sg_id: Optional[str]) -> List[Tuple[Graph, int]]:
        """Where a value really comes from: through a subgraph's input to the top."""
        link = graph.link(lid) if lid is not None else None
        if link is None:
            return []
        if link[1] != -10:
            return [(graph, lid)]
        name = graph.data["inputs"][link[2]]["name"]
        found = []
        for instance in self.instances(sg_id):
            outer = self.root.input_link(instance, name)
            if outer is not None:
                found.append((self.root, outer))
        return found

    # --- 1. the stock H3 nodes -----------------------------------------------------
    def replace_h3_nodes(self) -> List[Dict[str, Any]]:
        replaced = []
        places = [(self.root, None)] + [
            (Graph(sg, self.ids, subgraph=True, touched=set()), sg_id)
            for sg_id, sg in self.subgraphs.items()
            if self.instances(sg_id)]
        for graph, sg_id in places:
            for node in [n for n in graph.nodes() if n["type"] == STOCK_H3]:
                replaced.append(self._replace(graph, sg_id, node))
            if sg_id is not None:
                self._drop_empty_ref_inputs(graph, sg_id)
        unused = [sg_id for sg_id in self.subgraphs if not self.instances(sg_id)
                  and any(n["type"] == STOCK_H3 for n in self.subgraphs[sg_id]["nodes"])]
        if unused:
            self.unplaced.append("H3 nodes in subgraphs inside other subgraphs were left as they are.")
        return replaced

    def _ref_slot(self, name: str) -> Optional[str]:
        match = re.match(r"ref_(images|videos|video_audios|audios)\.ref_(image|video|video_audio|audio)_(\d+)$", name)
        if not match:
            return None
        index = int(match.group(3)) + 1
        return {"image": f"image_{index}", "video": f"video_{index}",
                "video_audio": f"video_{index}_audio", "audio": f"audio_{index}"}[match.group(2)]

    def _replace(self, graph: Graph, sg_id, node) -> Dict[str, Any]:
        core = {}
        kept: Dict[str, int] = {}
        user = 0
        for entry in node.get("inputs") or []:
            lid = entry.get("link")
            if lid is None:
                continue
            name = entry["name"]
            if name in ("clip", "vae", "audio_vae", "prompt", "width", "height", "length"):
                core[name] = lid
                continue
            slot = self._ref_slot(name)
            if slot is None:
                continue
            if self._is_user_material(graph, sg_id, lid):
                graph.remove(lid)
                user += 1
            else:
                kept[slot] = lid
        links = {**core, **kept}
        # The references: straight from the Director on top, through an input in a subgraph.
        refs = self._references_into(graph, sg_id)
        links["references"] = refs
        inputs = _inputs_for(self.slots_def, links)
        named = node.get("widgets_values_named") or {}
        fixed = {"prompt": "", "width": 1344, "height": 768, "length": 124,
                 "ref_image_size": named.get("ref_image_size", "match")}
        title = node.get("title") or ""
        new = {
            "id": node["id"], "type": SLOTS,
            "title": (title + " (Slots)") if title else "MiniMax H3 Reference to Video (Slots)",
            "pos": node["pos"], "size": [400, 760], "flags": node.get("flags", {}),
            "order": node.get("order", 0), "mode": node.get("mode", 0), "inputs": inputs,
            "outputs": [
                {"localized_name": "positive", "name": "positive", "type": "CONDITIONING",
                 "links": (node.get("outputs") or [{}])[0].get("links") or []},
                {"localized_name": "latent", "name": "latent", "type": "LATENT",
                 "links": (node.get("outputs") or [{}, {}])[1].get("links") or []},
                {"localized_name": "prompt", "name": "prompt", "type": "STRING", "links": []},
            ],
            "properties": {"Node name for S&R": SLOTS},
            "widgets_values": [fixed.get(name, _default(spec)) for name, spec in _widgets(self.slots_def)],
        }
        for key in ("color", "bgcolor"):
            if key in node:
                new[key] = node[key]
        graph.data["nodes"] = [new if n["id"] == node["id"] else n for n in graph.nodes()]
        slot_of = {e["name"]: i for i, e in enumerate(inputs)}
        for name, lid in links.items():
            graph._set(lid, target=node["id"], tslot=slot_of[name])
        where = f"inside “{self.subgraphs[sg_id].get('name', 'a subgraph')}”" if sg_id else "on the top level"
        what = f"{user} chosen reference(s) now come from the Director" if user else "no chosen references"
        keep = f"; kept its own wire for {', '.join(sorted(kept))}" if kept else ""
        self.report.append(f"Replaced the H3 node “{title or STOCK_H3}” {where} with a Slots node: {what}{keep}.")
        return {"graph": graph, "sg": sg_id, "node": new}

    def _is_user_material(self, graph: Graph, sg_id, lid) -> bool:
        outer = self.outer_links(graph, lid, sg_id)
        if not outer:
            return False
        return all(self.loader_behind(g, l) is not None for g, l in outer)

    def _references_into(self, graph: Graph, sg_id) -> int:
        director = self.director["id"]
        if sg_id is None:
            return self._direct_reference_link()
        sg = graph.data
        names = [i["name"] for i in sg["inputs"]]
        if "references" not in names:
            sg["inputs"].append({"id": str(uuid.uuid4()), "name": "references",
                                 "type": "LLAMA_REFERENCES", "linkIds": [],
                                 "localized_name": "references",
                                 "label": "References (Media Director)", "shape": 7})
            for instance in self.instances(sg_id):
                instance.setdefault("inputs", []).append(
                    {"name": "references", "type": "LLAMA_REFERENCES", "link": None,
                     "label": "References (Media Director)", "shape": 7})
                slot = len(instance["inputs"]) - 1
                self.root.add(director, self.out_slot("references"), instance["id"], slot,
                              "LLAMA_REFERENCES")
        index = [i["name"] for i in sg["inputs"]].index("references")
        lid = self.ids.new_link()
        sg.setdefault("links", []).append({"id": lid, "origin_id": -10, "origin_slot": index,
                                           "target_id": None, "target_slot": 0,
                                           "type": "LLAMA_REFERENCES"})
        sg["inputs"][index].setdefault("linkIds", []).append(lid)
        return lid

    def _direct_reference_link(self) -> int:
        lid = self.ids.new_link()
        self.w.setdefault("links", []).append(
            [lid, self.director["id"], self.out_slot("references"), None, 0, "LLAMA_REFERENCES"])
        self.director["outputs"][self.out_slot("references")]["links"].append(lid)
        return lid

    def _drop_empty_ref_inputs(self, graph: Graph, sg_id) -> None:
        """Subgraph inputs that only carried chosen references, and their outside wires."""
        sg = graph.data
        doomed = [i for i, entry in enumerate(sg["inputs"])
                  if entry["name"].startswith(REF_PREFIXES) and not entry.get("linkIds")]
        if not doomed:
            return
        for instance in self.instances(sg_id):
            for index in doomed:
                lid = instance["inputs"][index].get("link")
                if lid is not None:
                    self.root.remove(lid)
            instance["inputs"] = [e for i, e in enumerate(instance["inputs"]) if i not in doomed]
            for lid, origin, oslot, target, tslot, kind in list(self.root.links()):
                if target == instance["id"]:
                    new_slot = next(i for i, e in enumerate(instance["inputs"]) if e.get("link") == lid)
                    self.root._set(lid, tslot=new_slot)
        remap = {}
        kept = []
        for index, entry in enumerate(sg["inputs"]):
            if index not in doomed:
                remap[index] = len(kept)
                kept.append(entry)
        sg["inputs"] = kept
        for link in sg.get("links", []):
            if link["origin_id"] == -10:
                link["origin_slot"] = remap[link["origin_slot"]]

    # --- 2. prompts, one per segment ---------------------------------------------
    def wire_prompts(self, replaced) -> None:
        sources = []  # (sort key, graph, outer link)
        seen = set()
        for item in replaced:
            graph, sg_id, node = item["graph"], item["sg"], item["node"]
            lid = graph.input_link(node, "prompt")
            for outer_graph, outer in self.outer_links(graph, lid, sg_id):
                if outer in seen:
                    continue
                seen.add(outer)
                link = outer_graph.link(outer)
                target = outer_graph.node(link[3])
                name = target["inputs"][link[4]]["name"] if target else ""
                key = (_natural(name), _natural(node.get("title") or ""), node["pos"][1], node["pos"][0])
                sources.append((key, outer_graph, outer))
        if not sources:
            self.unplaced.append("No prompt reaching an H3 node could be found to take over.")
            return
        sources.sort(key=lambda s: s[0])
        if len(sources) > len(SEGMENT_OUTPUTS):
            self.unplaced.append(f"{len(sources)} separate prompts; the Director has 4, so the "
                                 "first 4 were wired.")
        for (key, graph, outer), output in zip(sources, SEGMENT_OUTPUTS):
            link, holder = self.origin_node(graph, outer)
            self._absorb_prompt_source(holder, output)
            graph.reorigin(outer, self.director["id"], self.out_slot(output))
            self._drop_if_idle(graph, holder)
        count = min(len(sources), len(SEGMENT_OUTPUTS))
        self.segment_count = count
        if count > 1:
            self.report.append(f"Found {count} segment prompts; they now come from the "
                               "Director's prompt to prompt_" + str(count) + ".")
        else:
            self.report.append("The prompt now comes from the Director.")

    def _absorb_prompt_source(self, holder, output: str) -> None:
        if holder is None:
            return
        llm = holder if holder["type"] in LLM_NODES else None
        if llm is None:
            _, upstream = self.origin_node(self.root, self.root.input_link(holder, "value"))
            if upstream is not None and upstream["type"] in LLM_NODES:
                llm = upstream
        if llm is not None:
            self._absorb_llm(llm)
            return
        if holder["type"] in HOLDERS:
            value = holder_value(holder)
            if isinstance(value, str) and value.strip() and not re.fullmatch(r"<[^<>]*>", value.strip()):
                target = "prompt" if output == "prompt" else output
                if not str(self.get_director(target) or "").strip():
                    self.set_director(target, value)

    def _absorb_llm(self, llm) -> None:
        from .nodes import NODE_CLASS_MAPPINGS

        order = [name for name, _ in _widgets(_definition(llm["type"]))]
        # The seed's "control after generate" is saved right after it.
        values = list(llm.get("widgets_values") or [])
        if "seed" in order:
            at = order.index("seed") + 1
            if at < len(values) and values[at] in ("fixed", "increment", "decrement", "randomize"):
                values.pop(at)
        holder = {"widgets_values": values}
        carry = ["system", "base_url", "model", "thinking", "max_tokens", "temperature", "top_p",
                 "auth", "api_key", "username", "password", "timeout", "image_max_size",
                 "video_frames", "video_mode"]
        for name in carry:
            value = widget_value(holder, name, order)
            if value is not None and not (name == "system" and not str(value).strip()):
                self.set_director(name, value)
        idea = widget_value(holder, "prompt", order)
        if isinstance(idea, str) and idea.strip():
            self.set_director("prompt", idea)
        self.set_director("use_llm", True)
        self.absorbed[llm["id"]] = {}
        # Its text displays follow the Director.
        for out_name, director_out in (("text", "prompt"), ("thinking", "thinking")):
            index = next((i for i, o in enumerate(llm.get("outputs") or []) if o["name"] == out_name), None)
            if index is None:
                continue
            for lid in list(llm["outputs"][index].get("links") or []):
                consumer = self.root.node(self.root.link(lid)[3])
                if (consumer is not None and consumer["type"] in HOLDERS
                        and not self.root.output_links(consumer)):
                    # A value box used as a display shows nothing; a Preview
                    # Text node takes its place below.
                    self.root.remove_node(consumer)
                    self.removed.add(consumer["id"])
                    continue
                self.root.reorigin(lid, self.director["id"], self.out_slot(director_out))
        self._drop_if_idle(self.root, llm, force=True)
        self.report.append(f"Took over the LLM node “{llm.get('title') or llm['type']}”: its "
                           "settings and idea are on the Director, which writes the prompt now.")

    # --- 3. size, duration and segment count -------------------------------------
    def wire_size(self, replaced) -> None:
        moved = set()
        for item in replaced:
            graph, sg_id, node = item["graph"], item["sg"], item["node"]
            for name in ("width", "height"):
                for outer_graph, outer in self.outer_links(graph, graph.input_link(node, name), sg_id):
                    if outer in moved:
                        continue
                    _, source = self.origin_node(outer_graph, outer)
                    if source is None or source["type"] not in SIZE_NODES:
                        continue
                    self._absorb_size(source)
                    outer_graph.reorigin(outer, self.director["id"], self.out_slot(name))
                    moved.add(outer)
                    self._drop_if_idle(outer_graph, source)
        if moved:
            self.report.append("Width and height now come from the Director.")
        else:
            self.unplaced.append("The H3 nodes' width and height come from somewhere the "
                                 "Director does not replace; left as they are.")

    def _absorb_size(self, source) -> None:
        from .nodes.latent import RATIO_LABELS

        self.absorbed[source["id"]] = {"from_image": "size_from"}
        if getattr(self, "_size_taken", False):
            return
        self._size_taken = True
        values = source.get("widgets_values")
        values = list(values.values()) if isinstance(values, dict) else list(values or [])
        width = widget_value(source, "width")
        height = widget_value(source, "height")
        if isinstance(width, int) and isinstance(height, int) and width > 0 and height > 0:
            ratio = min(RATIO_LABELS, key=lambda label: abs(
                math.log((int(label.split(":")[0]) / int(label.split(":")[1])) / (width / height))))
            self.set_director("aspect_ratio", ratio)
            self.set_director("megapixels", round(width * height / (1024 * 1024), 2))
            return
        for value in values:
            if isinstance(value, str):
                label = value.split(" ")[0]
                if label in RATIO_LABELS:
                    self.set_director("aspect_ratio", label)
                if value in ("off", "aspect ratio", "resolution"):
                    self.set_director("size_from", {"off": "aspect ratio",
                                                    "aspect ratio": "picture 1's shape",
                                                    "resolution": "picture 1's size"}[value])
        floats = [v for v in values if isinstance(v, float) and 0.01 <= v <= 64]
        if floats:
            self.set_director("megapixels", floats[0])
        grids = [v for v in values if isinstance(v, int) and not isinstance(v, bool) and v in (8, 16, 32, 64)]
        if grids:
            self.set_director("divisible_by", grids[0])

    def wire_duration_and_segments(self, replaced) -> None:
        from .nodes.director import h3_frames, take_frames

        sgs = {item["sg"] for item in replaced if item["sg"]}
        count = 1
        # The segment controls on the subgraph, by the names they go by.
        for sg_id in sgs:
            for instance in self.instances(sg_id):
                for index, entry in enumerate(instance.get("inputs") or []):
                    lid = entry.get("link")
                    name = entry["name"].lower()
                    if lid is None:
                        continue
                    _, source = self.origin_node(self.root, lid)
                    if "multiple_segments" in name or name in ("segments_enabled", "use_segments"):
                        if source is not None and holder_value(source) is True:
                            count = max(count, 2)
                        self._math_into(lid, "More than one segment?", "a > 1", "BOOL")
                        self._drop_if_idle(self.root, source)
                    elif name == "segment_index":
                        if source is not None:
                            chosen = self._combo_choice(source)
                            if chosen is not None and count > 1:
                                count = max(count, chosen)
                        self._math_into(lid, "Segment count as the workflow's index (2 = 0)",
                                        "max(0, a - 2)", "INT")
                        self._drop_if_idle(self.root, source)
                    elif name in ("segments", "segment_count", "num_segments", "number_of_segments"):
                        self.root.reorigin(lid, self.director["id"], self.out_slot("segments"))
                        self._drop_if_idle(self.root, source)
        # The duration: a number someone typed, in seconds, on the way to the H3 nodes.
        durations = []
        for item in replaced:
            graph, sg_id, node = item["graph"], item["sg"], item["node"]
            for instance in (self.instances(sg_id) if sg_id else []):
                for entry in instance.get("inputs") or []:
                    lid = entry.get("link")
                    if lid is None:
                        continue
                    _, source = self.origin_node(self.root, lid)
                    label = f"{entry.get('label') or ''} {entry['name']} {(source or {}).get('title') or ''}"
                    if (source is not None and source["type"] in HOLDERS
                            and entry.get("type") in ("FLOAT", "INT", "*")
                            and re.search(r"duration|seconds|secs", label, re.I)
                            and lid not in [d[0] for d in durations]):
                        durations.append((lid, source))
        for lid, source in durations:
            seconds = holder_value(source)
            if isinstance(seconds, (int, float)) and seconds > 0:
                window = h3_frames(float(seconds) * 24)
                total = take_frames(count, window) / 24 if count > 1 else float(seconds)
                self.set_director("duration", round(total, 2))
                self.set_director("max_segment_seconds", max(1.0, min(30.0, float(seconds))))
            self.root.reorigin(lid, self.director["id"], self.out_slot("segment_seconds"))
            self._drop_if_idle(self.root, source)
            self.report.append(f"“{source.get('title') or source['type']}” now comes from the "
                               f"Director's segment_seconds; its duration is set to "
                               f"{self.get_director('duration')} s.")
        if count > 1 and not durations:
            self.set_director("segments", count)

    def _combo_choice(self, source) -> Optional[int]:
        sg = self.subgraphs.get(source["type"])
        value = widget_value(source, "segments")
        if value is None and isinstance(source.get("widgets_values"), list) and source["widgets_values"]:
            value = source["widgets_values"][0]
        try:
            return int(str(value))
        except (TypeError, ValueError):
            return None if sg is None else None

    def _math_into(self, lid: int, title: str, expression: str, output: str) -> None:
        link = self.root.link(lid)
        target = self.root.node(link[3])
        node_id = self.ids.new_node()
        x, y = target["pos"][0] - 480, target["pos"][1] + 40 * len(
            [n for n in self.root.nodes() if n.get("type") == "ComfyMathExpression"])
        node = {
            "id": node_id, "type": "ComfyMathExpression", "title": title, "pos": [x, y],
            "size": [440, 125], "flags": {}, "order": 0, "mode": 0,
            "inputs": [
                {"localized_name": "expression", "name": "expression", "type": "STRING",
                 "widget": {"name": "expression"}, "link": None},
                {"localized_name": "a", "name": "values.a", "type": "FLOAT,INT,BOOLEAN", "link": None},
                {"localized_name": "b", "name": "values.b", "shape": 7, "type": "FLOAT,INT,BOOLEAN",
                 "link": None},
            ],
            "outputs": [{"localized_name": "FLOAT", "name": "FLOAT", "type": "FLOAT", "links": []},
                        {"localized_name": "INT", "name": "INT", "type": "INT", "links": []},
                        {"localized_name": "BOOL", "name": "BOOL", "type": "BOOLEAN", "links": []}],
            "properties": {"Node name for S&R": "ComfyMathExpression"},
            "widgets_values": [expression], "widgets_values_named": {"expression": expression},
        }
        self.root.nodes().append(node)
        self.root.add(self.director["id"], self.out_slot("segments"), node_id, 1, "INT")
        self.root.reorigin(lid, node_id, {"FLOAT": 0, "INT": 1, "BOOL": 2}[output])
        self.report.append(f"Added “{title}”, so the workflow's segment setting follows the "
                           "Director's segment count.")

    # --- 4. the starting image -----------------------------------------------------
    def wire_starting_image(self) -> None:
        handled = set()
        for guide in [n for n in self.root.nodes() if n["type"] in GUIDES]:
            lid = self.root.input_link(guide, "image")
            node = self._starting_source(self.root, lid)
            if node is None or node["id"] in handled:
                continue
            handled.add(node["id"])
            if node["type"] == STARTING_IMAGE:
                old = self.root.input_link(node, "image")
                if old is not None:
                    self.root.remove(old)
                self.root.add(self.director["id"], self.out_slot("starting_image"), node["id"], 0, "IMAGE")
                self.report.append("The Starting Image node now takes the Director's starting_image.")
                continue
            start_id = self.ids.new_node()
            start = {
                "id": start_id, "type": STARTING_IMAGE, "title": "Starting image (bypass for none)",
                "pos": list(node["pos"]), "size": [300, 60], "flags": {}, "order": 0,
                "mode": node.get("mode", 0),
                "inputs": [{"localized_name": "image", "name": "image", "type": "IMAGE",
                            "link": None, "shape": 7}],
                "outputs": [{"localized_name": "image", "name": "image", "type": "IMAGE", "links": []}],
                "properties": {"Node name for S&R": STARTING_IMAGE}, "widgets_values": [],
            }
            self.root.nodes().append(start)
            handled.add(start_id)
            image_slot = next((i for i, o in enumerate(node.get("outputs") or []) if o["type"] == "IMAGE"), 0)
            for moved in list(node["outputs"][image_slot].get("links") or []):
                self.root.reorigin(moved, start_id, 0)
            self.root.add(self.director["id"], self.out_slot("starting_image"), start_id, 0, "IMAGE")
            state = "bypassed, as the loader was (text-to-video)" if node.get("mode") == 4 else "on"
            self.report.append(f"The starting image now comes from the Director's picture 1, "
                               f"through a Starting Image node ({state}).")
            self._drop_if_idle(self.root, node)

    def _starting_source(self, graph: Graph, lid, depth: int = 0):
        _, node = self.origin_node(graph, lid)
        if node is None or depth > 6:
            return None
        if node["type"] == STARTING_IMAGE or node["type"] in LOADERS:
            return node
        if node["type"] in PASS_THROUGH:
            first = next((e.get("link") for e in node.get("inputs") or []
                          if e.get("link") is not None and e["type"] == "IMAGE"), None)
            return self._starting_source(graph, first, depth + 1)
        return None

    # --- 5. pickers, tidying -------------------------------------------------------
    def absorb_pickers(self) -> None:
        for picker in [n for n in self.root.nodes() if n["type"] in PICKERS]:
            if self.root.output_links(picker):
                continue
            order = [name for name, _ in _widgets(_definition(picker["type"]))]
            holder = {"widgets_values": picker.get("widgets_values") or []}
            for name in order:
                if name in self.dir_widgets and name not in ("video_fps", "video_seconds"):
                    value = widget_value(holder, name, order)
                    if value is not None:
                        self.set_director(name, value)
            self.absorbed[picker["id"]] = {}
            self.report.append(f"Took over the picker “{picker.get('title') or picker['type']}”: "
                               "its slots and switches are on the Director.")
            self._drop_if_idle(self.root, picker, force=True)

    def _drop_if_idle(self, graph: Graph, node, force: bool = False) -> None:
        if node is None or node["id"] == self.director["id"]:
            return
        if graph.output_links(node):
            return
        removable = (force or node["type"] in LOADERS or node["type"] in HOLDERS
                     or node["type"] in SIZE_NODES or node["type"] in LLM_NODES
                     or self._is_holder_subgraph(node))
        if not removable:
            return
        graph.remove_node(node)
        self.removed.add(node["id"])

    def _is_holder_subgraph(self, node) -> bool:
        sg = self.subgraphs.get(node["type"])
        return bool(sg) and all(n["type"] in HOLDERS for n in sg.get("nodes", []))

    def tidy(self) -> None:
        # Loaders and holders nobody listens to any more.
        kinds = LOADERS | SIZE_NODES | HOLDERS
        changed = True
        while changed:
            changed = False
            for node in list(self.root.nodes()):
                if node["id"] == self.director["id"] or node["type"] not in kinds:
                    continue
                if self.root.output_links(node):
                    continue
                unwired = not any(e.get("link") for e in node.get("inputs") or [])
                # Either it lost its wires here, or it is a bypassed leftover
                # that was already wired to nothing.
                if node["id"] in self.touched or (unwired and node.get("mode") == 4
                                                  and node["type"] not in HOLDERS):
                    self.root.remove_node(node)
                    self.removed.add(node["id"])
                    changed = True
        # Subgraph definitions no instance uses any more.
        used = {n["type"] for n in self.root.nodes()} | {
            n["type"] for sg in self.subgraphs.values() for n in sg.get("nodes", [])}
        defs = self.w.get("definitions", {})
        if "subgraphs" in defs:
            defs["subgraphs"] = [sg for sg in defs["subgraphs"] if sg["id"] in used]
        # Panels left empty.
        def inside(node, group):
            x, y, w, h = group["bounding"]
            return x <= node["pos"][0] <= x + w and y <= node["pos"][1] <= y + h
        before = len(self.w.get("groups", []))
        self.w["groups"] = [g for g in self.w.get("groups", [])
                            if any(inside(n, g) for n in self.root.nodes())]
        if len(self.w["groups"]) < before:
            self.report.append(f"Removed {before - len(self.w['groups'])} panel(s) left empty.")

    def previews(self) -> None:
        """Two displays for the LLM's answer and thinking, unless there are some."""
        outs = self.director["outputs"]
        for output, title, dy in (("prompt", "llamacpp [answer]", 0), ("thinking", "llamacpp [thinking]", 250)):
            listened = any(
                (self.root.node(self.root.link(l)[3]) or {}).get("type") == PREVIEW_TEXT
                for l in outs[self.out_slot(output)].get("links") or [] if self.root.link(l))
            if listened:
                continue
            node_id = self.ids.new_node()
            x = self.director["pos"][0] - 960
            self.root.nodes().append({
                "id": node_id, "type": PREVIEW_TEXT, "title": title,
                "pos": [x, self.director["pos"][1] + dy], "size": [900, 220], "flags": {},
                "order": 0, "mode": 0,
                "inputs": [{"localized_name": "text", "name": "text", "type": "STRING", "link": None}],
                "outputs": [{"localized_name": "text", "name": "text", "type": "STRING", "links": []}],
                "properties": {"Node name for S&R": PREVIEW_TEXT}, "widgets_values": []})
            self.root.add(self.director["id"], self.out_slot(output), node_id, 0, "STRING")

    def app_mode(self, new_id: str) -> None:
        linear = self.w.get("extra", {}).get("linearData")
        if not isinstance(linear, dict):
            return
        live = {str(n["id"]) for n in self.root.nodes()}
        director = str(self.director["id"])
        pins = []
        for key, name in linear.get("inputs", []):
            parts = key.split(":")
            if len(parts) < 3:
                continue
            node_id, widget = parts[1], parts[2]
            renames = next((r for nid, r in self.absorbed.items() if str(nid) == node_id), None)
            if renames is not None:
                widget = renames.get(widget, widget)
                if widget not in self.dir_widgets:
                    continue
                node_id = director
            elif node_id not in live:
                continue
            key = f"{new_id}:{node_id}:{widget}"
            if key not in {p[0] for p in pins}:
                pins.append([key, widget])
        have = {p[0] for p in pins}
        wanted = ["prompt", "use_llm", "duration"]
        if self.segment_count > 1:
            wanted += [f"prompt_{n}" for n in range(2, self.segment_count + 1)]
        wanted += ["picture_1", "use_picture_1", "video_1", "use_video_1", "audio_1",
                   "use_audio_1", "aspect_ratio", "megapixels"]
        for name in wanted:
            key = f"{new_id}:{self.director['id']}:{name}"
            if key not in have:
                pins.append([key, name])
        linear["inputs"] = pins
        linear["outputs"] = [o for o in linear.get("outputs", []) if str(o) in live]

    # --- the whole thing ---------------------------------------------------------
    def run(self) -> Dict[str, Any]:
        replaced = self.replace_h3_nodes()
        if not replaced:
            self.unplaced.append("No stock MiniMax H3 Reference to Video node was found, so "
                                 "nothing was rewired.")
            return self.result(changed=False)
        self.wire_prompts(replaced)
        self.wire_size(replaced)
        self.wire_duration_and_segments(replaced)
        self.wire_starting_image()
        self.absorb_pickers()
        self.tidy()
        self.previews()
        if self.removed:
            self.report.append(f"Removed {len(self.removed)} node(s) left with nothing to do.")
        return self.result(changed=True)

    def result(self, changed: bool) -> Dict[str, Any]:
        new_id = str(uuid.uuid4())
        if changed:
            old_id = self.w.get("id")
            self.w["id"] = new_id
            self.app_mode(new_id)
            self.w["last_node_id"] = self.ids.node - 1
            self.w["last_link_id"] = self.ids.link - 1
            for sg in self.subgraphs.values():
                state = sg.setdefault("state", {})
                state["lastNodeId"] = max(state.get("lastNodeId", 0), self.ids.node - 1)
                state["lastLinkId"] = max(state.get("lastLinkId", 0), self.ids.link - 1)
        return {"workflow": self.w if changed else None, "changed": changed,
                "report": self.report, "unplaced": self.unplaced,
                "director": self.director["id"]}


def wire_director(workflow: Dict[str, Any], director_id: Optional[int] = None) -> Dict[str, Any]:
    """Rewire a saved workflow around the Media Director. See the module's notes."""
    if not isinstance(workflow, dict) or "nodes" not in workflow:
        raise ValueError("That is not a ComfyUI workflow: it has no nodes.")
    return Wiring(workflow, director_id).run()


WIRE_ROUTE = "/comfyllama/director/wire"


def handle_wire(body: Any) -> Tuple[int, Dict[str, Any]]:
    """The route's work, apart from the web server: a status and a JSON body."""
    if not isinstance(body, dict) or not isinstance(body.get("workflow"), dict):
        return 400, {"error": "Send the workflow as JSON, under 'workflow'."}
    director = body.get("director")
    try:
        director = int(director) if director is not None else None
    except (TypeError, ValueError):
        director = None
    try:
        return 200, wire_director(body["workflow"], director)
    except ValueError as error:
        return 400, {"error": str(error)}
    except Exception as error:  # A workflow shaped in a way this did not expect.
        return 500, {"error": f"The workflow could not be rewired: {error}"}


def register_routes() -> bool:
    """Attach the wiring route to ComfyUI's server. No-op outside it."""
    try:
        from aiohttp import web
        from server import PromptServer
    except ImportError:
        return False
    routes = getattr(getattr(PromptServer, "instance", None), "routes", None)
    if routes is None:
        return False

    @routes.post(WIRE_ROUTE)
    async def wire(request):  # pragma: no cover - needs a running server
        try:
            body = await request.json()
        except Exception:
            body = None
        status, payload = handle_wire(body)
        return web.json_response(payload, status=status)

    return True


__all__ = ["wire_director", "handle_wire", "register_routes", "WIRE_ROUTE"]
