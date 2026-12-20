"""Wiring the Media Director into a workflow made without it."""

from __future__ import annotations

import copy
import unittest

import test_nodes  # noqa: F401  (ComfyUI stubs before comfyllama loads)

from comfyllama.director_wire import _definition, _widgets, wire_director


def check_wiring(workflow):
    """Every wire recorded at both ends, on top and in every subgraph."""
    problems = []

    def check(nodes, links, where, sg=None):
        by_id = {n["id"]: n for n in nodes}
        for link in links:
            if isinstance(link, dict):
                lid, o, os_, t, ts = (link["id"], link["origin_id"], link["origin_slot"],
                                      link["target_id"], link["target_slot"])
            else:
                lid, o, os_, t, ts = link[:5]
            if o == -10:
                if lid not in sg["inputs"][os_]["linkIds"]:
                    problems.append(f"{where} {lid}: subgraph input lacks it")
            elif o not in by_id or lid not in (by_id[o]["outputs"][os_].get("links") or []):
                problems.append(f"{where} {lid}: origin {o}.{os_} lacks it")
            if t == -20:
                continue
            if t not in by_id or by_id[t]["inputs"][ts].get("link") != lid:
                problems.append(f"{where} {lid}: target {t}.{ts} lacks it")
        ids = {(l["id"] if isinstance(l, dict) else l[0]) for l in links}
        for node in nodes:
            for entry in node.get("inputs") or []:
                if entry.get("link") is not None and entry["link"] not in ids:
                    problems.append(f"{where} node {node['id']}.{entry['name']} -> missing {entry['link']}")
            for out in node.get("outputs") or []:
                for lid in out.get("links") or []:
                    if lid not in ids:
                        problems.append(f"{where} node {node['id']} output -> missing {lid}")

    check(workflow["nodes"], workflow["links"], "top")
    for sg in workflow.get("definitions", {}).get("subgraphs", []):
        check(sg["nodes"], sg["links"], sg["id"], sg)
        for node in workflow["nodes"]:
            if node["type"] == sg["id"]:
                if [e["name"] for e in node["inputs"]] != [e["name"] for e in sg["inputs"]]:
                    problems.append(f"instance {node['id']} out of step with its subgraph")
    return problems


def node(nid, kind, inputs=(), outputs=(), widgets=None, title=None, mode=0, pos=(0, 0)):
    entry = {"id": nid, "type": kind, "pos": list(pos), "size": [200, 100], "flags": {},
             "order": 0, "mode": mode,
             "inputs": [{"name": n, "type": t, "link": None, **({"widget": {"name": n}} if w else {})}
                        for n, t, w in inputs],
             "outputs": [{"name": n, "type": t, "links": []} for n, t in outputs],
             "properties": {}, "widgets_values": list(widgets or [])}
    if title:
        entry["title"] = title
    return entry


def h3(nid, refs, pos=(0, 0), title=None):
    inputs = [("clip", "CLIP", False), ("prompt", "STRING", True), ("width", "INT", True),
              ("height", "INT", True), ("length", "INT", True), ("ref_image_size", "COMBO", True),
              ("vae", "VAE", False), ("audio_vae", "VAE", False)]
    inputs += [(name, kind, False) for name, kind in refs]
    made = node(nid, "MiniMaxH3ReferenceToVideo", inputs,
                [("positive", "CONDITIONING"), ("LATENT", "LATENT")],
                ["", 1344, 768, 124, "match"], title=title, pos=pos)
    made["widgets_values_named"] = {"ref_image_size": "match"}
    return made


