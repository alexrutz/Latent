"""References in; the prompt of every segment, the size and the references out.

The reference picker's slots, an LLM that writes the prompts from them and an
idea, and the size and timing of the video, in one node. A long video is made
of segments, each generated from a prompt of its own, so the LLM writes all of
them in one answer: that is the only way they tell one story. It puts a line
like ``=== SEGMENT 2 ===`` before each, and the node cuts the answer there.

A divider rather than JSON, because a MiniMax H3 prompt is a page of text in
six sections, and a grammar holding the answer to JSON also stops a reasoning
model from thinking first. The line looks like nothing in an H3 prompt, whose
own markers are ``<Picture 1>`` and ``[Shot 2]``.

Every picture, clip and sound comes out again on an output of its own, for the
stock Reference to Video node or anything else that takes media.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections import OrderedDict
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

from ..server import AUTH_MODES, LlamaServer
from .common import VIDEO_MODES, thinking_input
from .latent import (FROM_IMAGE_OFF, FROM_IMAGE_RATIO, FROM_IMAGE_RESOLUTION,
                     RATIO_LABELS, image_size, plan_dimensions)
from .longvideo import LONG_VIDEO_TYPE, LongVideo
from .refpicker import (CATEGORY_MINIMAX, MAX_AUDIOS, MAX_PICTURES,
                        MAX_VIDEO_SECONDS, MAX_VIDEOS, TARGET_FPS,
                        MiniMaxH3ReferencePicker, _slot, _switch)

#: How many segments a video can have: three and a half minutes of 15 seconds.
MAX_SEGMENTS = 16

#: How many of them have a prompt output of their own. The rest, like these, are
#: in 'long_video'.
PROMPT_OUTPUTS = 4

#: The longest segment H3 was trained on: 362 frames, about 15 seconds.
LONGEST_SEGMENT = 362

# --- what the LLM is told ----------------------------------------------------

# The format is condensed from MiniMax's own prompt-writing guides
# (docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md and _ref_en.md in the MiniMax-H3
# repository) and ComfyUI's page about them. What comes after it is for
# footage that looks unstaged, and answers what H3 does when left alone: floating
# movement, people who mumble when nobody was given a line, people who stand and
# stare, music nobody asked for. On the node, so it can all be changed there.
DEFAULT_SYSTEM = """\
You write prompts for MiniMax H3, a video model that also makes the sound. Turn the user's idea and the reference material you are shown into a finished prompt for a video that passes for unstaged footage of real people. Write in English; keep dialogue, lyrics and text visible in the picture in their own language. What the user's idea asks for always wins over the rules below. Answer with the prompt only.

FORMAT
Without references a prompt has exactly these three sections, in this order, each starting with its name and a colon:

integrated_multimodal_description: starts with [Shot 1], the style and the first composition, such as "[Shot 1] Live-action, realistic, a medium shot frames...". Then it tells everything that is seen and heard, in the order it happens: who is in frame and where, how they look, the place and the light, what happens, how the camera moves, and each sound with the action that makes it. The whole prompt is one continuous shot, so [Shot 1] is the only one and it has no times in it. Only when the idea asks for cuts, a new shot starts like "[Shot 2] At 00:04.500, the camera cuts to", and shows something new.
overall_soundscape: one to four sentences that sum up the ambience, the physical sounds and the wordless human sounds of the whole video. Speech, singing and music from a radio or an instrument in the scene belong in the description instead.
non_diegetic_music: one to three sentences on the music only the audience hears: instruments, tempo, how it gets louder or quieter, no words about mood. "N/A" when there is none.

With references it has six. These three come first:

subject_definitions: one line for each thing taken from a reference. Call people, animals, objects, places, clothing, styles and movements <Subject 1>, <Subject 2> and so on, and say which reference each comes from and what you see there: "<Subject 1> is the [who or what] in <Picture 1>, with [how they look]." Give <Picture N> a line of its own only when it is an actual frame of the video, such as the first. Give <Video N> one only when the clip itself is edited, continued, or followed for its camera or cuts. Give <Audio N> one saying what it is used for.
summary: one short paragraph that starts with the kind of task in square brackets, [reference generation] for most, then says what the video shows and what each reference is for. Several that apply are joined with " + ". The kinds are: keyframe completion (a picture is an actual frame of the video), reference generation (a reference guides who, where, style, movement or camera), video editing, video continuation, audio reuse (the sound itself is used), audio reference (only its voice, style or rhythm).
retention_analysis: one line for each label defined above, like "<Subject 1> (appears in [Shot 1]): fully_preserved - what is kept." The word is fully_preserved, partially_preserved, attribute_transfer or weak_reference, and for sound fully_copy, partially_copy, reference or weak_reference, without the part in brackets. No speech and no (S1) here.

Then detailed_description in place of integrated_multimodal_description. It differs in two things: the style comes in one sentence of its own before [Shot 1], such as "The target video is live-action and realistic, in soft evening light.", and the labels stand where the things they name appear. At its first appearance say again what each looks like, where it is in the frame and what it does. A picture that is the first frame is brought in with "the shot begins from <Picture 1>". Then overall_soundscape and non_diegetic_music.

WRITE WHAT IS THERE
H3 cannot leave out what a prompt names: "no music in the background", "nobody looks up" or "without a hat" puts exactly that into its head. So say what is there instead: lips closed and relaxed, eyes on the needle, bare head. No sentence with no, not, never, nobody or without about what is seen or heard. "N/A" for the music is the one exception.
Text that can be read in the picture goes in double quotation marks, word for word: a red sign reading "OPEN".

