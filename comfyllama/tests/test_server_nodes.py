"""Tests for the llama-server nodes.

A stub HTTP server that speaks the llama.cpp endpoints is started on a random
port, so the nodes are exercised over a real socket, including SSE streaming.
"""

from __future__ import annotations

import base64
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

# Importing test_nodes also installs the ComfyUI stubs.
from test_nodes import HAVE_IMAGING, sampling_args  # noqa: F401

from comfyllama.api import probe_models
from comfyllama.nodes import remote
from comfyllama.nodes.generation import LlamaCppGrammar, LlamaCppSampling
from comfyllama.server import (LlamaServer, LlamaServerError, apply_grammar,
                               apply_thinking, build_auth_header, build_payload,
                               credentials_from_url, normalize_base_url,
                               resolve_secret, SECRET_ENV_ALLOW)


class StubHandler(BaseHTTPRequestHandler):
    """Implements just enough of llama-server for the nodes under test."""

    server_version = "llama.cpp-stub"

    def log_message(self, *args):  # silence the test output
        pass

    # -- helpers -----------------------------------------------------------

    def _json(self, payload, status=200):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _sse(self, events):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            # A plain string is a raw line, for the `error:` form.
            line = event if isinstance(event, str) else f"data: {json.dumps(event)}"
            self.wfile.write(f"{line}\n\n".encode())
            self.wfile.flush()
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw or b"{}")

    def _record(self, path, payload):
        state = self.server.state
        state["requests"].append({
            "path": path,
            "payload": payload,
            "authorization": self.headers.get("Authorization"),
        })

    # -- routes ------------------------------------------------------------

    def do_GET(self):
        state = self.server.state
        if self.path == "/health":
            self._record(self.path, None)
            self._json(state["health"], state["health_status"])
        elif self.path == "/v1/models":
            self._record(self.path, None)
            modalities = state.get("modalities") or {}
            self._json({"data": [
                {"id": name, **({"architecture": {"input_modalities": modalities[name]}}
                                if name in modalities else {})}
                for name in state["models"]]})
        elif self.path == "/props":
            self._record(self.path, None)
            self._json(state["props"])
        else:
            self._json({"error": {"message": "not found"}}, 404)

    def do_POST(self):
        state = self.server.state
        payload = self._body()
        self._record(self.path, payload)

        if self.path == "/tokenize":
            return self._json({"tokens": list(range(len(payload["content"].split())))})
        if self.path in ("/v1/chat/completions", "/completion"):
            requested = payload.get("model")
            if state["strict_models"] and requested not in state["models"]:
                return self._json({"error": {
                    "message": f"model '{requested}' not found"}}, 404)
        if self.path == "/v1/chat/completions":
            # What llama-server says about media its projector cannot take.
            kinds = {part.get("type") for message in payload.get("messages", [])
                     if isinstance(message.get("content"), list)
                     for part in message["content"]}
            for kind, wire in (("audio", "input_audio"), ("video", "input_video")):
                if kind in state.get("refuse", set()) and wire in kinds:
                    return self._json({"error": {"message":
                        f"{kind} input is not supported - hint: if this is "
                        "unexpected, you may need to provide the mmproj"}}, 500)
            if state["error"]:
                return self._json({"error": {"message": state["error"]}}, 400)
            events = [{"choices": [{"delta": {"reasoning_content": piece}}]}
                      for piece in state["reasoning_pieces"]]
            events += [{"choices": [{"delta": {"content": piece}}]}
                       for piece in state["pieces"]]
            if state.get("stream_error") is not None:
                events.append(state["stream_error"])
            events.append({"choices": [{"delta": {}, "finish_reason":
                                         state.get("finish_reason", "stop")}]})
            return self._sse(events)
        if self.path == "/completion":
            if state["error"]:
                return self._json({"error": {"message": state["error"]}}, 400)
            events = [{"content": piece, "stop": False} for piece in state["pieces"]]
            events.append({"content": "", "stop": True, "stopped_eos": True})
            return self._sse(events)
        self._json({"error": {"message": "not found"}}, 404)


class QuietHTTPServer(HTTPServer):
    """Swallows the broken-pipe noise from interrupted streams."""

    def handle_error(self, request, client_address):
        pass


class StubServer:
    def __init__(self):
        self.httpd = QuietHTTPServer(("127.0.0.1", 0), StubHandler)
        self.httpd.state = {
            "requests": [],
            "pieces": ["Hello", " world"],
            "reasoning_pieces": [],
            "models": ["stub-model", "big-model"],
            "strict_models": False,
            "health": {"status": "ok"},
            "health_status": 200,
            "props": {"default_generation_settings": {"n_ctx": 8192},
                      "chat_template": "chatml"},
            "error": None,
        }
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    @property
    def state(self):
        return self.httpd.state

    @property
    def url(self):
        host, port = self.httpd.server_address[:2]
        return f"http://{host}:{port}"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class ServerTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.stub = StubServer()

    @classmethod
    def tearDownClass(cls):
        cls.stub.stop()

    def setUp(self):
        self.stub.state["requests"].clear()
        self.stub.state["pieces"] = ["Hello", " world"]
        self.stub.state["reasoning_pieces"] = []
        self.stub.state["finish_reason"] = "stop"
        self.stub.state["error"] = None
        self.stub.state["models"] = ["stub-model", "big-model"]
        self.stub.state["strict_models"] = False
        self.stub.state["health"] = {"status": "ok"}
        self.stub.state["health_status"] = 200
        self.stub.state["modalities"] = {}
        self.stub.state["refuse"] = set()

    def connect(self, **kwargs):
        options = {"base_url": self.stub.url, "timeout": 10, "check_connection": False}
        options.update(kwargs)
        return remote.LlamaServerConnect().connect(**options)[0]

    def requests_to(self, path):
        return [r for r in self.stub.state["requests"] if r["path"] == path]


