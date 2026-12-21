"""Node registry for comfyllama."""

from __future__ import annotations

from .browser import LoadImageFromFolder
from .director import MediaDirector, MediaDirectorSplit
from .generation import (LlamaCppChat, LlamaCppComplete, LlamaCppGrammar,
                         LlamaCppSampling, LlamaCppVisionChat)
from .latent import EmptyLatentByAspectRatio
from .minimax_ref import MiniMaxH3ReferencesFlat
from .refpicker import (
    MiniMaxH3ReferencePicker,
    MiniMaxH3ReferencePickerCompact,
    MiniMaxH3StartingImage,
    MiniMaxH3VideoDuration,
)
from .loaders import LlamaCppLoader, LlamaCppUnload, LlamaCppVisionLoader
from .presets import LlamaServerPresetChat
from .remote import (LlamaServerChat, LlamaServerComplete, LlamaServerConnect,
                     LlamaServerInfo, LlamaServerLLM, LlamaServerTokenCount,
                     LlamaServerVisionChat)
from .utils import (LlamaCppMessage, LlamaCppMessagesToText, LlamaCppPreviewText,
                    LlamaCppPromptTemplate, LlamaCppTokenCount)
from .video import ScaleVideo

NODE_CLASS_MAPPINGS = {
    "LlamaCppLoader": LlamaCppLoader,
    "LlamaCppVisionLoader": LlamaCppVisionLoader,
    "LlamaCppUnload": LlamaCppUnload,
    "LlamaCppComplete": LlamaCppComplete,
    "LlamaCppChat": LlamaCppChat,
    "LlamaCppVisionChat": LlamaCppVisionChat,
    "LlamaCppSampling": LlamaCppSampling,
    "LlamaCppGrammar": LlamaCppGrammar,
    "LlamaCppMessage": LlamaCppMessage,
    "LlamaCppMessagesToText": LlamaCppMessagesToText,
    "LlamaCppPromptTemplate": LlamaCppPromptTemplate,
    "LlamaCppTokenCount": LlamaCppTokenCount,
    "LlamaCppPreviewText": LlamaCppPreviewText,
    "LlamaServerLLM": LlamaServerLLM,
    "LlamaServerConnect": LlamaServerConnect,
    "LlamaServerChat": LlamaServerChat,
    "LlamaServerVisionChat": LlamaServerVisionChat,
    "LlamaServerComplete": LlamaServerComplete,
    "LlamaServerTokenCount": LlamaServerTokenCount,
    "LlamaServerInfo": LlamaServerInfo,
    "LlamaServerPresetChat": LlamaServerPresetChat,
    "EmptyLatentByAspectRatio": EmptyLatentByAspectRatio,
    "LoadImageFromFolder": LoadImageFromFolder,
    "MiniMaxH3ReferencesFlat": MiniMaxH3ReferencesFlat,
    "MiniMaxH3ReferencePicker": MiniMaxH3ReferencePicker,
    "MiniMaxH3ReferencePickerCompact": MiniMaxH3ReferencePickerCompact,
    "MiniMaxH3VideoDuration": MiniMaxH3VideoDuration,
    "MiniMaxH3StartingImage": MiniMaxH3StartingImage,
    "ComfyllamaScaleVideo": ScaleVideo,
    "MediaDirector": MediaDirector,
    "MediaDirectorSplit": MediaDirectorSplit,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "LlamaCppLoader": "Load LLM (llama.cpp)",
    "LlamaCppVisionLoader": "Load Vision LLM (llama.cpp)",
    "LlamaCppUnload": "Unload LLM (llama.cpp)",
    "LlamaCppComplete": "Text Completion (llama.cpp)",
    "LlamaCppChat": "Chat (llama.cpp)",
    "LlamaCppVisionChat": "Vision Chat (llama.cpp)",
    "LlamaCppSampling": "Sampler Settings (llama.cpp)",
    "LlamaCppGrammar": "Grammar / JSON Output (llama.cpp)",
    "LlamaCppMessage": "Chat Message (llama.cpp)",
    "LlamaCppMessagesToText": "Messages to Text (llama.cpp)",
    "LlamaCppPromptTemplate": "Prompt Template (llama.cpp)",
    "LlamaCppTokenCount": "Token Count (llama.cpp)",
    "LlamaCppPreviewText": "Preview Text (llama.cpp)",
    "LlamaServerLLM": "LLM (llama-server, all-in-one)",
    "LlamaServerConnect": "Connect to llama-server",
    "LlamaServerChat": "Chat (llama-server)",
    "LlamaServerVisionChat": "Vision Chat (llama-server)",
    "LlamaServerComplete": "Text Completion (llama-server)",
    "LlamaServerTokenCount": "Token Count (llama-server)",
    "LlamaServerInfo": "Server Info (llama-server)",
    "LlamaServerPresetChat": "Chat with Prompt Presets (llama-server)",
    "EmptyLatentByAspectRatio": "Empty Latent (Aspect Ratio + Megapixels)",
    "LoadImageFromFolder": "Load Image (Folder Browser)",
    "MiniMaxH3ReferencesFlat": "MiniMax H3 Reference to Video (Slots)",
    "MiniMaxH3ReferencePicker": "MiniMax H3 Reference Picker",
    "MiniMaxH3ReferencePickerCompact": "MiniMax H3 Reference Picker (compact)",
    "MiniMaxH3VideoDuration": "Reference Video Duration (MiniMax H3)",
    "MiniMaxH3StartingImage": "Starting Image (MiniMax H3)",
    "ComfyllamaScaleVideo": "Scale Video (frame by frame)",
    "MediaDirector": "Media Director (references, prompt and size)",
    "MediaDirectorSplit": "Media Director (one output per media)",
}

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]
