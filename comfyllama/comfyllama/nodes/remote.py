"""Nodes that talk to a running ``llama-server`` over HTTP.

These need no llama-cpp-python: the model lives in a separate process (or on
another machine), which keeps ComfyUI's VRAM free and lets several workflows
share one loaded model.
"""

from __future__ import annotations

import json
from typing import Tuple

from ..backend import sampler_kwargs
from ..reasoning import combine, split_thinking
from ..server import (AUTH_MODES, LlamaServer, LlamaServerError, apply_grammar,
                      apply_model, apply_thinking, build_payload, stream_chat,
                      stream_completion)
from .common import (CATEGORY_SERVER, active_image, active_media,
                     generation_inputs, image_inputs, is_changed_for_seed,
                     media_inputs, thinking_input, wants_image)
from .generation import _messages, user_content


def model_input(where: str = "this request") -> tuple:
    """The per-node model override, for servers running in router mode."""
    return ("STRING", {
        "default": "",
        "multiline": False,
        "tooltip": f"Model to use for {where}. Overrides the connect node. "
                   "Leave empty to use whatever that node is set to. Press "
                   "'fetch models' to pick from what the server actually "
                   "serves, which is how you choose between them in router "
                   "mode.",
    })


def _chat(connection, conversation, thinking, max_tokens, temperature, top_p, seed,
          sampling, grammar, model="", outcome=None) -> Tuple[str, str]:
    """Run a remote chat completion, split into ``(answer, thinking)``.

    ``outcome``, when given, is told why the answer ended: ``finish_reason``.
    """
    kwargs = sampler_kwargs(max_tokens=max_tokens, temperature=temperature,
                            top_p=top_p, seed=seed, sampling=sampling)
    payload = apply_grammar(build_payload(kwargs, native=False), grammar, native=False)
    payload = apply_thinking(payload, thinking)
    payload = apply_model(payload, connection, model)
    raw, reasoning_field, reason = stream_chat(connection, conversation, payload)
    if outcome is not None:
        outcome["finish_reason"] = reason
    text, thought = split_thinking(raw)
    return text, combine(reasoning_field, thought)


#: What llama-server says when a request carries something its model cannot
#: take — matched to step back rather than fail the graph.
NO_AUDIO = "audio input is not supported"
NO_VIDEO = "video input is not supported"


def media_chat(server, system, prompt, history, *, image=None, video=None, audio=None,
               references=None, video_mode="auto", video_frames=8, max_size=1024,
               quality=90, thinking="auto", max_tokens=512, temperature=0.7,
               top_p=0.95, seed=-1, sampling=None, grammar=None, model="",
               outcome=None):
    """One chat turn with media, sent the way this server's model can take it.

    Two decisions are made here rather than left to the person wiring the
    graph, because both depend on the model behind the server and a router can
    put a different one behind every node:

    - **Sound** goes only to a model that can hear. The reference bundle
      carries every clip's soundtrack, and llama-server refuses the whole
      request when its model cannot take audio — so a picker with one silent
      reference and one with sound used to fail on the second. Left out when
      the server says the model takes no audio, and dropped and retried if it
      refuses anyway.
    - **Video** goes as the clip itself when ``video_mode`` asks for it (or,
      on ``auto``, when the server says the model takes video), and as frames
      otherwise. A server that refuses the clip gets the frames instead.

    Returns ``(text, thinking, conversation)``. ``outcome``, when given, is a
    dict told why the answer ended, as ``finish_reason``: "length" is an answer
    that was cut off.
    """
    has_video = video is not None or any(
        (r or {}).get("kind") == "video" for r in (references or []))
    has_audio = audio is not None or any(
        (r or {}).get("kind") == "audio" or (r or {}).get("audio") is not None
        for r in (references or []))

    takes = None
    if has_audio or (has_video and video_mode != "frames"):
        takes = server.input_modalities(server.resolve_model(model))
    native = has_video and (video_mode == "native"
                            or (video_mode == "auto" and takes is not None and "video" in takes))
    with_audio = not (has_audio and takes is not None and "audio" not in takes)
    if has_audio and not with_audio:
        print("[comfyllama] This model takes no audio; the sound is left out.")

    for _ in range(3):
        content = user_content(prompt, image, video=video, audio=audio,
                               references=references, video_frames=video_frames,
                               max_size=max_size, quality=quality,
                               native_video=native, with_audio=with_audio)
        conversation = _messages(system, prompt, history, content=content)
        try:
            text, thought = _chat(server, conversation, thinking, max_tokens, temperature,
                                  top_p, seed, sampling, grammar, model, outcome)
            return text, thought, conversation
        except LlamaServerError as error:
            message = str(error).lower()
            if native and NO_VIDEO in message:
                print("[comfyllama] The server took no clip; sending frames instead.")
                native = False
                continue
            if with_audio and has_audio and NO_AUDIO in message:
                print("[comfyllama] The server took no audio; sending without the sound.")
                with_audio = False
                continue
            raise
    raise LlamaServerError("llama-server refused the media in every form it was offered.")