class TestUrlHandling(unittest.TestCase):
    def test_scheme_is_added_and_trailing_v1_stripped(self):
        self.assertEqual(normalize_base_url("127.0.0.1:8080"), "http://127.0.0.1:8080")
        self.assertEqual(normalize_base_url("http://host:8080/v1/"), "http://host:8080")
        self.assertEqual(normalize_base_url(" http://host:8080/ "), "http://host:8080")

    def test_empty_or_invalid_url_is_rejected(self):
        for value in ("", "   ", "http://"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_base_url(value)

    def test_loopback_bypasses_the_proxy(self):
        def has_proxy_handler(connection):
            return any(type(h).__name__ == "ProxyHandler"
                       for h in connection._opener.handlers)

        previous = os.environ.get("http_proxy")
        os.environ["http_proxy"] = "http://proxy.invalid:3128"
        try:
            self.assertFalse(has_proxy_handler(LlamaServer("http://127.0.0.1:8080")))
            self.assertTrue(has_proxy_handler(LlamaServer("http://gpu-box.lan:8080")))
        finally:
            if previous is None:
                del os.environ["http_proxy"]
            else:
                os.environ["http_proxy"] = previous


class TestAuthHeaders(unittest.TestCase):
    def test_auto_picks_bearer_basic_or_nothing(self):
        self.assertIsNone(build_auth_header("auto"))
        self.assertEqual(build_auth_header("auto", api_key="tok"), "Bearer tok")
        self.assertEqual(build_auth_header("auto", username="u", password="p"),
                         "Basic " + base64.b64encode(b"u:p").decode())
        # A username wins over a token, since basic auth needs both fields.
        self.assertTrue(build_auth_header("auto", api_key="tok", username="u")
                        .startswith("Basic "))

    def test_none_suppresses_filled_in_credentials(self):
        self.assertIsNone(build_auth_header("none", api_key="tok", username="u"))

    def test_basic_allows_an_empty_password(self):
        self.assertEqual(build_auth_header("basic", username="u"),
                         "Basic " + base64.b64encode(b"u:").decode())

    def test_forcing_a_mode_without_its_field_is_an_error(self):
        with self.assertRaises(ValueError) as ctx:
            build_auth_header("bearer", username="u", password="p")
        self.assertIn("api_key", str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            build_auth_header("basic", api_key="tok")
        self.assertIn("username", str(ctx.exception))

    def test_unicode_credentials_are_encoded_as_utf8(self):
        header = build_auth_header("basic", username="jörg", password="pä")
        self.assertEqual(header,
                         "Basic " + base64.b64encode("jörg:pä".encode()).decode())

    def test_env_indirection_keeps_secrets_out_of_the_workflow(self):
        os.environ["COMFYLLAMA_TEST_TOKEN"] = "from-env"
        try:
            self.assertEqual(build_auth_header("bearer", api_key="env:COMFYLLAMA_TEST_TOKEN"),
                             "Bearer from-env")
            self.assertEqual(resolve_secret(" env:COMFYLLAMA_TEST_TOKEN "), "from-env")
        finally:
            del os.environ["COMFYLLAMA_TEST_TOKEN"]

    def test_missing_environment_variable_names_the_variable(self):
        os.environ.pop("COMFYLLAMA_TEST_MISSING", None)
        with self.assertRaises(ValueError) as ctx:
            build_auth_header("bearer", api_key="env:COMFYLLAMA_TEST_MISSING")
        self.assertIn("COMFYLLAMA_TEST_MISSING", str(ctx.exception))

    def test_env_indirection_reads_only_names_meant_for_it(self):
        """Not a way to read any secret ComfyUI was started with.

        Whoever can reach ComfyUI chooses the server a credential is sent to,
        so `env:AWS_SECRET_ACCESS_KEY` pointed at their own server used to hand
        it over.
        """
        os.environ["SOME_CLOUD_SECRET"] = "not-for-llama"
        os.environ.pop(SECRET_ENV_ALLOW, None)
        try:
            with self.assertRaises(ValueError) as ctx:
                resolve_secret("env:SOME_CLOUD_SECRET")
            self.assertIn(SECRET_ENV_ALLOW, str(ctx.exception))
            self.assertNotIn("not-for-llama", str(ctx.exception))

            # Listed by name, it is followed.
            os.environ[SECRET_ENV_ALLOW] = "OTHER, SOME_CLOUD_SECRET"
            self.assertEqual(resolve_secret("env:SOME_CLOUD_SECRET"), "not-for-llama")
            # The list is never itself a credential.
            with self.assertRaises(ValueError):
                resolve_secret(f"env:{SECRET_ENV_ALLOW}")
        finally:
            os.environ.pop("SOME_CLOUD_SECRET", None)
            os.environ.pop(SECRET_ENV_ALLOW, None)

    def test_the_documented_names_still_work(self):
        os.environ["LLAMA_API_KEY"] = "sk-llama"
        try:
            self.assertEqual(resolve_secret("env:LLAMA_API_KEY"), "sk-llama")
        finally:
            del os.environ["LLAMA_API_KEY"]

    def test_the_model_probe_route_cannot_read_other_secrets(self):
        from comfyllama.api import probe_models

        os.environ["SOME_CLOUD_SECRET"] = "not-for-llama"
        try:
            result = probe_models({
                "base_url": "http://127.0.0.1:9",
                "api_key": "env:SOME_CLOUD_SECRET",
                "auth": "bearer",
            })
        finally:
            os.environ.pop("SOME_CLOUD_SECRET", None)
        self.assertEqual(result["models"], [])
        self.assertIn("will not read", result["error"])

    def test_plain_values_are_passed_through_untouched(self):
        self.assertEqual(resolve_secret("  sk-literal  "), "sk-literal")
        self.assertEqual(resolve_secret(""), "")

    def test_credentials_in_the_url_are_extracted_and_stripped(self):
        self.assertEqual(credentials_from_url("http://bob:s3cr3t@host:8080"),
                         ("bob", "s3cr3t"))
        self.assertEqual(normalize_base_url("http://bob:s3cr3t@host:8080"),
                         "http://host:8080")
        self.assertEqual(credentials_from_url("http://host:8080"), ("", ""))
        # Percent-encoded characters are decoded.
        self.assertEqual(credentials_from_url("http://bo%40b:p%3Aw@host")[0], "bo@b")

    def test_url_credentials_become_basic_auth(self):
        connection = LlamaServer("http://bob:s3cr3t@host:8080")
        self.assertEqual(connection.base_url, "http://host:8080")
        self.assertEqual(connection._headers()["Authorization"],
                         "Basic " + base64.b64encode(b"bob:s3cr3t").decode())

    def test_explicit_fields_win_over_url_credentials(self):
        connection = LlamaServer("http://bob:s3cr3t@host:8080", username="alice",
                                 password="other")
        self.assertEqual(connection._headers()["Authorization"],
                         "Basic " + base64.b64encode(b"alice:other").decode())

    def test_repr_does_not_leak_the_credential(self):
        text = repr(LlamaServer("http://host:8080", api_key="super-secret"))
        self.assertNotIn("super-secret", text)
        self.assertIn("authenticated", text)


class TestPayloads(unittest.TestCase):
    def test_openai_payload_keeps_max_tokens_and_sends_nothing_extra(self):
        from comfyllama.backend import sampler_kwargs

        payload = build_payload(
            sampler_kwargs(max_tokens=32, temperature=0.5, top_p=0.9, seed=3,
                           sampling=None), native=False)
        self.assertEqual(payload["max_tokens"], 32)
        # Nothing beyond the node's own controls is sent unless switched on.
        self.assertEqual(set(payload), {"max_tokens", "temperature", "top_p", "seed"})

    def test_enabled_mirostat_is_renamed_for_the_server(self):
        from comfyllama.backend import sampler_kwargs

        sampling = LlamaCppSampling().build(**sampling_args(
            use_mirostat=True, mirostat_mode=2))[0]
        payload = build_payload(
            sampler_kwargs(max_tokens=32, temperature=0.5, top_p=0.9, seed=3,
                           sampling=sampling), native=False)
        self.assertEqual(payload["mirostat"], 2)
        self.assertNotIn("mirostat_mode", payload)

    def test_native_payload_uses_n_predict(self):
        from comfyllama.backend import sampler_kwargs

        payload = build_payload(
            sampler_kwargs(max_tokens=0, temperature=0.5, top_p=0.9, seed=3,
                           sampling=None), native=True)
        self.assertEqual(payload["n_predict"], -1)  # 0 tokens means "no limit"
        self.assertNotIn("max_tokens", payload)

    def test_grammar_modes_map_to_the_right_fields(self):
        gbnf = LlamaCppGrammar().build("gbnf", 'root ::= "a"')[0]
        schema = LlamaCppGrammar().build("json_schema", '{"type": "object"}')[0]
        obj = LlamaCppGrammar().build("json_object", "")[0]

        self.assertEqual(apply_grammar({}, gbnf, native=False)["grammar"], 'root ::= "a"')
        self.assertEqual(apply_grammar({}, gbnf, native=True)["grammar"], 'root ::= "a"')

        chat_schema = apply_grammar({}, schema, native=False)["response_format"]
        self.assertEqual(chat_schema["type"], "json_schema")
        self.assertEqual(chat_schema["json_schema"]["schema"], {"type": "object"})
        self.assertEqual(apply_grammar({}, schema, native=True)["json_schema"],
                         {"type": "object"})

        self.assertEqual(apply_grammar({}, obj, native=False)["response_format"],
                         {"type": "json_object"})
        self.assertEqual(apply_grammar({}, None, native=False), {})


class TestPromptWriter(ServerTestCase):
    """The segment prompts, over the wire the way a real server sends them."""

    ANSWER = ("=== SHARED ===\npeople: A red fox.\n\n=== SEGMENT 1 ===\nIt runs.\n\n"
              "=== SEGMENT 2 ===\nIt stops.")

    def write(self, **kwargs):
        from comfyllama.nodes.segments import ReferencePromptWriter, forget_answers

        forget_answers()
        out = ReferencePromptWriter().write(prompt="a fox", segments=2, duration=20,
                                            base_url=self.stub.url, timeout=10, **kwargs)
        return dict(zip(ReferencePromptWriter.RETURN_NAMES, out["result"]))

    def test_one_request_becomes_a_prompt_per_segment(self):
        # In small pieces, so a divider arrives broken across several.
        self.stub.state["pieces"] = [self.ANSWER[i:i + 5] for i in range(0, len(self.ANSWER), 5)]
        self.stub.state["reasoning_pieces"] = ["Let me ", "think."]
        out = self.write()
        self.assertIn("[Shot 1] A red fox. It runs.\n", out["prompt_1"])
        self.assertIn("running. A red fox. It runs. It stops.\n", out["prompt_2"])
        self.assertEqual(out["prompt_3"], "")
        self.assertEqual(out["thinking"], "Let me think.")
        asked = [r for r in self.stub.state["requests"] if r["path"] == "/v1/chat/completions"]
        self.assertEqual(len(asked), 1)
        self.assertEqual(asked[0]["payload"]["max_tokens"], 32768)
        # Free to think first: nothing holds the answer to a grammar.
        self.assertNotIn("response_format", asked[0]["payload"])

    def test_an_answer_the_server_cut_off_is_refused(self):
        self.stub.state["pieces"] = [self.ANSWER]
        self.stub.state["finish_reason"] = "length"
        with self.assertRaisesRegex(ValueError, "ran out of tokens"):
            self.write()


class TestConnectNode(ServerTestCase):
    def test_auto_takes_the_model_the_server_reports(self):
        connection, model = remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertEqual(model, "stub-model")
        self.assertTrue(self.requests_to("/health"))

    def test_explicit_model_is_kept(self):
        _, model = remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=False,
            model="my-model")
        self.assertEqual(model, "my-model")
        self.assertFalse(self.requests_to("/v1/models"))

    def test_a_not_ready_server_does_not_fail_the_graph(self):
        # Routers load models on demand, so "not ready" is normal.
        self.stub.state["health"] = {"status": "loading model"}
        connection, _ = remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertIsNotNone(connection)

    def test_unreachable_server_names_the_url(self):
        with self.assertRaises(LlamaServerError) as ctx:
            remote.LlamaServerConnect().connect(
                base_url="http://127.0.0.1:1", timeout=2, check_connection=True)
        self.assertIn("127.0.0.1:1", str(ctx.exception))
        self.assertIn("llama-server", str(ctx.exception))

    def test_api_key_is_sent_as_a_bearer_token(self):
        remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True,
            api_key="secret")
        self.assertEqual(self.requests_to("/health")[0]["authorization"],
                         "Bearer secret")

    def test_username_and_password_are_sent_as_basic_auth(self):
        remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True,
            username="bob", password="s3cr3t")
        self.assertEqual(self.requests_to("/health")[0]["authorization"],
                         "Basic " + base64.b64encode(b"bob:s3cr3t").decode())

    def test_basic_credentials_are_reused_for_generation_requests(self):
        connection = self.connect(username="bob", password="s3cr3t")
        remote.LlamaServerChat().generate(
            connection, "", "hi", thinking="auto", max_tokens=8, temperature=0.0,
            top_p=1.0, seed=0)
        expected = "Basic " + base64.b64encode(b"bob:s3cr3t").decode()
        self.assertEqual(self.requests_to("/v1/chat/completions")[0]["authorization"],
                         expected)

    def test_auth_none_sends_no_header_even_with_a_token(self):
        remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True,
            auth="none", api_key="secret")
        self.assertIsNone(self.requests_to("/health")[0]["authorization"])

    def test_unauthenticated_request_is_sent_without_the_header(self):
        remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertIsNone(self.requests_to("/health")[0]["authorization"])

    def test_rejected_credentials_explain_themselves(self):
        self.stub.state["health_status"] = 401
        self.stub.state["health"] = {"error": {"message": "unauthorized"}}
        with self.assertRaises(LlamaServerError) as ctx:
            remote.LlamaServerConnect().connect(
                base_url=self.stub.url, timeout=10, check_connection=True,
                api_key="wrong")
        message = str(ctx.exception)
        self.assertIn("401", message)
        self.assertIn("bearer credentials", message)

    def test_missing_credentials_point_at_the_connect_node(self):
        self.stub.state["health_status"] = 401
        self.stub.state["health"] = {"error": {"message": "unauthorized"}}
        with self.assertRaises(LlamaServerError) as ctx:
            remote.LlamaServerConnect().connect(
                base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertIn("sent no credentials", str(ctx.exception))


class TestRouterMode(ServerTestCase):
    """A router front end fans one endpoint out over several models."""

    def test_a_router_without_health_still_connects(self):
        # llama-swap and friends implement only the OpenAI routes.
        self.stub.state["health_status"] = 404
        self.stub.state["health"] = {"error": {"message": "not found"}}
        connection, _ = remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertIsNotNone(connection)
        # It falls back to the route every router does implement.
        self.assertTrue(self.requests_to("/v1/models"))

    def test_a_router_with_no_model_loaded_yet_still_connects(self):
        self.stub.state["health_status"] = 503
        self.stub.state["health"] = {"error": {"message": "loading model"}}
        connection, _ = remote.LlamaServerConnect().connect(
            base_url=self.stub.url, timeout=10, check_connection=True)
        self.assertIsNotNone(connection)

    def test_an_endpoint_that_is_not_llama_server_is_still_rejected(self):
        self.stub.state["health_status"] = 404
        self.stub.state["health"] = {"error": {"message": "not found"}}
        original = StubHandler.do_GET

        def only_404(handler):
            handler._json({"error": {"message": "not found"}}, 404)

        StubHandler.do_GET = only_404
        try:
            with self.assertRaises(LlamaServerError) as ctx:
                remote.LlamaServerConnect().connect(
                    base_url=self.stub.url, timeout=10, check_connection=True)
        finally:
            StubHandler.do_GET = original
        self.assertIn("neither /health nor /v1/models", str(ctx.exception))

    def test_an_unreachable_server_still_fails(self):
        with self.assertRaises(LlamaServerError):
            remote.LlamaServerConnect().connect(
                base_url="http://127.0.0.1:1", timeout=2, check_connection=True)

    def test_the_node_picks_the_model(self):
        remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="auto", max_tokens=8, temperature=0.0,
            top_p=1.0, seed=0, model="big-model")
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["model"], "big-model")

    def test_the_node_overrides_the_connection(self):
        remote.LlamaServerChat().generate(
            self.connect(model="stub-model"), "", "hi", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0, model="big-model")
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["model"], "big-model")

    def test_the_connection_model_is_the_fallback(self):
        remote.LlamaServerChat().generate(
            self.connect(model="stub-model"), "", "hi", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["model"], "stub-model")

    def test_auto_everywhere_uses_what_the_server_reports(self):
        for override in ("", "  ", "auto"):
            with self.subTest(model=override):
                self.stub.state["requests"].clear()
                remote.LlamaServerChat().generate(
                    self.connect(model="auto"), "", "hi", thinking="auto",
                    max_tokens=8, temperature=0.0, top_p=1.0, seed=0, model=override)
                sent = self.requests_to("/v1/chat/completions")[0]["payload"]
                self.assertEqual(sent["model"], "stub-model")

    def test_a_server_that_reports_nothing_leaves_the_field_out(self):
        self.stub.state["models"] = []
        remote.LlamaServerChat().generate(
            self.connect(model="auto"), "", "hi", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertNotIn("model", sent)

    def test_auto_asks_the_server_only_once(self):
        connection = self.connect(model="auto")
        for _ in range(3):
            self.stub.state["requests"] = [
                r for r in self.stub.state["requests"]
                if r["path"] != "/v1/chat/completions"]
            remote.LlamaServerChat().generate(
                connection, "", "hi", thinking="auto", max_tokens=8,
                temperature=0.0, top_p=1.0, seed=0)
        self.assertEqual(len(self.requests_to("/v1/models")), 1)

    def test_native_completions_carry_the_model_too(self):
        # Routers dispatch on the body's model field whatever the path is.
        remote.LlamaServerComplete().generate(
            self.connect(), "once upon", max_tokens=8, temperature=0.0, top_p=1.0,
            seed=0, model="big-model")
        sent = self.requests_to("/completion")[0]["payload"]
        self.assertEqual(sent["model"], "big-model")

    def test_an_unavailable_model_is_reported_with_the_alternatives(self):
        self.stub.state["strict_models"] = True
        with self.assertRaises(LlamaServerError) as ctx:
            remote.LlamaServerChat().generate(
                self.connect(), "", "hi", thinking="auto", max_tokens=8,
                temperature=0.0, top_p=1.0, seed=0, model="typo-model")
        message = str(ctx.exception)
        self.assertIn("typo-model", message)
        self.assertIn("stub-model, big-model", message)

    def test_the_model_list_is_fetched_once_per_connection(self):
        connection = self.connect()
        for _ in range(3):
            self.assertEqual(connection.available_models(),
                             ["stub-model", "big-model"])
        self.assertEqual(len(self.requests_to("/v1/models")), 1)

    def test_generation_does_not_query_the_model_list_at_all(self):
        connection = self.connect(model="big-model")
        remote.LlamaServerChat().generate(
            connection, "", "hi", thinking="auto", max_tokens=8, temperature=0.0,
            top_p=1.0, seed=0)
        self.assertEqual(self.requests_to("/v1/models"), [])


class TestModelPollingRoute(ServerTestCase):
    """The API route behind the node's 'fetch models' button."""

    def poll(self, **overrides):
        payload = {"base_url": self.stub.url, "timeout": 5}
        payload.update(overrides)
        return probe_models(payload)

    def test_it_lists_what_the_server_serves(self):
        result = self.poll()
        self.assertEqual(result["models"], ["stub-model", "big-model"])
        self.assertNotIn("error", result)
        self.assertEqual(result["base_url"], self.stub.url)

    def test_it_passes_credentials_through(self):
        self.poll(api_key="secret")
        self.assertEqual(self.requests_to("/v1/models")[0]["authorization"],
                         "Bearer secret")

    def test_an_unreachable_server_returns_an_error_not_an_exception(self):
        result = probe_models({"base_url": "http://127.0.0.1:1", "timeout": 2})
        self.assertEqual(result["models"], [])
        self.assertIn("127.0.0.1:1", result["error"])

    def test_an_empty_url_is_reported_rather_than_raised(self):
        result = probe_models({})
        self.assertEqual(result["models"], [])
        self.assertTrue(result["error"])

    def test_the_poll_timeout_is_capped(self):
        # A UI button must not hang for the generation timeout.
        result = probe_models({"base_url": self.stub.url, "timeout": 9999})
        self.assertEqual(result["models"], ["stub-model", "big-model"])

    def test_a_bad_timeout_value_falls_back(self):
        self.assertEqual(
            probe_models({"base_url": self.stub.url, "timeout": "nonsense"})["models"],
            ["stub-model", "big-model"])

    def test_it_reports_a_rejected_credential(self):
        self.stub.state["health_status"] = 401
        original = StubHandler.do_GET

        def unauthorized(handler):
            handler._json({"error": {"message": "unauthorized"}}, 401)

        StubHandler.do_GET = unauthorized
        try:
            result = self.poll()
        finally:
            StubHandler.do_GET = original
        self.assertEqual(result["models"], [])
        self.assertIn("401", result["error"])


class TestChatNode(ServerTestCase):
    def test_streamed_chunks_are_joined_and_history_returned(self):
        text, thinking, messages = remote.LlamaServerChat().generate(
            self.connect(), "be brief", "hi", thinking="auto", max_tokens=16,
            temperature=0.2, top_p=0.9, seed=5)
        self.assertEqual(text, "Hello world")
        self.assertEqual(thinking, "")
        self.assertEqual([m["role"] for m in messages],
                         ["system", "user", "assistant"])

        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertTrue(sent["stream"])
        self.assertEqual(sent["model"], "stub-model")  # taken from the server
        self.assertEqual(sent["seed"], 5)
        self.assertEqual(sent["max_tokens"], 16)
        self.assertEqual([m["role"] for m in sent["messages"]], ["system", "user"])

    def test_an_error_part_way_through_the_reply_is_raised(self):
        """The context overflowing after the stream began, say.

        It arrives as an event, not a status code, and was passed over: the
        node returned empty text and the graph carried on with a blank prompt.
        """
        for form in ({"error": {"message": "context overflow"}},
                     'error: {"message": "context overflow"}'):
            with self.subTest(form=form):
                self.stub.state["stream_error"] = form
                try:
                    with self.assertRaises(LlamaServerError) as ctx:
                        remote.LlamaServerChat().generate(
                            self.connect(), "", "hi", thinking="auto", max_tokens=8,
                            temperature=0.0, top_p=1.0, seed=0)
                finally:
                    self.stub.state["stream_error"] = None
                self.assertIn("context overflow", str(ctx.exception))

    def test_sampling_and_grammar_reach_the_server(self):
        sampling = LlamaCppSampling().build(**sampling_args(
            use_top_k=True, top_k=20, use_mirostat=True, mirostat_mode=2,
            use_stop_sequences=True, stop_sequences="END"))[0]
        grammar = LlamaCppGrammar().build("json_object", "")[0]
        remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="auto", max_tokens=8, temperature=0.0,
            top_p=1.0, seed=0, sampling=sampling, grammar=grammar)

        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["top_k"], 20)
        self.assertEqual(sent["mirostat"], 2)
        self.assertEqual(sent["stop"], ["END"])
        self.assertEqual(sent["response_format"], {"type": "json_object"})
        # Settings left switched off never reach the server.
        self.assertNotIn("min_p", sent)
        self.assertNotIn("repeat_penalty", sent)

    def test_history_is_forwarded(self):
        history = [{"role": "user", "content": "first"},
                   {"role": "assistant", "content": "reply"}]
        *_, messages = remote.LlamaServerChat().generate(
            self.connect(), "", "second", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0, messages=history)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual([m["content"] for m in sent["messages"]],
                         ["first", "reply", "second"])
        self.assertEqual(len(messages), 4)

    def test_server_error_message_is_surfaced(self):
        self.stub.state["error"] = "context shift is disabled"
        with self.assertRaises(LlamaServerError) as ctx:
            remote.LlamaServerChat().generate(
                self.connect(), "", "hi", thinking="auto", max_tokens=8,
                temperature=0.0, top_p=1.0, seed=0)
        self.assertIn("context shift is disabled", str(ctx.exception))
        self.assertIn("400", str(ctx.exception))

    def test_generation_is_interruptible(self):
        import comfy.model_management as mm

        self.stub.state["pieces"] = ["a"] * 50
        mm.interrupted = True
        try:
            with self.assertRaises(KeyboardInterrupt):
                remote.LlamaServerChat().generate(
                    self.connect(), "", "hi", thinking="auto", max_tokens=64,
                    temperature=0.0, top_p=1.0, seed=0)
        finally:
            mm.interrupted = False