class Builder:
    def __init__(self):
        self.w = {"id": "old-id", "last_node_id": 0, "last_link_id": 0, "nodes": [], "links": [],
                  "groups": [], "definitions": {"subgraphs": []}, "extra": {}, "version": 0.4}
        self.next = 1

    def add(self, *nodes):
        for n in nodes:
            self.w["nodes"].append(n)
            self.w["last_node_id"] = max(self.w["last_node_id"], n["id"])

    def by_id(self, nid):
        return next(n for n in self.w["nodes"] if n["id"] == nid)

    def wire(self, o, oname, t, tname, nodes=None, links=None):
        nodes = nodes if nodes is not None else self.w["nodes"]
        links = links if links is not None else self.w["links"]
        lid = self.next
        self.next += 1
        origin = next(n for n in nodes if n["id"] == o)
        target = next(n for n in nodes if n["id"] == t)
        oslot = next(i for i, x in enumerate(origin["outputs"]) if x["name"] == oname)
        tslot = next(i for i, x in enumerate(target["inputs"]) if x["name"] == tname)
        origin["outputs"][oslot]["links"].append(lid)
        target["inputs"][tslot]["link"] = lid
        kind = origin["outputs"][oslot]["type"]
        if links is self.w["links"]:
            links.append([lid, o, oslot, t, tslot, kind])
        else:
            links.append({"id": lid, "origin_id": o, "origin_slot": oslot, "target_id": t,
                          "target_slot": tslot, "type": kind})
        self.w["last_link_id"] = max(self.w["last_link_id"], lid)
        return lid


def director_values(workflow, nid):
    order = [name for name, _ in _widgets(_definition("MediaDirector"))]
    director = next(n for n in workflow["nodes"] if n["id"] == nid)
    return dict(zip(order, director["widgets_values"]))


def origin_type(workflow, lid, graph=None):
    graph = graph or workflow
    link = next(l for l in graph["links"] if (l["id"] if isinstance(l, dict) else l[0]) == lid)
    origin = link["origin_id"] if isinstance(link, dict) else link[1]
    if origin == -10:
        return "subgraph input"
    return next(n for n in graph["nodes"] if n["id"] == origin)["type"]


