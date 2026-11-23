// 仅由隔离演示路由载入；正式页面不包含演示接口。
(function(){
    const button=document.createElement('button');button.textContent='引用提交预览';button.id='mentionsDemoCompile';button.style.cssText='position:fixed;right:24px;bottom:16px;z-index:100000;padding:10px 16px;border:1px solid #b89a79;border-radius:8px;background:#775b3d;color:#fff;cursor:pointer';
    const dialog=document.createElement('dialog');dialog.id='mentionsDemoResult';dialog.style.cssText='max-width:620px;width:90vw;max-height:80vh;border:1px solid #aaa;border-radius:12px;padding:22px;background:var(--ec-panel-raised);color:var(--ec-text)';dialog.innerHTML='<button type="button" style="float:right">关闭</button><h3>引用提交预览</h3><p style="font-size:11px;line-height:1.8">当前输入映射预览；真实生成在深度图及业务附件确定后重新编译编号。本演示不执行生成。</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;line-height:1.9"></pre>';
    dialog.querySelector('button').onclick=()=>dialog.close();document.body.append(button,dialog);
    button.onclick=async()=>{
        let payload;
        if(window.EcommerceStudio.state.operation==='batch_outfit'){
            const data=window.EcommerceBatchOutfit.snapshot(),group=data.groups.find(item=>item.id===data.selected_group_id)||data.groups[0];
            payload={inputs:Object.values(group?.inputs||{}).flat().filter(Boolean),options:{instruction:group?.instruction||'',instruction_mentions:group?.instruction_mentions||[]}};
        }else payload=window.EcommerceStudio.ecommerceTaskPayload();
        try{const response=await fetch('/demo/ecommerce-mentions/compile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const result=await response.json();dialog.querySelector('pre').textContent=response.ok?JSON.stringify(result,null,2):result.detail;dialog.showModal();}catch(error){window.EcommerceStudio.showToast(error.message,true);}
    };
})();