class TestThinking(ServerTestCase):
    def test_switch_is_sent_as_chat_template_kwargs(self):
        for mode, expected in (("on", True), ("off", False)):
            with self.subTest(mode=mode):
                self.stub.state["requests"].clear()
                remote.LlamaServerChat().generate(
                    self.connect(), "", "hi", thinking=mode, max_tokens=8,
                    temperature=0.0, top_p=1.0, seed=0)
                sent = self.requests_to("/v1/chat/completions")[0]["payload"]
                self.assertEqual(sent["chat_template_kwargs"],
                                 {"enable_thinking": expected})

    def test_auto_sends_nothing_so_the_template_decides(self):
        remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertNotIn("chat_template_kwargs", sent)

    def test_reasoning_content_lands_on_the_thinking_output(self):
        self.stub.state["reasoning_pieces"] = ["step one ", "step two"]
        self.stub.state["pieces"] = ["The answer."]
        text, thinking, messages = remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="on", max_tokens=32,
            temperature=0.0, top_p=1.0, seed=0)
        self.assertEqual(text, "The answer.")
        self.assertEqual(thinking, "step one step two")
        self.assertEqual(messages[-1], {"role": "assistant", "content": "The answer."})

    def test_think_tags_in_the_stream_are_split_out(self):
        # A server without --reasoning-format leaves the tags in the content.
        self.stub.state["pieces"] = ["<think>", "hmm", "</think>", "Answer."]
        text, thinking, _ = remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="auto", max_tokens=32,
            temperature=0.0, top_p=1.0, seed=0)
        self.assertEqual((text, thinking), ("Answer.", "hmm"))

    def test_completion_node_also_splits_thinking(self):
        self.stub.state["pieces"] = ["<think>plan</think>", "done"]
        text, thinking = remote.LlamaServerComplete().generate(
            self.connect(), "prompt", max_tokens=32, temperature=0.0, top_p=1.0,
            seed=0)
        self.assertEqual((text, thinking), ("done", "plan"))

    def test_existing_template_kwargs_are_preserved(self):
        payload = apply_thinking({"chat_template_kwargs": {"foo": 1}}, "off")
        self.assertEqual(payload["chat_template_kwargs"],
                         {"foo": 1, "enable_thinking": False})


