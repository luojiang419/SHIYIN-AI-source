const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'canvas.js'), 'utf8');
const match = source.match(/function activeCanvasTool\(event=null\)\{[\s\S]*?\n\}/);
assert.ok(match, 'activeCanvasTool must be defined');

const context = vm.createContext({
    isControlKeyDown: false,
    isSpaceKeyDown: false,
    canvasToolMode: 'select',
    canvasPanButton: 'middle',
});
vm.runInContext(`${match[0]}\nthis.activeCanvasTool = activeCanvasTool;`, context);

const activeTool = (state, event = null) => {
    Object.assign(context, {
        isControlKeyDown: false,
        isSpaceKeyDown: false,
        canvasToolMode: 'select',
        canvasPanButton: 'middle',
        ...state,
    });
    return context.activeCanvasTool(event);
};

assert.equal(activeTool({ canvasPanButton: 'primary' }), 'pan', '左键模式默认平移');
assert.equal(activeTool({ canvasPanButton: 'primary' }, { ctrlKey: true }), 'select', '左键模式 Ctrl+左键框选');
assert.equal(activeTool({ canvasPanButton: 'primary', isSpaceKeyDown: true }), 'pan', '左键模式 空格+左键平移');
assert.equal(activeTool({ canvasPanButton: 'middle' }), 'select', '中键模式默认左键框选');
assert.equal(activeTool({ canvasPanButton: 'middle' }, { ctrlKey: true }), 'pan', '中键模式 Ctrl+左键平移');
assert.equal(activeTool({ canvasPanButton: 'middle', isSpaceKeyDown: true }), 'pan', '中键模式 空格+左键平移');

console.log('canvas tool gesture runtime checks passed');