The user's message lists the references there are. Use only those, by exactly those labels, and never make one up. Every time must fall within the length of the video.

LENGTH
400 to 500 words for the description of the shot, and as concrete as they can be. Detail means describing the same few moments more closely, never fitting in more events. Stay with one activity and follow it from movement to movement, each growing out of the one before: hands, eyes, posture, breathing, how cloth and objects respond, what the light falls on, what goes on in the background, what each thing sounds like. Real life is slow: in ten seconds somebody fills a kettle, and no more. But it never stands still: at the end of the shot the activity has visibly got further than at its start. If you catch yourself writing "then" and something new, go back and describe what is already happening instead. An activity does not have to be finished when the video ends.

BEHAVIOUR
Think it through before writing: what does each person want right now, what are they looking at, what do their hands do, what gets in the way, and how long would each part really take? Then write only what could be seen and heard.
- People are busy with what they are doing. Say where each person is looking at every moment: at the thing in their hands, at another person, at where they are going.
- One main activity at a time, in the order a body does it: the eyes go first, then the head, then shoulders and hands. Show the preparation, the contact and the follow-through, with weight in it: a foot taking the load, fingers closing around a cup, the wrist giving a little as it lifts.
- Everything happens at normal everyday speed, and small things are quick. The pace is uneven: people pause, hurry, hesitate and correct themselves. For what people do, do not write slow, slowly, gentle, graceful, smooth or fluid.
- Give each person one or two small unplanned things, never the same one twice. Each has a cause in the moment, never decoration: pushing up a sleeve before wet work, shifting weight after standing a while, trying again when something does not catch. It happens during the main activity or in a short pause of it, never instead of it. Choose what the framing can show: fingers, eyes and breath when close, posture, weight and steps when wide.
- Show feelings through what people do, not through faces: not "she looks sad" but "she reads the message again and puts the phone face down". Faces stay relaxed and change little.
- When several people are there, each does something of their own. They react a moment late, and never move in unison.
- Start in the middle of an action, and keep something going until the end.

CAMERA
Nobody in the video knows about a camera. Nobody looks into it, poses, smiles or gestures for it, speaks to it, approaches it, or reacts to it being there, and the people in the background do not either. It is an unseen observer, never a phone, a selfie, a vlog or an interview. If someone in a reference looks into the lens, take their appearance from it and not their gaze; if that picture is the first frame, their eyes turn to what they are doing at once. Only an idea that says so itself changes this.
Say all of this through what people look at and do, never by naming the camera's absence or presence to them.
Unless the idea says otherwise: eye level, medium shot, the camera shakes slightly as if held by hand, and it makes one movement at most. Name a movement in H3's own words and as an action within the text: the camera pushes in or pulls out, pans, trucks or tilts left, right, up or down, zooms in or out, moves up or down on a pedestal, arcs around, follows in a tracking shot, holds a static shot. Where it matters add "with small amplitude" or "with large amplitude", and "at slow speed" or "at fast speed"; those are the only ones: "The camera pushes in with small amplitude at slow speed toward the letter in her hands." Light from sources that are really there. Skin has pores, small marks and uneven colour; clothes crease; places are used and a little untidy. Do not write cinematic, epic, stunning, beautiful, perfect, hyperrealistic or 8K.

SOUND
By default nobody speaks, whispers, mutters, hums, sings or narrates. Then each visible person has their lips closed and relaxed; say so once where they first appear and once more near the end, and fill the soundscape with the sounds there are.
If the idea asks for speech, everyone who speaks gets an ID, (S1), (S2), in the order they are first heard, and keeps it. IDs are for voices only. The first time, say enough to fix the voice: who it is, age, pitch, timbre, pace, accent. Who speaks, how, and what they do stands outside the tags, the words alone inside: The old man with a low, hoarse voice (S1) says: <d>[English] It never worked anyway.</d> Keep given words exactly; end a line with one . ? or ! before </d>. After it, his lips close. A voice from off screen "says in an off-screen voiceover", and the lips of the person in the picture stay closed. Everyone else's lips are closed.
Describe the real sounds closely, each with the action that makes it.
By default there is no music. Then the last section is only "N/A", and music is mentioned nowhere else.

BEFORE YOU ANSWER, check: does the description say of each person where they look? Is there a sentence about something that is absent? Turn it into what is there. If anyone speaks, is every word of it in <d> with a language, and does the speaker have an (S1)? Does the camera move in H3's words? Is it as long as asked? Then set the prompt out exactly like this, the names in plain text without brackets or bold, each on a new line. With references, subject_definitions, summary and retention_analysis come first, and the description is called detailed_description.

integrated_multimodal_description: [Shot 1] ...

overall_soundscape: ...

non_diegetic_music: N/A\
"""

#: Earlier defaults, by the start of their SHA-256. A node keeps the text it was
#: placed with, so a workflow holds the default of its day; nobody wrote that, and
#: it is replaced by today's. A text somebody changed is never touched.
_FORMER_DEFAULTS = {"e4bd0bb6baec4ea7", "1e4bb50d4f00bea0", "8863857386db38e2",
                    "ae7db29b7e30d097"}


def current_system(system: str) -> str:
    """The instructions to use: today's default for an earlier one."""
    mark = hashlib.sha256(system.strip().encode("utf-8")).hexdigest()[:16]
    return DEFAULT_SYSTEM if mark in _FORMER_DEFAULTS else system