class TestCompletionNode(ServerTestCase):
    def test_native_endpoint_is_used(self):
        text, _ = remote.LlamaServerComplete().generate(
            self.connect(), "Once upon", max_tokens=24, temperature=0.8, top_p=0.9,
            seed=1)
        self.assertEqual(text, "Hello world")
        sent = self.requests_to("/completion")[0]["payload"]
        self.assertEqual(sent["prompt"], "Once upon")
        self.assertEqual(sent["n_predict"], 24)
        self.assertTrue(sent["cache_prompt"])
        self.assertNotIn("max_tokens", sent)

    def test_gbnf_grammar_is_sent_verbatim(self):
        grammar = LlamaCppGrammar().build("gbnf", 'root ::= "yes" | "no"')[0]
        remote.LlamaServerComplete().generate(
            self.connect(), "answer:", max_tokens=4, temperature=0.0, top_p=1.0,
            seed=0, cache_prompt=False, grammar=grammar)
        sent = self.requests_to("/completion")[0]["payload"]
        self.assertEqual(sent["grammar"], 'root ::= "yes" | "no"')
        self.assertFalse(sent["cache_prompt"])


class TestInfoAndTokenizeNodes(ServerTestCase):
    def test_token_count_uses_the_server_tokenizer(self):
        count, = remote.LlamaServerTokenCount().count(self.connect(),
                                                      "one two three")
        self.assertEqual(count, 3)

    def test_info_lists_the_models_a_router_offers(self):
        info, model, n_ctx = remote.LlamaServerInfo().info(self.connect())
        self.assertEqual(model, "stub-model")  # what auto resolves to
        self.assertEqual(n_ctx, 8192)
        payload = json.loads(info)
        self.assertEqual(payload["models"], ["stub-model", "big-model"])

    def test_info_reports_the_pinned_model(self):
        _, model, _ = remote.LlamaServerInfo().info(self.connect(model="big-model"))
        self.assertEqual(model, "big-model")