class LlamaServerConnect:
    """Points the other server nodes at a ``llama-server`` endpoint."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "base_url": ("STRING", {
                    "default": "http://127.0.0.1:8080",
                    "multiline": False,
                    "tooltip": "Where llama-server listens. A trailing /v1 is "
                               "accepted and stripped.",
                }),
                "timeout": ("INT", {
                    "default": 300, "min": 1, "max": 3600,
                    "tooltip": "Seconds to wait for the server. Long generations "
                               "need a generous value.",
                }),
                "check_connection": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "Query /health when the node runs, so a wrong URL "
                               "fails here instead of halfway through the graph.",
                }),
            },
            "optional": {
                "model": ("STRING", {
                    "default": "auto",
                    "tooltip": "Default model for every node using this "
                               "connection. 'auto' asks the server what it "
                               "serves and takes the first model it reports. "
                               "Press 'fetch models' to pick a specific one.",
                }),
                "auth": (AUTH_MODES, {
                    "default": "auto",
                    "tooltip": "How to authenticate. 'auto' uses basic when a "
                               "username is filled in, bearer when only api_key "
                               "is, and nothing otherwise. 'none' never sends "
                               "credentials.",
                }),
                "api_key": ("STRING", {
                    "default": "",
                    "tooltip": "Bearer token, for llama-server started with "
                               "--api-key. Accepts 'env:NAME' to read the token "
                               "from an environment variable instead of storing "
                               "it in the workflow.",
                }),
                "username": ("STRING", {
                    "default": "",
                    "tooltip": "HTTP basic auth user, e.g. for a reverse proxy "
                               "in front of llama-server. Accepts 'env:NAME'.",
                }),
                "password": ("STRING", {
                    "default": "",
                    "tooltip": "HTTP basic auth password. Accepts 'env:NAME' — "
                               "worth using, since widget values are saved into "
                               "the workflow JSON in plain text.",
                }),
            },
        }

    RETURN_TYPES = ("LLAMA_SERVER", "STRING")
    RETURN_NAMES = ("server", "model")
    FUNCTION = "connect"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = "Connect to a running llama-server instance."

    def connect(self, base_url, timeout, check_connection, model="auto", auth="auto",
                api_key="", username="", password=""):
        connection = LlamaServer(base_url, api_key=api_key, username=username,
                                 password=password, auth=auth, timeout=timeout,
                                 model=model)
        if check_connection:
            status = connection.probe()
            if status not in ("ok", "unknown"):
                # Routers load models on demand, so "not ready yet" is normal
                # and must not fail the graph.
                print(f"[comfyllama] llama-server at {connection.base_url} "
                      f"reports status '{status}'; continuing anyway.")
        return (connection, connection.resolve_model())


class LlamaServerChat:
    """Chat completion against ``/v1/chat/completions``."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "server": ("LLAMA_SERVER",),
                "system": ("STRING", {
                    "default": "You are a helpful assistant.",
                    "multiline": True,
                    "tooltip": "Leave empty to send no system message.",
                }),
                "prompt": ("STRING", {"default": "", "multiline": True,
                                      "dynamicPrompts": True}),
                "thinking": thinking_input(),
                **generation_inputs(),
            },
            "optional": {
                "model": model_input("this chat"),
                "messages": ("LLAMA_MESSAGES", {
                    "tooltip": "Prior conversation turns, inserted before the prompt.",
                }),
                "sampling": ("LLAMA_SAMPLING",),
                "grammar": ("LLAMA_GRAMMAR",),
                **image_inputs(),
                **media_inputs(),
            },
        }

    RETURN_TYPES = ("STRING", "STRING", "LLAMA_MESSAGES")
    RETURN_NAMES = ("text", "thinking", "messages")
    FUNCTION = "generate"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = "Chat with a remote llama-server. Takes pictures, clips and sound too."

    @classmethod
    def IS_CHANGED(cls, seed=0, **kwargs):
        return is_changed_for_seed(seed)

    def check_lazy_status(self, **kwargs):
        return wants_image(kwargs)

    def generate(self, server, system, prompt, thinking, max_tokens, temperature,
                 top_p, seed, model="", messages=None, sampling=None, grammar=None,
                 use_image=True, image=None, image_max_size=1024, image_quality=90,
                 **kwargs):
        text, thought, conversation = media_chat(
            server, system, prompt, messages,
            image=active_image(image, use_image, kwargs), **active_media(kwargs),
            video_mode=kwargs.get("video_mode", "auto"),
            video_frames=kwargs.get("video_frames", 8), max_size=image_max_size,
            quality=image_quality, thinking=thinking, max_tokens=max_tokens,
            temperature=temperature, top_p=top_p, seed=seed, sampling=sampling,
            grammar=grammar, model=model)
        # The chain of thought is not fed back into the next turn.
        history = conversation + [{"role": "assistant", "content": text}]
        return (text, thought, history)