# One running text rather than a prompt for each segment. Asked for whole prompts,
# a model writes a new scene each time, and that is a cut; told to repeat what two
# segments share word for word, it repeats the whole prompt. Going on with a story is
# what it is good at, so it does that, and `build_prompts` does the repeating.
SEGMENT_RULES = """\
THIS VIDEO IS ONE LONG TAKE
It is generated in {count} segments, but nobody watching may notice where one ends and the next begins. You do not write a prompt for each. You write the take once, as one running text, and it is cut up for you. So instead of the layout above, set your answer out like this, with these lines exactly as they are:

{shared}
First what stays the same from the first second to the last, in these sections, every one of them, in this order:
{about}style: one sentence, such as "Live-action and realistic, in the flat light of a rainy afternoon."
people: what each person or animal looks like and wears: age, build, hair, face, every piece of clothing, under the label it has if it comes from a reference. Only here, and complete: nothing they do, how they stand or what they hold.
place: where it is, what is in it, and the light.
camera: the framing, from where and how high it is filmed, and how the camera moves, in H3's own words.
overall_soundscape: as described above.
non_diegetic_music: as described above.

{dividers}
After each of these lines, the next stretch of the take: only what happens, 300 to 400 words, for the time the timetable gives it. No section names, no [Shot] marks and no times.

THE RUNNING TEXT
Think the whole take through first: one activity, or a few that grow out of each other, and how far it has got at the end of each stretch. Then write it so that, with the dividing lines taken out, it reads as one uninterrupted description of one uninterrupted event:
- A dividing line always falls in the middle of a movement. The text before it ends with that movement under way and unfinished: no result, no pause, no closing image. The text after it goes on with the very next instant of the same movement. The two sentences before the line and the first one after it are about that movement and the body making it, not about the camera, the light or the sounds.
- Nothing starts over at a dividing line. No new opening, no view of the place, no "now", "meanwhile" or "later", no jump in time, nobody arriving or changing place. What has been told is never told again.
- Every stretch takes the activity further, at the speed it would really have.
- Keep track of things. What is in the right hand stays in the right hand until it is put down, and what was moved, opened or put on stays that way.
- In the first sentence of every stretch, name people so that they can be told apart, "the woman in the blue sweater" or "<Subject 1>, the woman in the blue sweater", and not "she".
- The camera never cuts. It keeps its place, or goes on with the movement it was making.\
"""

#: What a video with references begins with. Listed only when there are some:
#: mentioned in passing, a small model leaves it out, and H3 never learns whom a
#: picture shows.
SEGMENT_ABOUT = """\
subject_definitions: a line for everything taken from a reference, as described above: "<Subject 1> is the ... in <Picture 1>, with ...". Every reference is named here.
summary: as described above.
retention_analysis: as described above.
"""

#: The part of the answer that every segment gets.
SHARED = "=== SHARED ==="


def divider(index: int) -> str:
    return f"=== SEGMENT {index} ==="


# The divider as asked for, with text after it on the same line allowed; or a
# line that says nothing but "Segment 2", however a model chose to dress it up.
_DIVIDER = re.compile(
    r"^[ \t>*#`]*={2,}[ \t]*SEGMENT[ \t]+(\d+)[ \t]*={2,}[ \t*`]*"
    r"|^[^\w\n]*SEGMENT[ \t]+(\d+)[^\w\n]*$",
    re.IGNORECASE | re.MULTILINE,
)
_FENCE = re.compile(r"^[ \t]*```[\w-]*[ \t]*$\n?", re.MULTILINE)
_END = re.compile(r"^[ \t]*={2,}[ \t]*END\b[^\n]*$", re.IGNORECASE | re.MULTILINE)


def split_segments(text: str, count: int) -> List[str]:
    """The answer cut at its dividers: one prompt per segment, "" for a missing one.

    Anything before the first divider is chatter and dropped. A number that
    comes twice keeps the later text, as a model that starts over means the
    second try. A single segment needs no divider at all.
    """
    text = _END.sub("", _FENCE.sub("", text or ""))
    marks = list(_DIVIDER.finditer(text))
    if not marks:
        # One prompt is all there is, and it can only be the first.
        return ([text.strip()] if count == 1 else [""] * count)
    found: Dict[int, str] = {}
    for mark, after in zip(marks, [*marks[1:], None]):
        body = text[mark.end():after.start() if after else len(text)].strip()
        if body:
            found[int(mark.group(1) or mark.group(2))] = body
    return [found.get(index, "") for index in range(1, count + 1)]


_SHARED = re.compile(
    r"^[ \t>*#`]*={2,}[ \t]*SHARED[ \t]*={2,}[ \t*`]*|^[^\w\n]*SHARED[^\w\n]*$",
    re.IGNORECASE | re.MULTILINE,
)
_SECTION = re.compile(
    r"^[ \t>*#`]*(subject_definitions|summary|retention_analysis|style|people|place|camera"
    r"|overall_soundscape|non_diegetic_music)[ \t*`]*:[ \t*]*",
    re.IGNORECASE | re.MULTILINE,
)
#: How a whole prompt gives itself away: H3's name for the description.
_WHOLE_PROMPT = re.compile(r"(integrated_multimodal|detailed)_description", re.IGNORECASE)
_SHOT_ONE = re.compile(r"^\s*(\[Shot 1\]\s*)?(The shot is already running\.\s*)?", re.IGNORECASE)
_SENTENCE = re.compile(r"\S.*?(?:[.!?]+(?:</d>|[\"')\]\u201d])*(?=\s|$)|$)", re.DOTALL)


def shared_sections(text: str) -> Dict[str, str]:
    """What the answer says holds for the whole video, by section name."""
    text = _FENCE.sub("", text or "")
    start = _SHARED.search(text)
    if start is None:
        return {}
    end = _DIVIDER.search(text, start.end())
    body = text[start.end():end.start() if end else len(text)]
    marks = list(_SECTION.finditer(body))
    return {
        mark.group(1).lower(): body[mark.end():after.start() if after else len(body)].strip()
        for mark, after in zip(marks, [*marks[1:], None])
    }