@unittest.skipUnless(HAVE_IMAGING, "numpy and Pillow are required")
class TestChatNodeImages(ServerTestCase):
    """The plain chat node is multimodal too: the image input is optional."""

    def image(self):
        import numpy as np

        return np.zeros((1, 8, 8, 3), dtype=np.float32)

    def test_a_connected_image_becomes_content_parts(self):
        text, _, messages = remote.LlamaServerChat().generate(
            self.connect(), "sys", "what is this?", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0, image=self.image())
        self.assertEqual(text, "Hello world")
        content = self.requests_to("/v1/chat/completions")[0]["payload"]["messages"][-1]["content"]
        self.assertEqual(content[0]["type"], "image_url")
        self.assertEqual(content[-1], {"type": "text", "text": "what is this?"})
        # The history keeps the multimodal turn so a follow-up still has it.
        self.assertIsInstance(messages[-2]["content"], list)

    def test_without_an_image_the_turn_stays_plain_text(self):
        remote.LlamaServerChat().generate(
            self.connect(), "sys", "hello", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["messages"][-1]["content"], "hello")

    def test_a_batch_is_sent_as_several_parts(self):
        import numpy as np

        remote.LlamaServerChat().generate(
            self.connect(), "", "compare these", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0,
            image=np.zeros((3, 8, 8, 3), dtype=np.float32))
        content = self.requests_to("/v1/chat/completions")[0]["payload"]["messages"][-1]["content"]
        self.assertEqual(sum(1 for part in content if part["type"] == "image_url"), 3)

    def test_the_encoding_controls_apply(self):
        remote.LlamaServerChat().generate(
            self.connect(), "", "hi", thinking="auto", max_tokens=8, temperature=0.0,
            top_p=1.0, seed=0, image=self.image(), image_quality=100)
        content = self.requests_to("/v1/chat/completions")[0]["payload"]["messages"][-1]["content"]
        self.assertTrue(content[0]["image_url"]["url"].startswith("data:image/png"))

    def test_the_switch_ignores_a_connected_image(self):
        """Off means text-only, with the link still in place."""
        remote.LlamaServerChat().generate(
            self.connect(), "sys", "hello", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0, image=self.image(), use_image=False)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["messages"][-1]["content"], "hello")

    def test_the_switch_is_on_by_default(self):
        remote.LlamaServerChat().generate(
            self.connect(), "sys", "what is this?", thinking="auto", max_tokens=8,
            temperature=0.0, top_p=1.0, seed=0, image=self.image())
        content = self.requests_to("/v1/chat/completions")[0]["payload"]["messages"][-1]["content"]
        self.assertEqual(content[0]["type"], "image_url")


