const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('固定尺寸不读取内容高度，已有自动增高写入不能改变固定高度', () => {
    const context = {window:{}, document:{readyState:'loading', addEventListener(){}},
        ResizeObserver:class {observe(){}}, MutationObserver:class {},
        getComputedStyle:() => ({lineHeight:'20px', fontSize:'14px', minHeight:'0px', paddingTop:'12px', paddingBottom:'12px', paddingRight:'12px'})};
    vm.runInNewContext(fs.readFileSync('static/js/text-focus-editor.js', 'utf8'), context);
    const props = new Map(), classes = new Set();
    const el = {closest:()=>null, getAttribute:key=>key === 'rows' ? '4' : null,
        style:{setProperty:(k,v)=>props.set(k,v), getPropertyValue:k=>props.get(k)},
        classList:{contains:k=>classes.has(k), add:k=>classes.add(k)}};
    Object.defineProperty(el, 'scrollHeight', {get(){throw Error('固定尺寸不应测量内容高度');}});
    const first = context.window.StudioTextEditor.fixedSize(el);
    el.style.height = '9000px';
    const next = context.window.StudioTextEditor.fixedSize(el);
    assert.equal(first.height, 106);
    assert.equal(next.height, first.height);
    assert.equal(props.get('--studio-editor-height'), '106px');
    assert.equal(next.changed, false);
});

function referenceFixture(){
    const window = {}, context = {window, Event};
    // 暴露类供测试直接调用真实扩展方法，不替换方法实现。
    const source = fs.readFileSync('static/js/prompt-reference-editor.js', 'utf8')
        .replace('global.PromptReferenceEditor={', 'global.TestReferenceEditor=ReferenceEditor;global.PromptReferenceEditor={');
    vm.runInNewContext(source, context);
    let options;
    const expanded = {popup:{}, preview:{}};
    window.PromptReferenceEditor.attach = (_input, value) => {options = value; return expanded;};
    const calls = [];
    const makeOriginal = name => ({input:{isConnected:true, dispatchEvent:event=>calls.push([name,'input',event.type])},
        refs:new Map([['old',{id:'old',name:'原素材'}]]), options:{onChange:(value,refs)=>calls.push([name,'change',value,refs.length])},
        close:()=>calls.push([name,'close']), remember:()=>calls.push([name,'remember']), render:value=>calls.push([name,'render',value])});
    return {window, expanded, makeOriginal, calls, getOptions:()=>options};
}

test('全屏素材编辑回写引用映射，整次编辑只记录一次原编辑器撤销点', () => {
    const f = referenceFixture(), original = f.makeOriginal('original'), portals = [];
    f.window.TestReferenceEditor.prototype.expandInto.call(original, {}, {append:(...items)=>portals.push(...items)});
    const refs = [{id:'new',name:'新素材'}];
    f.getOptions().onChange('第一版 ⟦ref:new⟧', refs);
    f.getOptions().onChange('第二版 ⟦ref:new⟧', refs);
    assert.equal(original.input.value, '第二版 ⟦ref:new⟧');
    assert.equal(original.refs.get('new').name, '新素材');
    assert.equal(original.refs.has('old'), false);
    assert.equal(f.calls.filter(c=>c[1] === 'remember').length, 1);
    assert.equal(f.calls.filter(c=>c[1] === 'change').length, 2);
    assert.deepEqual(portals, [f.expanded.popup, f.expanded.preview]);
});

test('源节点重绘后回写新实例，源节点被删除后保留草稿并提示', () => {
    const f = referenceFixture(), initial = f.makeOriginal('initial'), replacement = f.makeOriginal('replacement');
    let current = initial, missing = 0;
    f.window.TestReferenceEditor.prototype.expandInto.call(initial, {}, {append(){}}, {resolve:()=>current, onMissing:()=>missing++});
    f.getOptions().onChange('第一版', []);
    initial.input.isConnected = false; current = replacement;
    f.getOptions().onChange('重绘后的编辑', [{id:'new',name:'新素材'}]);
    assert.equal(replacement.input.value, '重绘后的编辑');
    assert.equal(replacement.refs.get('new').name, '新素材');
    assert.equal(initial.input.value, '第一版');
    current = null;
    f.getOptions().onChange('删除后的草稿', []);
    assert.equal(missing, 1);
    assert.equal(replacement.input.value, '重绘后的编辑');
});
