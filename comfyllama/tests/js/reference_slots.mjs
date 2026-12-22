import assert from 'node:assert/strict';
import { browseLabel, fitReferenceSlots, growsSlots, shownUpTo, slotOf } from '../../web/js/referenceSlots.js';
import { showWidget } from '../../web/js/workflowWidgets.js';

assert.deepEqual(slotOf('video_2'), { kind: 'video', number: 2 });
assert.equal(slotOf('use_video_2'), null);
assert.equal(slotOf('image'), null);
assert.equal(growsSlots(['picture_1', 'picture_2']), true);
assert.equal(growsSlots(['image']), false);

/** The picker as the editor builds it: paths, switches, first-frame, buttons. */
function makePicker() {
  const slots = [
    ...Array.from({ length: 9 }, (_, i) => `picture_${i + 1}`),
    ...Array.from({ length: 3 }, (_, i) => `video_${i + 1}`),
    ...Array.from({ length: 3 }, (_, i) => `audio_${i + 1}`),
  ];
  const widgets = [
    { name: 'video_fps', type: 'number', value: 24 },
    { name: 'video_seconds', type: 'number', value: 15 },
    ...slots.map((name) => ({ name, type: 'text', value: '' })),
    ...slots.map((name) => ({ name: `use_${name}`, type: 'toggle', value: true })),
    { name: 'first_frame_as_picture', type: 'toggle', value: true },
    ...slots.map((name) => ({ name: browseLabel(name), type: 'button', value: null, serialize: false })),
  ];
  return {
    widgets,
    inputs: [],
    size: [300, 900],
    computeSize() {
      return [300, this.widgets.filter((w) => !w.hidden).length * 24];
    },
    setSize(size) { this.size = size; },
  };
}
const shown = (node) => node.widgets.filter((w) => !w.hidden).map((w) => w.name);
const byName = (node, name) => node.widgets.find((w) => w.name === name);

// A new picker: one empty slot of each kind, with its switch and button.
const node = makePicker();
fitReferenceSlots(node, showWidget);
assert.deepEqual(shown(node), [
  'video_fps', 'video_seconds',
  'picture_1', 'video_1', 'audio_1',
  'use_picture_1', 'use_video_1', 'use_audio_1',
  'Browse picture_1…', 'Browse video_1…', 'Browse audio_1…',
]);
assert.equal(node.size[1], 11 * 24, 'the node shrinks to what it shows');

// Hidden widgets keep their place and their saved value.
assert.equal(node.widgets.length, 2 + 15 * 3 + 1);
byName(node, 'picture_5').value = 'output/keep.png';
assert.equal(byName(node, 'picture_5').serializeValue(), 'output/keep.png');
byName(node, 'picture_5').value = '';

// Filling a slot brings the next one; a gap below a filled slot stays.
byName(node, 'picture_1').value = 'input/a.png';
byName(node, 'video_1').value = 'input/clip.mp4';
fitReferenceSlots(node, showWidget);
assert.deepEqual(shownUpTo(node), { picture: 2, video: 2, audio: 1 });
assert.ok(shown(node).includes('Browse picture_2…'));
assert.ok(shown(node).includes('first_frame_as_picture'), 'shown once there is a video');
byName(node, 'picture_2').value = 'input/b.png';
fitReferenceSlots(node, showWidget);
byName(node, 'picture_1').value = '';
fitReferenceSlots(node, showWidget);
assert.deepEqual(shownUpTo(node), { picture: 3, video: 2, audio: 1 });

// Never more than there are.
for (let i = 1; i <= 3; i++) byName(node, `audio_${i}`).value = `input/${i}.flac`;
fitReferenceSlots(node, showWidget);
assert.equal(shownUpTo(node).audio, 3);

// Clearing the last drops the spares above it, widgets restored as they were.
byName(node, 'picture_2').value = '';
byName(node, 'video_1').value = '';
fitReferenceSlots(node, showWidget);
assert.deepEqual(shownUpTo(node), { picture: 1, video: 1, audio: 3 });
assert.equal(byName(node, 'first_frame_as_picture').hidden, true);
assert.equal(byName(node, 'Browse audio_3…').type, 'button');
assert.equal(byName(node, 'Browse picture_2…').hidden, true);

// A wire into a slot's socket counts as filled.
node.inputs.push({ name: 'picture_1', widget: { name: 'picture_1' }, link: 4 });
fitReferenceSlots(node, showWidget);
assert.equal(shownUpTo(node).picture, 2);

// Room given to the text boxes stays, whatever comes and goes.
const roomy = node.computeSize()[1] + 300;
node.size = [300, roomy];
fitReferenceSlots(node, showWidget, true);
assert.equal(node.size[1], roomy, 'a workflow opens at the height it was saved with');
byName(node, 'picture_2').value = 'input/b.png';
fitReferenceSlots(node, showWidget);
assert.ok(node.size[1] > roomy, 'taller by the slot that came');
byName(node, 'picture_2').value = '';
fitReferenceSlots(node, showWidget);
assert.equal(node.size[1], roomy, 'and back');

console.log('ok');