def last_moment(stretch: str, share: float) -> str:
    """The sentences that end a stretch, about `share` of it and at least two.

    Two, because the very last is now and then about the rain and not the hands.

    Not the ones somebody speaks in: said in two prompts, a line is said twice.
    """
    wanted = share * len(stretch.split())
    kept: List[str] = []
    for sentence in reversed(_SENTENCE.findall(stretch.strip())):
        if "<d>" in sentence:
            break
        kept.insert(0, sentence)
        if len(kept) >= 2 and len(" ".join(kept).split()) >= wanted:
            break
    return " ".join(kept)


def build_prompts(shared: Dict[str, str], stretches: List[str], share: float) -> List[str]:
    """A whole H3 prompt for each stretch of the running text.

    Every one gets the same look in the same words, and all but the first open on
    the moment the stretch before ended with, which is what the two segments share.
    """
    about = [f"{name}: {shared[name]}"
             for name in ("subject_definitions", "summary", "retention_analysis")
             if shared.get(name)]
    look = " ".join(shared[name] for name in ("people", "place", "camera") if shared.get(name))
    # With references H3 has the style before the shot, and without them in it.
    referenced = bool(shared.get("subject_definitions"))
    name = "detailed_description" if referenced else "integrated_multimodal_description"
    style = shared.get("style", "")
    # Sound and music written after a stretch all the same belong to no segment.
    stretches = [_SHOT_ONE.sub("", _SECTION.split(one, maxsplit=1)[0], count=1).strip()
                 for one in stretches]
    prompts = []
    for index, stretch in enumerate(stretches):
        before = last_moment(stretches[index - 1], share) if index else ""
        running = "The shot is already running." if index else ""
        shot = ([style, "[Shot 1]", running, look, before, stretch] if referenced else
                ["[Shot 1]", style, running, look, before, stretch])
        sound = ([f"overall_soundscape: {shared['overall_soundscape']}"]
                 if shared.get("overall_soundscape") else [])
        prompts.append("\n\n".join([
            *about, f"{name}: " + " ".join(part for part in shot if part), *sound,
            f"non_diegetic_music: {shared.get('non_diegetic_music') or 'N/A'}"]))
    return prompts


def _list_references(references: List[Dict[str, Any]]) -> str:
    """The labels there are, in words: a model that has to guess makes them up."""
    if not references:
        return "There are no references."
    labels = []
    for reference in references:
        labels.append(str(reference.get("label")))
        if reference.get("audio_label"):
            labels.append(f"{reference['audio_label']} (the sound of {reference['label']})")
    return "The references are: " + ", ".join(labels) + "."


_MUSIC = re.compile(r"^\W*non_diegetic_music\b", re.IGNORECASE | re.MULTILINE)
_SOUNDSCAPE = re.compile(r"^\W*overall_soundscape\W*:", re.IGNORECASE | re.MULTILINE)


def _with_music_line(prompt: str) -> str:
    """The prompt with H3's last section, when the LLM forgot it.

    Left out, it is H3 that decides whether there is music. Only for a prompt
    in H3's format, which one written by some other system prompt may not be.
    """
    if _SOUNDSCAPE.search(prompt) and not _MUSIC.search(prompt):
        return prompt.rstrip() + "\n\nnon_diegetic_music: N/A"
    return prompt


# --- how long ----------------------------------------------------------------

#: The frames neighbouring segments share in the long-video workflow.
DEFAULT_OVERLAP = 39


def shared_frames(count: int, window: int, overlap: int = DEFAULT_OVERLAP) -> int:
    """How many frames each segment really shares with the next.

    A segment too short for the overlap shares less, always leaving 17 frames
    of its own, and at 39 the one exception the long-video workflow makes is
    made here too, so that the sums agree with it. An overlap of 0 is segments
    simply joined.
    """
    if count <= 1:
        return 0
    if overlap == DEFAULT_OVERLAP and window == 56 and count == 4:
        return 22
    return max(0, min(int(overlap), window - 17))


def take_frames(count: int, window: int, overlap: int = DEFAULT_OVERLAP) -> int:
    """How many frames `count` segments of `window` frames come out as.

    Frames two segments share are counted once.
    """
    return window + (count - 1) * (window - shared_frames(count, window, overlap))


class Timing(NamedTuple):
    count: int
    window: int
    """Frames in one segment."""
    overlap: int = DEFAULT_OVERLAP

    @property
    def segment_seconds(self) -> float:
        return self.window / TARGET_FPS

    @property
    def seconds(self) -> float:
        return take_frames(self.count, self.window, self.overlap) / TARGET_FPS

    @property
    def too_long(self) -> bool:
        return self.window > LONGEST_SEGMENT

    def timetable(self) -> str:
        """What the LLM is told about time: where each segment lies in the video."""
        if self.count == 1:
            return f"The video is {self.seconds:.1f} seconds long."
        step = (self.window - shared_frames(self.count, self.window, self.overlap)) / TARGET_FPS
        lines = [f"The whole video is {self.seconds:.1f} seconds long, in {self.count} "
                 "segments:"]
        # Where each one is still new: the frames it shares with the one before are
        # told there, and are not the LLM's concern.
        begins = 0.0
        for index in range(self.count):
            ends = index * step + self.segment_seconds
            lines.append(f"Segment {index + 1}: {begins:.1f} to {ends:.1f} seconds, "
                         f"{ends - begins:.1f} seconds of the take")
            begins = ends
        return "\n".join(lines)

    def describe(self) -> str:
        text = (f"{self.seconds:.1f} s" if self.count == 1 else
                f"{self.count} segments of {self.segment_seconds:.1f} s, "
                f"{self.seconds:.1f} s in all")
        if self.too_long:
            text += " — longer than the 15 s H3 is made for"
            text += "; use more segments" if self.count < MAX_SEGMENTS else ""
        return text


