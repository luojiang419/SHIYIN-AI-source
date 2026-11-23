(function(){
    const banner=document.createElement('div');banner.className='relight-lab-banner';
    banner.innerHTML='<strong>重新打光 · 隔离演示</strong><span>双击原图可替换自己的图片；选中图片从悬浮菜单选择重新打光</span><button type="button">关闭说明</button>';
    banner.querySelector('button').onclick=()=>banner.remove();document.body.append(banner);
    document.title='重新打光 · 隔离无限画布演示';
    setTimeout(()=>{document.title='重新打光 · 隔离无限画布演示';},1500);
})();