class LlamaServerVisionChat:
    """Sends images to a ``llama-server`` started with ``--mmproj``."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "server": ("LLAMA_SERVER",),
                "image": ("IMAGE",),
                "system": ("STRING", {
                    "default": "You are an assistant that describes images accurately.",
                    "multiline": True,
                }),
                "prompt": ("STRING", {
                    "default": "Describe this image in detail.",
                    "multiline": True, "dynamicPrompts": True,
                }),
                "thinking": thinking_input(),
                **generation_inputs(),
            },
            "optional": {
                "image_max_size": ("INT", {
                    "default": 1024, "min": 0, "max": 4096, "step": 64,
                    "tooltip": "Longest edge the image is scaled to before upload. "
                               "0 disables resizing.",
                }),
                "image_quality": ("INT", {
                    "default": 90, "min": 30, "max": 100,
                    "tooltip": "JPEG quality; 100 uploads lossless PNG.",
                }),
                "model": model_input("this request"),
                "messages": ("LLAMA_MESSAGES",),
                "sampling": ("LLAMA_SAMPLING",),
                "grammar": ("LLAMA_GRAMMAR",),
                # Not lazy: this node has no `check_lazy_status`, and a lazy
                # input nobody ever asks for stays None forever.
                **media_inputs(lazy=False),
            },
        }

    RETURN_TYPES = ("STRING", "STRING", "LLAMA_MESSAGES")
    RETURN_NAMES = ("text", "thinking", "messages")
    FUNCTION = "generate"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = "Describe or interrogate a picture, a clip or a sound with a multimodal llama-server."

    @classmethod
    def IS_CHANGED(cls, seed=0, **kwargs):
        return is_changed_for_seed(seed)

    def generate(self, server, image, system, prompt, thinking, max_tokens, temperature,
                 top_p, seed, image_max_size=1024, image_quality=90, model="",
                 messages=None, sampling=None, grammar=None, **kwargs):
        text, thought, conversation = media_chat(
            server, system, prompt, messages, image=image, **active_media(kwargs),
            video_mode=kwargs.get("video_mode", "auto"),
            video_frames=kwargs.get("video_frames", 8), max_size=image_max_size,
            quality=image_quality, thinking=thinking, max_tokens=max_tokens,
            temperature=temperature, top_p=top_p, seed=seed, sampling=sampling,
            grammar=grammar, model=model)
        history = conversation + [{"role": "assistant", "content": text}]
        return (text, thought, history)


class LlamaServerComplete:
    """Raw completion against the native ``/completion`` endpoint."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "server": ("LLAMA_SERVER",),
                "prompt": ("STRING", {"default": "", "multiline": True,
                                      "dynamicPrompts": True}),
                **generation_inputs(),
            },
            "optional": {
                "model": model_input("this completion"),
                "cache_prompt": ("BOOLEAN", {
                    "default": True,
                    "tooltip": "Let the server reuse the KV cache when several "
                               "runs share a prompt prefix.",
                }),
                "sampling": ("LLAMA_SAMPLING",),
                "grammar": ("LLAMA_GRAMMAR",),
            },
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("text", "thinking")
    FUNCTION = "generate"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = "Continue a prompt on a remote llama-server (no chat template)."

    @classmethod
    def IS_CHANGED(cls, seed=0, **kwargs):
        return is_changed_for_seed(seed)

    def generate(self, server, prompt, max_tokens, temperature, top_p, seed,
                 model="", cache_prompt=True, sampling=None, grammar=None):
        kwargs = sampler_kwargs(max_tokens=max_tokens, temperature=temperature,
                                top_p=top_p, seed=seed, sampling=sampling)
        payload = apply_grammar(build_payload(kwargs, native=True), grammar, native=True)
        payload = apply_model(payload, server, model)
        payload["cache_prompt"] = bool(cache_prompt)
        raw, _ = stream_completion(server, prompt, payload)
        return split_thinking(raw)


