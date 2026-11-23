// 目录与图片由后端固定来源下载并持久缓存，页面不接收任意远程图片代理地址。
export const COSTUME_SOURCES=[
    ['gia','ギア · 写实'],['shisei','Shisei · 中国历代'],['gia-anime','ギア · 动漫'],['charadb','CharaDB · 二次元'],
];
export const SOURCE_INFO={
    gia:['https://ai-costume-gallery.pages.dev/','ギア写实服装参考'],
    shisei:['https://github.com/wquguru/shisei','Shisei · wquguru，CC0；AI 生成参考，非专业历史服饰复原'],
    'gia-anime':['https://ai-costume-anime-gallery.pages.dev/','ギア动漫服装；来源图片按需保存'],
    charadb:['https://github.com/taki-ttt/charadb/blob/main/LICENSE','たき AI · CharaDB；使用须遵守来源条款'],
};
export const EXTENDED=['shisei','gia-anime','charadb'];
export const isGalleryUrl=value=>typeof value==='string'&&/^\/api\/pose-gallery\/extended\/files\/(shisei|gia-anime|charadb)\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/(original|preview|thumb)$/.test(value);
export function selectCostumeView(item,id){
    const view=item.views?.find(v=>v.id===id);
    if(!view)return item;
    return {...item,selectedView:id,url:view.原图,thumb:view.缩略图,原图:view.原图,预览图:view.预览图,缩略图:view.缩略图};
}
export function recipeSnapshot(items){
    return items.map(x=>({id:x.id,role:x.role,name:x.name,url:x.url,thumb:x.thumb||x.url}));
}
export function pixaiProvider(provider){return provider?.image_service==='pixai'||/^https:\/\/api\.pixai\.art(?:\/v1)?\/?$/.test(provider?.base_url||'');}
export const PIXAI_MODELS=['2024383379556065549','2050048243034896798'];