class TestOnTheTopLevel(unittest.TestCase):
    """One stock H3 node, its loaders, a prompt box, a size node and a starting image."""

    def build(self):
        b = Builder()
        b.add(
            node(1, "LoadImage", outputs=[("IMAGE", "IMAGE"), ("MASK", "MASK")],
                 widgets=["cat.png", "image"], title="Reference picture", pos=(-400, 0)),
            node(2, "LoadAudio", outputs=[("AUDIO", "AUDIO")], widgets=["song.flac"],
                 pos=(-400, 200)),
            node(3, "PrimitiveStringMultiline", outputs=[("STRING", "STRING")],
                 widgets=["a cat crosses a sunny street"], title="Prompt"),
            node(4, "ResolutionSelector", outputs=[("width", "INT"), ("height", "INT")],
                 widgets=["16:9 (Widescreen)", 0.5, 32]),
            h3(5, [("ref_images.ref_image_0", "IMAGE"), ("ref_audios.ref_audio_0", "AUDIO")],
               pos=(800, 0)),
            node(6, "CLIPLoader", outputs=[("CLIP", "CLIP")]),
            node(7, "VAELoader", outputs=[("VAE", "VAE")]),
            node(8, "VAELoader", outputs=[("VAE", "VAE")]),
            node(9, "BasicGuider", [("conditioning", "CONDITIONING", False)]),
            node(10, "MiniMaxH3AddGuide", [("positive", "CONDITIONING", False),
                                           ("image", "IMAGE", False)],
                 [("positive", "CONDITIONING")]),
            node(11, "LoadImage", outputs=[("IMAGE", "IMAGE"), ("MASK", "MASK")],
                 widgets=["start.png", "image"], title="Starting image", pos=(-400, 400)),
            node(12, "LoadImage", outputs=[("IMAGE", "IMAGE"), ("MASK", "MASK")], mode=4,
                 title="Unused reference loader", pos=(-400, 600)),
        )
        b.wire(1, "IMAGE", 5, "ref_images.ref_image_0")
        b.wire(2, "AUDIO", 5, "ref_audios.ref_audio_0")
        b.wire(3, "STRING", 5, "prompt")
        b.wire(4, "width", 5, "width")
        b.wire(4, "height", 5, "height")
        b.wire(6, "CLIP", 5, "clip")
        b.wire(7, "VAE", 5, "vae")
        b.wire(8, "VAE", 5, "audio_vae")
        b.wire(5, "positive", 9, "conditioning")
        b.wire(11, "IMAGE", 10, "image")
        b.w["groups"] = [{"title": "References", "bounding": [-450, -50, 300, 320]},
                         {"title": "Generation", "bounding": [700, -50, 400, 400]}]
        b.w["extra"]["linearData"] = {"inputs": [["old-id:3:value", "value"],
                                                 ["old-id:4:megapixels", "megapixels"]],
                                      "outputs": ["9"]}
        return b.w

    def setUp(self):
        self.original = self.build()
        self.result = wire_director(copy.deepcopy(self.original))
        self.w = self.result["workflow"]
        self.nodes = {n["id"]: n for n in self.w["nodes"]}

    def test_the_wiring_is_whole(self):
        self.assertTrue(self.result["changed"])
        self.assertEqual(check_wiring(self.w), [])

    def test_the_input_is_left_alone(self):
        self.assertEqual(self.build(), self.original)
        self.assertNotEqual(self.w["id"], "old-id")

    def test_the_h3_node_becomes_a_slots_node_fed_by_the_director(self):
        slots = self.nodes[5]
        self.assertEqual(slots["type"], "MiniMaxH3ReferencesFlat")
        links = {e["name"]: e["link"] for e in slots["inputs"] if e.get("link")}
        self.assertEqual(origin_type(self.w, links["references"]), "MediaDirector")
        self.assertEqual(origin_type(self.w, links["prompt"]), "MediaDirector")
        self.assertEqual(origin_type(self.w, links["width"]), "MediaDirector")
        self.assertEqual(origin_type(self.w, links["clip"]), "CLIPLoader")
        self.assertNotIn("image_1", links)
        # Its own downstream wire is kept.
        self.assertEqual(self.nodes[9]["inputs"][0]["link"], slots["outputs"][0]["links"][0])

    def test_what_it_replaces_hands_over_its_settings(self):
        values = director_values(self.w, self.result["director"])
        self.assertEqual(values["prompt"], "a cat crosses a sunny street")
        self.assertEqual((values["aspect_ratio"], values["megapixels"], values["divisible_by"]),
                         ("16:9", 0.5, 32))

    def test_the_replaced_nodes_go(self):
        for gone in (1, 2, 3, 4, 11, 12):
            self.assertNotIn(gone, self.nodes)
        self.assertEqual([g["title"] for g in self.w["groups"]], ["Generation"])

    def test_the_starting_image_goes_through_a_starting_image_node(self):
        guide_link = self.nodes[10]["inputs"][1]["link"]
        self.assertEqual(origin_type(self.w, guide_link), "MiniMaxH3StartingImage")
        start = next(n for n in self.w["nodes"] if n["type"] == "MiniMaxH3StartingImage")
        self.assertEqual(origin_type(self.w, start["inputs"][0]["link"]), "MediaDirector")

    def test_the_llms_answer_is_shown(self):
        previews = [n for n in self.w["nodes"] if n["type"] == "LlamaCppPreviewText"]
        self.assertEqual(sorted(n["title"] for n in previews),
                         ["llamacpp [answer]", "llamacpp [thinking]"])

    def test_app_mode_follows(self):
        pins = [key.split(":", 1)[1] for key, _ in self.w["extra"]["linearData"]["inputs"]]
        director = self.result["director"]
        self.assertIn(f"{director}:megapixels", pins)  # the size node's pin, moved over
        self.assertIn(f"{director}:prompt", pins)
        self.assertNotIn("3:value", pins)
        self.assertFalse(any(p.endswith(":prompt_2") for p in pins))  # one segment
        self.assertTrue(all(k.startswith(self.w["id"] + ":") for k, _ in
                            self.w["extra"]["linearData"]["inputs"]))
        self.assertEqual(self.w["extra"]["linearData"]["outputs"], ["9"])

    def test_an_existing_director_is_the_one_used(self):
        w = self.build()
        w["nodes"].append(node(50, "MediaDirector", pos=(-900, 0)))
        result = wire_director(w, 50)
        self.assertEqual(result["director"], 50)
        self.assertEqual(sum(n["type"] == "MediaDirector" for n in result["workflow"]["nodes"]), 1)
        self.assertEqual(check_wiring(result["workflow"]), [])

    def test_nothing_to_do_says_so(self):
        b = Builder()
        b.add(node(1, "CheckpointLoaderSimple", outputs=[("MODEL", "MODEL")]))
        result = wire_director(b.w)
        self.assertFalse(result["changed"])
        self.assertIsNone(result["workflow"])
        self.assertTrue(result["unplaced"])