class TestImageSwitch(unittest.TestCase):
    """What the switch does before the node runs at all.

    The image input is lazy, so ComfyUI only executes the branch feeding it
    when ``check_lazy_status`` names it. That is the half of the switch worth
    testing on its own: switching the image off has to make the node stop
    *asking* for one, or it saves nothing — the picture is still loaded,
    decoded and resized, and only then thrown away.
    """

    def test_a_switched_off_image_is_never_requested(self):
        self.assertEqual(
            remote.LlamaServerChat().check_lazy_status(use_image=False, image=None),
            [],
        )

    def test_a_switched_on_image_is_requested_once(self):
        self.assertEqual(
            remote.LlamaServerChat().check_lazy_status(use_image=True, image=None),
            ["image"],
        )

    def test_nothing_is_requested_once_it_has_arrived(self):
        self.assertEqual(
            remote.LlamaServerChat().check_lazy_status(use_image=True, image=object()),
            [],
        )

    def test_the_in_process_chat_node_behaves_the_same(self):
        from comfyllama.nodes.generation import LlamaCppChat

        self.assertEqual(LlamaCppChat().check_lazy_status(use_image=False, image=None), [])
        self.assertEqual(LlamaCppChat().check_lazy_status(use_image=True, image=None), ["image"])

    def test_the_preset_node_keeps_asking_for_its_other_lazy_inputs(self):
        """Its `server` and active `extra_N` are lazy too, and unrelated."""
        from comfyllama.nodes.presets import LlamaServerPresetChat

        needed = LlamaServerPresetChat().check_lazy_status(
            active="Preset 1", slot_count=3, server=None, extra_1=None, image=None,
            use_image=False)
        self.assertIn("server", needed)
        self.assertIn("extra_1", needed)
        self.assertNotIn("image", needed)

    def test_the_preset_node_asks_for_the_image_while_it_is_on(self):
        from comfyllama.nodes.presets import LlamaServerPresetChat

        needed = LlamaServerPresetChat().check_lazy_status(
            active="Preset 1", slot_count=3, server=object(), extra_1="", image=None,
            use_image=True)
        self.assertEqual(needed, ["image"])

    def test_passthrough_still_asks_for_nothing(self):
        from comfyllama.nodes.presets import LlamaServerPresetChat

        self.assertEqual(
            LlamaServerPresetChat().check_lazy_status(
                active="passthrough", slot_count=3, server=None, image=None,
                use_image=True),
            [],
        )

    def test_the_switch_is_declared_on_every_node_that_takes_an_image(self):
        """A switch that only some of them have is a switch nobody trusts."""
        from comfyllama.nodes.generation import LlamaCppChat
        from comfyllama.nodes.presets import LlamaServerPresetChat

        for node in (LlamaCppChat, remote.LlamaServerChat, LlamaServerPresetChat):
            optional = node.INPUT_TYPES()["optional"]
            with self.subTest(node=node.__name__):
                self.assertIn("use_image", optional)
                self.assertIs(optional["use_image"][1]["default"], True)
                # After the encoding controls it governs, rather than in front
                # of them: ComfyUI stores widget values positionally, so a
                # widget inserted above an existing one shifts every value
                # after it in an already-saved workflow. Not necessarily last
                # overall — anything added since is appended after it, for the
                # same reason.
                names = list(optional)
                self.assertGreater(names.index("use_image"), names.index("image_quality"))
                self.assertTrue(optional["image"][1].get("lazy"))


