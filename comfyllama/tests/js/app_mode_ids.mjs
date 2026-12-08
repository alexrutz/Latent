import { repairAppModeIds } from '../../web/js/appModeIds.js';
import assert from 'node:assert/strict';

// Saved as a copy: the workflow has a new id, App Mode the old one.
const copy = {
  id: 'new-root',
  nodes: [{ id: 67 }, { id: 68 }],
  definitions: { subgraphs: [{ id: 'sub-def' }] },
  extra: { linearData: { inputs: [
    ['old-root:67:text', 'text'],
    ['old-root:68:width', 'width', { height: 40 }],
    ['old-root:99:steps', 'steps'],        // no such node on the canvas: left alone
    ['sub-def:5:cfg', 'cfg'],              // a subgraph's own id: left alone
    ['new-root:68:height', 'height'],      // already right
    ['10:101:5', 'seed'],                  // an execution path, not a graph id
    [68, 'batch_size'],                    // a legacy numeric entry
  ] } },
};
assert.equal(repairAppModeIds(copy), 2);
assert.deepEqual(copy.extra.linearData.inputs.map((entry) => entry[0]), [
  'new-root:67:text', 'new-root:68:width', 'old-root:99:steps', 'sub-def:5:cfg',
  'new-root:68:height', '10:101:5', 68,
]);
assert.deepEqual(copy.extra.linearData.inputs[1][2], { height: 40 }, 'config kept');

// Nothing to do, and nothing to break.
assert.equal(repairAppModeIds({ id: 'x', nodes: [] }), 0);
assert.equal(repairAppModeIds(undefined), 0);
assert.equal(repairAppModeIds({ extra: { linearData: { inputs: [['a:1:b', 'b']] } } }), 0);
console.log('ok');
