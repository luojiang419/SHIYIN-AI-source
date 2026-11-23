/* 下载与保存的统一命名：画布工程名 + 时间（无连字符）+ 可选序号 + 后缀。
 * 规则与 canvas_core/resource_naming.py 一致，两端共用 tests/fixtures/resource-naming-cases.json。 */
(function(root, factory){
    const api = factory();
    if(typeof module === 'object' && module.exports) module.exports = api;
    if(root) root.ShiyinResourceNaming = api;
})(typeof window !== 'undefined' ? window : null, function(){
    const DEFAULT_TITLE = '未命名画布';
    const DEFAULT_WORK_PREFIX = 'SHIYIN';
    const TITLE_MAX = 80;
    const NAME_MAX = 220;
    const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
    const RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL',
        ...Array.from({length: 9}, (_, i) => `COM${i + 1}`), ...Array.from({length: 9}, (_, i) => `LPT${i + 1}`)]);
    const ALIASES = {jpeg: 'jpg', jpe: 'jpg', tif: 'tiff'};
    const pad = (value, width = 2) => String(value).padStart(width, '0');

    function timestamp(value){
        let d = value;
        if(Array.isArray(value)) d = new Date(value[0], value[1] - 1, value[2], value[3], value[4], value[5]);
        else if(!(value instanceof Date)) d = new Date();
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    }
    function cleanTitle(title, fallback = DEFAULT_TITLE){
        let text = String(title == null ? '' : title).replace(ILLEGAL, '_').trim().replace(/[. ]+$/, '');
        const chars = Array.from(text);
        if(chars.length > TITLE_MAX) text = chars.slice(0, TITLE_MAX).join('').replace(/[. ]+$/, '');
        if(!text) text = fallback;
        if(RESERVED.has(text.toUpperCase())) text += '_';
        return text;
    }
    function cleanExtension(ext){
        const text = String(ext == null ? '' : ext).toLowerCase().replace(/^\.+/, '').replace(/[^0-9a-z]/g, '').slice(0, 8);
        return ALIASES[text] || text;
    }
    function sequenceSuffix(index, total = 0){
        const n = Number(index) || 1;
        if(n <= 1) return '';
        return `_${pad(n, Number(total) > 99 || n > 99 ? 3 : 2)}`;
    }
    function build({title, ext = '', date, index = 1, total = 0, fallback = DEFAULT_TITLE} = {}){
        let stem = `${cleanTitle(title, fallback)}${timestamp(date)}${sequenceSuffix(index, total)}`;
        const suffix = cleanExtension(ext);
        const extension = suffix ? `.${suffix}` : '';
        const budget = NAME_MAX - extension.length;
        const chars = Array.from(stem);
        if(chars.length > budget) stem = chars.slice(0, budget).join('');
        return stem + extension;
    }
    function batch(title, extensions, date, fallback = DEFAULT_TITLE){
        const values = Array.from(extensions || []);
        const stamp = date instanceof Date || Array.isArray(date) ? date : new Date();
        return values.map((ext, i) => build({title, ext, date: stamp, index: i + 1, total: values.length, fallback}));
    }
    /* 从源文件名/URL/MIME 推断后缀，供下载入口把"原名"换成规范名。 */
    function extensionOf(name, mime = ''){
        const clean = String(name || '').split(/[?#]/)[0];
        const match = /\.([0-9a-zA-Z]{1,8})$/.exec(clean);
        if(match) return cleanExtension(match[1]);
        const m = String(mime || '').toLowerCase().split(';')[0].trim();
        return ({'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4',
            'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/wav': 'wav'})[m] || '';
    }
    return {DEFAULT_TITLE, DEFAULT_WORK_PREFIX, timestamp, cleanTitle, cleanExtension, sequenceSuffix, build, batch, extensionOf};
});