class TestInASubgraph(unittest.TestCase):
    """Two segments in a subgraph, a continuation's computed reference, segment controls."""

    SG = "aaaaaaaa-0000-4000-8000-000000000001"

    def build(self):
        b = Builder()
        names = [("clip", "CLIP"), ("prompt", "STRING"), ("prompt_2", "STRING"), ("width", "INT"),
                 ("height", "INT"), ("ref_images.ref_image_0", "IMAGE"),
                 ("ref_audios.ref_audio_0", "AUDIO"), ("multiple_segments", "BOOLEAN"),
                 ("segment_index", "INT"), ("on_false", "FLOAT")]
        labels = {"on_false": "Duration per segment"}
        inner_nodes = [
            h3(11, [("ref_images.ref_image_0", "IMAGE"), ("ref_videos.ref_video_0", "IMAGE"),
                    ("ref_audios.ref_audio_0", "AUDIO")], title="Segment 1"),
            h3(12, [("ref_images.ref_image_0", "IMAGE")], title="Segment 2", pos=(0, 800)),
            node(13, "ComfySwitchNode", outputs=[("output", "*")], title="Motion tail"),
            node(14, "ComfyMathExpression", [("values.a", "FLOAT", False)],
                 [("FLOAT", "FLOAT"), ("INT", "INT"), ("BOOL", "BOOLEAN")]),
            node(15, "ComfyMathExpression", [("values.a", "INT", False), ("values.b", "BOOLEAN", False)],
                 [("FLOAT", "FLOAT"), ("INT", "INT"), ("BOOL", "BOOLEAN")]),
        ]
        sg = {"id": self.SG, "name": "Generation", "nodes": inner_nodes, "links": [],
              "inputs": [{"id": f"in-{i}", "name": n, "type": t, "linkIds": [],
                          **({"label": labels[n]} if n in labels else {})}
                         for i, (n, t) in enumerate(names)],
              "outputs": [], "state": {"lastNodeId": 15, "lastLinkId": 0}}
        b.w["definitions"]["subgraphs"].append(sg)

        def inner(name, target, tname):
            lid = b.next
            b.next += 1
            index = [x["name"] for x in sg["inputs"]].index(name)
            target_node = next(n for n in inner_nodes if n["id"] == target)
            slot = [x["name"] for x in target_node["inputs"]].index(tname)
            sg["links"].append({"id": lid, "origin_id": -10, "origin_slot": index,
                                "target_id": target, "target_slot": slot,
                                "type": sg["inputs"][index]["type"]})
            sg["inputs"][index]["linkIds"].append(lid)
            target_node["inputs"][slot]["link"] = lid

        for seg in (11, 12):
            inner("clip", seg, "clip")
            inner("width", seg, "width")
            inner("height", seg, "height")
            inner("ref_images.ref_image_0", seg, "ref_images.ref_image_0")
        inner("prompt", 11, "prompt")
        inner("prompt_2", 12, "prompt")
        inner("ref_audios.ref_audio_0", 11, "ref_audios.ref_audio_0")
        inner("on_false", 14, "values.a")
        inner("segment_index", 15, "values.a")
        inner("multiple_segments", 15, "values.b")
        b.wire(13, "output", 11, "ref_videos.ref_video_0", inner_nodes, sg["links"])
        b.wire(14, "INT", 11, "length", inner_nodes, sg["links"])

        instance = node(30, self.SG, [(n, t, False) for n, t in names], pos=(1000, 0))
        for entry in instance["inputs"]:
            if entry["name"] in labels:
                entry["label"] = labels[entry["name"]]
        b.add(
            instance,
            node(31, "CLIPLoader", outputs=[("CLIP", "CLIP")]),
            node(32, "PrimitiveStringMultiline", outputs=[("STRING", "STRING")],
                 widgets=["<Prompt>"], title="Prompt | Segment 1"),
            node(33, "PrimitiveStringMultiline", outputs=[("STRING", "STRING")],
                 widgets=["she jumps the river"], title="Segment 2 prompt"),
            node(34, "ResolutionSelector", outputs=[("width", "INT"), ("height", "INT")],
                 widgets=["4:3 (Standard)", 0.3, 32]),
            node(35, "LoadImage", outputs=[("IMAGE", "IMAGE"), ("MASK", "MASK")], mode=4,
                 title="Starting image"),
            node(36, "ImageResizeKJv2", [("image", "IMAGE", False)], [("IMAGE", "IMAGE")]),
            node(37, "LoadAudio", outputs=[("AUDIO", "AUDIO")], mode=4),
            node(38, "PrimitiveBoolean", outputs=[("BOOLEAN", "BOOLEAN")], widgets=[True]),
            node(39, "PrimitiveInt", outputs=[("INT", "INT")], widgets=[0]),
            node(40, "PrimitiveFloat", outputs=[("FLOAT", "FLOAT")], widgets=[10.0],
                 title="Duration per segment (seconds)"),
            node(41, "MiniMaxH3AddGuide", [("image", "IMAGE", False)], [("positive", "CONDITIONING")]),
        )
        b.wire(31, "CLIP", 30, "clip")
        b.wire(32, "STRING", 30, "prompt")
        b.wire(33, "STRING", 30, "prompt_2")
        b.wire(34, "width", 30, "width")
        b.wire(34, "height", 30, "height")
        b.wire(35, "IMAGE", 36, "image")
        b.wire(36, "IMAGE", 30, "ref_images.ref_image_0")
        b.wire(36, "IMAGE", 41, "image")
        b.wire(37, "AUDIO", 30, "ref_audios.ref_audio_0")
        b.wire(38, "BOOLEAN", 30, "multiple_segments")
        b.wire(39, "INT", 30, "segment_index")
        b.wire(40, "FLOAT", 30, "on_false")
        return b.w

    def setUp(self):
        self.result = wire_director(self.build())
        self.w = self.result["workflow"]
        self.sg = self.w["definitions"]["subgraphs"][0]
        self.inner = {n["id"]: n for n in self.sg["nodes"]}
        self.nodes = {n["id"]: n for n in self.w["nodes"]}

    def links_of(self, n):
        return {e["name"]: e["link"] for e in n["inputs"] if e.get("link")}

    def test_the_wiring_is_whole(self):
        self.assertEqual(check_wiring(self.w), [], self.result["report"])

    def test_both_segments_take_the_references_on_one_input(self):
        names = [x["name"] for x in self.sg["inputs"]]
        self.assertIn("references", names)
        self.assertFalse(any(n.startswith("ref_") for n in names))
        for seg in (11, 12):
            links = self.links_of(self.inner[seg])
            self.assertEqual(origin_type(self.w, links["references"], self.sg), "subgraph input")
        outer = self.links_of(self.nodes[30])["references"]
        self.assertEqual(origin_type(self.w, outer), "MediaDirector")

    def test_a_reference_the_workflow_computes_keeps_its_wire(self):
        links = self.links_of(self.inner[11])
        self.assertEqual(origin_type(self.w, links["video_1"], self.sg), "ComfySwitchNode")
        self.assertEqual(origin_type(self.w, links["length"], self.sg), "ComfyMathExpression")

    def test_each_segment_gets_its_prompt_in_order(self):
        director = self.result["director"]
        outer = self.links_of(self.nodes[30])
        slot_names = [o["name"] for o in self.nodes[director]["outputs"]]
        for name, expected in (("prompt", "prompt"), ("prompt_2", "prompt_2")):
            link = next(l for l in self.w["links"] if l[0] == outer[name])
            self.assertEqual((link[1], slot_names[link[2]]), (director, expected))
        values = director_values(self.w, director)
        # A placeholder is not an idea; a real segment prompt becomes its note.
        self.assertEqual((values["prompt"], values["prompt_2"]), ("", "she jumps the river"))

    def test_the_segment_controls_and_duration_follow_the_director(self):
        outer = self.links_of(self.nodes[30])
        self.assertEqual(origin_type(self.w, outer["multiple_segments"]), "ComfyMathExpression")
        self.assertEqual(origin_type(self.w, outer["segment_index"]), "ComfyMathExpression")
        self.assertEqual(origin_type(self.w, outer["on_false"]), "MediaDirector")
        values = director_values(self.w, self.result["director"])
        # Two segments of 10 s, counted the way the workflow joins them.
        from comfyllama.nodes.director import h3_frames, take_frames

        self.assertAlmostEqual(values["duration"], round(take_frames(2, h3_frames(240)) / 24, 2))
        self.assertEqual(values["max_segment_seconds"], 10.0)
        for gone in (32, 33, 34, 35, 37, 38, 39, 40):
            self.assertNotIn(gone, self.nodes)

    def test_the_resized_starting_image_still_reaches_the_guide(self):
        self.assertIn(36, self.nodes)
        resize_in = self.links_of(self.nodes[36])["image"]
        self.assertEqual(origin_type(self.w, resize_in), "MiniMaxH3StartingImage")
        start = next(n for n in self.w["nodes"] if n["type"] == "MiniMaxH3StartingImage")
        self.assertEqual(start["mode"], 4)  # bypassed, as the loader was

    def test_the_old_reference_wire_from_the_resize_is_gone(self):
        targets = [l[3] for l in self.w["links"] if l[1] == 36]
        self.assertEqual(targets, [41])


class TestTheRoute(unittest.TestCase):
    def test_a_workflow_comes_back_rewired(self):
        from comfyllama.director_wire import handle_wire

        status, body = handle_wire({"workflow": TestOnTheTopLevel().build(), "director": None})
        self.assertEqual(status, 200)
        self.assertTrue(body["changed"])
        self.assertEqual(check_wiring(body["workflow"]), [])

    def test_no_workflow_is_refused(self):
        from comfyllama.director_wire import handle_wire

        self.assertEqual(handle_wire(None)[0], 400)
        self.assertEqual(handle_wire({"workflow": {"links": []}})[0], 400)

    def test_the_editor_offers_it_on_the_director(self):
        import os

        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        source = open(os.path.join(root, "web", "js", "comfyllama.js"), encoding="utf-8").read()
        self.assertIn("getExtraMenuOptions", source)
        self.assertIn("/comfyllama/director/wire", source)
        self.assertIn("app.loadGraphData(result.workflow", source)
        init = open(os.path.join(root, "comfyllama", "__init__.py"), encoding="utf-8").read()
        self.assertIn("register_wire_routes()", init)

if __name__ == "__main__":
    unittest.main()
