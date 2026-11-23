/* 工程搜索组件：同时搜索“我的工程”和“共享项目”，供项目工作台顶部搜索栏与 Ctrl+F 快捷搜索共用。
 * 输入 120ms 防抖；新请求会取消旧请求；输入法组合期间不搜索；↑/↓ 在两个分区之间连续移动。 */
(function(root){
    'use strict';
    const DEBOUNCE_MS = 120;
    const STYLE_ID = 'canvasSearchStyle';
    const lang = () => { try { return root.StudioI18n?.lang?.() || document.documentElement.lang || 'zh'; } catch(e){ return 'zh'; } };
    const L = (zh, en) => /^en/i.test(lang()) ? en : zh;
    const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    function formatTime(value){
        const raw = Number(value || 0);
        if(!raw) return '';
        const date = new Date(raw < 1e10 ? raw * 1000 : raw);
        if(Number.isNaN(date.getTime())) return '';
        return date.toLocaleString(/^en/i.test(lang()) ? 'en-US' : 'zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'});
    }
    function highlight(text, query){
        const source = String(text || '');
        const needle = String(query || '').replace(/^[@＠]/, '').trim();
        if(!needle) return esc(source);
        const index = source.toLowerCase().indexOf(needle.toLowerCase());
        if(index < 0) return esc(source);
        return esc(source.slice(0, index)) + '<mark>' + esc(source.slice(index, index + needle.length)) + '</mark>' + esc(source.slice(index + needle.length));
    }
    function ensureStyle(){
        if(document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
.cs-panel{--cs-bg:var(--panel-solid,#fff);--cs-text:var(--text,#332d28);--cs-muted:var(--muted,#766f68);--cs-line:var(--line,rgba(91,74,54,.14));--cs-soft:var(--soft,#f4ede3);--cs-active:var(--soft-2,#ece2d4);--cs-mark:rgba(250,204,21,.38);
 background:var(--cs-bg);color:var(--cs-text);border:1px solid var(--cs-line);border-radius:10px;box-shadow:0 18px 44px rgba(0,0,0,.18);overflow:auto;max-height:min(460px,70vh);font:13px/1.4 Inter,"Microsoft YaHei",system-ui,sans-serif}
.studio-theme-dark .cs-panel,.theme-dark .cs-panel{--cs-bg:var(--panel-solid,#242423);--cs-text:var(--text,#f0eee9);--cs-muted:var(--muted,#a7a6a2)}
.cs-panel mark{background:var(--cs-mark);color:inherit;border-radius:3px;padding:0 1px}
.cs-section{padding:8px 6px 4px}.cs-section-title{padding:2px 10px 4px;color:var(--cs-muted);font-size:11px;font-weight:800;letter-spacing:.02em}
.cs-divider{height:1px;margin:4px 10px;background:var(--cs-line)}
.cs-row{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit}
.cs-row:hover,.cs-row.active{background:var(--cs-active)}
.cs-row-main{flex:1;min-width:0}.cs-row-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:750}
.cs-row-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;color:var(--cs-muted);font-size:11px}
.cs-row-time{flex:0 0 auto;color:var(--cs-muted);font-size:11px}
.cs-owner{font-weight:800}.cs-badge{flex:0 0 auto;min-width:20px;padding:1px 7px;border-radius:999px;background:var(--cs-soft);color:var(--cs-muted);font-size:11px;font-weight:800;text-align:center}
.cs-empty{padding:22px 14px;color:var(--cs-muted);text-align:center}
.cs-quick-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;justify-content:center;align-items:flex-start;padding-top:12vh;background:rgba(0,0,0,.36)}
.cs-quick{width:min(620px,calc(100vw - 32px));display:flex;flex-direction:column;gap:8px}
.cs-quick-input{width:100%;height:48px;padding:0 16px;border-radius:12px;border:1px solid var(--line-2,rgba(91,74,54,.28));background:var(--panel-solid,#fff);color:var(--text,#332d28);font:600 15px Inter,"Microsoft YaHei",system-ui,sans-serif;outline:none;box-shadow:0 18px 44px rgba(0,0,0,.2)}
.studio-theme-dark .cs-quick-input,.theme-dark .cs-quick-input{background:var(--panel-solid,#242423);color:var(--text,#f0eee9)}
`;
        document.head.appendChild(style);
    }

    class SearchController {
        /* onResults/onClear：结果由调用方在页面主体区域渲染（工作台）；不传则在 panel 里显示下拉列表（编辑器快捷搜索）。 */
        constructor({input, panel, handlers = {}, limit = 20, onClose, onResults, onClear}){
            this.input = input;
            this.panel = panel;
            this.handlers = handlers;
            this.limit = limit;
            this.onClose = onClose;
            this.onResults = onResults;
            this.onClear = onClear;
            this.composing = false;
            this.timer = 0;
            this.request = null;
            this.sequence = 0;
            this.rows = [];
            this.active = -1;
            this.query = '';
            input.addEventListener('input', () => { if(!this.composing) this.schedule(); });
            input.addEventListener('compositionstart', () => { this.composing = true; });
            input.addEventListener('compositionend', () => { this.composing = false; this.schedule(); });
            input.addEventListener('keydown', event => this.onKey(event));
            input.addEventListener('focus', () => { if(input.value.trim()) this.schedule(0); });
            panel.addEventListener('mousedown', event => event.preventDefault());
            panel.addEventListener('click', event => {
                const row = event.target.closest('.cs-row');
                if(row) this.pick(Number(row.dataset.index));
            });
        }
        schedule(delay = DEBOUNCE_MS){
            clearTimeout(this.timer);
            const query = this.input.value.trim();
            if(!query){ this.cancel(); this.clear(); return; }
            this.timer = setTimeout(() => { this.timer = 0; this.search(query); }, delay);
        }
        cancel(){
            clearTimeout(this.timer);
            this.request?.abort();
            this.request = null;
            this.sequence += 1;
        }
        clear(){
            this.rows = [];
            this.active = -1;
            this.panel.hidden = true;
            this.panel.innerHTML = '';
            this.onClear?.();
        }
        async search(query){
            this.request?.abort();
            const controller = new AbortController();
            this.request = controller;
            const sequence = ++this.sequence;
            try {
                const response = await fetch(`/api/canvas-search?q=${encodeURIComponent(query)}&limit=${this.limit}`, {signal:controller.signal, cache:'no-store'});
                if(!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if(sequence !== this.sequence) return;
                this.query = query;
                this.render(data);
            } catch(error) {
                if(error?.name === 'AbortError' || sequence !== this.sequence) return;
                this.rows = [];
                if(this.onResults){ this.onResults({personal:[], shared:[], owners:[], error:true}, query); return; }
                this.panel.hidden = false;
                this.panel.innerHTML = `<div class="cs-empty">${esc(L('搜索失败，请稍后重试', 'Search failed. Please try again.'))}</div>`;
            } finally {
                if(this.request === controller) this.request = null;
            }
        }
        render(data){
            if(this.onResults){
                this.rows = [];
                this.panel.hidden = true;
                this.onResults(data, this.query);
                return;
            }
            const personal = data.personal || [];
            const owners = data.owners || [];
            const shared = data.shared || [];
            this.rows = [];
            let html = '';
            if(personal.length){
                html += `<div class="cs-section"><div class="cs-section-title">${esc(L('我的工程', 'My projects'))}</div>`;
                for(const item of personal){
                    html += this.rowHtml({kind:'personal', item}, highlight(item.title, this.query),
                        esc([item.project_name, ''].filter(Boolean).join(' · ') || L('我的工程', 'My project')), formatTime(item.updated_at));
                }
                html += '</div>';
            }
            if(personal.length && (shared.length || owners.length)) html += '<div class="cs-divider" role="separator"></div>';
            if(shared.length || owners.length){
                html += `<div class="cs-section"><div class="cs-section-title">${esc(L('共享项目', 'Shared projects'))}</div>`;
                for(const owner of owners){
                    html += this.rowHtml({kind:'owner', item:owner},
                        `<span class="cs-owner">${highlight(owner.owner_name, this.query)}</span> ${esc(L('的全部共享项目', "'s shared projects"))}`,
                        '', `<span class="cs-badge">${owner.count}</span>`, true);
                }
                for(const item of shared){
                    html += this.rowHtml({kind:'shared', item}, highlight(item.title, this.query),
                        esc(L('共享者：', 'By ') + item.owner_name), formatTime(item.updated_at));
                }
                html += '</div>';
            }
            if(!personal.length && !shared.length && !owners.length){
                html = `<div class="cs-empty">${esc(L('没有找到相关工程', 'No matching projects'))}</div>`;
            }
            this.panel.innerHTML = html;
            this.panel.hidden = false;
            this.active = this.rows.length ? 0 : -1;
            this.paintActive(false);
        }
        rowHtml(entry, titleHtml, subHtml, trailing = '', trailingIsHtml = false){
            const index = this.rows.push(entry) - 1;
            return `<button type="button" class="cs-row" data-index="${index}" data-kind="${entry.kind}">
                <span class="cs-row-main"><span class="cs-row-title" style="display:block">${titleHtml}</span>${subHtml ? `<span class="cs-row-sub" style="display:block">${subHtml}</span>` : ''}</span>
                <span class="cs-row-time">${trailingIsHtml ? trailing : esc(trailing)}</span></button>`;
        }
        paintActive(scroll = true){
            this.panel.querySelectorAll('.cs-row').forEach(row => row.classList.toggle('active', Number(row.dataset.index) === this.active));
            if(scroll) this.panel.querySelector('.cs-row.active')?.scrollIntoView({block:'nearest'});
        }
        move(delta){
            if(!this.rows.length) return;
            this.active = (this.active + delta + this.rows.length) % this.rows.length;
            this.paintActive();
        }
        onKey(event){
            if(event.isComposing || event.keyCode === 229) return;
            if(this.onResults){
                if(event.key === 'Enter'){
                    event.preventDefault();
                    clearTimeout(this.timer); this.timer = 0;
                    const query = this.input.value.trim();
                    if(query) this.search(query);
                } else if(event.key === 'Escape'){
                    event.preventDefault();
                    event.stopPropagation();
                    this.close(true);
                }
                return;
            }
            if(event.key === 'ArrowDown'){ event.preventDefault(); this.move(1); }
            else if(event.key === 'ArrowUp'){ event.preventDefault(); this.move(-1); }
            else if(event.key === 'Enter'){
                event.preventDefault();
                if(this.timer){ clearTimeout(this.timer); this.timer = 0; const query = this.input.value.trim(); if(query){ this.search(query).then(() => this.pick(this.active, 'enter')); return; } }
                this.pick(this.active, 'enter');
            }
            else if(event.key === 'Escape'){
                event.preventDefault();
                event.stopPropagation();
                if(this.panel.hidden && !this.input.value) { this.onClose?.(); return; }
                this.close(true);
            }
        }
        /* via: 'click' 只定位/浏览；'enter' 直接打开（个人工程打开画布）。 */
        pick(index, via = 'click'){
            const entry = this.rows[index];
            if(!entry) return;
            const handler = this.handlers[entry.kind];
            const query = this.query;
            this.close(false);
            handler?.(entry.item, query, via);
        }
        close(clearInput){
            this.cancel();
            this.clear();
            if(clearInput) this.input.value = '';
            this.onClose?.();
        }
    }

    function attach({input, panel, handlers, limit, onResults, onClear}){
        ensureStyle();
        panel.classList.add('cs-panel');
        panel.hidden = true;
        return new SearchController({input, panel, handlers, limit, onResults, onClear});
    }

    let quick = null;
    function openQuick(handlers, initial = ''){
        ensureStyle();
        if(quick){ quick.input.focus(); quick.input.select(); return quick.controller; }
        const backdrop = document.createElement('div');
        backdrop.className = 'cs-quick-backdrop';
        backdrop.innerHTML = `<div class="cs-quick" role="dialog" aria-modal="true" aria-label="${esc(L('搜索工程', 'Search projects'))}">
            <input class="cs-quick-input" type="text" autocomplete="off" spellcheck="false" maxlength="80" placeholder="${esc(L('搜索工程、项目或共享者（@名称 查看某人的共享）', 'Search projects or sharers (@name for one person)'))}">
            <div class="cs-panel" hidden></div></div>`;
        const input = backdrop.querySelector('input');
        const panel = backdrop.querySelector('.cs-panel');
        const close = () => {
            controller.cancel();
            backdrop.remove();
            quick = null;
            handlers.onClosed?.();
        };
        const controller = new SearchController({input, panel, handlers, onClose: close});
        backdrop.addEventListener('mousedown', event => { if(event.target === backdrop) close(); });
        // 在 document 上兜底 Esc：焦点不在输入框时也能关闭。
        backdrop.addEventListener('keydown', event => { if(event.key === 'Escape' && event.target !== input){ event.preventDefault(); close(); } });
        document.body.appendChild(backdrop);
        quick = {backdrop, input, controller};
        input.value = initial;
        input.focus();
        input.select();
        if(initial) controller.schedule(0);
        return controller;
    }
    function closeQuick(){ quick?.controller.close(false); }
    function isQuickOpen(){ return !!quick; }

    /* Ctrl+F / Cmd+F：捕获阶段拦截，阻止 WebView 默认的页内查找。 */
    function isFindShortcut(event){
        return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && String(event.key || '').toLowerCase() === 'f';
    }

    root.CanvasSearch = {attach, openQuick, closeQuick, isQuickOpen, isFindShortcut, highlight, SearchController};
    if(typeof module === 'object' && module.exports) module.exports = root.CanvasSearch;
})(typeof window !== 'undefined' ? window : globalThis);
