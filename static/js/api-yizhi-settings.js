(() => {
    function connectionPanel(prefix, root, label, destination, changeEvent){
        const element = suffix => document.getElementById(prefix + suffix);
        const panel = element('Settings');
        const list = element('Sources');
        const devicesList = element('Devices');
        const form = element('Form');
        const status = element('Status');
        const scan = element('Scan');
        const submit = element('Submit');
        const dialog = element('Dialog');
        const dialogForm = element('DialogForm');
        const dialogAddress = element('DialogAddress');
        const dialogStatus = element('DialogStatus');
        const dialogCancel = element('DialogCancel');
        const dialogConfirm = element('DialogConfirm');
        let sources = [], devices = [], selected = null;
        const address = ({ip, port}) => `${ip.includes(':') ? '[' + ip + ']' : ip}:${port}`;

        function groupDevices(endpoints){
            const groups = new Map();
            const saved = new Set(sources.map(address));
            for(const endpoint of endpoints){
                const name = endpoint.name.trim().toLowerCase();
                // 旧版 YIZHI 广播没有设备标识，默认名称来自主机名。
                const key = endpoint.id || JSON.stringify([name && name !== 'yizhi' ? name : endpoint.ip, endpoint.port]);
                if(!groups.has(key)) groups.set(key, []);
                groups.get(key).push(endpoint);
            }
            return Array.from(groups.values(), entries =>
                entries.sort((a, b) => Number(saved.has(address(b))) - Number(saved.has(address(a))))
            );
        }

        function paintDevices(){
            devicesList.innerHTML = devices.map((entries,index) => `<div class="api-gallery-card">
                <div><strong>${escapeHtml(entries[0].name)}</strong>${entries.length === 1
                    ? `<small>${escapeHtml(address(entries[0]))}</small>`
                    : `<select class="api-gallery-address" aria-label="选择 ${escapeAttr(entries[0].name)} 的连接地址">${entries.map((entry, i) =>
                        `<option value="${i}">${escapeHtml(address(entry))}</option>`).join('')}</select>`
                }</div>
                <button type="button" class="api-gallery-button" data-gallery-device="${index}">使用此设备</button>
            </div>`).join('') || '未发现设备，可填写 IP 和端口。';
        }

        function paintSources(){
            list.innerHTML = sources.map(source => `<div class="api-gallery-card">
                <div><strong>${escapeHtml(source.name)}</strong><small>${escapeHtml(address(source))}</small></div>
                <div class="api-gallery-actions">
                    <button type="button" class="api-gallery-button" data-gallery-edit="${source.id}" aria-label="更新 ${escapeAttr(source.name)} 的连接码"><i data-lucide="key-round" class="w-4 h-4" aria-hidden="true"></i>更新连接码</button>
                    <button type="button" class="api-gallery-button" data-gallery-remove="${source.id}" aria-label="移除 ${escapeAttr(source.name)}"><i data-lucide="trash-2" class="w-4 h-4" aria-hidden="true"></i>移除</button>
                </div>
            </div>`).join('') || ('尚未添加' + label);
            refreshIcons();
        }

        async function loadSources(){
            try {
                const result = await apiRequest(root + '/sources');
                sources = result.sources;
                paintSources();
            } catch(error){
                status.textContent = error.message;
            }
        }

        function openConnection(entry){
            selected = entry;
            dialogAddress.textContent = `${entry.name} · ${address(entry)}`;
            dialogForm.reset();
            dialogStatus.textContent = '';
            dialog.showModal();
        }

        dialogCancel.onclick = () => dialog.close();
        dialog.oncancel = event => {
            if(dialogConfirm.disabled) event.preventDefault();
        };
        dialog.onclose = () => dialogForm.reset();

        scan.onclick = async () => {
            scan.disabled = true;
            devicesList.textContent = '正在发现局域网设备…';
            try {
                const result = await apiRequest(root + '/discovery');
                devices = groupDevices(result.devices);
                paintDevices();
            } catch(error){
                devicesList.textContent = error.message;
            } finally {
                scan.disabled = false;
            }
        };

        devicesList.onclick = event => {
            const button = event.target.closest('[data-gallery-device]');
            if(!button) return;
            const endpointIndex = Number(button.closest('.api-gallery-card').querySelector('.api-gallery-address')?.value ?? 0);
            openConnection(devices[Number(button.dataset.galleryDevice)][endpointIndex]);
        };

        list.onclick = async event => {
            const edit = event.target.closest('[data-gallery-edit]');
            const remove = event.target.closest('[data-gallery-remove]');
            if(edit) openConnection(sources.find(source => source.id === edit.dataset.galleryEdit));
            if(!remove) return;
            remove.disabled = true;
            try {
                const result = await apiRequest(root + '/sources/' + remove.dataset.galleryRemove, {method:'DELETE'});
                sources = result.sources;
                paintSources();
                status.textContent = '已移除' + label + '连接';
                broadcastStudioApiChange(changeEvent);
            } catch(error){
                status.textContent = error.message;
            } finally {
                remove.disabled = false;
            }
        };

        async function saveConnection({ip,port,name = ''}, code, feedback){
            feedback.textContent = '正在验证' + label + '连接…';
            try {
                await apiRequest(root + '/sources', {
                    method:'POST',
                    headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({ip,port,code,name})
                });
                status.textContent = '已保存，可在' + destination + '查看';
                broadcastStudioApiChange(changeEvent);
                await loadSources();
                return true;
            } catch(error){
                feedback.textContent = error.message;
                return false;
            }
        }

        dialogForm.onsubmit = async event => {
            event.preventDefault();
            if(dialogConfirm.disabled) return;
            dialogConfirm.disabled = dialogCancel.disabled = true;
            try {
                if(await saveConnection(selected, dialogForm.elements.code.value, dialogStatus)) dialog.close();
            } finally {
                dialogConfirm.disabled = dialogCancel.disabled = false;
            }
        };

        form.onsubmit = async event => {
            event.preventDefault();
            if(submit.disabled) return;
            const ip = form.elements.ip.value.trim().replace(/^\[|\]$/g, '');
            const port = Number(form.elements.port.value);
            submit.disabled = true;
            try {
                if(await saveConnection({ip,port}, form.elements.code.value, status)) form.elements.code.value = '';
            } finally {
                submit.disabled = false;
            }
        };

        return {
            setVisible(visible){
                if(panel.hidden === !visible) return;
                panel.hidden = !visible;
                if(visible) void loadSources();
            }
        };
    }

    const gallery = connectionPanel('apiGallery', '/api/yizhi-library', '图库', '「素材库 → 共享服装素材」', 'yizhi-sources-changed');
    const database = connectionPanel('apiDatabase', '/api/lr-gallery', '数据库', '「画布双击搜索 → 图库」', 'lr-gallery-sources-changed');
    window.ApiGallerySettings = {
        select(category){
            gallery.setVisible(category === 'gallery');
            database.setVisible(category === 'database');
            const show = category === 'gallery' || category === 'database';
            document.body.classList.toggle('show-api-gallery',show);
            return show;
        }
    };
})();
