"""The buttons this package adds must stay out of the saved workflow.

ComfyUI saves widget values by position. A button that is saved holds a
`null`, and the next widget the Python side appends loads it — a `use_*`
switch comes back off and a reference disappears from a run nobody changed.
`{ serialize: false }` in `addWidget`'s options does not prevent that; the
flag has to be on the widget, which is what `keepOutOfWorkflow` does.
"""

import re
import shutil
import subprocess
import unittest
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "js"


class TestTheScriptsLoad(unittest.TestCase):
    def test_comfyui_scripts_are_imported_from_where_comfyui_serves_them(self):
        """`/scripts/…`, seen from `/extensions/<folder>/js/<file>`.

        One level short, the import is a 404, and the browser then drops the
        whole script without a word in the editor: no Browse buttons, no slots
        that grow, no "fetch models".
        """
        entry = (ROOT / "__init__.py").read_text(encoding="utf-8")
        served = (ROOT / re.search(r'WEB_DIRECTORY = "(.+)"', entry).group(1)).resolve()
        found = 0
        for path in served.rglob("*.js"):
            url = "http://comfy/extensions/comfyllama/" + path.relative_to(served).as_posix()
            for target in re.findall(r'from "([^"]*scripts/[^"]+)"', path.read_text("utf-8")):
                found += 1
                self.assertTrue(urljoin(url, target).startswith("http://comfy/scripts/"),
                                f"{path.name}: {target} is {urljoin(url, target)}")
        self.assertGreater(found, 0)


class TestButtonsStayOutOfTheWorkflow(unittest.TestCase):
    def test_every_button_is_kept_out(self):
        for path in WEB.glob("*.js"):
            source = path.read_text(encoding="utf-8")
            for match in re.finditer(r"addWidget\(\s*\"button\"", source):
                before = source[max(0, match.start() - 80):match.start()]
                self.assertIn(
                    "keepOutOfWorkflow(", before,
                    f"{path.name}: a button added without keepOutOfWorkflow",
                )

    def test_nodes_with_buttons_repair_old_workflows(self):
        for name in ("browser.js", "comfyllama.js"):
            source = (WEB / name).read_text(encoding="utf-8")
            self.assertIn("repairNullsOnConfigure(nodeType, nodeData)", source, name)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_a_switch_saved_as_a_button_comes_back_on(self):
        script = ROOT / "tests" / "js" / "workflow_widgets.mjs"
        completed = subprocess.run(
            ["node", str(script)], capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok", completed.stdout)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_picture_inputs_grow_one_spare_at_a_time(self):
        script = ROOT / "tests" / "js" / "image_inputs.mjs"
        completed = subprocess.run(
            ["node", str(script)], capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok", completed.stdout)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_reference_slots_grow_one_spare_per_kind(self):
        script = ROOT / "tests" / "js" / "reference_slots.mjs"
        completed = subprocess.run(
            ["node", str(script)], capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok", completed.stdout)

    def test_the_picker_refits_when_it_changes(self):
        source = (WEB / "browser.js").read_text(encoding="utf-8")
        for hook in ("onConfigure", "onConnectionsChange", "widget.callback"):
            self.assertIn(hook, source)
        self.assertIn("fitReferenceSlots(", source)


class TestAppModeAfterSaveAs(unittest.TestCase):
    """A workflow saved as a copy keeps App Mode inputs under its old id.

    ComfyUI then cannot match them: App Mode is empty, and the inputs can
    neither be removed nor their nodes deleted. comfyllama points them at the
    workflow's own id before the graph is built.
    """

    def test_the_repair_is_registered_before_the_graph_is_built(self):
        source = (WEB / "comfyllama.js").read_text(encoding="utf-8")
        self.assertIn("beforeConfigureGraph(graphData)", source)
        self.assertIn("repairAppModeIds(graphData)", source)

    @unittest.skipUnless(shutil.which("node"), "needs Node.js")
    def test_stale_entries_are_repointed_and_nothing_else(self):
        script = ROOT / "tests" / "js" / "app_mode_ids.mjs"
        completed = subprocess.run(
            ["node", str(script)], capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("ok", completed.stdout)


if __name__ == "__main__":
    unittest.main()
