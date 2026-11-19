(async () => {
  'use strict';
    await window.StudioRuntime?.ready();
    const catalog = window.TutorialCatalog;
    const restricted = window.StudioRuntime?.has('platform.enabled') && !window.StudioRuntime.isAdmin();
    const {categories, featured} = catalog;
    const lessons = restricted ? catalog.lessons.filter(item=>item.id!=='api') : catalog.lessons;
    const paths = restricted ? catalog.paths.map(path=>({...path,ids:path.ids.filter(id=>id!=='api')})) : catalog.paths;
  const $ = selector => document.querySelector(selector);
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const getLesson = id => lessons.find(item => item.id === id);
  const getCategory = id => categories.find(item => item.id === id);
  const icons = {
    home:'m3 10 9-7 9 7 M5 9v12h5v-7h4v7h5V9', compass:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M16 8l-3 5-5 3 3-5Z',
    grid:'M3 3h7v7H3Z M14 3h7v7h-7Z M3 14h7v7H3Z M14 14h7v7h-7Z', play:'m9 5 11 7-11 7Z',
    sparkles:'m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z M20 2v4 M18 4h4', scan:'M8 3H3v5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M7 12h10 M12 7v10',
    layout:'M3 3h18v18H3Z M3 9h18 M9 9v12',film:'M3 5h18v14H3Z M7 5v14 M17 5v14 M3 9h4 M3 15h4 M17 9h4 M17 15h4', bag:'M5 7h14l1 14H4Z M9 8V6a3 3 0 0 1 6 0v2',
    layers:'m12 3 10 5-10 5L2 8Z M2 12l10 5 10-5 M2 16l10 5 10-5',folder:'M3 5h6l2 2h10v13H3Z',sliders:'M3 6h8 M15 6h6 M11 3v6 M3 18h3 M10 18h11 M6 15v6 M3 12h13 M20 12h1 M16 9v6',
    book:'M3 4h6a4 4 0 0 1 3 2 4 4 0 0 1 3-2h6v16h-6a4 4 0 0 0-3 1 4 4 0 0 0-3-1H3Z M12 6v15',download:'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
    'arrow-up-right':'M6 18 18 6 M6 6h12v12','arrow-right':'M3 12h18 M15 6l6 6-6 6','chevron-right':'m9 5 7 7-7 7','chevron-left':'m15 5-7 7 7 7',
    sun:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M19 5l-1 1 M6 18l-1 1',
    workflow:'M3 3h6v6H3Z M15 15h6v6h-6Z M6 9v9h9 M9 6h9v9',
    image:'M3 3h18v18H3Z M3 16l6-6 5 5 3-3 4 4 M17 7h.01',text:'M4 5V3h16v2 M12 3v18 M8 21h8',mouse:'M6 10a6 6 0 0 1 12 0v5a6 6 0 0 1-12 0Z M12 4v6',
    pause:'M8 5v14 M16 5v14',search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',history:'M3 11a9 9 0 1 1 2 7 M3 4v7h7 M12 7v5l4 2',
    plus:'M12 4v16 M4 12h16',x:'m6 6 12 12 M6 18 18 6',link:'M10 14l4-4 M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
    check:'m5 12 4 4L19 6','check-circle':'M21 11v1a9 9 0 1 1-5-8 M9 11l3 3 9-9',bookmark:'M6 3h12v18l-6-4-6 4Z',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
    upload:'M12 16V3 M7 8l5-5 5 5 M4 16v5h16v-5',camera:'M3 7h4l2-3h6l2 3h4v14H3Z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0'
  };
  const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name] || icons.sparkles}"/></svg>`;
  // 功能示意封面：代码绘制的玻璃场景与已有教学素材，不冒充录像截图。
  function tutorialArtwork(lesson, variant = 'card') {
    const kinds = {poseReplicate:'replica',lookbook:'editorial',multiView:'views',depthMap:'depth',depthVideo:'depth',batchGenerator:'outfit','batch-outfit':'outfit',workflow:'film',relight:'light','atlas-slots':'atlas',provenance:'prompt'};
    const defaults = {start:'nodes',create:'prompt',space:'depth',design:'editorial',film:'film',commerce:'outfit',atlas:'atlas',manage:'gallery',settings:'controls'};
    const kind = kinds[lesson.id] || defaults[lesson.category] || 'nodes';
    const photo = (className='') => `<span class="art-photo ${className}"><img src="assets/editorial.jpg" alt="" loading="lazy" decoding="async"></span>`;
    const mannequin = (side=false) => `<svg viewBox="0 0 56 96" class="art-mannequin"><circle cx="28" cy="13" r="7"/><path d="${side ? 'M26 23q-8 7-6 27l3 32h6l2-31 7 31h6L34 46l1-18Z M32 27l10 27-5 2-11-23' : 'M20 24l-9 27 5 3 9-20-3 25-5 25h8l4-24 3 24h8l-5-25-2-25 9 20 5-3-9-27Z'}"/></svg>`;
    const garment = `<svg viewBox="0 0 70 70" class="art-garment"><path d="m24 12 9-5h5l9 5 14 11-9 12-9-6v33H23V29l-9 6-9-12Z"/><path d="M29 10q6 13 15 0 M35 22v39 M25 41h6 M40 41h6"/></svg>`;
    const mesh = `<svg class="art-mesh" viewBox="0 0 300 150">${Array.from({length:10},(_,i)=>`<path d="M10 ${37+i*9} Q95 ${118-i*9} 150 ${39+i*5} T290 ${58+i*8}"/>`).join('')}${Array.from({length:12},(_,i)=>`<path d="M${17+i*23} 35 Q${43+i*18} 70 ${11+i*25} 137"/>`).join('')}</svg>`;
    let scene;
    if (kind === 'replica') scene = `<span class="art-reference">${photo('portrait-crop')}<span class="art-float-label">REFERENCE 01</span></span><span class="art-transfer">${icon('scan')}</span><span class="art-result">${photo('portrait-crop')}<span class="art-float-label">SUBJECT CONTROL</span></span><svg class="art-connectors" viewBox="0 0 300 150"><path d="M90 75h120"/></svg>`;
    else if (kind === 'editorial') scene = `<span class="art-editorial-sheet">${photo()}<span class="art-editorial-title">THE<br>NEW EDIT</span></span><span class="art-swatches"><i></i><i></i><i></i><i></i></span><span class="art-caption">FORM / TEXTURE / LIGHT</span>`;
    else if (kind === 'views') scene = `<span class="art-views-layout">${[false,true,false].map((side,i)=>`<span class="art-view-pane">${mannequin(side)}<small>VIEW 0${i+1}</small></span>`).join('')}</span><span class="art-orbit"></span>`;
    else if (kind === 'depth') scene = `<span class="art-depth-disc"></span>${mesh}<span class="art-depth-chip">Z <b>DEPTH</b></span><span class="art-axis">X ───────── Y</span>`;
    else if (kind === 'outfit') scene = `<span class="art-garment-main">${garment}</span><span class="art-outfit-grid">${Array.from({length:6},()=>`<span>${garment}</span>`).join('')}</span><span class="art-batch-chip">× 6</span>`;
    else if (kind === 'film') scene = `<span class="art-film-strip">${['camera','image','play'].map((name,i)=>`<span class="art-shot"><small>0${i+1}</small>${i === 1 ? photo() : icon(name)}<i></i></span>`).join('')}</span><span class="art-timeline"><i></i><i></i><i></i><b></b></span>`;
    else if (kind === 'light') scene = `<span class="art-light-cone"></span><span class="art-sphere"></span><span class="art-light-control">${icon('sun')}<i></i><b></b></span><span class="art-caption">SHAPE THE LIGHT</span>`;
    else if (kind === 'atlas') scene = `<span class="art-atlas-board">${photo()}<i class="atlas-crop one"><small>01</small></i><i class="atlas-crop two"><small>02</small></i><i class="atlas-crop three"><small>03</small></i></span><span class="art-atlas-slots">${[1,2,3].map(n=>`<i><small>0${n}</small><b></b></i>`).join('')}</span>`;
    else if (kind === 'prompt') scene = `<span class="art-prompt-window"><span class="art-window-dots"><i></i><i></i><i></i></span><b>${icon('sparkles')}CREATIVE DIRECTION</b><span class="art-text-line long"></span><span class="art-text-line"></span><span class="art-text-line short"></span><span class="art-prompt-tags"><i>SUBJECT</i><i>SCENE</i><i>STYLE</i></span></span><span class="art-prompt-orb">${icon('sparkles')}</span>`;
    else if (kind === 'gallery') scene = `<span class="art-gallery-layout">${[0,1,2].map(i=>`<span class="art-gallery-pane">${photo()}<i></i></span>`).join('')}</span>`;
    else if (kind === 'controls') scene = `<span class="art-controls-pane">${['平台','模型','偏好'].map((name,i)=>`<span><small>${name}</small><i><b style="left:${30+i*22}%"></b></i></span>`).join('')}</span><span class="art-prompt-orb">${icon('sliders')}</span>`;
    else scene = `<svg class="art-connectors" viewBox="0 0 300 150"><path d="M65 55C110 55 100 100 150 100S200 55 245 55"/></svg><span class="art-flow-nodes">${['image','sparkles','play'].map(name=>`<i>${icon(name)}</i>`).join('')}</span><span class="art-caption">CONNECT YOUR IDEAS</span>`;
    return `<span class="tutorial-art art-${kind} art-${variant}" aria-hidden="true"><span class="art-ambient"></span>${scene}<span class="art-type-label">功能示意</span><span class="art-surface-grain"></span></span>`;
  }
  // 真实操作视频只来自课程清单，未提供文件时不创建空 src 播放器。
  const mediaPath = value => typeof value === 'string' && value.startsWith('assets/') && !/[\\\u0000?#]/.test(value) && !value.split('/').includes('..') ? value : '';
  const videoEntries = (Array.isArray(window.TutorialVideos?.items) ? window.TutorialVideos.items : []).filter(v => v && getLesson(v.lessonId) && mediaPath(v.src)).map(v => ({...v,src:mediaPath(v.src),poster:mediaPath(v.poster)}));
  const videosFor = id => videoEntries.filter(v => v.lessonId === id);
  let activeVideoLesson = videoEntries[0]?.lessonId || 'poseReplicate';
  function pauseTutorialVideo() {const player = $('#courseVideo'); if (player) player.pause();}
  function renderVideoCourse(id = activeVideoLesson, index = 0) {
    const lesson = getLesson(id); if (!lesson) return;
    pauseTutorialVideo(); activeVideoLesson = id;
    const courses = videosFor(id), course = courses[index] || courses[0];
    $('#videoTopic').value = id;
    $('#videoCourseTitle').textContent = course?.title || lesson.title;
    $('#videoCourseSummary').textContent = lesson.summary;
    const source = course ? `<video id="courseVideo" controls playsinline preload="metadata" aria-label="${escape(course.title || lesson.title)}真实操作视频"${course.poster ? ` poster="${escape(course.poster)}"` : ''} data-tutorial-src="${escape(course.src)}"></video><p id="videoLoadStatus" class="video-load-status" role="status"></p>` : `<div class="video-awaiting"><span class="inline-player-cover">${tutorialArtwork(lesson,'player')}</span><span class="inline-video-message"><span class="video-awaiting-icon">${icon('film')}</span><small>真实操作视频</small><h3>视频待补充</h3><p>这篇课程的操作录像尚未加入</p></span></div>`;
    $('#videoPlayerArea').innerHTML = source + (courses.length > 1 ? `<div class="video-parts" role="group" aria-label="课程分集">${courses.map((c,i) => `<button data-video-part="${i}" aria-pressed="${i === index}">${escape(c.title || `第 ${i+1} 集`)}</button>`).join('')}</div>` : '');
    const ids = [...new Set([...videoEntries.map(v=>v.lessonId),...['poseReplicate','lookbook','batchGenerator','multiView','workflow','atlas-slots'],id])];
    $('#videoPlaylist').innerHTML = ids.map((lessonId,i) => {const l = getLesson(lessonId), ready = videosFor(lessonId).length > 0;return `<button class="video-course ${id === lessonId ? 'active' : ''}" data-watch="${lessonId}" aria-pressed="${id === lessonId}"><span class="video-course-number">${String(i+1).padStart(2,'0')}</span><span><b>${l.title}</b><small>${getCategory(l.category).title} · ${ready ? '可观看' : '视频待补充'}</small></span>${icon(ready ? 'play' : 'clock')}</button>`;}).join('');
    $('#videoCount').textContent = videoEntries.length ? `已收录 ${videoEntries.length} 个真实操作视频` : '操作录像将陆续加入';
    const player = $('#courseVideo');
    if (player && course) prepareVideo(player, course.src);
    if (player) {player.addEventListener('error', () => {$('#videoLoadStatus').textContent = '视频暂时无法播放，请确认文件已随教程提供，或稍后重试；也可查看配套图文。';}); player.addEventListener('loadedmetadata', () => {$('#videoLoadStatus').textContent = '';});}
  }
  async function prepareVideo(player, file, status = $('#videoLoadStatus')) {
    // 独立离线包和静态预览仍直接读取相对媒体。
    if (!location.pathname.startsWith('/static/tutorial/')) { player.src = file; return; }
    try {
      while (player.isConnected) {
        const response = await fetch('/api/tutorial-assets/prepare?file=' + encodeURIComponent(file), {cache:'no-store'});
        if (!response.ok) throw new Error('下载服务暂不可用');
        const state = await response.json();
        if (!player.isConnected) return;
        if (state.status === 'ready') { player.src = file; status.textContent = ''; return; }
        if (state.status === 'error') throw new Error(state.error);
        status.textContent = `正在下载教程，完成后可离线播放：${Math.floor(state.received / state.total * 100)}%`;
        await new Promise(resolve => setTimeout(resolve, 800));
      }
    } catch (error) {
      if (!player.isConnected) return;
      status.textContent = error.message + '。';
      const retry = document.createElement('button'); retry.textContent = '重试下载';
      retry.onclick = () => { status.textContent = ''; prepareVideo(player, file); };
      status.append(retry);
    }
  }
  function navigateVideo(id) {navigateLesson(id);}
  $('#videoTopic').innerHTML = categories.map(c=>`<optgroup label="${c.title}">${lessons.filter(l=>l.category === c.id).map(l=>`<option value="${l.id}">${l.title}${videosFor(l.id).length ? '' : ' · 视频待补充'}</option>`).join('')}</optgroup>`).join('');
  $('#videoTopic').onchange = e => navigateVideo(e.target.value);
  $('#videoReadGuide').onclick = () => navigateLesson(activeVideoLesson);
  function renderIcons(root = document) { root.querySelectorAll('[data-icon]').forEach(el => el.outerHTML = icon(el.dataset.icon)); }
  const key = 'shiyin_tutorial_progress_v1';
  let state = {done:[], saved:[], last:null};
  try {const saved = JSON.parse(localStorage.getItem(key)); if (saved && typeof saved === 'object') state = {done:Array.isArray(saved.done) ? saved.done.filter(getLesson) : [], saved:Array.isArray(saved.saved) ? saved.saved.filter(getLesson) : [], last:getLesson(saved.last) ? saved.last : null};} catch {}
  let category = 'all', currentLesson = null, toastTimer;
  const dialog = $('#lessonDialog');
  function toast(text) {$('#toast').textContent = text; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 3200);}
  function persist() {try {localStorage.setItem(key, JSON.stringify(state));} catch {toast('浏览器未允许保存，当前会话仍可继续使用。');} updateProgress();}
  function updateProgress() {
    const percent = Math.round(state.done.length / lessons.length * 100);
    $('#sidebarProgress').textContent = `${percent}%`; $('#progressBar').style.width = `${percent}%`;
    $('#progressText').textContent = state.done.length ? `已完成 ${state.done.length} / ${lessons.length} 篇教程` : '从一篇教程开始，让灵感落地。';
    $('#continueLearning').hidden = !state.last;
    $('#pathGrid').innerHTML = paths.map(path => `<button class="path-card" data-path="${path.id}">${tutorialArtwork(getLesson(path.ids[path.id==='commerce'?4:path.id==='film'?0:3]),'path')}<span class="path-top"><span class="path-label">${icon(path.icon)}${path.label}</span><span>${path.ids.length} 个步骤</span></span><h3>${path.title}</h3><p>${path.note}</p><span class="path-bottom"><span class="path-circles">${path.ids.map(id => `<i class="${state.done.includes(id) ? 'done' : ''}"></i>`).join('')}</span><span>${path.ids.filter(id => state.done.includes(id)).length} / ${path.ids.length} 已完成</span>${icon('arrow-right')}</span></button>`).join('');
  }
  $('#navCount').textContent = lessons.length;
  $('#lessonCount').textContent = `${lessons.length} 篇功能指南`;
  $('#sidebarCategories').innerHTML = categories.map(c => `<button data-category="${c.id}">${icon(c.icon)}${c.title}</button>`).join('');
  $('#categoryFilters').innerHTML = [{id:'all',title:'全部功能'}, ...categories].map(c => `<button data-category="${c.id}" aria-pressed="${c.id === 'all'}">${c.title}</button>`).join('');
  function filteredLessons() {
    const query = $('#lessonSearch').value.trim().toLocaleLowerCase();
    const filter = $('#statusFilter').value;
    return lessons.filter(l => (category === 'all' || category === l.category) &&
      (filter === 'all' || filter === 'done' && state.done.includes(l.id) || filter === 'todo' && !state.done.includes(l.id) || filter === 'saved' && state.saved.includes(l.id)) &&
      (!query || [l.title,l.id,l.summary,l.input,l.output,l.tip,getCategory(l.category).title,...l.steps.map(s => s.title + s.text)].join(' ').toLocaleLowerCase().includes(query)));
  }
  function renderLessons() {
    const list = filteredLessons();
    $('#resultDescription').textContent = `${category === 'all' ? '全部分类' : getCategory(category).title} · 找到 ${list.length} 篇教程${$('#lessonSearch').value.trim() ? ` · 搜索“${$('#lessonSearch').value.trim()}”` : ''}`;
    $('#emptyState').hidden = list.length !== 0;
    $('#lessonGrid').innerHTML = list.map(l => `<button class="lesson-card" data-lesson="${l.id}" aria-label="${l.title}，打开教程视频">${tutorialArtwork(l)}<span class="lesson-card-top">${icon(getCategory(l.category).icon)}<span>${getCategory(l.category).title}</span><small>${l.badge}</small></span><span class="lesson-card-title">${l.title}</span><span class="lesson-card-summary">${l.summary}</span><span class="lesson-card-bottom"><span class="lesson-card-play">${icon('play')}观看教程</span><span class="${state.done.includes(l.id) ? 'is-done' : ''}">${icon(state.done.includes(l.id) ? 'check-circle' : 'film')}${state.done.includes(l.id) ? '已学完' : videosFor(l.id).length ? '视频教程' : '视频待补充'}${state.saved.includes(l.id) ? icon('bookmark') : ''}</span></span></button>`).join('');
    document.querySelectorAll('[data-category]').forEach(b => {const active = b.dataset.category === category; b.classList.toggle('active', active); if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', active);});
  }
  function selectCategory(id) {category = id; renderLessons(); $('#catalog').scrollIntoView({behavior:reducedMotion.matches ? 'instant' : 'smooth'});}
  $('#lessonSearch').addEventListener('input', renderLessons);
  $('#statusFilter').addEventListener('change', renderLessons);
  $('#resetFilters').onclick = () => {category = 'all'; $('#lessonSearch').value = ''; $('#statusFilter').value = 'all'; renderLessons(); $('#lessonSearch').focus({preventScroll:true});};
  $('#continueLearning').onclick = () => {if (state.last) navigateLesson(state.last);};
  const demoForLesson = id => ({poseReplicate:'replica',lookbook:'lookbook',depthMap:'depth',depthVideo:'depth',batchGenerator:'batch','batch-outfit':'batch',workflow:'film','film-storyboard':'film','film-video':'film','atlas-slots':'atlas'})[id];
  function lessonContent(l, partIndex = 0) {
    const done = state.done.includes(l.id), saved = state.saved.includes(l.id), demo = demoForLesson(l.id);
    const courses = videosFor(l.id), course = courses[partIndex] || courses[0];
    const previousPlayer = $('#lessonVideo'); if (previousPlayer) previousPlayer.pause();
    $('#dialogBreadcrumb').textContent = getCategory(l.category).title;
    $('#dialogTitle').textContent = course?.title || l.title;
    const player = course ? `<video id="lessonVideo" controls autoplay playsinline preload="metadata" aria-label="${escape(course.title || l.title)}教程视频"${course.poster ? ` poster="${escape(course.poster)}"` : ''} data-tutorial-src="${escape(course.src)}"></video><p id="lessonVideoError" class="lesson-video-error" role="status"></p>` : `<div class="lesson-video-empty"><span class="player-cover">${tutorialArtwork(l,'player')}</span><span class="player-empty-message">${icon('film')}<h3>视频待补充</h3><p>这节课程的操作视频尚未上传</p></span></div>`;
    $('#dialogContent').innerHTML = `<div class="lesson-watch-layout"><div class="lesson-watch-media"><div class="lesson-player-surface">${player}</div>${courses.length > 1 ? `<div class="video-parts" role="group" aria-label="教程分集">${courses.map((c,i) => `<button data-lesson-part="${i}" aria-pressed="${i === partIndex}">${escape(c.title || `第 ${i+1} 集`)}</button>`).join('')}</div>` : ''}</div><aside id="lessonNotes" class="lesson-notes-panel" aria-labelledby="lessonNotesTitle"><div class="lesson-notes-head"><h3 id="lessonNotesTitle">操作要点</h3><button class="icon-button lesson-notes-close" id="closeLessonNotes" aria-label="收起操作要点">${icon('x')}</button></div><div class="lesson-notes-content"><p class="dialog-summary">${l.summary}</p><ol class="lesson-step-list">${l.steps.map((s,i) => `<li><span>0${i+1}</span><div><h3>${s.title}</h3><p>${s.text}</p></div></li>`).join('')}</ol><aside class="lesson-tip"><b>使用时留意</b>${l.tip}</aside><div class="lesson-actions"><button class="outline-button" id="markDone" aria-pressed="${done}">${icon(done ? 'check-circle' : 'check')}${done ? '已学完' : '标记为已学完'}</button><button class="outline-button" id="saveLesson" aria-pressed="${saved}">${icon('bookmark')}${saved ? '已收藏' : '收藏教程'}</button>${demo ? `<button class="text-button" data-demo-link="${demo}">辅助交互示意${icon('arrow-up-right')}</button>` : ''}</div></div></aside></div>`;
    $('#closeLessonNotes').onclick = () => setNotesOpen(false);
    syncNotesState();
    const index = lessons.indexOf(l);
    $('#lessonPosition').textContent = `${index + 1} / ${lessons.length}`;
    $('#previousLesson').disabled = index === 0; $('#nextLesson').disabled = index === lessons.length - 1;
    $('#markDone').onclick = () => {toggleState('done', l.id); const done = state.done.includes(l.id); $('#markDone').setAttribute('aria-pressed',String(done)); $('#markDone').innerHTML = `${icon(done ? 'check-circle' : 'check')}${done ? '已学完' : '标记为已学完'}`;};
    $('#saveLesson').onclick = () => {toggleState('saved', l.id); const saved = state.saved.includes(l.id); $('#saveLesson').setAttribute('aria-pressed',String(saved)); $('#saveLesson').innerHTML = `${icon('bookmark')}${saved ? '已收藏' : '收藏教程'}`;};
    const video = $('#lessonVideo');
    if (video && course) prepareVideo(video, course.src, $('#lessonVideoError'));
    if (video) {video.addEventListener('error', () => {if ($('#lessonVideo') === video) $('#lessonVideoError').textContent = '视频暂时无法播放，请稍后重试。';}); video.play().catch(() => {});}
  }
  function toggleState(field,id) {state[field] = state[field].includes(id) ? state[field].filter(x => x !== id) : [...state[field],id]; persist(); renderLessons();}
  const notesNarrow = matchMedia('(max-width: 900px)');
  function syncNotesState() {const panel = $('#lessonNotes'); if (!panel) return; const shown = !notesNarrow.matches || dialog.classList.contains('notes-open'); if (!shown && panel.contains(document.activeElement)) $('#toggleLessonNotes').focus({preventScroll:true}); panel.inert = !shown; $('#toggleLessonNotes').setAttribute('aria-expanded',String(shown));}
  function setNotesOpen(open) {dialog.classList.toggle('notes-open',open); syncNotesState();}
  notesNarrow.addEventListener('change',syncNotesState);
  $('#toggleLessonNotes').onclick = () => setNotesOpen(!dialog.classList.contains('notes-open'));
  function openLesson(id) {const l = getLesson(id); if (!l) return; const wasOpen = dialog.open; pauseTutorialVideo(); currentLesson = l; state.last = id; persist(); dialog.classList.remove('notes-open'); lessonContent(l); if ($('#pathDialog').open) $('#pathDialog').close(); if (!dialog.open) dialog.showModal(); window.TutorialMotion?.openDialog(dialog,wasOpen); dialog.scrollTop = 0;}
  function navigateLesson(id) {if (!getLesson(id)) return; if (location.hash !== `#lesson=${id}`) history.pushState(null,'',`#lesson=${id}`); openLesson(id);}
  function stopLessonVideo() {const video = $('#lessonVideo'); if (video) {video.pause(); video.removeAttribute('src'); video.load();}}
  function closeLesson() {stopLessonVideo(); if (window.TutorialMotion) window.TutorialMotion.closeDialog(dialog); else dialog.close(); if (/^#(?:lesson|watch)=/.test(location.hash)) history.replaceState(null,'',`${location.pathname}${location.search}#catalog`);}
  $('#closeLesson').onclick = closeLesson;
  dialog.addEventListener('close', stopLessonVideo);
  dialog.addEventListener('cancel', event => {event.preventDefault(); closeLesson();});
  dialog.addEventListener('click', e => {if (e.target === dialog) {const b = dialog.getBoundingClientRect(); if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) closeLesson();}});
  $('#previousLesson').onclick = () => {const i = lessons.indexOf(currentLesson); if (i > 0) navigateLesson(lessons[i-1].id);};
  $('#nextLesson').onclick = () => {const i = lessons.indexOf(currentLesson); if (i < lessons.length-1) navigateLesson(lessons[i+1].id);};
  $('#copyLesson').onclick = async () => {try {if (location.protocol === 'file:') {toast('离线教程请把完整 ZIP 发给对方，打开后搜索：' + currentLesson.title); return;} await navigator.clipboard.writeText(new URL(`#lesson=${currentLesson.id}`,location.href).href); toast('教程链接已复制；对方需能访问同一地址。');} catch {toast('无法访问剪贴板，请复制地址栏中的教程链接。');}};
  function openPath(id) {const p = paths.find(p => p.id === id); if (!p) return; $('#pathContent').innerHTML = `<p class="eyebrow">${p.label} · ${p.ids.length} 个步骤</p><h2 id="pathDialogTitle">${p.title}</h2><p class="path-intro">${p.note}。每完成一个步骤，勾选“已学完”，随时回来接着学。</p><div class="path-lessons">${p.ids.map((id,i) => {const l = getLesson(id); return `<button class="path-lesson" data-lesson="${id}"><span>${String(i+1).padStart(2,'0')}</span><div><strong>${l.title}</strong><small>${l.summary}</small></div>${icon(state.done.includes(id) ? 'check-circle' : 'arrow-right')}</button>`;}).join('')}</div>`; if (!$('#pathDialog').open) $('#pathDialog').showModal();}
  $('#closePath').onclick = () => {if (window.TutorialMotion) window.TutorialMotion.closeDialog($('#pathDialog')); else $('#pathDialog').close();};

  // 缓慢、可暂停的连续轮播。复制项从读屏和 Tab 顺序隐藏，但鼠标仍可点击。
  const rail = $('#featureRail'), track = $('#featureTrack');
  function featureCards(duplicate) {return featured.map((id,i) => {const l = getLesson(id);return `<button class="feature-card" data-lesson="${id}"${duplicate ? ' aria-hidden="true" tabindex="-1"' : ''}>${tutorialArtwork(l,'feature')}<span class="feature-top"><span class="feature-symbol">${icon(getCategory(l.category).icon)}</span><small>FEATURE ${String(i+1).padStart(2,'0')}</small></span><span class="feature-copy"><b>${l.title}</b><p>${l.summary}</p><span class="feature-watch">${icon('play')}观看教程${icon('arrow-up-right')}</span></span></button>`;}).join('');}
  track.innerHTML = featureCards(false) + featureCards(true);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let paused = reducedMotion.matches, hover = false, focus = false, railVisible = true, previousTime = 0, manualUntil = 0, scrollRemainder = 0;
  if ('IntersectionObserver' in window) new IntersectionObserver(([entry]) => {railVisible = entry.isIntersecting;}).observe(rail);
  function pauseLabel() {$('#carouselPause').setAttribute('aria-pressed', String(paused)); $('#carouselPause').innerHTML = `${icon(paused ? 'play' : 'pause')}<span>${paused ? '继续轮播' : '缓慢轮播'}</span>`;}
  pauseLabel();
  $('#carouselPause').onclick = () => {paused = !paused; pauseLabel();};
  rail.addEventListener('pointerenter', () => hover = true); rail.addEventListener('pointerleave', () => hover = false);
  rail.addEventListener('focusin', () => focus = true); rail.addEventListener('focusout', e => {focus = rail.contains(e.relatedTarget);});
  rail.addEventListener('wheel', () => manualUntil = performance.now() + 5000, {passive:true});
  rail.addEventListener('pointerdown', () => manualUntil = performance.now() + 5000);
  $('#carouselPrevious').onclick = () => moveCarousel(-1); $('#carouselNext').onclick = () => moveCarousel(1);
  function moveCarousel(direction) {manualUntil = performance.now() + 5000; const half = (track.scrollWidth + 12) / 2; if (rail.scrollLeft < 10 && direction < 0) rail.scrollLeft += half; const distance = direction * (track.firstElementChild.offsetWidth+12); if (window.TutorialMotion) window.TutorialMotion.scrollRail(rail,distance); else rail.scrollBy({left:distance,behavior:reducedMotion.matches ? 'instant' : 'smooth'});}
  function animate(time) {const delta = previousTime ? Math.min(time-previousTime,40) : 0; previousTime = time; if (!paused && !hover && !focus && railVisible && !document.hidden && !dialog.open && !$('#pathDialog').open && time > manualUntil) {const half = (track.scrollWidth + 12) / 2; scrollRemainder += delta * .022; const pixels = Math.floor(scrollRemainder); scrollRemainder -= pixels; rail.scrollLeft += pixels; if (rail.scrollLeft >= half) rail.scrollLeft -= half;} requestAnimationFrame(animate);}
  requestAnimationFrame(animate);
  reducedMotion.addEventListener('change', e => {paused = e.matches; pauseLabel();});

  // 场景演示：固定素材 + 浏览器状态，绝不访问生成接口。
  const demoTypes = [
    {id:'replica',lesson:'poseReplicate',title:'一键复刻',icon:'scan',heading:'先分清参考的角色',description:'点击下方输入，为目标画面连接参考；再选择参数，查看结果如何回到画布。',options:['目标图片','服装参考','模特主体']},
    {id:'lookbook',lesson:'lookbook',title:'Lookbook',icon:'layout',heading:'让一组视觉有共同方向',description:'选择系列的创意方向，观察同一示例素材如何被组织成不同的视觉提案。',options:['自然日光','编辑杂志','极简留白']},
    {id:'depth',lesson:'depthMap',title:'深度控制',icon:'layers',heading:'理解空间，再控制画面',description:'拖动对比滑块认识“原图 / 结构参考”的关系。右侧是灰度示意，不是 AI 深度估计。',options:[]},
    {id:'batch',lesson:'batchGenerator',title:'批量换装',icon:'bag',heading:'一次配置，逐项组织',description:'切换任务数量，看共享参考如何传入每个任务；真实结果需要在软件中生成。',options:['2 个任务','4 个任务','6 个任务']},
    {id:'film',lesson:'workflow',title:'影视工作流',icon:'film',heading:'从镜头顺序开始讲故事',description:'调整镜头顺序，再走一遍“资产 → 分镜 → 视频”的工作流程。',options:[]},
    {id:'atlas',lesson:'atlas-slots',title:'重构视界标定',icon:'grid',heading:'让替换素材各就其位',description:'点击编号选区，填入示例素材，再查看标定区域与输入插槽如何对应。',options:['选区 01','选区 02','选区 03','选区 04']}
  ];
  let demo = {type:'replica',step:0,selected:new Set(),choice:0,range:50,shots:['建立场景','人物行动','细节特写'],slots:new Set()};
  const demoTabs = $('#demoTabs');
  demoTabs.innerHTML = demoTypes.map(d => `<button id="tab-${d.id}" role="tab" aria-selected="${d.id === demo.type}" aria-controls="demoWorkspace" tabindex="${d.id === demo.type ? 0 : -1}" data-demo="${d.id}">${icon(d.icon)}${d.title}</button>`).join('');
  function setDemo(type,shouldScroll=false) {if (!demoTypes.some(d => d.id === type)) return; demo = {type,step:0,selected:new Set(),choice:0,range:50,shots:['建立场景','人物行动','细节特写'],slots:new Set()}; renderDemo(); if (shouldScroll) $('#playground').scrollIntoView({behavior:reducedMotion.matches ? 'instant' : 'smooth'});}
  const stepLabels = type => type === 'film' ? ['准备资产','确认分镜','视频示意'] : type === 'atlas' ? ['选择区域','填入素材','重构示意'] : type === 'depth' ? ['输入参考','结构对比','传入下游'] : ['连接参考','确认参数','结果示意'];
  function demoOptions(d) {
    if (demo.type === 'depth') return `<label class="range-label" for="depthRange">结构参考显示范围 <output id="depthOutput">${demo.range}%</output><input id="depthRange" type="range" min="0" max="100" value="${demo.range}" aria-label="结构参考显示范围"></label>`;
    if (demo.type === 'film') return `<div class="film-order">${demo.shots.map((s,i) => `<div><span>${String(i+1).padStart(2,'0')} ${s}</span><button class="icon-button" data-reorder="${i}" aria-label="将${s}移到${i === 0 ? '最后' : '前面'}">${icon(i === 0 ? 'chevron-right' : 'chevron-left')}</button></div>`).join('')}</div>`;
    return `<div class="demo-options">${d.options.map((opt,i) => `<button class="demo-option" data-demo-option="${i}" aria-pressed="${demo.type === 'replica' ? demo.selected.has(i) : demo.choice === i}">${icon(demo.type === 'replica' && demo.selected.has(i) ? 'check-circle' : demo.type === 'atlas' ? 'grid' : 'image')}${opt}</button>`).join('')}</div>${demo.type === 'atlas' ? `<button class="outline-button" id="fillAtlas">${icon('plus')}填入选区 ${demo.choice+1}</button>` : ''}`;
  }
  function outputCard(style='') {return `<div class="demo-output" style="${style}"><img src="assets/editorial.jpg" alt="固定教学示例，非实时生成"><small>固定素材 · 结果组织示意</small></div>`;}
  function demoStage(d) {
    const arrow = `<span class="stage-arrow">${icon('arrow-right')}</span>`;
    if (demo.type === 'depth') return `<div class="demo-input-card">${icon('layers')}<strong>空间控制</strong><small>原图 → 结构参考 → 下游生成</small><div class="demo-input-list"><span>${icon('check')}拖动滑块查看</span><span>灰度示意 ≠ 深度估计</span></div></div>${arrow}<div class="demo-comparison"><img src="assets/editorial.jpg" alt="原始广告示例"><div class="depth-overlay" style="width:${demo.range}%"><img src="assets/editorial.jpg" alt="同一图片的灰度示意，不是深度图"></div><div class="compare-divider" style="left:${demo.range}%"></div><span class="compare-caption">左：灰度示意 / 右：原图</span></div>`;
    if (demo.type === 'film') return `<div class="film-strip">${demo.shots.map((s,i) => `<div class="shot-card"><div class="shot-image"><img src="assets/editorial.jpg" alt="${s}的静态占位示意"></div><small>镜头 ${i+1} · ${s}</small></div>`).join('')}</div>`;
    if (demo.type === 'atlas') return `<div class="demo-input-card">${icon('grid')}<strong>编号插槽</strong><small>已填入 ${demo.slots.size} / 4 个选区</small><div class="demo-input-list">${[0,1,2,3].map(i => `<span>${icon(demo.slots.has(i) ? 'check-circle' : 'plus')}选区 0${i+1}</span>`).join('')}</div></div>${arrow}<div class="atlas-board">${[0,1,2,3].map(i => `<button class="atlas-slot ${demo.choice === i ? 'selected' : ''}" data-atlas-slot="${i}" aria-label="选择区域 ${i+1}" aria-pressed="${demo.choice === i}">${demo.slots.has(i) ? `<img src="assets/editorial.jpg" alt="选区 ${i+1} 中的示例素材"><span>0${i+1}</span>` : `0${i+1}`}</button>`).join('')}</div>`;
    if (demo.type === 'batch') return `<div class="demo-input-card">${icon('bag')}<strong>共享服装参考</strong><small>同一参考 → ${[2,4,6][demo.choice]} 个任务</small><div class="demo-input-list"><span>${icon('check-circle')}服装参考</span><span>${icon('check-circle')}独立任务输入</span><span>每项单独验收</span></div></div>${arrow}<div class="demo-batch">${Array.from({length:[2,4,6][demo.choice]},(_,i) => `<figure><img src="assets/editorial.jpg" alt="任务 ${i+1} 的固定占位图，非换装结果"><figcaption>任务 ${i+1} · ${demo.step === 2 ? '结果占位' : '待生成'}</figcaption></figure>`).join('')}</div>`;
    const selected = demo.type === 'replica' ? demo.selected.size : 1;
    return `<div class="demo-input-card">${icon(d.icon)}<strong>${demo.type === 'replica' ? '一键复刻' : d.options[demo.choice]}</strong><small>${demo.type === 'replica' ? `已连接 ${selected} / 3 项输入` : '系列创意方向'}</small><div class="demo-input-list">${demo.type === 'replica' ? d.options.map((o,i) => `<span>${icon(demo.selected.has(i) ? 'check-circle' : 'plus')}${o}</span>`).join('') : `<span>${icon('check-circle')}主体参考</span><span>${icon('check-circle')}版式与画幅</span><span>${icon('check-circle')}风格方向</span>`}</div></div>${arrow}${demo.step === 2 ? outputCard(demo.type === 'lookbook' ? ['','filter:contrast(1.08) saturate(.65)','padding:17px;background:var(--card)'][demo.choice] : '') : `<div class="demo-placeholder">${icon(demo.step === 1 ? 'sliders' : 'image')}<span>${demo.step === 1 ? '准备查看结果示意' : '等待参考与参数'}</span></div>`}`;
  }
  function renderDemo() {
    const d = demoTypes.find(d => d.id === demo.type), labels = stepLabels(demo.type);
    document.querySelectorAll('[data-demo]').forEach(b => {b.setAttribute('aria-selected', String(b.dataset.demo === demo.type)); b.tabIndex = b.dataset.demo === demo.type ? 0 : -1;});
    $('#demoWorkspace').setAttribute('aria-labelledby', `tab-${demo.type}`);
    const nextText = demo.step === 2 ? '重新演示' : demo.type === 'film' ? ['确认镜头顺序','查看视频流程示意'][demo.step] : demo.type === 'atlas' ? ['确认区域','查看重构组织示意'][demo.step] : ['确认输入，下一步','查看结果示意'][demo.step];
    $('#demoWorkspace').innerHTML = `<aside class="demo-inspector"><p class="eyebrow">INTERACTIVE / ${d.title}</p><h3>${d.heading}</h3><p>${d.description}</p>${demoOptions(d)}<button class="primary-button" id="demoNext">${nextText}${icon(demo.step === 2 ? 'history' : 'arrow-right')}</button><button class="text-button" data-lesson="${d.lesson}">阅读完整操作教程${icon('arrow-up-right')}</button></aside><div class="demo-visual"><div class="demo-stepper">${labels.map((s,i) => `${i ? '<em></em>' : ''}<span class="${demo.step >= i ? 'current' : ''}" ${demo.step === i ? 'aria-current="step"' : ''}><i>${i+1}</i>${s}</span>`).join('')}</div><div class="demo-stage">${demoStage(d)}</div><p class="demo-visual-note" role="status">${demo.step === 2 ? (demo.type === 'film' ? '示意完成：镜头顺序已确认；真实视频需到软件中逐镜头生成。' : '示意完成。图像为固定教学素材，真实生成请进入软件。') : demo.step === 1 ? '参数已确认：真实软件中还需选择可用的平台、模型和输出设置。' : '点击左侧控件，观察参考与输出之间的关系。'}</p></div>`;
    $('#demoNext').onclick = () => {
      if (demo.type === 'replica' && demo.step === 0 && demo.selected.size < 3) {toast('先连接目标图片、服装参考和模特主体三个输入。'); return;}
      if (demo.type === 'atlas' && demo.step < 2 && !demo.slots.size) {toast('先选择一个编号区域，再点击“填入选区”。'); return;}
      if (demo.step === 2) {const type = demo.type; setDemo(type);} else {demo.step++; renderDemo();} $('#demoNext').focus({preventScroll:true});
    };
    if ($('#depthRange')) $('#depthRange').oninput = e => {demo.range = Number(e.target.value); $('#depthOutput').textContent = `${demo.range}%`; $('.depth-overlay').style.width = `${demo.range}%`; $('.compare-divider').style.left = `${demo.range}%`;};
    if ($('#fillAtlas')) $('#fillAtlas').onclick = () => {demo.slots.add(demo.choice); demo.step = Math.min(demo.step,1); renderDemo(); $('#fillAtlas').focus({preventScroll:true});};
  }
  demoTabs.addEventListener('keydown', e => {if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return; e.preventDefault(); const index = demoTypes.findIndex(d => d.id === demo.type); const next = e.key === 'Home' ? 0 : e.key === 'End' ? demoTypes.length-1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + demoTypes.length) % demoTypes.length; setDemo(demoTypes[next].id); $(`#tab-${demo.type}`).focus();});
  document.addEventListener('click', e => {
    const lessonPart = e.target.closest('[data-lesson-part]'); if (lessonPart && currentLesson) {lessonContent(currentLesson,Number(lessonPart.dataset.lessonPart)); return;}
    const watch = e.target.closest('[data-watch]'); if (watch) {navigateVideo(watch.dataset.watch); return;}
    const part = e.target.closest('[data-video-part]'); if (part) {renderVideoCourse(activeVideoLesson,Number(part.dataset.videoPart)); return;}
    const lessonButton = e.target.closest('[data-lesson]'); if (lessonButton) {navigateLesson(lessonButton.dataset.lesson); return;}
    const pathButton = e.target.closest('[data-path]'); if (pathButton) {openPath(pathButton.dataset.path); return;}
    const categoryButton = e.target.closest('[data-category]'); if (categoryButton) {selectCategory(categoryButton.dataset.category); return;}
    const demoButton = e.target.closest('[data-demo]'); if (demoButton) {setDemo(demoButton.dataset.demo); return;}
    const demoLink = e.target.closest('[data-demo-link]'); if (demoLink) {closeLesson(); history.replaceState(null,'',`${location.pathname}${location.search}#playground`); setDemo(demoLink.dataset.demoLink,true); return;}
    const option = e.target.closest('[data-demo-option]'); if (option) {const i = Number(option.dataset.demoOption); if (demo.type === 'replica') {if (demo.selected.has(i)) demo.selected.delete(i); else demo.selected.add(i);} else demo.choice = i; demo.step = 0; renderDemo(); $(`[data-demo-option="${i}"]`).focus({preventScroll:true}); return;}
    const reorder = e.target.closest('[data-reorder]'); if (reorder) {const i = Number(reorder.dataset.reorder), next = i === 0 ? demo.shots.length-1 : i-1; const [shot] = demo.shots.splice(i,1); demo.shots.splice(next,0,shot); demo.step = 0; renderDemo(); $(`[data-reorder="${next}"]`).focus({preventScroll:true}); return;}
    const slot = e.target.closest('[data-atlas-slot]'); if (slot) {demo.choice = Number(slot.dataset.atlasSlot); renderDemo(); $(`[data-atlas-slot="${demo.choice}"]`).focus({preventScroll:true});}
  });
  $('#themeToggle').onclick = () => {const themes = ['light','dark','pure-white'], current = document.documentElement.dataset.theme || 'light', next = themes[(themes.indexOf(current)+1)%themes.length]; document.documentElement.dataset.theme = next; try {localStorage.setItem('shiyin_tutorial_theme',next);} catch {} toast(`教程已切换为${{light:'暖色',dark:'深色','pure-white':'纯白'}[next]}主题`);};
  document.addEventListener('keydown', e => {if (e.key === '/' && !dialog.open && !$('#pathDialog').open && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)) {e.preventDefault(); $('#catalog').scrollIntoView(); $('#lessonSearch').focus({preventScroll:true});}});
  function handleHash() {const hash = location.hash.slice(1); if (/^(?:lesson|watch)=/.test(hash)) {const id = hash.slice(hash.indexOf('=')+1); if (getLesson(id)) openLesson(id); else {toast('未找到该教程，请通过功能目录查找。'); history.replaceState(null,'',`${location.pathname}${location.search}#catalog`);} } else {if (dialog.open) dialog.close(); if (hash.startsWith('demo=')) {setDemo(hash.slice(5),true);} }}
  window.addEventListener('hashchange',handleHash);
  window.addEventListener('storage',e => {if (e.key === key) {try {const incoming = JSON.parse(e.newValue); if (incoming && Array.isArray(incoming.done) && Array.isArray(incoming.saved)) {state.done = incoming.done.filter(getLesson); state.saved = incoming.saved.filter(getLesson); updateProgress(); renderLessons(); if (dialog.open) lessonContent(currentLesson);}} catch {}}});
  if (location.pathname.startsWith('/static/tutorial/')) document.querySelectorAll('.offline-link').forEach(link => {
    link.onclick = async event => {
      event.preventDefault();
      if (link.dataset.busy) return;
      link.dataset.busy = '1';
      const original = link.innerHTML;
      try {
        for (;;) {
          const response = await fetch('/api/tutorial-assets/prepare?file=shiyin-tutorial.zip', {cache:'no-store'});
          if (!response.ok) throw new Error('下载服务暂不可用');
          const state = await response.json();
          if (state.status === 'error') throw new Error(state.error);
          if (state.status === 'ready') { location.href = 'shiyin-tutorial.zip'; break; }
          link.textContent = `正在准备离线包 ${Math.floor(state.received / state.total * 100)}%`;
          await new Promise(resolve => setTimeout(resolve, 800));
        }
      } catch (error) { toast(error.message + '，请点击重试'); }
      finally {delete link.dataset.busy; link.innerHTML = original;}
    };
  });
  if (location.protocol === 'file:') {$('#softwareLink').hidden = true; document.querySelectorAll('.offline-link').forEach(a => {a.removeAttribute('download'); a.href = '#catalog'; a.innerHTML = `${icon('check-circle')}已在离线教程中${icon('book')}`;});}
  if ('IntersectionObserver' in window) {const observer = new IntersectionObserver(entries => {const visible = entries.filter(e => e.isIntersecting).sort((a,b) => b.intersectionRatio-a.intersectionRatio); if (visible[0]) document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active',a.dataset.nav === visible[0].target.id));},{rootMargin:'-10% 0px -50% 0px',threshold:[0,.1,.4]}); ['home','video-lessons','paths','playground','catalog'].forEach(id => observer.observe($('#'+id)));}
  renderIcons(); updateProgress(); renderLessons(); renderDemo(); renderVideoCourse(); handleHash();
})();
