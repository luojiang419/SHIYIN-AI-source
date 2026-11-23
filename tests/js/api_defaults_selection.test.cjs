const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

for(const file of ['canvas.js','smart-canvas.js']){
    const source=fs.readFileSync(`static/js/${file}`,'utf8');
    const names=['categoryDefaultFirst','chatApiProviders','videoApiProviders',file==='canvas.js'?'imageApiProviders':'imageProviders'];
    names.push('resolveVideoVisionProviderId');
    if(file==='canvas.js')names.push('defaultImageGenerationProvider','defaultImageGenerationSelection','resolveImageProviderId','resolveVideoProviderId','resolveChatProviderId');
    const providers=['a','b','c'].map(id=>({id,enabled:true,image_generation_ready:true,image_models:[`${id}-image`],video_models:[`${id}-video`],chat_models:[`${id}-chat`]}));
    const prefs={};
    const context=vm.createContext({apiProviders:providers,apiDefaultProviderIds:{image:'b',video:'c',chat:'b'},
        window:{PersonalPreferences:{values:prefs,profile:()=>({})}},defaultApiProviders:()=>[],
        allImageModels:id=>providers.find(p=>p.id===id).image_models});
    for(const name of names){
        const match=source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, 'm'));
        assert(match,`${file}: ${name}`);
        vm.runInContext(match[0],context);
    }
    const imageFn=file==='canvas.js'?'imageApiProviders':'imageProviders';
    assert.equal(context[imageFn]()[0].id,'b');
    assert.equal(context.videoApiProviders()[0].id,'c');
    assert.equal(context.chatApiProviders()[0].id,'b');
    assert.equal(context.resolveVideoVisionProviderId(''),'b');
    assert.equal(context.resolveVideoVisionProviderId('a'),'a');
    providers.reverse();
    assert.equal(context[imageFn]()[0].id,'b','改变配置列表顺序不能改变默认');
    prefs.defaultImageProvider='c';prefs.defaultVideoProvider='a';
    assert.equal(context[imageFn]()[0].id,'c','偏好设置优先于卡片默认');
    assert.equal(context.videoApiProviders()[0].id,'a');
    providers.find(p=>p.id==='c').enabled=false;
    providers.find(p=>p.id==='c').image_generation_ready=false;
    assert.equal(context[imageFn]()[0].id,'c','偏好平台停用时不能静默切换 API');
    if(file==='canvas.js'){
        assert.equal(context.defaultImageGenerationSelection().providerId,'c');
        assert.equal(context.resolveImageProviderId('a'),'a','节点明确选择保持不变');
        assert.equal(context.resolveVideoProviderId('c'),'c');
        assert.equal(context.resolveChatProviderId('a'),'a');
        delete prefs.defaultImageProvider;
        providers.find(p=>p.id==='b').enabled=false;
        providers.find(p=>p.id==='b').image_generation_ready=false;
        assert.equal(context.defaultImageGenerationProvider().id,'b','默认不可用时保留选择并交给后端报错');
    }
}
console.log('API 分类默认、个人偏好优先与节点明确选择验证通过');
