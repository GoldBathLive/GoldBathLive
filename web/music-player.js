(() => {
  const audio=document.getElementById('bgm-player'),badge=document.getElementById('music-now');
  if(!audio||!badge)return;
  const el=id=>document.getElementById(id);
  const preview=new URLSearchParams(location.search).get('mute')==='1';
  let state=null,playId='',ducked=false,animation=0,fadeTimer,blocked=false,polling=false;
  const target=()=>preview?0:(ducked?.06:(state?.volume??.35));
  function ramp(immediate=false) {
    cancelAnimationFrame(animation);clearInterval(fadeTimer);
    const from=audio.volume,to=target(),at=performance.now();
    if(immediate||document.hidden){audio.volume=to;render();return;}
    function tick(now=performance.now()){const t=Math.min(1,(now-at)/300);audio.volume=from+(to-from)*t;render();if(t===1){clearInterval(fadeTimer);cancelAnimationFrame(animation);}}
    const frame=now=>{tick(now);if(now-at<300)animation=requestAnimationFrame(frame);};
    fadeTimer=setInterval(tick,25);animation=requestAnimationFrame(frame);
  }
  const time=value=>{const n=Number.isFinite(value)?Math.max(0,Math.floor(value)):0;return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;};
  function render(){
    const song=state?.current,queue=state?.queue||[],playing=!!song&&!blocked&&!audio.paused&&!audio.muted&&audio.volume>0;
    badge.classList?.toggle('is-playing',playing);badge.classList?.toggle('is-blocked',blocked);
    const set=(id,value)=>{const node=el(id);if(node&&node!==badge)node.textContent=value;};
    set('music-title',song?`《${song.title}》`:'等待点歌');
    set('music-time',`${time(audio.currentTime)} / ${time(audio.duration||song?.duration||0)}`);
    const who=String(song?.user||'歌单').replace(/^QQ/i,'');
    if(typeof window!=='undefined')window.__goldbachCurrentSong=song?{title:song.title,artist:song.artist||'',user:who,idle:Boolean(song.idle)}:null;
    const baseDetail=song?`${song.artist||'未知歌手'} · 点歌 @${who}${queue.length?` · 下一首：${queue[0].title}`:''}`:'弹幕发「点歌 歌名」即可点歌';
    const detail=state?.notice||baseDetail;
    const maxQ=Number(state?.max_queue)||15;
    set('music-detail',detail);set('music-status',blocked?'点击开声':queue.length?`队列 ${queue.length}/${maxQ}`:state?.paused?'已暂停':playing?'播放中':'待点歌');
    const fill=el('music-progress-fill'),duration=audio.duration||song?.duration||0;
    if(fill?.style)fill.style.width=`${duration?Math.min(100,Math.max(0,(audio.currentTime||0)/duration*100)):0}%`;
    const speaker=el('music-speaker');if(speaker&&speaker!==badge){speaker.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4 5 9H2v6h3l6 5Z"/>${audio.muted?'<path d="m16 9 6 6m0-6-6 6"/>':'<path d="M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>'}</svg>`;speaker.setAttribute('aria-label',audio.muted?'取消静音':'静音音乐');}
    // Supports lightweight/non-DOM consumers as well as the full card.
    if(!badge.classList)badge.textContent=song?`${song.title} · ${detail}`:detail;
  }
  function play(){
    if(preview||!state?.current||state.paused)return;
    ramp(true);
    try {const result=audio.play();Promise.resolve(result).then(()=>{blocked=false;render();},()=>{blocked=true;render();});}catch{blocked=true;render();}
  }
  function unlock(){if(blocked)audio.muted=false;play();}
  addEventListener('anchorvoice:start',()=>{ducked=true;ramp();});
  addEventListener('anchorvoice:end',()=>{ducked=false;ramp();});
  addEventListener('goldbach:unlock-audio',unlock);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)ramp(true);});
  async function sync() {
    if(polling)return;polling=true;
    try {
      const r=await fetch('/api/music/state',{cache:'no-store'});if(!r.ok)return;
      state=await r.json();const song=state.current;
      const changed=(song?.play_id||'')!==playId;
      if(changed){playId=song?.play_id||'';audio.pause();if(song){audio.src=song.url;audio.load();}else{audio.removeAttribute('src');audio.load();}}
      ramp(changed);
      if(preview||state.paused||!song)audio.pause();
      else if(audio.paused&&!blocked)play();
      render();
    }catch {}finally {polling=false;}
  }
  async function advance(failed=false) {
    if(!playId||preview)return;
    const id=playId;
    try {await fetch('/api/music/skip',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({play_id:id,failed})});}catch {}
    void sync();
  }
  audio.addEventListener('ended',()=>{render();advance();});audio.addEventListener('error',()=>{render();if(audio.getAttribute('src'))void advance(true);});
  for(const event of ['timeupdate','durationchange','pause','volumechange','waiting'])audio.addEventListener(event,render);
  audio.addEventListener('playing',()=>{blocked=false;render();});
  badge.addEventListener('click',unlock);
  const speaker=el('music-speaker');if(speaker&&speaker!==badge)speaker.addEventListener('click',event=>{event.stopPropagation();if(blocked)unlock();else{audio.muted=!audio.muted;if(!audio.muted)play();render();}});
  document.addEventListener('pointerdown',()=>{if(blocked)unlock();});
  document.addEventListener('click',()=>{if(blocked)unlock();});
  audio.volume=target();render();void sync();setInterval(sync,2000);
})();
