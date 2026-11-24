(function(){
    'use strict';
    window.AdminConsole.register({id:'toolbox',title:'工具箱',group:'content',order:21,icon:'layout-grid',
        async mount(content,{ui,api,signal}){
            const endpoint='/api/admin/platform/material-settings';
            const [settings, providers]=await Promise.all([api(endpoint),api('/api/providers')]);
            if(signal.aborted)return;
            function defaultGallery(port){
                const url=new URL(location.origin);url.port=port;return url.origin;
            }
            const grid=ui.node('div',null,'material-tool-grid');
            const gallery=ui.node('a',null,'material-tool-card');
            gallery.href=settings.gallery_admin_origin||defaultGallery('5187');gallery.target='_blank';gallery.rel='noopener';
            gallery.append(ui.node('small','YIZHI'),ui.node('h2','图库与合成工作台 ↗'),ui.node('p','管理参考素材、角色配方和生成作品。'));
            grid.append(gallery);
            for(const [route,title,description] of [
                ['brand-styles','品牌风格数据库','品牌档案、风格样本与模板发布'],
                ['viral-cases','爆款案例库','销售指标、人群画像与多维解析'],
                ['scoring-model','评分模型','评分维度、权重和版本验证'],
                ['assessment-records','预评估记录','查看各作品的评分报告'],
                ['asset-review','作品审核','批阅用户回传的图片'],
                ['launch-feedback','投放回填','用实际效果校准评估'],
                ['brand-dna','品牌风格基因','查看已验证的品牌共性'],
            ]){
                const card=ui.node('a',null,'material-tool-card');card.href='#/'+route;
                card.append(ui.node('h2',title),ui.node('p',description));grid.append(card);
            }
            const form=ui.node('form',null,'console-card material-config');
            const galleryUrl=ui.input('url',settings.gallery_origin||defaultGallery('5186'));
            const galleryAdmin=ui.input('url',settings.gallery_admin_origin||defaultGallery('5187'));
            const vision=ui.input('url',settings.vision_base,{placeholder:'http://127.0.0.1:8080/v1'});
            const model=ui.input('text',settings.vision_model,{placeholder:'本地视觉服务的模型 ID'});
            const rows=ui.node('div',null,'material-resources');
            function add(item={}){
                const row=ui.node('div',null,'material-resource');
                const name=ui.input('text',item.name||'',{required:true,maxLength:80});
                const available=(providers.providers||providers.items||[]).filter(p=>p.enabled!==false&&['openai','responses','gemini'].includes(p.protocol||'openai')&&p.image_models?.length);
                const source=ui.select([['','节点自带配置'],...available.map(p=>[p.id,p.name||p.id])],item.provider_id||'');
                const modelId=ui.input('text',item.model||'',{required:true,maxLength:200});
                const mode=ui.select([['openai','OpenAI 兼容直连'],['ticket','加密票据节点']],item.mode||'openai');
                const addr=ui.input('url',item.endpoint||'',{required:true,placeholder:'https://…/v1 或票据节点 /generate'});
                source.onchange=()=>{const choice=available.find(p=>p.id===source.value);if(choice){mode.value='ticket';modelId.value=choice.image_models[0];if(!name.value)name.value=choice.name;}};
                row.append(ui.field('已配置的 API 平台',source),ui.field('资源名称',name),ui.field('模型 ID',modelId),ui.field('方式',mode),ui.field('接口',addr),
                    ui.button('移除',()=>row.remove()));
                row.read=()=>({provider_id:source.value,name:name.value.trim(),model:modelId.value.trim(),mode:mode.value,endpoint:addr.value.trim()});
                rows.append(row);
            }
            settings.resources.forEach(add);
            const status=ui.node('p');status.setAttribute('role','status');
            const save=ui.button('保存配置',()=>{},'is-primary');save.type='submit';
            form.append(ui.node('h2','素材与生成资源'),ui.field('公开素材目录',galleryUrl),ui.field('图库管理入口',galleryAdmin),
                ui.field('本地视觉 API（留空使用已配置的 AI 助手）',vision),ui.field('视觉模型',model),
                ui.node('p','本地视觉模型可使用已加载 GGUF 与配套 mmproj 的 llama-server。生成资源需允许用户平台的浏览器来源。'),
                rows,ui.button('添加生成资源',()=>add()),save,status);
            form.onsubmit=async event=>{
                event.preventDefault();save.disabled=true;
                try{
                    await api(endpoint,{method:'PUT',body:{gallery_origin:galleryUrl.value.trim(),gallery_admin_origin:galleryAdmin.value.trim(),vision_base:vision.value.trim(),
                        vision_model:model.value.trim(),resources:Array.from(rows.children,row=>row.read())}});
                    gallery.href=galleryAdmin.value||defaultGallery('5187');status.textContent='配置已保存';
                }catch(e){status.textContent=e.message;}finally{save.disabled=false;}
            };
            const recent=ui.node('details',null,'console-card material-config');
            const table=ui.node('div');
            recent.append(ui.node('summary','最近生成与回传'),table);
            recent.ontoggle=async()=>{
                if(!recent.open)return;
                try{
                    const {items}=await api('/api/admin/platform/material-runs');
                    if(signal.aborted)return;
                    ui.table(table,{rows:items,columns:[
                        {title:'用户',key:'owner'},{title:'模型',key:'model'},
                        {title:'提交时间',render:r=>ui.formatDate(r.created_at*1000)},
                        {title:'状态',render:r=>({approved:'审核通过',rejected:'已驳回',pending:'待审核',archived:'已归档'}[r.review_status]||
                            (r.returned?'已回传':'未回传'))},
                    ]});
                }catch(e){if(!signal.aborted)table.textContent=e.message;}
            };
            content.replaceChildren(grid,recent,form);
        }
    });
})();
