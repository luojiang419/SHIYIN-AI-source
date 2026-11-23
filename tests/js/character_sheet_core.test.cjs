const test=require('node:test');
const assert=require('node:assert/strict');
const Core=require('../../static/js/character-sheet-core.js');
const slots=[{url:'/primary.png'},null,{url:'/face.png'},{url:'/outfit.png'}];
test('optional gaps and guide toggle keep reference roles and numbering aligned',()=>{
    const settings={...Core.DEFAULT,referenceRoles:['same_character','face','clothing']};
    const off=Core.compile(settings,slots),on=Core.compile({...settings,useLayout:true},slots);
    assert.deepEqual(off.referencePlan.map(p=>[p.slot,p.role,p.number]),[[0,'character',1],[2,'face',2],[3,'clothing',3]]);
    assert.deepEqual(on.referencePlan.map(p=>[p.slot,p.role,p.number]),[[0,'character',1],['layout','layout',2],[2,'face',3],[3,'clothing',4]]);
    assert.deepEqual(off.layout,on.layout);
    assert.match(on.prompt,/Reference image 3 has role face/);
    assert.match(off.prompt,/Never convert a photograph to anime/);
});
test('every nonempty view combination has unique contained nonoverlapping panels',()=>{
    const ids=Object.keys(Core.VIEWS);
    for(let mask=1;mask<1<<ids.length;mask++){
        const views=ids.filter((_,i)=>mask&(1<<i)),layout=Core.layoutFor(views);
        assert.equal(layout.panels.length,views.length);
        const panels=layout.panels.map(p=>p.rect);
        for(const [x,y,w,h] of panels){assert.ok(w>0&&h>0&&x>=0&&y>=0&&x+w<=1.00001&&y+h<=1.00001);}
        for(let i=0;i<panels.length;i++) for(let j=i+1;j<panels.length;j++){
            const [x,y,w,h]=panels[i],[a,b,c,d]=panels[j];
            assert.ok(x+w<=a+.00001||a+c<=x+.00001||y+h<=b+.00001||b+d<=y+.00001);
        }
    }
});
test('part directives remain scoped to visible parts, with garment extraction isolated',()=>{
    const compiled=Core.compile({...Core.DEFAULT,views:Core.PRESETS.all,partPrompts:{face:'FACE_ONLY_LOCK',back_clothing:'REAR_ONLY_LOCK'}});
    const panels=compiled.prompt.split('\n\n').filter(p=>/^[a-z_]+: rect /.test(p));
    assert.match(panels.find(p=>p.startsWith('face_front:')),/FACE_ONLY_LOCK/);
    assert.doesNotMatch(panels.find(p=>p.startsWith('body_back:')),/FACE_ONLY_LOCK/);
    assert.doesNotMatch(panels.find(p=>p.startsWith('clothing_front:')),/REAR_ONLY_LOCK/);
    assert.match(panels.find(p=>p.startsWith('clothing_back:')),/No human/);
});
test('invalid views fail before a paid request, and all presets support all resolutions',()=>{
    assert.throws(()=>Core.compile({...Core.DEFAULT,views:[]}),/有效/);
    assert.throws(()=>Core.compile({...Core.DEFAULT,views:['invalid']}),/有效/);
    for(const views of Object.values(Core.PRESETS)) for(const resolution of ['1k','2k','4k']){
        const result=Core.compile({...Core.DEFAULT,views,resolution});
        const [w,h]=result.size.split('x').map(Number);
        assert.equal(Math.max(w,h),{'1k':1024,'2k':2048,'4k':4096}[resolution]);
        assert.equal(w%16,0);assert.equal(h%16,0);
    }
});
