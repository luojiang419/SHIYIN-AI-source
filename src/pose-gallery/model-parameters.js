// 以 API 公布的 JSON Schema 显示工作流参数，空值保留工作流默认设置。
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={steps:'采样步数',seed:'随机种子',n:'生成张数',cfg:'CFG',sampler_name:'采样器',scheduler:'调度器',denoise:'降噪强度',transparent:'透明背景',optimize_prompt:'优化提示词',advanced:'分阶段采样',main:'主阶段',secondary:'第二阶段',upscale:'超分阶段',start_at_step:'起始步',end_at_step:'结束步'};

export function parameterMarkup(schema,values={},prefix=''){
    return Object.entries(schema||{}).filter(([key])=>key!=='size').map(([key,spec])=>{
        const name=prefix+key,value=values[key]??'',label=labels[key]||key;
        if(spec.type==='object')return `<details class="pg-model-advanced"><summary>${esc(label)}</summary><div class="pg-controls">${parameterMarkup(spec.properties,values[key]||{},name+'.')}</div></details>`;
        const attr=`data-pg-param="${esc(name)}"`;
        let control;
        if(spec.enum||spec.type==='boolean'){
            const options=spec.enum||[true,false];
            control=`<select ${attr}><option value="">使用工作流默认值</option>${options.map(v=>`<option value="${esc(v)}" ${String(value)===String(v)?'selected':''}>${v===true?'开启':v===false?'关闭':esc(v)}</option>`).join('')}</select>`;
        }else{
            // 浏览器 JSON 数值保留安全整数；服务端 API 可接受完整 64 位种子。
            const maximum=key==='seed'?Math.min(spec.maximum,Number.MAX_SAFE_INTEGER):spec.maximum;
            control=`<input ${attr} type="number" value="${esc(value)}" ${spec.minimum!=null?`min="${spec.minimum}"`:''} ${maximum!=null?`max="${maximum}"`:''} step="${spec.type==='integer'?'1':'any'}" placeholder="${spec.default!=null?'默认 '+esc(spec.default):'工作流默认'}">`;
        }
        return `<label class="pg-field">${esc(label)}${control}</label>`;
    }).join('');
}

export function setParameter(values,path,text,schema){
    const parts=path.split('.');let target=values,specs=schema;
    for(const part of parts.slice(0,-1)){target=target[part]??={};specs=specs[part].properties;}
    const key=parts.at(-1),spec=specs[key];
    if(text===''){delete target[key];return;}
    target[key]=spec.type==='boolean'?text==='true':['integer','number'].includes(spec.type)?Number(text):text;
}

export function capabilityError(detail,count){
    const meta=detail?.metadata;
    if(!meta)return '';
    if(meta.ready===false||meta.supported===false)return '此工作流尚未就绪，请先在 MiniMax 模型中心补齐资源。';
    const min=meta.min_request_references||0,max=meta.max_request_references??20;
    if(count<min||count>max)return `此工作流支持 ${min}～${max} 张参考图，当前已选 ${count} 张，请调整配方或选择其他工作流。`;
    return '';
}