class LlamaServerTokenCount:
    """Counts tokens with the server's tokenizer via ``/tokenize``."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "server": ("LLAMA_SERVER",),
                "text": ("STRING", {"default": "", "multiline": True}),
            },
        }

    RETURN_TYPES = ("INT",)
    RETURN_NAMES = ("tokens",)
    FUNCTION = "count"
    CATEGORY = CATEGORY_SERVER

    def count(self, server, text):
        return (len(server.tokenize(text)),)


class LlamaServerInfo:
    """Reports what the server is currently running."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"server": ("LLAMA_SERVER",)}}

    RETURN_TYPES = ("STRING", "STRING", "INT")
    RETURN_NAMES = ("info", "model", "n_ctx")
    FUNCTION = "info"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = "Model name, context size and settings of a llama-server."

    def info(self, server):
        # A router in front of llama-server usually implements only the
        # OpenAI-compatible routes, so /props may not be there at all.
        try:
            props = server.props()
        except LlamaServerError:
            props = {}
        settings = props.get("default_generation_settings") or {}
        n_ctx = int(settings.get("n_ctx") or props.get("n_ctx") or 0)
        available = server.available_models()
        summary = {
            "base_url": server.base_url,
            "model": server.resolve_model() or props.get("model_path", ""),
            "n_ctx": n_ctx,
            "has_chat_template": bool(props.get("chat_template")),
            "models": available,
        }
        if not summary["model"]:
            summary["model_note"] = ("No model pinned; the server picks. Set one "
                                     "on the connect node or per node to choose.")
        return (json.dumps(summary, indent=2), summary["model"], n_ctx)


#: What the all-in-one node can be asked to answer with.
OUTPUT_FORMATS = ["text", "json", "json_schema"]


def output_grammar(output: str, schema: str):
    """The grammar spec for the all-in-one node's ``output`` choice, or None."""
    if output == "json":
        return {"type": "json_object"}
    if output == "json_schema":
        if not (schema or "").strip():
            raise ValueError("output is json_schema, but the schema field is empty.")
        try:
            return {"type": "json_schema", "schema": json.loads(schema)}
        except json.JSONDecodeError as exc:
            raise ValueError(f"The JSON schema is not valid JSON: {exc}") from exc
    return None


