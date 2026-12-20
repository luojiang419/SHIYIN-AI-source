// Photoshop ExtendScript，保留宿主首选项及原始图层。
function syGuard(fn) {
    var old=app.displayDialogs,units=app.preferences.rulerUnits;
    try {
        app.displayDialogs=DialogModes.NO;
        app.preferences.rulerUnits=Units.PIXELS;
        return 'OK:'+fn();
    } catch(e) {return 'ERR:'+e.message;}
    finally {app.displayDialogs=old;app.preferences.rulerUnits=units;}
}
function syPixels(doc){return [+doc.width.as('px'),+doc.height.as('px')];}
// 按整幅画布缩放，保留透明边距与各对象的相对坐标。
function syResize(doc,w,h){
    var size=syPixels(doc);
    if(size[0]==w&&size[1]==h)return;
    doc.resizeImage(UnitValue(w,'px'),UnitValue(h,'px'),null,ResampleMethod.BICUBIC);
}
function syPlace(file,width,height) {
    return syGuard(function(){
        var target=app.documents.length?app.activeDocument:null;
        var src=app.open(File(file));
        if(!target){
            try{
                if(width&&height)syResize(src,width,height);
                src.activeLayer.name='SHIYING 作品';return src.id;
            }catch(e){src.close(SaveOptions.DONOTSAVECHANGES);throw e;}
        }
        var layer;
        try{layer=src.activeLayer.duplicate(target,ElementPlacement.PLACEATBEGINNING);}
        finally{src.close(SaveOptions.DONOTSAVECHANGES);}
        app.activeDocument=target;target.activeLayer=layer;layer.name='SHIYING 作品';
        var b=layer.bounds,w=b[2].as('px')-b[0].as('px'),h=b[3].as('px')-b[1].as('px');
        var scale=Math.min(1,target.width.as('px')/w,target.height.as('px')/h);
        if(scale<1)layer.resize(100*scale,100*scale,AnchorPosition.MIDDLECENTER);
        b=layer.bounds;
        layer.translate((target.width.as('px')-b[0].as('px')-b[2].as('px'))/2,(target.height.as('px')-b[1].as('px')-b[3].as('px'))/2);
        return layer.id;
    });
}
function syExport(file) {
    return syGuard(function(){
        if(!app.documents.length)throw Error('请打开文档并选择图像层');
        var doc=app.activeDocument,layer=doc.activeLayer,size=syPixels(doc);
        if(layer.typename!='ArtLayer'||(layer.kind!=LayerKind.NORMAL&&layer.kind!=LayerKind.SMARTOBJECT))throw Error('请选择像素层或智能对象');
        var factor=Math.min(1,4096/Math.max(size[0],size[1]),Math.sqrt(8388608/(size[0]*size[1])));
        var id=doc.id+','+layer.id+','+size.join(',');
        var tmp=app.documents.add(size[0],size[1],doc.resolution,'SHIYING temp',NewDocumentMode.RGB,DocumentFill.TRANSPARENT);
        try{
            app.activeDocument=doc;
            var copy=layer.duplicate(tmp,ElementPlacement.PLACEATBEGINNING);
            app.activeDocument=tmp;copy.visible=true;copy.opacity=100;
            if(factor<1)syResize(tmp,Math.max(1,Math.floor(size[0]*factor)),Math.max(1,Math.floor(size[1]*factor)));
            tmp.saveAs(File(file),new PNGSaveOptions(),true,Extension.LOWERCASE);
        }finally{tmp.close(SaveOptions.DONOTSAVECHANGES);app.activeDocument=doc;}
        return id;
    });
}
function syImport(folder,count,source,transparent,width,height) {
    return syGuard(function(){
        var doc,original,group,created=false;
        if(source){
            if(!app.documents.length)throw Error('原文档已关闭');
            doc=app.activeDocument;original=doc.activeLayer;
            if(doc.id+','+original.id+','+syPixels(doc).join(',')!=source)throw Error('文档、选中层或画布尺寸已改变，请重新选择原图层');
        }
        try{
            for(var i=0;i<count;i++){
                var tmp=app.open(File(folder+'/'+i+'.png'));
                try{
                    if(!doc){
                        var size=syPixels(tmp);
                        doc=app.documents.add(width||size[0],height||size[1],72,'SHIYING 分层作品',NewDocumentMode.RGB,DocumentFill.TRANSPARENT);
                        created=true;
                    }
                    app.activeDocument=tmp;
                    var targetSize=syPixels(doc);
                    syResize(tmp,targetSize[0],targetSize[1]);
                    if(syPixels(doc).join()!=syPixels(tmp).join())throw Error('图层尺寸不一致');
                    app.activeDocument=doc;
                    if(!group){
                        group=doc.layerSets.add();group.name='SHIYING · 香蕉 3';
                        if(original&&!original.isBackgroundLayer)group.move(original,ElementPlacement.PLACEBEFORE);
                        if(original)group.opacity=original.opacity;
                    }
                    app.activeDocument=tmp;
                    var item=tmp.activeLayer.duplicate(doc,ElementPlacement.PLACEATBEGINNING);
                    app.activeDocument=doc;item.move(group,ElementPlacement.INSIDE);
                    item.name=i===0&&!transparent?'背景 · 边缘填充':'对象 '+(transparent?i+1:i);
                }finally{tmp.close(SaveOptions.DONOTSAVECHANGES);}
            }
            app.activeDocument=doc;
            if(created&&doc.artLayers.length)doc.artLayers[0].remove();
            doc.activeLayer=group.artLayers[0];
            if(original)original.visible=false;
            return group.artLayers.length;
        }catch(e){
            if(created&&doc)doc.close(SaveOptions.DONOTSAVECHANGES);
            else if(group){app.activeDocument=doc;group.remove();}
            throw e;
        }
    });
}
