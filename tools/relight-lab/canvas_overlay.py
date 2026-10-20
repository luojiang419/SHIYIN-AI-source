"""只在演示服务中应用的画布补丁；锚点漂移时直接失败，避免悄悄展示残缺功能。"""
from pathlib import Path
import hashlib

ROOT = Path(__file__).resolve().parents[2]
LAB = Path(__file__).resolve().parent


def replace_once(source, old, new):
    count = source.count(old)
    if count != 1:
        raise RuntimeError(f"画布演示补丁锚点数量应为1，实际{count}：{old[:100]}")
    return source.replace(old, new, 1)


def canvas_js():
    source = (ROOT / 'static/js/canvas.js').read_text(encoding='utf-8')
    source = source.replace("'autoCutout','depthMap'", "'autoCutout','relight','depthMap'")
    source = replace_once(source, "const CLASSIC_QUICK_TOOLBAR_DEFS = [", "const CLASSIC_QUICK_TOOLBAR_DEFS = [\n    {id:'relight',label:'重新打光',icon:'sun',action:()=>createNodeByType('relight')},")
    source = replace_once(source, "const CLASSIC_MEDIA_TOOLBAR_DEFS = [", "const CLASSIC_MEDIA_TOOLBAR_DEFS = [\n    {id:'relight',label:'重新打光',icon:'sun'},")
    source = replace_once(source, 'return items;\n}\nfunction classicMediaToolbarHtml', 'return items.filter((item,index,all)=>all.findIndex(other=>other.id===item.id)===index);\n}\nfunction classicMediaToolbarHtml')
    # 节点创建菜单与连线菜单均沿用现有深度图位置。
    source = source.replace("{type:'depthMap', label:'深度图', icon:'scan'},", "{type:'relight', label:'重新打光', icon:'sun'},\n            {type:'depthMap', label:'深度图', icon:'scan'},")
    source = replace_once(source, "if(type === 'depthMap') return addDepthMapNode(point);", "if(type === 'relight') return addNode({id:uid('relight'),type:'relight',x:(point||defaultPoint(110,30)).x,y:(point||defaultPoint(110,30)).y,w:520,h:560});\n    if(type === 'depthMap') return addDepthMapNode(point);")
    source = replace_once(source, "else if(type === 'depthMap') created = addDepthMapNode(point);", "else if(type === 'relight') created = createNodeByType('relight',point);\n        else if(type === 'depthMap') created = addDepthMapNode(point);")
    source = replace_once(source, "node.type === 'depthMap' ? '深度图'", "node.type === 'relight' ? '重新打光' : node.type === 'depthMap' ? '深度图'")
    source = replace_once(source, "n.type === 'depthMap' ? '深度图'", "n.type === 'relight' ? '重新打光' : n.type === 'depthMap' ? '深度图'")
    source = replace_once(source, "if(node.type === 'depthMap') body.innerHTML", "if(node.type === 'relight') body.innerHTML = window.CanvasRelightNode.bodyHtml(node);\n    if(node.type === 'depthMap') body.innerHTML")
    source = replace_once(source, "if(node.type === 'depthMap') api.bindDepthMap?.(el, node, options);", "if(node.type === 'relight') window.CanvasRelightNode.bind(el,node,{...options,getInputImage:()=>classicSpecialInputImage(node),exportImage:()=>exportRelightImage(node),onOutput:()=>{syncRelightOutputs(node);options.onOutput();}});\n    if(node.type === 'depthMap') api.bindDepthMap?.(el, node, options);")
    source = replace_once(source, "if(type === 'depthMap') return {w:520, h:560};", "if(type === 'relight') return {w:520,h:560};\n    if(type === 'depthMap') return {w:520, h:560};")
    source = replace_once(source, "if(!from || !to) return false;", """if(!from || !to) return false;
    if(to.type==='relight') return !wouldCreateGeneratorCycle(fromId,toId) && mediaRefsFromNode(from).some(ref=>ref.url&&(ref.kind||'image')==='image');
    if(from.type==='relight') return !wouldCreateGeneratorCycle(fromId,toId) && (to.type==='output'||CANVAS_GENERATOR_TYPES.includes(to.type)||['relight','autoCutout','depthMap','dwpose','angle','llm','video'].includes(to.type));""")
    source = replace_once(source, 'function syncGeneratorInputs(targetIds=null){', '''function exportRelightImage(node){
    if(!nodes.includes(node)||!node.outputUrl)return;
    const transaction=beginClassicHistoryTransaction('relight-export-image');
    try{
        const image={id:uid('img'),type:'image',x:0,y:0,url:node.outputUrl,
            name:node.outputName||'重新打光.png',natural_w:node.outputWidth||0,natural_h:node.outputHeight||0,
            relightSourceId:node.id};
        Object.assign(image,canvasFreeNodePoint(node,image,'downstream'));
        selected.clear();selected.add(image.id);selectedOutputMedia=null;
        addNode(image);
        return image;
    }finally{commitClassicHistoryTransaction(transaction);}
}
function syncRelightOutputs(node){
    connections.filter(c=>c.from===node.id).forEach(c=>{
        const out=nodes.find(n=>n.id===c.to&&n.type==='output');if(!out)return;
        const old=out.images||[];
        const keep=old.filter(item=>item?.relightSourceId!==node.id);
        const next=node.outputUrl?[...keep,{url:node.outputUrl,name:'重新打光.png',kind:'image',relightSourceId:node.id}]:keep;
        if(JSON.stringify(next)!==JSON.stringify(old)){out.images=next;queueClassicSpecialRefresh(out);}
    });
}
function syncGeneratorInputs(targetIds=null){
    nodes.filter(n=>n.type==='relight').forEach(n=>{
        const next=classicSpecialInputImage(n)?.url||'';
        if(n.relightSourceUrl!==next){
            n.relightSourceUrl=next;n.outputUrl='';n.outputName='';n.relightSettings=null;
            queueClassicSpecialRefresh(n);
        }
        syncRelightOutputs(n);
    });''')
    # 生成结果在 output 节点悬浮菜单中也能创建。
    source = replace_once(source, "const actions = target.kind === 'group' ? [", "const relightAction = {id:'relight',label:'重新打光',icon:'sun'};\n    const actions = target.kind === 'group' ? [")
    source = replace_once(source, "...(target.url ? [\n        {id:'preview'", "...(target.url ? [\n        relightAction,\n        {id:'preview'")
    return source


def canvas_html():
    source = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
    revision=hashlib.sha256((canvas_js()+(LAB/'node.js').read_text(encoding='utf-8')).encode()).hexdigest()[:12]
    source = replace_once(source, '</head>', f'<link rel="stylesheet" href="/relight-lab/node.css?rev={revision}"></head>')
    source = replace_once(source, '<script defer src="/static/js/canvas.js?', f'<script defer src="/relight-lab/node.js?rev={revision}"></script>\n<script defer src="/static/js/canvas.js?relight-lab={revision}&')
    source = replace_once(source, '</body>', '<script defer src="/relight-lab/demo.js"></script></body>')
    return source
