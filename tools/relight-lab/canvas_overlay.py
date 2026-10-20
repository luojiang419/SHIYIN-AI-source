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
    source = replace_once(source, 'const canInput = inputPorts.length > 0 ||', "const canInput = (node.type==='group'&&Boolean(node.relightExportSourceId)) || inputPorts.length > 0 ||")
    source = replace_once(source, 'await openCanvas(openId);', 'await openCanvas(openId);\n        upgradeRelightExportGroupLinks();')
    source = replace_once(source, "if(!from || !to) return false;", """if(!from || !to) return false;
    if(to.type==='group'&&to.relightExportSourceId) return from.type==='relight'&&to.relightExportSourceId===from.id&&!wouldCreateGeneratorCycle(fromId,toId);
    if(to.type==='relight') return !wouldCreateGeneratorCycle(fromId,toId) && mediaRefsFromNode(from).some(ref=>ref.url&&(ref.kind||'image')==='image');
    if(from.type==='relight') return !wouldCreateGeneratorCycle(fromId,toId) && (to.type==='output'||CANVAS_GENERATOR_TYPES.includes(to.type)||['relight','autoCutout','depthMap','dwpose','angle','llm','video'].includes(to.type));""")
    source = replace_once(source, 'function syncGeneratorInputs(targetIds=null){', '''function ensureRelightExportConnection(node,group){
    group.relightExportLinkVersion=1;
    if(connections.some(c=>c.from===node.id&&c.to===group.id))return false;
    if(!canConnect(node.id,group.id))return false;
    const connection={id:uid('c'),from:node.id,to:group.id};
    connections.push(connection);indexClassicConnectionModel(connection);
    return true;
}
function upgradeRelightExportGroupLinks(){
    let changed=false;
    nodes.filter(n=>n.type==='group'&&n.relightExportSourceId&&!n.relightExportLinkVersion).forEach(group=>{
        const source=nodes.find(n=>n.id===group.relightExportSourceId&&n.type==='relight');
        if(!source)return;
        ensureRelightExportConnection(source,group);changed=true;
    });
    if(changed){scheduleLinksRender();scheduleSave();}
}
function exportRelightImage(node){
    if(!nodes.includes(node)||!node.outputUrl)return;
    const transaction=beginClassicHistoryTransaction('relight-export-image');
    let replacedNodes=[];
    beginCanvasMutationBatch();
    try{
        const image={id:uid('img'),type:'image',x:0,y:0,url:node.outputUrl,
            name:node.outputName||'重新打光.png',natural_w:node.outputWidth||0,natural_h:node.outputHeight||0,
            relightSourceId:node.id};
        let group=nodes.find(n=>n.type==='group'&&n.relightExportSourceId===node.id);
        const existingGroups=nodes.filter(n=>n.type==='group');
        const loose=nodes.filter(n=>n.type==='image'&&n.relightSourceId===node.id
            && !existingGroups.some(g=>(g.items||[]).includes(n.id)));
        const changedIds=new Set([...(group?[group.id,...(group.items||[])]:[]),...loose.map(n=>n.id)]);
        const beforeNodes=nodes.filter(n=>changedIds.has(n.id)).map(n=>({id:n.id,
            before:cloneClassicHistoryValue({...serializableCanvasNode(n),
                ...(n.type==='image'?{preserveOutputThumbnailSize:Boolean(n.preserveOutputThumbnailSize),
                    w:n.w||nodeRect(n).w,h:n.h||nodeRect(n).h}:{})})}));
        if(!group){
            const sourceRect=estimatedNodeRect(node);
            group={id:uid('grp'),type:'group',title:'重新打光 · 导出结果',
                x:Math.round(sourceRect.x+sourceRect.w+CANVAS_NODE_LAYOUT_GAP),y:Math.round(sourceRect.y),w:368,h:402,
                items:[],relightExportSourceId:node.id,autoArrangeInputGroup:true};
            addNode(group);
        }
        ensureRelightExportConnection(node,group);
        addNode(image);
        group.items=[...new Set([...(group.items||[]),...loose.map(n=>n.id),image.id])]
            .filter(id=>nodes.some(n=>n.id===id&&n.type==='image'));
        const members=group.items.map(id=>nodes.find(n=>n.id===id));
        members.forEach(member=>{member.w=320;member.h=320;member.preserveOutputThumbnailSize=true;});
        group.x=Math.round(group.x);group.y=Math.round(group.y);
        // 先更新真实DOM尺寸，再复用画布现有网格整理与组背景自适应。
        selected.clear();selected.add(group.id);selectedOutputMedia=null;
        refreshNodes([...group.items,group.id]);
        arrangeCanvasGroupContents(group.id,{skipUndo:true,preserveOrder:true});
        const excluded=new Set([group.id,...group.items]);
        const occupied=nodes.filter(n=>!excluded.has(n.id)).map(estimatedNodeRect);
        const bounds={x:group.x,y:group.y,w:group.w,h:group.h};
        if(occupied.some(rect=>canvasRectsOverlap(bounds,rect))){
            const sourceRect=estimatedNodeRect(node);
            let point=null;
            for(let column=0;column<24&&!point;column++){
                for(let row=0;row<=24;row++){
                    const candidate={x:sourceRect.x+sourceRect.w+CANVAS_NODE_LAYOUT_GAP+column*(group.w+CANVAS_NODE_LAYOUT_GAP),
                        y:sourceRect.y+row*(group.h+CANVAS_NODE_LAYOUT_ROW_GAP),w:group.w,h:group.h};
                    if(!occupied.some(rect=>canvasRectsOverlap(candidate,rect))){point=candidate;break;}
                }
            }
            if(point)translateCanvasNodeWithMembers(group,point.x-group.x,point.y-group.y);
        }
        refreshNodes([...group.items,group.id]);
        scheduleCanvasGroupAutoFit(group.id);
        replacedNodes=beforeNodes.map(change=>({...change,
            after:cloneClassicHistoryValue(serializableCanvasNode(nodes.find(n=>n.id===change.id)))}));
        return image;
    }finally{endCanvasMutationBatch();commitClassicHistoryTransaction(transaction,{replacedNodes});}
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