@unittest.skipUnless(HAVE_IMAGING, "numpy and Pillow are required")
class TestVisionNode(ServerTestCase):
    def test_images_are_uploaded_as_data_uris(self):
        import numpy as np

        text, _, _ = remote.LlamaServerVisionChat().generate(
            self.connect(), np.zeros((1, 8, 8, 3), dtype=np.float32), "sys",
            "what is this?", thinking="auto", max_tokens=16, temperature=0.1,
            top_p=0.9, seed=2)
        self.assertEqual(text, "Hello world")

        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        content = sent["messages"][-1]["content"]
        self.assertEqual(content[0]["type"], "image_url")
        self.assertTrue(content[0]["image_url"]["url"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(content[-1], {"type": "text", "text": "what is this?"})


if __name__ == "__main__":
    unittest.main(verbosity=2)


class TestAllInOneNode(ServerTestCase):
    """``LLM (llama-server, all-in-one)``: connection, model and output in one node."""

    def run_node(self, **kwargs):
        options = dict(base_url=self.stub.url, model="auto", system="Be brief.",
                       prompt="hi", thinking="auto", output="text", max_tokens=8,
                       temperature=0.0, top_p=1.0, seed=0, timeout=10)
        options.update(kwargs)
        return remote.LlamaServerLLM().generate(**options)

    def test_it_answers_on_its_own(self):
        text, thinking, history = self.run_node()
        self.assertEqual(text, "Hello world")
        self.assertEqual(history[-1], {"role": "assistant", "content": "Hello world"})
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["messages"][0], {"role": "system", "content": "Be brief."})

    def test_auto_takes_the_first_model_and_a_name_is_sent_as_is(self):
        self.run_node()
        self.assertEqual(self.requests_to("/v1/chat/completions")[0]["payload"]["model"],
                         "stub-model")
        self.stub.state["requests"].clear()
        self.run_node(model="big-model")
        self.assertEqual(self.requests_to("/v1/chat/completions")[0]["payload"]["model"],
                         "big-model")

    def test_json_output_constrains_the_answer(self):
        self.run_node(output="json")
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["response_format"], {"type": "json_object"})

    def test_a_schema_is_sent_as_one(self):
        schema = '{"type": "object", "properties": {"prompt": {"type": "string"}}}'
        self.run_node(output="json_schema", schema=schema)
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["response_format"]["type"], "json_schema")
        self.assertEqual(sent["response_format"]["json_schema"]["schema"]["properties"],
                         {"prompt": {"type": "string"}})

    def test_a_broken_schema_says_so(self):
        with self.assertRaises(ValueError) as ctx:
            self.run_node(output="json_schema", schema="{not json")
        self.assertIn("not valid JSON", str(ctx.exception))

    def test_text_output_asks_for_no_format(self):
        self.run_node()
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertNotIn("response_format", sent)

    def test_credentials_on_the_node_are_sent(self):
        self.run_node(api_key="secret-token")
        request = self.requests_to("/v1/chat/completions")[0]
        self.assertEqual(request["authorization"], "Bearer secret-token")

    def test_a_connected_server_replaces_the_address_and_keeps_the_model_choice(self):
        shared = self.connect(model="stub-model")
        self.run_node(base_url="http://127.0.0.1:1", server=shared, model="big-model")
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertEqual(sent["model"], "big-model")

    def test_a_grammar_node_wins_over_the_output_choice(self):
        self.run_node(output="json", grammar={"type": "gbnf", "gbnf": 'root ::= "x"'})
        sent = self.requests_to("/v1/chat/completions")[0]["payload"]
        self.assertNotIn("response_format", sent)
        self.assertEqual(sent["grammar"], 'root ::= "x"')

    def test_it_is_registered_and_takes_pictures(self):
        from comfyllama.nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
        self.assertIs(NODE_CLASS_MAPPINGS["LlamaServerLLM"], remote.LlamaServerLLM)
        self.assertIn("all-in-one", NODE_DISPLAY_NAME_MAPPINGS["LlamaServerLLM"])
        optional = remote.LlamaServerLLM.INPUT_TYPES()["optional"]
        for name in ("image", "image_2", "video", "audio", "server", "messages",
                     "sampling", "grammar", "api_key"):
            self.assertIn(name, optional)



