/* 教程动效：使用原生 Web Animations / IntersectionObserver，无外部依赖。 */
(() => {
  'use strict';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = matchMedia('(hover:hover) and (pointer:fine)');
  const EASE = {out:'cubic-bezier(.22,1,.36,1)', spring:'cubic-bezier(.16,1.18,.3,1)', exit:'cubic-bezier(.4,0,1,1)'};
  const running = new Set(), dialogs = new WeakMap(), panelAnimations = new WeakMap();
  const canMove = () => !reduced.matches && !document.hidden && typeof Element.prototype.animate === 'function';
  function play(element, frames, options) {
    if (!element || !canMove()) return null;
    const animation = element.animate(frames, options);
    running.add(animation);
    animation.finished.catch(() => {}).finally(() => {running.delete(animation);});
    return animation;
  }
  function panel(element, direction = 1) {
    panelAnimations.get(element)?.cancel();
    const animation = play(element,[{opacity:.2,translate:`${direction*12}px 0`},{opacity:1,translate:'0 0'}],{duration:320,easing:EASE.out});
    if (animation) panelAnimations.set(element,animation);
  }
  function cancelDialog(dialog) {
    const current = dialogs.get(dialog);
    if (current) {dialogs.delete(dialog); current.animation?.cancel();}
    dialog.classList.remove('motion-closing');
  }
  function openDialog(dialog, alreadyOpen = false) {
    const previous = dialogs.get(dialog);
    if (previous?.kind === 'open' && !alreadyOpen) return;
    cancelDialog(dialog);
    if (alreadyOpen && previous?.kind !== 'close') {panel(dialog.querySelector('.dialog-content')); return;}
    const animation = play(dialog,[{opacity:0,translate:'0 22px',scale:'.96'},{opacity:1,translate:'0 0',scale:'1'}],{duration:420,easing:EASE.spring});
    if (animation) {
      const record = {kind:'open',animation}; dialogs.set(dialog,record);
      animation.finished.then(() => {if (dialogs.get(dialog) === record) dialogs.delete(dialog);}).catch(() => {});
    }
  }
  function closeDialog(dialog) {
    if (!dialog.open || dialogs.get(dialog)?.kind === 'close') return;
    cancelDialog(dialog);
    if (!canMove()) {dialog.close(); return;}
    dialog.classList.add('motion-closing');
    const animation = play(dialog,[{opacity:1,translate:'0 0',scale:'1'},{opacity:0,translate:'0 10px',scale:'.98'}],{duration:180,easing:EASE.exit,fill:'both'});
    const record = {kind:'close',animation}; dialogs.set(dialog,record);
    animation.finished.then(() => {
      if (dialogs.get(dialog) !== record) return;
      dialogs.delete(dialog); dialog.close(); dialog.classList.remove('motion-closing'); animation.cancel();
    }).catch(() => {});
  }

  // 将时间进度反解到 cubic-bezier 的 x，再求 y；轮播手动翻页与 CSS 使用相同曲线。
  function bezier(x1,y1,x2,y2) {
    const value = (t,a,b) => 3*(1-t)*(1-t)*t*a+3*(1-t)*t*t*b+t*t*t;
    return progress => {
      if (progress<=0 || progress>=1) return Math.max(0,Math.min(1,progress));
      let low=0,high=1,t=progress;
      for (let i=0;i<14;i++) {const x=value(t,x1,x2); if (Math.abs(x-progress)<.00001) break; if (x<progress) low=t; else high=t; t=(low+high)/2;}
      return value(t,y1,y2);
    };
  }
  const glide = bezier(.22,1,.36,1), railRuns = new WeakMap();
  function scrollRail(rail,distance) {
    const old = railRuns.get(rail); if (old) cancelAnimationFrame(old.frame);
    if (!canMove()) {rail.scrollLeft += distance; railRuns.delete(rail); return;}
    const start=rail.scrollLeft, target=Math.max(0,Math.min(start+distance,rail.scrollWidth-rail.clientWidth)), began=performance.now();
    const run={frame:0}; railRuns.set(rail,run);
    function frame(time) {
      if (railRuns.get(rail)!==run) return;
      const p=Math.min(1,(time-began)/640); rail.scrollLeft=start+(target-start)*glide(p);
      if (p<1 && canMove()) run.frame=requestAnimationFrame(frame); else railRuns.delete(rail);
    }
    run.frame=requestAnimationFrame(frame);
  }
  const rail=document.querySelector('#featureRail');
  ['pointerdown','wheel'].forEach(type=>rail.addEventListener(type,()=>{const run=railRuns.get(rail); if (run) cancelAnimationFrame(run.frame); railRuns.delete(rail);},{passive:true}));

  // 首次进入视口时错峰出现；不会先隐藏内容，也不会延迟点击。
  const revealSelector='.sidebar,.topbar,.hero-copy>*:not(.hero-meta),.hero-canvas,.section-heading,.feature-card,.path-card,.lesson-card,.video-library,.playground,.faq-list details';
  const revealed=new WeakSet();
  const revealObserver='IntersectionObserver' in window ? new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const element=entry.target;
      if (!element.isConnected) {revealObserver.unobserve(element); continue;}
      if (!entry.isIntersecting) continue;
      revealObserver.unobserve(element); revealed.add(element);
      const siblings=[...element.parentElement.children].filter(el=>el.matches(revealSelector));
      const delay=Math.min(Math.max(siblings.indexOf(element),0)%4,3)*45;
      play(element,[{opacity:0,translate:'0 18px',scale:'.985'},{opacity:1,translate:'0 0',scale:'1'}],{duration:640,delay,easing:EASE.out});
    }
  },{threshold:.06,rootMargin:'0px 0px -14px 0px'}) : null;
  function observe(root) {
    if (!(root instanceof Element || root instanceof Document)) return;
    const nodes=[...(root instanceof Element && root.matches(revealSelector) ? [root] : []),...root.querySelectorAll(revealSelector)];
    for (const element of nodes) if (!revealed.has(element)) {if (revealObserver) revealObserver.observe(element); else revealed.add(element);}
  }
  function unobserve(root) {
    if (!(root instanceof Element) || !revealObserver) return;
    revealObserver.unobserve(root); root.querySelectorAll(revealSelector).forEach(el=>revealObserver.unobserve(el));
  }

  const pills=[document.querySelector('#categoryFilters'),document.querySelector('#demoTabs')];
  function updatePills() {
    for (const root of pills) {
      const active=root.querySelector('[aria-pressed=true],[aria-selected=true]'); if (!active) continue;
      root.dataset.motionPill='';
      for (const [name,value] of Object.entries({x:active.offsetLeft,y:active.offsetTop,w:active.offsetWidth,h:active.offsetHeight})) root.style.setProperty(`--pill-${name}`,`${value}px`);
      root.style.setProperty('--pill-ready','1');
    }
  }
  let scheduled=0; const added=new Set(),changedPanels=new Set();
  function flush() {
    scheduled=0;
    for (const root of added) if (root.isConnected) observe(root);
    added.clear();
    for (const root of changedPanels) if (root.isConnected) panel(root);
    changedPanels.clear(); updatePills();
  }
  function schedule() {if (!scheduled) scheduled=requestAnimationFrame(flush);}
  const mutations=new MutationObserver(records=>{
    for (const record of records) {
      if (record.type==='attributes') {
        if (record.target instanceof HTMLDialogElement) {
          if (!record.target.open) cancelDialog(record.target);
          else if (!dialogs.has(record.target)) openDialog(record.target);
        }
        continue;
      }
      record.addedNodes.forEach(node=>{if (node instanceof Element) added.add(node);});
      record.removedNodes.forEach(unobserve);
      if (record.target.matches?.('#demoWorkspace,#videoPlayerArea')) changedPanels.add(record.target);
    }
    schedule();
  });
  mutations.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open']});
  if ('ResizeObserver' in window) {const sizes=new ResizeObserver(schedule); pills.forEach(el=>sizes.observe(el));}
  pills.forEach(el=>el.addEventListener('scroll',schedule,{passive:true}));
  document.addEventListener('click',event=>{if (event.target.closest('[data-category],[data-demo]')) schedule();});

  // 指针驱动轻微立体倾斜和表面光斑，仅作用于卡片封面，不处理实际视频。
  const cardSelector='.feature-card,.lesson-card,.path-card';
  let hovered=null,pointerFrame=0,pointer=null;
  function resetCard(card) {if (!card) return; card.style.removeProperty('--tilt-x'); card.style.removeProperty('--tilt-y'); card.style.removeProperty('--pointer-x'); card.style.removeProperty('--pointer-y');}
  document.addEventListener('pointermove',event=>{
    if (!canMove() || !finePointer.matches || event.pointerType==='touch') return;
    const card=event.target.closest(cardSelector);
    if (hovered!==card) {resetCard(hovered); hovered=card;}
    if (!card) return;
    pointer={x:event.clientX,y:event.clientY};
    if (pointerFrame) return;
    pointerFrame=requestAnimationFrame(()=>{
      pointerFrame=0; if (!hovered || !pointer) return;
      const rect=hovered.getBoundingClientRect(),x=Math.max(0,Math.min(1,(pointer.x-rect.left)/rect.width)),y=Math.max(0,Math.min(1,(pointer.y-rect.top)/rect.height));
      hovered.style.setProperty('--tilt-x',`${(0.5-y)*4}deg`); hovered.style.setProperty('--tilt-y',`${(x-0.5)*4}deg`);
      hovered.style.setProperty('--pointer-x',`${x*100}%`); hovered.style.setProperty('--pointer-y',`${y*100}%`);
    });
  },{passive:true});
  document.addEventListener('pointerout',event=>{if (hovered && !hovered.contains(event.relatedTarget)) {resetCard(hovered); hovered=null;}},{passive:true});

  // 原生 details 的高度过渡可反向操作，快速连点不会积累关闭回调。
  const detailRuns=new WeakMap();
  document.addEventListener('click',event=>{
    const summary=event.target.closest('.lesson-video-notes>summary,.faq-list details>summary');
    if (!summary || !canMove()) return;
    event.preventDefault();
    const details=summary.parentElement,old=detailRuns.get(details),opening=old ? !old.opening : !details.open;
    const start=details.getBoundingClientRect().height;
    old?.animation.cancel(); details.open=true;
    const end=opening ? details.scrollHeight : summary.getBoundingClientRect().height+2;
    details.style.overflow='hidden';
    const animation=play(details,[{height:`${start}px`},{height:`${end}px`}],{duration:opening ? 380 : 240,easing:EASE.out});
    const run={opening,animation}; detailRuns.set(details,run);
    animation.finished.then(()=>{
      if (detailRuns.get(details)!==run) return;
      detailRuns.delete(details); details.open=opening; details.style.removeProperty('overflow');
    }).catch(()=>{});
  });

  const hero=document.querySelector('.hero');
  if ('IntersectionObserver' in window) new IntersectionObserver(([entry])=>{hero.dataset.motionVisible=String(entry.isIntersecting);},{threshold:.05}).observe(hero);
  document.querySelector('#pathDialog').addEventListener('cancel',event=>{if (canMove()) {event.preventDefault(); closeDialog(event.currentTarget);}});
  document.addEventListener('visibilitychange',()=>{document.body.classList.toggle('motion-paused',document.hidden); if (document.hidden) resetCard(hovered);});
  reduced.addEventListener('change',()=>{
    document.body.classList.toggle('motion-ready',!reduced.matches);
    if (reduced.matches) {
      running.forEach(animation=>animation.cancel()); resetCard(hovered);
      document.querySelectorAll('dialog.motion-closing').forEach(dialog=>{cancelDialog(dialog); dialog.close();});
      document.querySelectorAll('.lesson-video-notes,.faq-list details').forEach(details=>{const run=detailRuns.get(details); if (run) {detailRuns.delete(details); details.open=run.opening; details.style.removeProperty('overflow');}});
    }
  });
  window.TutorialMotion={openDialog,closeDialog,scrollRail};
  document.body.classList.toggle('motion-ready',!reduced.matches);
  observe(document); updatePills();
  document.querySelectorAll('dialog[open]').forEach(dialog=>openDialog(dialog));
})();