def plan_timing(duration: float, segments: int,
                overlap: int = DEFAULT_OVERLAP) -> Timing:
    """The segment length whose whole video comes closest to `duration`.

    H3 makes videos of 5 frames plus a multiple of 17, so the whole lands near
    the duration rather than on it.
    """
    count = max(1, min(MAX_SEGMENTS, int(segments)))
    overlap = max(0, int(overlap))
    target = max(0.0, float(duration)) * TARGET_FPS
    windows = range(5 if count == 1 else 22, max(40, int(target) + 40), 17)
    window = min(windows, key=lambda w: abs(take_frames(count, w, overlap) - target))
    return Timing(count, window, overlap)


def prompts_from(text: str, timing: Timing) -> Tuple[List[str], List[str]]:
    """A text's prompt for each segment, and what the text lacks for them."""
    texts = split_segments(text, timing.count)
    missing = [f"segment {index}" for index, one in enumerate(texts, 1) if not one]
    if timing.count > 1 and not any(_WHOLE_PROMPT.search(one) for one in texts):
        shared = shared_sections(text)
        if not (shared.get("people") or shared.get("place")):
            missing.append("the shared part")
        elif not missing:
            texts = build_prompts(shared, texts, shared_frames(
                timing.count, timing.window, timing.overlap) / timing.window)
    return [_with_music_line(one) for one in texts], missing


def finished_prompts(text: str, timing: Timing) -> List[str]:
    """The prompts of a text that is already written, or an error naming the gap."""
    texts, missing = prompts_from(text, timing)
    if _DIVIDER.search(text) and split_segments(text, timing.count + 1)[-1]:
        missing = missing or ["only as many segments as that"]
    if missing:
        raise ValueError(
            f"'segments' is {timing.count}, and the finished text does not have "
            f"{', '.join(missing)}. Set 'segments' to as many as it was written for, "
            "or empty 'finished_text' to have it written from the idea.")
    return texts


# --- where the size comes from -----------------------------------------------

SIZE_FROM_RATIO = "aspect ratio"
SIZE_FROM_PICTURE_SHAPE = "picture 1's shape"
SIZE_FROM_PICTURE_SIZE = "picture 1's size"
SIZE_FROM = [SIZE_FROM_RATIO, SIZE_FROM_PICTURE_SHAPE, SIZE_FROM_PICTURE_SIZE]
_SIZE_MODES = {
    SIZE_FROM_RATIO: FROM_IMAGE_OFF,
    SIZE_FROM_PICTURE_SHAPE: FROM_IMAGE_RATIO,
    SIZE_FROM_PICTURE_SIZE: FROM_IMAGE_RESOLUTION,
}

# --- what the LLM is told ----------------------------------------------------


def brief(system: str, timing: Timing, references: List[Dict[str, Any]]) -> Tuple[str, str]:
    """The instructions for this many segments, and the facts that go with the idea."""
    system = current_system(system)
    if timing.count > 1:
        system += "\n\n" + SEGMENT_RULES.format(
            count=timing.count, shared=SHARED, about=SEGMENT_ABOUT if references else "",
            dividers="\n".join(divider(index) for index in range(1, timing.count + 1)))
    return system.strip(), f"{timing.timetable()}\n\n{_list_references(references)}"


# --- remembering the LLM's answer --------------------------------------------

_ANSWERS: "OrderedDict[str, Tuple[List[str], str, str]]" = OrderedDict()
_ANSWERS_KEPT = 32


def forget_answers() -> None:
    _ANSWERS.clear()