class LlamaServerLLM:
    """Everything one llama-server call needs, in one node.

    The connect node, the chat node, the vision node and the JSON-output node
    are four boxes and three links for what is, nine times out of ten, one
    question to one server. This is that question as a single node: where the
    server is, which model, what to say, what to look at, and what shape the
    answer should be. The separate nodes are still there for the tenth time —
    a ``server`` from a connect node, ``sampling``, ``grammar`` or a
    conversation can all be plugged in, and each wins over the widget it
    replaces.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "base_url": ("STRING", {
                    "default": "http://127.0.0.1:8080",
                    "multiline": False,
                    "tooltip": "Where llama-server (or a router in front of it) "
                               "listens. A trailing /v1 is accepted and stripped. "
                               "Ignored when a 'server' is connected.",
                }),
                "model": ("STRING", {
                    "default": "auto",
                    "multiline": False,
                    "tooltip": "The model to ask for — how a router or llama-swap "
                               "chooses. 'auto' takes the first one the server "
                               "reports. Press 'fetch models' to pick from the list.",
                }),
                "system": ("STRING", {
                    "default": "You are a helpful assistant.",
                    "multiline": True,
                    "tooltip": "Leave empty to send no system message.",
                }),
                "prompt": ("STRING", {"default": "", "multiline": True,
                                      "dynamicPrompts": True}),
                "thinking": thinking_input(),
                "output": (OUTPUT_FORMATS, {
                    "default": "text",
                    "tooltip": "text: a free answer. json: any valid JSON. "
                               "json_schema: JSON matching the schema below.",
                }),
                **generation_inputs(),
            },
            "optional": {
                "schema": ("STRING", {
                    "default": json.dumps({
                        "type": "object",
                        "properties": {"prompt": {"type": "string"}},
                        "required": ["prompt"],
                    }, indent=2),
                    "multiline": True,
                    "tooltip": "The JSON schema the answer must match, when "
                               "output is json_schema.",
                }),
                "auth": (AUTH_MODES, {
                    "default": "auto",
                    "tooltip": "'auto' uses basic when a username is filled in, "
                               "bearer when only api_key is, nothing otherwise.",
                }),
                "api_key": ("STRING", {
                    "default": "",
                    "tooltip": "Bearer token. Accepts 'env:NAME' to read it from "
                               "an environment variable instead of the workflow.",
                }),
                "username": ("STRING", {
                    "default": "",
                    "tooltip": "HTTP basic auth user. Accepts 'env:NAME'.",
                }),
                "password": ("STRING", {
                    "default": "",
                    "tooltip": "HTTP basic auth password. Accepts 'env:NAME'.",
                }),
                "timeout": ("INT", {
                    "default": 300, "min": 1, "max": 3600,
                    "tooltip": "Seconds to wait for the answer.",
                }),
                "server": ("LLAMA_SERVER", {
                    "tooltip": "Optional: a connection from 'Connect to "
                               "llama-server', shared with other nodes. Replaces "
                               "base_url and the credentials above.",
                }),
                "messages": ("LLAMA_MESSAGES", {
                    "tooltip": "Prior conversation turns, inserted before the prompt.",
                }),
                "sampling": ("LLAMA_SAMPLING",),
                "grammar": ("LLAMA_GRAMMAR", {
                    "tooltip": "Optional: a grammar node. Replaces 'output'.",
                }),
                **image_inputs(),
                **media_inputs(),
            },
        }

    RETURN_TYPES = ("STRING", "STRING", "LLAMA_MESSAGES")
    RETURN_NAMES = ("text", "thinking", "messages")
    FUNCTION = "generate"
    CATEGORY = CATEGORY_SERVER
    DESCRIPTION = ("One node for llama-server: connection, model, prompt, pictures, "
                   "clips and sound, and plain or JSON output.")

    @classmethod
    def IS_CHANGED(cls, seed=0, **kwargs):
        return is_changed_for_seed(seed)

    def check_lazy_status(self, **kwargs):
        return wants_image(kwargs)

    def generate(self, base_url, model, system, prompt, thinking, output, max_tokens,
                 temperature, top_p, seed, schema="", auth="auto", api_key="",
                 username="", password="", timeout=300, server=None, messages=None,
                 sampling=None, grammar=None, use_image=True, image=None,
                 image_max_size=1024, image_quality=90, **kwargs):
        connection = server or LlamaServer(base_url, api_key=api_key, username=username,
                                           password=password, auth=auth,
                                           timeout=timeout, model=model)
        # On a shared connection the model widget is this node's own choice.
        override = model if server is not None else ""
        text, thought, conversation = media_chat(
            connection, system, prompt, messages,
            image=active_image(image, use_image, kwargs), **active_media(kwargs),
            video_mode=kwargs.get("video_mode", "auto"),
            video_frames=kwargs.get("video_frames", 8), max_size=image_max_size,
            quality=image_quality, thinking=thinking, max_tokens=max_tokens,
            temperature=temperature, top_p=top_p, seed=seed, sampling=sampling,
            grammar=grammar or output_grammar(output, schema), model=override)
        history = conversation + [{"role": "assistant", "content": text}]
        return (text, thought, history)