@unittest.skipUnless(HAVE_IMAGING, "Pillow, numpy and torch are required")
class TestMediaTheModelCanTake(ServerTestCase):
    """Sound only to a model that hears; a clip natively, or as frames."""

    def setUp(self):
        super().setUp()
        import torch

        from comfyllama.references import bundle

        sound = {"waveform": torch.zeros((1, 1, 1600)), "sample_rate": 16000}
        self.clip = torch.rand((48, 16, 16, 3))
        self.refs = bundle([torch.zeros((1, 8, 8, 3))], [self.clip], [sound], [sound],
                           names={"video_1": "street.mp4"}, fps=24)

    def run_node(self, **kwargs):
        options = dict(base_url=self.stub.url, model="stub-model", system="", prompt="go",
                       thinking="auto", output="text", max_tokens=8, temperature=0.0,
                       top_p=1.0, seed=0, timeout=10, references=self.refs,
                       video_frames=4, image_max_size=32)
        options.update(kwargs)
        return remote.LlamaServerLLM().generate(**options)

    def sent_parts(self, index=-1):
        message = self.requests_to("/v1/chat/completions")[index]["payload"]["messages"][-1]
        return message["content"]

    def kinds(self, index=-1):
        return [part["type"] for part in self.sent_parts(index)]

    def test_a_model_that_cannot_hear_gets_no_sound(self):
        self.stub.state["modalities"] = {"stub-model": ["text", "image"]}
        self.run_node(video_mode="frames")
        self.assertNotIn("input_audio", self.kinds())
        texts = " ".join(p.get("text", "") for p in self.sent_parts())
        self.assertNotIn("soundtrack", texts)
        self.assertEqual(len(self.requests_to("/v1/chat/completions")), 1)

    def test_a_model_that_hears_gets_both_sounds(self):
        self.stub.state["modalities"] = {"stub-model": ["text", "image", "audio"]}
        self.run_node(video_mode="frames")
        self.assertEqual(self.kinds().count("input_audio"), 2)

    def test_a_refusal_drops_the_sound_and_tries_again(self):
        self.stub.state["refuse"] = {"audio"}
        text, _, _ = self.run_node(video_mode="frames")
        self.assertEqual(text, "Hello world")
        self.assertIn("input_audio", self.kinds(0))
        self.assertNotIn("input_audio", self.kinds(1))

    def test_native_sends_the_clip_as_an_mp4(self):
        self.stub.state["modalities"] = {"stub-model": ["text", "image", "video"]}
        self.run_node(video_mode="native")
        videos = [p for p in self.sent_parts() if p["type"] == "input_video"]
        self.assertEqual(len(videos), 1)
        data = videos[0]["input_video"]["data"]
        self.assertTrue(data.startswith("data:video/mp4;base64,"))
        import base64

        mp4 = base64.b64decode(data.split(",", 1)[1])
        self.assertEqual(mp4[4:8], b"ftyp")
        # Frames are not sent alongside it: one picture, the reference still.
        # Two seconds at 24 fps: the clip goes at 12, for the server to thin.
        self.assertEqual(self.kinds().count("image_url"), 1)

    def test_auto_goes_native_only_when_the_model_takes_video(self):
        self.stub.state["modalities"] = {"stub-model": ["text", "image", "video"]}
        self.run_node()
        self.assertIn("input_video", self.kinds())
        self.stub.state["requests"].clear()

        self.stub.state["modalities"] = {"big-model": ["text", "image"]}
        self.run_node(model="big-model")
        self.assertNotIn("input_video", self.kinds())
        self.assertEqual(self.kinds().count("image_url"), 1 + 4)

    def test_a_refused_clip_is_sent_as_frames(self):
        self.stub.state["refuse"] = {"video"}
        text, _, _ = self.run_node(video_mode="native")
        self.assertEqual(text, "Hello world")
        self.assertIn("input_video", self.kinds(0))
        self.assertNotIn("input_video", self.kinds(1))
        self.assertEqual(self.kinds(1).count("image_url"), 1 + 4)

    def test_frames_without_sound_asks_the_server_nothing(self):
        import torch

        remote.LlamaServerLLM().generate(
            base_url=self.stub.url, model="stub-model", system="", prompt="go",
            thinking="auto", output="text", max_tokens=8, temperature=0.0, top_p=1.0,
            seed=0, timeout=10, video=torch.rand((10, 8, 8, 3)), video_mode="frames",
            video_frames=2, image_max_size=32)
        self.assertEqual(self.requests_to("/v1/models"), [])


@unittest.skipUnless(HAVE_IMAGING, "Pillow, numpy and torch are required")
class TestTheMp4(unittest.TestCase):
    def test_it_keeps_the_clips_length_at_a_rate_the_server_can_thin(self):
        import io

        import av
        import torch

        from comfyllama.images import video_to_mp4

        # Two seconds at 24 fps, thinned to 12 — never below the rate the
        # server samples at, or it would repeat frames to make up the count.
        data = video_to_mp4(torch.rand((48, 20, 30, 3)), fps=24, max_size=0)
        with av.open(io.BytesIO(data)) as container:
            stream = container.streams.video[0]
            frames = list(container.decode(stream))
            self.assertEqual(len(frames), 24)
            self.assertEqual((stream.width, stream.height), (30, 20))
            last = frames[-1]
            seconds = float(last.pts * stream.time_base) + 1 / float(stream.average_rate)
            self.assertAlmostEqual(seconds, 2.0, places=1)