def _fingerprint(value: Any) -> Optional[str]:
    """A cheap, stable mark for a tensor or a ComfyUI audio dict."""
    if value is None:
        return None
    if isinstance(value, dict):
        return f"audio:{value.get('sample_rate')}:{_fingerprint(value.get('waveform'))}"
    flat = value.reshape(-1)
    step = max(1, int(flat.shape[0]) // 4096)
    sample = flat[::step][:4096].float().cpu().numpy().tobytes()
    return f"{tuple(value.shape)}:{hashlib.sha1(sample).hexdigest()}"


def _answer_key(settings: Dict[str, Any], references: List[Dict[str, Any]]) -> str:
    """Everything the LLM is shown, as one key.

    The references by label and file name, plus a mark of what is in them: a
    file replaced under the same name is a new question.
    """
    shown = [[reference.get("label"), reference.get("name"),
              _fingerprint(reference.get("value")), _fingerprint(reference.get("audio"))]
             for reference in references]
    blob = json.dumps([settings, shown], sort_keys=True, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


# --- the node ----------------------------------------------------------------

SLOTS = [
    *[("picture", "image", index, "Reference picture") for index in range(1, MAX_PICTURES + 1)],
    *[("video", "video", index, "Reference video") for index in range(1, MAX_VIDEOS + 1)],
    *[("audio", "audio", index, "Reference audio") for index in range(1, MAX_AUDIOS + 1)],
]
_PICKER_INPUTS = {
    *[f"{name}_{index}" for name, _, index, _ in SLOTS],
    *[f"use_{name}_{index}" for name, _, index, _ in SLOTS],
    "first_frame_as_picture", "video_fps", "video_seconds",
}


def _slot_inputs() -> Dict[str, Any]:
    """Each slot's path with its switch beside it."""
    inputs: Dict[str, Any] = {}
    for name, kind, index, label in SLOTS:
        inputs[f"{name}_{index}"] = _slot(kind, index, label)
        inputs[f"use_{name}_{index}"] = _switch(kind, index, label)
    return inputs


def _picker_values(kwargs: Dict[str, Any]) -> Dict[str, Any]:
    return {name: value for name, value in kwargs.items() if name in _PICKER_INPUTS}


class ReferencePromptWriter:
    """The reference picker, with an LLM writing the prompts for its slots."""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        picker = MiniMaxH3ReferencePicker.INPUT_TYPES()
        return {
            "required": {
                "prompt": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "dynamicPrompts": True,
                    "tooltip": "Your idea for the whole video. The LLM writes a "
                               "prompt for every segment from this and the "
                               "references.",
                }),
                "duration": ("FLOAT", {
                    "default": 10.0, "min": 1.0, "max": 240.0, "step": 0.5,
                    "tooltip": "How long the whole video should be, in seconds. "
                               "The node works out how long each segment has to "
                               "be, counting the frames neighbouring segments "
                               "share ('overlap'). The result lands within a second or so, "
                               "because H3 only makes certain lengths.",
                }),
                "segments": ("INT", {
                    "default": 1, "min": 1, "max": MAX_SEGMENTS,
                    "tooltip": "How many segments the video is made of, and so "
                               "how many prompts are written. H3 is made for "
                               "segments of up to 15 seconds. More than 4 need "
                               "'long_video' wired into Long Video (MiniMax H3).",
                }),
                "size_from": (SIZE_FROM, {
                    "default": SIZE_FROM_RATIO,
                    "tooltip": "'aspect ratio' uses the two settings below. "
                               "'picture 1's shape' keeps the megapixels and "
                               "takes the shape of picture 1. 'picture 1's size' "
                               "is picture 1's own size. Without a picture 1, "
                               "both use the aspect ratio.",
                }),
                "aspect_ratio": (RATIO_LABELS, {"default": "16:9"}),
                "megapixels": ("FLOAT", {
                    "default": 1.0, "min": 0.01, "max": 64.0, "step": 0.01,
                    "tooltip": "Target area, where 1.0 MP = 1024x1024.",
                }),
                "divisible_by": ([8, 16, 32, 64], {
                    "default": 32,
                    "tooltip": "Both edges are rounded to a multiple of this. "
                               "MiniMax H3 wants 32.",
                }),
                **_slot_inputs(),
                "first_frame_as_picture": picker["optional"]["first_frame_as_picture"],
                **{name: picker["required"][name] for name in ("video_fps", "video_seconds")},
                "system": ("STRING", {
                    "default": DEFAULT_SYSTEM,
                    "multiline": True,
                    "tooltip": "How the LLM writes a prompt. The rules for "
                               "several segments are added after this by the node.",
                }),
                "base_url": ("STRING", {
                    "default": "http://127.0.0.1:8080",
                    "tooltip": "Where llama-server listens. Ignored when a "
                               "'server' is connected.",
                }),
                "model": ("STRING", {
                    "default": "auto",
                    "tooltip": "The model to ask for. 'auto' takes the first one "
                               "the server reports. Press 'fetch models' to pick.",
                }),
                # On rather than auto: working out how a moment would really go
                # is what the thinking is for here.
                "thinking": (thinking_input()[0], {**thinking_input()[1], "default": "on"}),
                "max_tokens": ("INT", {
                    "default": 32768, "min": 0, "max": 1 << 20,
                    "tooltip": "For the whole answer: the thinking and every "
                               "prompt. It has to fit in the server's context "
                               "together with the references. 0 = as much as fits.",
                }),
                "temperature": ("FLOAT", {
                    "default": 0.7, "min": 0.0, "max": 5.0, "step": 0.01,
                }),
                "top_p": ("FLOAT", {"default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01}),
                # Not `seed`: Latent draws a new one of those for every picture,
                # and this one would then have the LLM write everything again.
                "llm_seed": ("INT", {
                    "default": 0, "min": -1, "max": 0xFFFFFFFF,
                    "tooltip": "The prompts are kept until the idea, a reference "
                               "or a setting the LLM sees changes. Change this "
                               "for new ones, or set -1 for new ones every run.",
                }),
                "video_mode": (VIDEO_MODES, {
                    "default": "auto",
                    "tooltip": "How clips reach the LLM: as some of their "
                               "frames, or as the clip itself.",
                }),
                # Not `video_frames`, which reads as the length of the video.
                "clip_frames": ("INT", {
                    "default": 8, "min": 1, "max": 64,
                    "tooltip": "Frames of each clip shown to the LLM, when clips "
                               "go as frames.",
                }),
                "image_max_size": ("INT", {
                    "default": 1024, "min": 0, "max": 4096, "step": 64,
                    "tooltip": "Longest edge of what the LLM is shown. The "
                               "outputs keep their full size.",
                }),
                "timeout": ("INT", {
                    "default": 600, "min": 1, "max": 3600,
                    "tooltip": "Seconds to wait while nothing arrives, such as "
                               "while a model loads. Not a limit on how long the "
                               "answer may take.",
                }),
                "auth": (AUTH_MODES, {"default": "auto"}),
                "api_key": ("STRING", {
                    "default": "", "tooltip": "Bearer token. Accepts 'env:NAME'.",
                }),
                "username": ("STRING", {"default": ""}),
                "password": ("STRING", {"default": ""}),
                # New settings go here, at the end: ComfyUI saves values by
                # position, and one in the middle would shift every later one.
                "overlap": ("INT", {
                    "default": DEFAULT_OVERLAP, "min": 0, "max": 345,
                    "tooltip": "Frames two neighbouring segments share, at 24 a "
                               "second. 39 is what the long-video workflow uses. "
                               "Set 0 when the segments are simply joined end to "
                               "end. Only for working out the timing: the "
                               "blending is the workflow's own.",
                }),
            },
            "optional": {
                "server": ("LLAMA_SERVER", {
                    "tooltip": "Optional: a 'Connect to llama-server' node. "
                               "Replaces base_url and the credentials.",
                }),
                # Optional, so that a workflow saved without it still runs.
                "finished_text": ("STRING", {
                    "default": "",
                    "multiline": True,
                    "tooltip": "A text that is already written, such as one worked "
                               "out in Latent's chat. When there is one, it is used "
                               "as it is and the LLM is not asked. Empty it to have "
                               "the prompts written from the idea again.",
                }),
            },
            "hidden": {"unique_id": "UNIQUE_ID", "graph": "PROMPT"},
        }

    RETURN_TYPES = (
        *(["STRING"] * PROMPT_OUTPUTS),
        "INT", "INT", "FLOAT", "INT", "INT",
        *MiniMaxH3ReferencePicker.RETURN_TYPES[:-1],
        "STRING", "STRING",
        # After everything else, so wires saved before these existed stay put.
        "BOOLEAN", "INT", LONG_VIDEO_TYPE,
    )
    RETURN_NAMES = (
        *[f"prompt_{index}" for index in range(1, PROMPT_OUTPUTS + 1)],
        "width", "height", "segment_seconds", "segment_length", "segments",
        *MiniMaxH3ReferencePicker.RETURN_NAMES[:-1],
        "full_text", "thinking", "multiple_segments", "segment_index",
        "long_video",
    )
    FUNCTION = "write"
    CATEGORY = CATEGORY_MINIMAX
    # Have ComfyUI report the answer again on a run that reuses it, so that
    # every video has beside it what it was made from.
    HAS_INTERMEDIATE_OUTPUT = True
    DESCRIPTION = (
        "Pick pictures, clips and sounds, write one idea, and set the duration "
        "and the number of segments. An LLM writes a prompt for each segment in "
        "one go. Out come the prompts, the size and length, and every reference "
        "on an output of its own."
    )

    @classmethod
    def IS_CHANGED(cls, llm_seed: int = 0, **kwargs) -> Any:
        if llm_seed is not None and int(llm_seed) < 0:
            return float("nan")
        return MiniMaxH3ReferencePicker.IS_CHANGED(**_picker_values(kwargs))

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs) -> Any:
        # Only the slots: `video_mode` starts like one and is not a path.
        return MiniMaxH3ReferencePicker.VALIDATE_INPUTS(**_picker_values(kwargs))

    def write(self, prompt: str = "", duration: float = 10.0, segments: int = 1,
              overlap: int = DEFAULT_OVERLAP, unique_id: Any = None,
              graph: Any = None, finished_text: str = "", **kwargs):
        timing = plan_timing(duration, segments, overlap)
        if timing.count > PROMPT_OUTPUTS and graph is not None and not self._is_wired(
                graph, unique_id, self.RETURN_NAMES.index("long_video")):
            # Asked before the LLM is: there is no output for its fifth prompt.
            raise ValueError(
                f"{timing.count} segments are more than the {PROMPT_OUTPUTS} prompt "
                "outputs can carry. Wire 'long_video' into a Long Video (MiniMax H3) "
                f"node, or set segments to {PROMPT_OUTPUTS} or fewer.")

        *media, references = MiniMaxH3ReferencePicker().pick(**{
            "video_fps": TARGET_FPS, "video_seconds": MAX_VIDEO_SECONDS,
            **_picker_values(kwargs),
        })
        finished = (finished_text or "").strip()
        _tell(unique_id, f"{timing.describe()}\n{describe_media(references, kwargs)}"
              + ("\nUsing the finished text; the LLM is not asked." if finished else ""))
        width, height = _size(media[0], kwargs)
        texts, full_text, thought = (
            (finished_prompts(finished, timing), finished, "") if finished
            else self._ask(prompt, timing, references, kwargs))
        # Past the count there is nothing to say, and nothing is what goes out.
        whole = LongVideo(tuple(texts), width, height, timing.window,
                          shared_frames(timing.count, timing.window, timing.overlap),
                          tuple(media))
        texts = (texts + [""] * PROMPT_OUTPUTS)[:PROMPT_OUTPUTS]
        # Under these names Latent shows them with the video, no preview needed.
        said = {"answer": [full_text], **({"thinking": [thought]} if thought else {})}
        return {"ui": said, "result": (*texts, width, height, timing.segment_seconds, timing.window,
                timing.count, *media, full_text, thought,
                # How the long-video workflow asks: whether there are several,
                # and which of its choices, "2", "3" and "4", that is.
                timing.count > 1, max(0, timing.count - 2), whole)}

    @staticmethod
    def _is_wired(graph: Dict[str, Any], node_id: Any, output: int) -> bool:
        """Whether anything in this run takes that output of this node."""
        return any(
            isinstance(value, list) and len(value) == 2
            and str(value[0]) == str(node_id) and value[1] == output
            for node in graph.values() for value in (node.get("inputs") or {}).values())

    # ------------------------------------------------------------------

    @staticmethod
    def _ask(prompt: str, timing: Timing, references: List[Dict[str, Any]],
             kwargs: Dict[str, Any]) -> Tuple[List[str], str, str]:
        """Every segment's prompt, the answer as it came, and the thinking."""
        from .remote import media_chat

        if not (prompt or "").strip() and not references:
            raise ValueError("There is nothing to write a prompt from: describe "
                             "your idea in 'prompt', or choose a reference.")

        count = timing.count
        system, facts = brief(str(kwargs.get("system", DEFAULT_SYSTEM) or ""),
                              timing, references)
        question = f"{(prompt or '').strip()}\n\n{facts}".strip()

        server = kwargs.get("server")
        model = str(kwargs.get("model", "auto") or "auto")
        seed = int(kwargs.get("llm_seed", 0) or 0)
        ask = {
            "video_mode": str(kwargs.get("video_mode", "auto")),
            "video_frames": int(kwargs.get("clip_frames", 8)),
            "max_size": int(kwargs.get("image_max_size", 1024)),
            "thinking": kwargs.get("thinking", "on"),
            "max_tokens": int(kwargs.get("max_tokens", 32768)),
            "temperature": float(kwargs.get("temperature", 0.7)),
            "top_p": float(kwargs.get("top_p", 0.95)),
        }
        connection = server or LlamaServer(
            str(kwargs.get("base_url", "http://127.0.0.1:8080")),
            api_key=str(kwargs.get("api_key", "") or ""),
            username=str(kwargs.get("username", "") or ""),
            password=str(kwargs.get("password", "") or ""),
            auth=str(kwargs.get("auth", "auto") or "auto"),
            timeout=int(kwargs.get("timeout", 600) or 600),
            model=model,
        )
        key = _answer_key({**ask, "system": system, "question": question, "count": count,
                           "seed": seed, "model": model,
                           "server": connection.base_url}, references)
        if seed >= 0 and key in _ANSWERS:
            _ANSWERS.move_to_end(key)
            print("[comfyllama] Prompt writer: nothing the LLM sees has changed; "
                  "keeping its prompts")
            return _ANSWERS[key]

        reminder = ""
        for attempt in range(2):
            outcome: Dict[str, Any] = {}
            text, thought, _ = media_chat(
                connection, system, question + reminder, None,
                references=references or None, outcome=outcome,
                # A second try with the same seed would be the same answer.
                seed=seed + attempt if seed >= 0 else seed,
                model=model if server is not None else "", **ask)
            text = (text or "").strip()
            if outcome.get("finish_reason") == "length":
                # Asking again would run into the same wall, and the last
                # prompt breaks off somewhere even if every one was started.
                raise ValueError(
                    "The LLM ran out of tokens before it had finished the prompts. "
                    "Raise max_tokens (and the server's context size, if that is "
                    "what ran out), or set thinking to 'off'.")
            texts, missing = prompts_from(text, timing)
            if not missing:
                answer = (texts, text, thought or "")
                if seed >= 0:
                    _ANSWERS[key] = answer
                    while len(_ANSWERS) > _ANSWERS_KEPT:
                        _ANSWERS.popitem(last=False)
                return answer
            print(f"[comfyllama] Prompt writer: {', '.join(missing)} missing "
                  "in the LLM's answer"
                  + ("; asking once more" if attempt == 0 else ""))
            if count > 1:
                reminder = (f"\n\nWrite the shared part and all {count} segments, each "
                            "after its own line: " + ", ".join(
                                [SHARED, *(divider(i) for i in range(1, count + 1))]) + ".")

        # Refused rather than sent on blank: the long-video workflow reads a
        # blank prompt as "the same as segment 1" and says nothing about it.
        raise ValueError(
            f"{', '.join(missing)} missing in the LLM's answer, twice in a row. It began: "
            f"{text[:300] or '(nothing at all)'}")


def describe_media(references: List[Dict[str, Any]], kwargs: Dict[str, Any]) -> str:
    """What goes out on the media outputs, and what was chosen but stays behind."""
    sent = []
    for entry in references:
        sound = f" with {entry['audio_label']}" if entry.get("audio_label") else ""
        name = os.path.basename(str(entry.get("name") or ""))
        sent.append(f"{entry['label']}{sound}" + (f" ({name})" if name else ""))
    text = "Media sent on: " + (", ".join(sent) if sent else "none") + "."
    left = [f"{name}_{index}" for name, _, index, _ in SLOTS
            if str(kwargs.get(f"{name}_{index}") or "").strip()
            and not kwargs.get(f"use_{name}_{index}", True)]
    return text + (f" Switched off: {', '.join(left)}." if left else "")


def _size(picture: Any, kwargs: Dict[str, Any]) -> Tuple[int, int]:
    mode = _SIZE_MODES.get(kwargs.get("size_from", SIZE_FROM_RATIO), FROM_IMAGE_OFF)
    if picture is None:
        mode = FROM_IMAGE_OFF
    return plan_dimensions(
        kwargs.get("aspect_ratio", "16:9"), float(kwargs.get("megapixels", 1.0)),
        int(kwargs.get("divisible_by", 32)), 1, mode,
        image_size(picture) if picture is not None else None,
    )


def _tell(node_id: Any, text: str) -> None:
    """Say something in the console and, where ComfyUI can, on the node."""
    print(f"[comfyllama] Prompt writer: {text}")
    try:
        from server import PromptServer

        PromptServer.instance.send_progress_text(text, node_id)
    except Exception:  # An older ComfyUI, or none: the console has it.
        pass


__all__ = ["ReferencePromptWriter", "brief", "plan_timing", "prompts_from", "split_segments",
           "take_frames"]
