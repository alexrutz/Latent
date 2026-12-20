import assert from 'node:assert/strict';
import { FETCH_MODELS, LLM_WIDGETS, fitDirector, llmOn, segmentCount } from '../../web/js/mediaDirector.js';
import { showWidget } from '../../web/js/workflowWidgets.js';

const node = {
  widgets: [
    { name: 'prompt', type: 'customtext', value: 'a fox' },
    { name: 'use_llm', type: 'toggle', value: true },
    { name: 'aspect_ratio', type: 'combo', value: '16:9' },
    ...LLM_WIDGETS.map((name) => ({ name, type: 'text', value: '' })),
    { name: FETCH_MODELS, type: 'button', value: null, serialize: false },
  ],
  size: [300, 600],
  computeSize() { return [300, this.widgets.filter((w) => !w.hidden).length * 24]; },
  setSize(size) { this.size = size; },
};
const shown = () => node.widgets.filter((w) => !w.hidden).map((w) => w.name);

fitDirector(node, showWidget);
assert.equal(llmOn(node), true);
assert.equal(shown().length, node.widgets.length);

node.widgets[1].value = false;
fitDirector(node, showWidget);
assert.deepEqual(shown(), ['prompt', 'use_llm', 'aspect_ratio']);
assert.equal(node.size[1], 3 * 24);
// Hidden, not dropped: the values still go out with the workflow.
const base = node.widgets.find((w) => w.name === 'base_url');
base.value = 'http://box:8080';
assert.equal(base.serializeValue(), 'http://box:8080');

node.widgets[1].value = true;
fitDirector(node, showWidget);
assert.equal(node.widgets.find((w) => w.name === FETCH_MODELS).type, 'button');
assert.equal(shown().length, node.widgets.length);

// Segment prompts show up to the number of segments.
const segments = {
  widgets: [
    { name: 'use_llm', type: 'toggle', value: false },
    { name: 'segments', type: 'number', value: 1 },
    ...[2, 3, 4].map((n) => ({ name: `prompt_${n}`, type: 'customtext', value: '' })),
  ],
};
const visible = () => segments.widgets.filter((w) => !w.hidden).map((w) => w.name);
fitDirector(segments, showWidget);
assert.deepEqual(visible(), ['use_llm', 'segments']);
segments.widgets[1].value = 3;
fitDirector(segments, showWidget);
assert.deepEqual(visible(), ['use_llm', 'segments', 'prompt_2', 'prompt_3']);
segments.widgets[1].value = 12;
assert.equal(segmentCount(segments), 4);
console.log('ok');
