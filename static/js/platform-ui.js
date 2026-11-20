(function () {
    'use strict';
    const statuses = {
        pending:'待审核', approved:'已通过', rejected:'已驳回', draft:'草稿', published:'已发布',
        queued:'队列中', running:'运行中', succeeded:'成功', failed:'失败', cancelled:'已取消',
    };
    const formatDate = value => value ? new Date(value).toLocaleString() : '—';
    const node = (tag, text, className) => {
        const element = document.createElement(tag);
        if (text !== undefined && text !== null) element.textContent = String(text);
        if (className) element.className = className;
        return element;
    };
    const button = (text, handler, variant = '') => {
        const element = node('button', text, `platform-button ${variant}`.trim());
        element.type = 'button';
        element.onclick = handler;
        return element;
    };
    const input = (type, value = '', attrs = {}) => {
        const element = node('input', null, 'platform-input');
        Object.assign(element, {type, value}, attrs);
        return element;
    };
    const pickerDisposers = new WeakMap();
    const t = (key, values = {}) => Object.entries(values).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        window.StudioI18n?.t(key) || key,
    );
    function field(label, inputElement) {
        if (inputElement.type === 'file') {
            const element = node('div', null, 'platform-field');
            inputElement.setAttribute('aria-label', label);
            element.append(node('span', label), filePicker(inputElement));
            return element;
        }
        const element = node('label', label, 'platform-field');
        element.append(inputElement);
        return element;
    }
    function filePicker(picker) {
        const container = node('div', null, 'platform-file-picker');
        const images = picker.accept.includes('image/');
        const folder = picker.hasAttribute('webkitdirectory');
        const staged = !picker.onchange;
        const maximum = Number(picker.dataset.maxFiles) || (folder ? 200 : picker.multiple ? 100 : 1);
        const choose = button('', () => picker.click(), 'platform-file-zone');
        const glyph = node('i');
        glyph.dataset.lucide = images ? 'image-plus' : folder ? 'folder-up' : 'file-up';
        glyph.setAttribute('aria-hidden', 'true');
        const heading = node('strong');
        const hint = node('span', t(folder ? 'upload.folderHint' : 'upload.dropHint'));
        const summary = node('div', null, 'platform-file-summary');
        const count = node('span');
        const clear = button(t('upload.clear'), () => replace([]));
        const previews = node('div', null, 'platform-file-previews');
        const error = node('p', null, 'platform-file-error');
        error.id = `file-error-${crypto.randomUUID()}`;
        error.setAttribute('role', 'status');
        error.hidden = true;
        picker.setAttribute('aria-describedby', error.id);
        picker.classList.add('platform-sr-only');
        picker.tabIndex = -1;
        picker.hidden = true;
        choose.append(glyph, heading, hint);
        summary.append(count, clear);
        container.append(picker, choose, summary, previews, error);
        let selected = [...picker.files];
        let urls = [];
        function release() {
            urls.forEach(url => URL.revokeObjectURL(url));
            urls = [];
        }
        function assign(files) {
            const transfer = new DataTransfer();
            files.forEach(file => transfer.items.add(file));
            picker.files = transfer.files;
        }
        function replace(files) {
            selected = files;
            assign(files);
            picker.dispatchEvent(new Event('change', {bubbles:true}));
        }
        function message(text) {
            error.textContent = text;
            error.hidden = !text;
        }
        function render() {
            release();
            choose.classList.toggle('has-files', Boolean(selected.length));
            heading.textContent = t(folder ? 'upload.chooseFolder' : selected.length && picker.multiple
                ? 'upload.addMore' : images ? 'upload.chooseImages' : 'upload.chooseFiles');
            summary.hidden = !selected.length;
            count.textContent = t('upload.selected', {count:selected.length, max:maximum});
            previews.replaceChildren();
            // 即时上传的文件已有队列和进度视图；只有待提交文件需要本地缩略图。
            if (!staged) return;
            for (const [index, file] of selected.entries()) {
                const card = node('div', null, 'platform-file-preview');
                if (images && file.type.startsWith('image/')) {
                    const image = node('img');
                    image.alt = file.name;
                    image.src = URL.createObjectURL(file);
                    urls.push(image.src);
                    card.append(image);
                } else {
                    card.classList.add('is-document');
                    card.append(node('span', file.name.split('.').at(-1).toUpperCase(), 'platform-file-extension'));
                }
                const name = node('span', file.name, 'platform-file-name');
                name.title = file.name;
                const remove = button('×', () => replace(selected.filter((_, position) => position !== index)), 'platform-file-remove');
                remove.setAttribute('aria-label', t('upload.remove', {name:file.name}));
                card.append(name, remove);
                previews.append(card);
            }
        }
        function matches(file) {
            const rules = picker.accept.toLowerCase().split(',').map(rule => rule.trim()).filter(Boolean);
            return !rules.length || rules.some(rule => rule.startsWith('.') ? file.name.toLowerCase().endsWith(rule)
                : rule.endsWith('/*') ? file.type.toLowerCase().startsWith(rule.slice(0, -1))
                : file.type.toLowerCase() === rule);
        }
        picker.addEventListener('change', () => {
            const offered = [...picker.files];
            const valid = offered.filter(matches);
            const merged = staged && picker.multiple ? [...selected, ...valid] : valid;
            const unique = new Map(merged.map(file => [
                `${file.webkitRelativePath || file.name}:${file.size}:${file.lastModified}`, file,
            ]));
            selected = [...unique.values()].slice(0, maximum);
            assign(selected);
            render();
            message(valid.length !== offered.length ? t('upload.unsupported')
                : unique.size > maximum ? t('upload.limit', {max:maximum}) : '');
        });
        picker.addEventListener('invalid', event => {
            event.preventDefault();
            message(t('upload.required'));
            choose.focus();
        });
        let dragDepth = 0;
        container.addEventListener('dragenter', event => {
            if (!event.dataTransfer?.types.includes('Files')) return;
            event.preventDefault();
            dragDepth++;
            container.classList.add('is-dragging');
        });
        container.addEventListener('dragover', event => {
            if (event.dataTransfer?.types.includes('Files')) {
                event.preventDefault();
                event.stopPropagation();
            }
        });
        container.addEventListener('dragleave', () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (!dragDepth) container.classList.remove('is-dragging');
        });
        container.addEventListener('drop', event => {
            event.preventDefault();
            event.stopPropagation();
            dragDepth = 0;
            container.classList.remove('is-dragging');
            const files = [...event.dataTransfer.files].filter(matches);
            assign(files);
            picker.dispatchEvent(new Event('change', {bubbles:true}));
            if (files.length !== event.dataTransfer.files.length) message(t('upload.unsupported'));
        });
        pickerDisposers.set(container, release);
        render();
        queueMicrotask(() => {if (container.isConnected) window.lucide?.createIcons();});
        return container;
    }
    function select(items, value = '') {
        const element = node('select', null, 'platform-input');
        for (const [key, text] of items) {
            const option = node('option', text);
            option.value = key;
            element.append(option);
        }
        element.value = value;
        return element;
    }
    function badge(status) {
        const element = node('span', statuses[status] || status, 'platform-badge');
        element.dataset.status = status;
        return element;
    }
    function toast(text, {type='success'} = {}) {
        let host = document.querySelector('.platform-toast-host');
        if (!host) {
            host = node('div', null, 'platform-toast-host');
            document.body.append(host);
        }
        const item = node('div', text, 'platform-toast');
        item.dataset.type = type;
        item.setAttribute('role', type === 'error' ? 'alert' : 'status');
        host.append(item);
        setTimeout(() => item.remove(), 5000);
    }
    function openDialog(title, content, className = '', dismiss = true) {
        const dialog = node('dialog', null, `platform-dialog ${className}`.trim());
        const heading = node('h2', title);
        const headingId = `dialog-${crypto.randomUUID()}`;
        heading.id = headingId;
        dialog.setAttribute('aria-labelledby', headingId);
        dialog.append(heading, content);
        if (dismiss) dialog.append(button('关闭', () => dialog.close()));
        dialog.addEventListener('close', () => {
            dialog.querySelectorAll('.platform-file-picker').forEach(picker => pickerDisposers.get(picker)?.());
            dialog.remove();
        }, {once:true});
        document.body.append(dialog);
        window.lucide?.createIcons();
        dialog.showModal();
        return dialog;
    }
    function confirm({title, body, danger = false, typeToConfirm = '', className = '', confirmText = '确认', validate}) {
        return new Promise(resolve => {
            const form = node('form');
            form.method = 'dialog';
            if (body instanceof Node) form.append(body);
            else if (body) form.append(node('p', body));
            const actions = node('div', null, 'platform-actions');
            const accept = button(confirmText, () => {}, danger ? 'is-danger' : 'is-primary');
            accept.type = 'submit';
            form.append(actions);
            const dialog = openDialog(title, form, className, false);
            actions.append(button('取消', () => dialog.close()), accept);
            if (typeToConfirm) {
                const text = input('text');
                accept.disabled = true;
                text.oninput = () => {accept.disabled = text.value !== typeToConfirm;};
                form.insertBefore(field(`输入 ${typeToConfirm} 确认`, text), actions);
            }
            form.onsubmit = event => {
                event.preventDefault();
                if (!accept.disabled && (!validate || validate())) dialog.close('accept');
            };
            dialog.addEventListener('close', () => resolve(dialog.returnValue === 'accept'), {once:true});
        });
    }
    function drawer({title, width, content}) {
        const dialog = openDialog(title, content, 'platform-drawer');
        if (width) dialog.style.width = String(width);
        return dialog;
    }
    function table(container, {columns, rows, selectable, onSort, empty='暂无数据'}) {
        if (!rows.length) {
            container.replaceChildren(node('p', empty, 'platform-empty'));
            return;
        }
        const wrap = node('div', null, 'platform-table-wrap');
        const grid = node('table', null, 'platform-table');
        const header = grid.createTHead().insertRow();
        const body = grid.createTBody();
        const boxes = [];
        if (selectable) {
            const all = node('input');
            const cell = node('th');
            all.type = 'checkbox';
            all.setAttribute('aria-label','选择当前页所有行');
            all.checked = rows.every(row => selectable.has(row.id));
            all.onchange = () => {
                rows.forEach((row,index) => {
                    if (all.checked) selectable.add(row.id); else selectable.delete(row.id);
                    boxes[index].checked = all.checked;
                });
            };
            cell.append(all);
            header.append(cell);
        }
        columns.forEach(column => {
            const cell = node('th');
            cell.scope = 'col';
            if (column.sort && onSort) {
                const control = button(column.title, () => onSort(column.key), 'platform-sort');
                cell.append(control);
            } else cell.textContent = column.title;
            header.append(cell);
        });
        for (const item of rows) {
            const row = body.insertRow();
            if (selectable) {
                const box = node('input');
                box.type = 'checkbox';
                box.checked = selectable.has(item.id);
                box.setAttribute('aria-label', `选择 ${item.account || item.id}`);
                box.onchange = () => box.checked ? selectable.add(item.id) : selectable.delete(item.id);
                boxes.push(box);
                row.insertCell().append(box);
            }
            for (const column of columns) {
                const cell = row.insertCell();
                const value = column.render ? column.render(item) : item[column.key];
                if (value instanceof Node) cell.append(value);
                else cell.textContent = value ?? '—';
            }
        }
        wrap.append(grid);
        container.replaceChildren(wrap);
    }
    function more(container, cursor, handler) {
        if (!cursor) return;
        const control = button('加载更多', async () => {
            control.disabled = true;
            try {await handler(cursor);}
            catch (error) {toast(error.message, {type:'error'});control.disabled=false;}
        });
        container.append(control);
    }
    function csv(filename, rows) {
        const escaped = rows.map(row => row.map(value => {
            let text = String(value ?? '');
            if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
            return '"' + text.replaceAll('"','""') + '"';
        }).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob(['\ufeff',escaped], {type:'text/csv;charset=utf-8'}));
        const link = node('a');
        link.href = url;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    function uploader(container, {accept='image/*', multiple=true, onFile, concurrency=3}) {
        container.classList.add('platform-uploader');
        const picker = node('input');
        picker.type='file';
        picker.accept=accept;
        picker.multiple=multiple;
        const list = node('ul', null, 'platform-upload-list');
        const queue = [];
        let running = 0;
        function pump() {
            while (running < concurrency && queue.length) {
                const {file, status, progress, retry} = queue.shift();
                running++;
                retry.hidden=true;
                status.textContent='上传中';
                Promise.resolve().then(() => onFile(file, value => {progress.value = value;}))
                    .then(() => {progress.value=1;status.textContent='已上传';})
                    .catch(error => {status.textContent=error.message || '上传失败';retry.hidden=false;})
                    .finally(() => {running--;pump();});
            }
        }
        function offer(files) {
            for (const file of [...files].slice(0,multiple?100:1)) {
                const row = node('li', null, 'platform-actions');
                const progress = node('progress');
                progress.value=0;
                progress.max=1;
                progress.setAttribute('aria-label', `${file.name} 上传进度`);
                const status = node('span', '待上传');
                const retry = button('重试', () => {queue.push({file,status,progress,retry});pump();});
                retry.hidden=true;
                row.append(node('span', file.name), progress, status, retry);
                list.append(row);
                queue.push({file,status,progress,retry});
            }
            pump();
        }
        picker.onchange=()=>{offer(picker.files);picker.value='';};
        container.tabIndex=0;
        container.ondragover=event=>{event.preventDefault();container.classList.add('dragging');};
        container.ondragleave=()=>container.classList.remove('dragging');
        container.ondrop=event=>{event.preventDefault();container.classList.remove('dragging');offer(event.dataTransfer.files);};
        container.onpaste=event=>{if(event.clipboardData.files.length)offer(event.clipboardData.files);};
        container.append(field('选择文件，也可拖放或粘贴',picker),list);
    }
    async function jobProgress(element, jobId, {signal} = {}) {
        const progress = node('progress');
        progress.max=1;
        progress.setAttribute('aria-label','任务进度');
        const status = node('span');
        element.replaceChildren(progress,status);
        while (element.isConnected && !signal?.aborted) {
            const response = await fetch('/api/platform/jobs/'+encodeURIComponent(jobId), {cache:'no-store',signal});
            if (!response.ok) throw Error('读取任务进度失败');
            const {job}=await response.json();
            progress.value=job.progress;
            status.textContent=job.progress_text || statuses[job.status] || job.status;
            if (['succeeded','failed','cancelled'].includes(job.status)) return job;
            await new Promise(resolve=>setTimeout(resolve,1200));
        }
    }

    const svgNS = 'http://www.w3.org/2000/svg';
    function svg(tag, attributes = {}, label = '') {
        const element = document.createElementNS(svgNS, tag);
        Object.entries(attributes).forEach(([key,value]) => element.setAttribute(key,value));
        if (label) element.textContent = label;
        return element;
    }
    function frame(container, title, labels, series, viewBox='0 0 640 210') {
        const figure = svg('svg', {viewBox, class:'platform-chart', role:'img', 'aria-label':title});
        figure.append(svg('title',{},title));
        const data = node('details', null, 'platform-chart-values');
        const summary = node('summary','查看数值');
        const values = node('div');
        table(values,{
            rows:labels.map((label,index)=>({label,index})),
            columns:[{key:'label',title:'分组'},...series.map(item=>({title:item.name,render:row=>item.values[row.index] ?? 0}))],
        });
        data.append(summary,values);
        container.replaceChildren(figure,data);
        return figure;
    }
    function axisChart(container, labels, series, title, bars) {
        const figure=frame(container,title,labels,series);
        const height=150, bottom=175, width=560, left=44;
        const top=Math.max(1,...series.flatMap(item=>item.values));
        const slots=Math.max(1,labels.length);
        const spacing=width/slots;
        [0,1,2,3].forEach(index=>{
            const y=bottom-height*index/3;
            figure.append(svg('line',{x1:left,y1:y,x2:left+width,y2:y,class:'grid'}),
                svg('text',{x:left-7,y:y+3,'text-anchor':'end'},String(Number((top*index/3).toFixed(1)))));
        });
        const colors=['',' series-alt',' series-third'];
        series.forEach((item,index)=>{
            if (bars) {
                const w=Math.max(2,spacing*.72/series.length);
                item.values.forEach((value,i)=>figure.append(svg('rect',{
                    x:left+i*spacing+(spacing-w*series.length)/2+index*w,
                    y:bottom-height*value/top,width:w,height:height*value/top,class:'fill'+colors[index%3],
                })));
            } else {
                figure.append(svg('polyline',{
                    points:item.values.map((value,i)=>`${left+spacing*(i+.5)},${bottom-height*value/top}`).join(' '),
                    class:'series'+colors[index%3],
                }));
            }
        });
        const step=Math.max(1,Math.ceil(labels.length/7));
        labels.forEach((label,index)=>{if(index%step===0)figure.append(svg('text',{
            x:left+(index+.5)*spacing,y:192,'text-anchor':'middle',
        },String(label).slice(0,12)));});
        return figure;
    }
    function radar(container, labels, series, {title='维度评分',maximum=100}={}) {
        const figure=frame(container,title,labels,series,'0 0 420 280');
        const point=(i,radius)=>{
            const angle=Math.PI*2*i/Math.max(1,labels.length)-Math.PI/2;
            return [210+radius*Math.cos(angle),140+radius*Math.sin(angle)];
        };
        for (const radius of [25,50,75,100]) figure.append(svg('polygon',{
            points:labels.map((_,i)=>point(i,radius).join(',')).join(' '),class:'grid',
        }));
        labels.forEach((label,i)=>{
            const [x,y]=point(i,120);
            figure.append(svg('text',{x,y,'text-anchor':'middle'},label));
        });
        series.forEach((item,index)=>figure.append(svg('polygon',{
            points:labels.map((_,i)=>point(i,100*(item.values[i]||0)/maximum).join(',')).join(' '),
            class:index?'mark series-alt':'mark',
        })));
        return figure;
    }
    function circles(container, labels, values, title) {
        const total=values.reduce((sum,value)=>sum+value,0)||1;
        const figure=frame(container,title,labels,[{name:'数值',values}],'0 0 220 190');
        const circumference=2*Math.PI*62;
        let offset=0;
        figure.append(svg('circle',{cx:110,cy:91,r:62,stroke:'var(--studio-border)','stroke-width':22,fill:'none'}));
        values.forEach((value,index)=>{
            const length=circumference*value/total;
            figure.append(svg('circle',{
                cx:110,cy:91,r:62,class:'series','stroke-width':22,style:'stroke-width:22',
                opacity:Math.max(.18,1-index*.13),'stroke-dasharray':`${length} ${circumference-length}`,
                'stroke-dashoffset':-offset,transform:'rotate(-90 110 91)',
            }));
            offset+=length;
        });
        return figure;
    }
    const charts = {
        line:(el,labels,series,{title='趋势'}={})=>axisChart(el,labels,series,title,false),
        bar:(el,labels,series,{title='用量'}={})=>axisChart(el,labels,series,title,true),
        radar,
        donut:(el,labels,values,{title='占比'}={})=>circles(el,labels,values,title),
        gauge:(el,value,{title='评分',maximum=100}={})=>circles(el,['当前数值','余量'],[value,Math.max(0,maximum-value)],title),
    };
    window.PlatformUI = {node,button,input,field,select,badge,toast,confirm,drawer,dialog:openDialog,table,more,csv,formatDate,uploader,jobProgress,t};
    window.PlatformCharts = charts;
})();
