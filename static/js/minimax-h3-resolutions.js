(function(){
    'use strict';

    const aspects = ['21:9','16:9','4:3','1:1','3:4','9:16'];
    const baseline = [
        '0.2MP 21:9 - 672x288','0.3MP 21:9 - 896x384','0.5MP 21:9 - 1120x480',
        '0.2MP 16:9 - 608x352','0.3MP 16:9 - 736x416','0.4MP 16:9 - 864x480','0.5MP 16:9 - 960x544','0.6MP 16:9 - 1056x608',
        '0.2MP 4:3 - 512x384','0.3MP 4:3 - 640x480','0.4MP 4:3 - 768x576','Square 512x512',
        '0.2MP 3:4 - 384x512','0.3MP 3:4 - 480x640','0.4MP 3:4 - 576x768',
        '0.2MP 9:16 - 352x608','0.3MP 9:16 - 416x736','0.4MP 9:16 - 480x864'
    ];
    let localPresets = [];

    function aspectOf(resolution){
        if(resolution === 'Square 512x512') return '1:1';
        return String(resolution || '').match(/^\d+(?:\.\d+)?MP (21:9|16:9|4:3|1:1|3:4|9:16) - \d+x\d+\b/)?.[1] || '';
    }

    function setLocalPresets(resolutions){
        localPresets = resolutions.filter(aspectOf);
    }

    function options(provider, aspect, current){
        if(provider !== 'minimax-h3') return baseline;
        const target = aspects.includes(aspect) ? aspect : '16:9';
        if(localPresets.length) return localPresets.filter(value => aspectOf(value) === target);
        const candidates = baseline.filter(value => aspectOf(value) === target);
        // 打开画布时保留已存档位，直到工作台清单返回。
        if(aspectOf(current) === target && !current.includes('高显存实验') && !candidates.includes(current)) {
            candidates.push(current);
        }
        return candidates;
    }

    function forAspect(provider, aspect, resolution){
        const target = aspects.includes(aspect) ? aspect : '16:9';
        const candidates = options(provider, target, resolution).filter(value => aspectOf(value) === target);
        const tier = String(resolution || '').match(/^\d+(?:\.\d+)?MP /)?.[0];
        return candidates.find(value => value === resolution)
            || candidates.find(value => tier && value.startsWith(tier))
            || candidates[0]
            || '';
    }

    window.MiniMaxH3Resolutions = {aspectOf, options, forAspect, setLocalPresets};
})();
