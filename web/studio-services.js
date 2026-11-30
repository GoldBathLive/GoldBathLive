(() => {
 const $=id=>document.getElementById(id);
 async function api(url,body) {
  const res=await fetch(url,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json();if(!res.ok||data.ok===false)throw new Error(data.error||'请求失败');return data;
 }
 function showMode(){const open=$('bili-mode').value==='open_live';document.querySelectorAll('[data-bili-mode]').forEach(el=>el.hidden=el.dataset.biliMode!==(open?'open_live':'room'));}
 $('bili-mode').onchange=showMode;showMode();
 $('bili-connect').onclick=async()=>{
  const body={mode:$('bili-mode').value};
  for(const key of ['room_id','sessdata','auth_code','app_id','access_key_id','access_key_secret'])body[key]=$('bili-'+key).value.trim();
  try {await api('/api/bili/connect',body);for(const key of ['sessdata','auth_code','access_key_id','access_key_secret'])$('bili-'+key).value='';await poll();}
  catch(e){$('bili-status').textContent=e.message;}
 };
 $('bili-disconnect').onclick=async()=>{try{await api('/api/bili/disconnect',{});await poll();}catch(e){$('bili-status').textContent=e.message;}};
 $('music-request').onclick=async()=>{try{const d=await api('/api/music/request',{query:$('music-query').value,user:'导播台'});$('music-result').textContent=`已加入《${d.song.title}》 · 队列位置 ${d.position}`;await poll();}catch(e){$('music-result').textContent=e.message;}};
 $('qq-save').onclick=async()=>{
  const cookie=$('qq-cookie').value.trim(),qq=$('qq-uin').value.trim();
  if(!cookie){$('qq-status').textContent='请先粘贴从 y.qq.com 复制的 Cookie';return;}
  try {
   const r=await fetch('/api/qqmusic/user/setCookie',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:cookie,qq})});
   const d=await r.json();
   if(!r.ok||d.result!==100)throw new Error(d.errMsg||'保存失败');
   $('qq-cookie').value='';
   $('qq-status').textContent=`QQ音乐 Cookie 已保存${d.uin?'（账号 '+d.uin+'）':''}，已同步生效！`;
   await poll();
  }catch(e){$('qq-status').textContent='QQ Cookie 保存失败：'+e.message;}
 };
 let ttsTestAudio=null;
 async function syncStream(forceFill=false){
  try {
   const d=await api('/api/stream/status');
   if(forceFill||(document.activeElement!==$('stream-server')&&!$('stream-server').value))$('stream-server').value=d.rtmp_server||'';
   if(forceFill||document.activeElement!==$('stream-bitrate'))$('stream-bitrate').value=String(d.bitrate_k||4500);
   if(forceFill||document.activeElement!==$('stream-fps'))$('stream-fps').value=String(d.fps||30);
   $('stream-key').placeholder=d.stream_key_configured?`已保存 ${d.masked_stream_key}（留空保留）`:'B站 串流密钥 / 推流码（仅存本机 0600 文件）';
   $('stream-start').disabled=Boolean(d.running);
   $('stream-stop').disabled=!d.running;
   if(d.running){
    const s=d.stats||{};
    $('stream-status').textContent=`● 正在推流 · ${s.encoder||'780M VAAPI'} · ${s.fps||'--'} fps · ${s.bitrate||'缓冲中'} · 时长 ${s.time||'00:00:00'}${d.restarts?' · 重连 '+d.restarts+' 次':''}${d.last_error?' · '+d.last_error:''}`;
   } else {
    $('stream-status').textContent=`未推流 · 硬件编码 ${d.vaapi_available?'780M VAAPI 就绪':'不可用'} · 无头浏览器 ${d.chrome_bin?'Chrome 就绪':'缺失'}${d.last_error?' · 上次提示：'+d.last_error:''}`;
   }
  }catch{if($('stream-status'))$('stream-status').textContent='推流控制器未就绪';}
 }
 function readStreamPayload(){
  const payload={
   rtmp_server:$('stream-server').value.trim(),
   bitrate_k:Number($('stream-bitrate').value)||4500,
   fps:Number($('stream-fps').value)||30,
  };
  const key=$('stream-key').value.trim();
  if(key)payload.stream_key=key;
  return payload;
 }
 $('stream-save').onclick=async()=>{
  try {
   await api('/api/stream/config',readStreamPayload());
   $('stream-key').value='';
   $('stream-status').textContent='推流配置已保存到本机（0600 权限）';
   await syncStream(true);
  }catch(e){$('stream-status').textContent='保存失败：'+e.message;}
 };
 $('stream-start').onclick=async()=>{
  $('stream-start').disabled=true;
  $('stream-status').textContent='正在启动虚拟屏幕、独立虚拟声卡与 780M VAAPI 推流…';
  try {
   await api('/api/stream/start',readStreamPayload());
   $('stream-key').value='';
   await syncStream(true);
  }catch(e){$('stream-status').textContent='启动推流失败：'+e.message;$('stream-start').disabled=false;}
 };
 $('stream-stop').onclick=async()=>{
  $('stream-stop').disabled=true;
  $('stream-status').textContent='正在停止推流并清理虚拟声卡与无头浏览器…';
  try {await api('/api/stream/stop',{});await syncStream(true);}
  catch(e){$('stream-status').textContent='停止失败：'+e.message;}
 };
 void syncStream(true);setInterval(()=>void syncStream(false),3000);
 async function loadTtsConfig(forceFill=false){
  try {
   const d=await api('/api/tts/config');
   if(forceFill||document.activeElement!==$('tts-provider'))$('tts-provider').value=d.provider||'bailian';
   if(forceFill||document.activeElement!==$('tts-model'))$('tts-model').value=d.model||'cosyvoice-v3.5-flash';
   if(forceFill||document.activeElement!==$('tts-voice'))$('tts-voice').value=d.voice||'';
   if(forceFill||document.activeElement!==$('tts-instruction'))$('tts-instruction').value=d.instruction||'';
   if(forceFill||document.activeElement!==$('tts-rate'))$('tts-rate').value=String(d.rate??1.05);
   $('tts-api-key').placeholder=d.configured?`已保存 ${d.masked_key}（留空保留）`:'填入阿里百炼 API Key（sk-...）';
   const active=d.active_engine==='bailian'?`阿里百炼 ${d.model}（音色：${d.voice||'默认'}）`:'Edge-TTS（兜底运行中）';
   $('tts-status').textContent=`当前生效：${active} · 缓存 ${d.cached||0} 条${d.last_error?' · 提示：'+d.last_error:''}`;
  }catch{$('tts-status').textContent='TTS 语音服务（8790）未启动';}
 }
 $('tts-save').onclick=async()=>{
  try {
   const payload={
    provider:$('tts-provider').value,
    model:$('tts-model').value,
    voice:$('tts-voice').value.trim(),
    instruction:$('tts-instruction').value.trim(),
    rate:Number($('tts-rate').value)||1.05,
   };
   const key=$('tts-api-key').value.trim();
   if(key)payload.api_key=key;
   const d=await api('/api/tts/config',payload);
   $('tts-api-key').value='';
   $('tts-status').textContent=`语音配置已保存！当前引擎：${d.active_engine==='bailian'?`阿里百炼 ${d.model}`:'Edge-TTS（请补全 API Key 或音色 ID）'}`;
   await loadTtsConfig(true);
  }catch(e){$('tts-status').textContent='保存失败：'+e.message;}
 };
 $('tts-design').onclick=async()=>{
  const btn=$('tts-design');
  btn.disabled=true;
  $('tts-status').textContent='正在调用阿里百炼声音设计 API 为拉普拉斯生成专属音色（约 5–15 秒）…';
  try {
   const payload={target_model:$('tts-model').value||'cosyvoice-v3.5-flash'};
   const key=$('tts-api-key').value.trim();
   if(key)payload.api_key=key;
   const d=await api('/api/tts/design-voice',payload);
   $('tts-api-key').value='';
   $('tts-voice').value=d.voice_id||'';
   $('tts-status').textContent=`专属音色生成成功并已自动绑定！voice_id = ${d.voice_id}（现在可点「试听测试」）`;
   await loadTtsConfig(true);
  }catch(e){$('tts-status').textContent=e.message;}
  finally{btn.disabled=false;}
 };
 $('tts-test').onclick=async()=>{
  const btn=$('tts-test');
  btn.disabled=true;
  $('tts-status').textContent='正在直测当前语音引擎并合成试听…';
  try {
   const d=await api('/api/tts/test',{});
   $('tts-status').textContent=`试听成功！引擎：${d.model} · 音色：${d.voice} · 耗时 ${d.elapsed_ms}ms · ${(d.bytes/1024).toFixed(1)} KB`;
   if(d.audio_base64){
    if(ttsTestAudio){try{ttsTestAudio.pause();}catch{}}
    ttsTestAudio=new Audio('data:audio/mpeg;base64,'+d.audio_base64);
    await ttsTestAudio.play().catch(()=>{});
   }
  }catch(e){$('tts-status').textContent='试听失败：'+e.message;}
  finally{btn.disabled=false;}
 };
 void loadTtsConfig(true);
 $('music-skip').onclick=()=>action('/api/music/skip',{});
 $('music-pause').onclick=()=>action('/api/music/control',{paused:$('music-pause').dataset.paused!=='true'});
 $('music-clear').onclick=()=>action('/api/music/control',{clear:true});
 $('music-volume').onchange=()=>action('/api/music/control',{volume:Number($('music-volume').value)});
 async function action(url,body){try{await api(url,body);await poll();}catch(e){$('music-result').textContent=e.message;}}
 let polling=false;
 async function poll(){
  if(polling)return;polling=true;
  await Promise.allSettled([
   (async()=>{try{
    const d=await api('/api/bili/status');$('bili-status').textContent=`${d.connected?'已连接':d.connecting?'连接中 / 重试中':'未连接'} · 弹幕 ${d.counts.chat} · 礼物 ${d.counts.gift} · 关注 ${d.counts.follow} · SC ${d.counts.sc}${d.error?' · '+d.error:''}`;
    if(document.activeElement!==$('bili-room_id')&&!$('bili-room_id').value)$('bili-room_id').value=d.room_id||'';
    for(const key of ['sessdata','auth_code','app_id','access_key_id','access_key_secret'])$('bili-'+key).placeholder=d.configured?.[key]?'已保存，留空保留':'未配置';
   }catch{$('bili-status').textContent='连接器尚未启动（重启 start.sh 后可用）';}})(),
   (async()=>{try{
    const r=await fetch('/api/qqmusic/user/status',{cache:'no-store'});const d=await r.json();
    if($('qq-status'))$('qq-status').textContent=d.loggedIn?`QQ音乐：已登录（${d.uin}）· 支持原唱点歌`:'QQ音乐：已就绪（未登录 Cookie，请粘贴 y.qq.com Cookie 解锁原唱播放）';
   }catch{if($('qq-status'))$('qq-status').textContent='QQ音乐 API（3300）未启动';}})(),
   (async()=>{try{
    const d=await api('/api/music/state');$('music-current').textContent=d.current?`正在播放：《${d.current.title}》 · ${d.current.artist} · @${d.current.user}`:'暂无播放；将音频放入 music/playlist 可启用本地兜底';
    $('music-pause').dataset.paused=String(d.paused);$('music-pause').textContent=d.paused?'继续':'暂停';
    if(document.activeElement!==$('music-volume'))$('music-volume').value=d.volume;
    $('music-queue').replaceChildren(...d.queue.map((s,i)=>{const li=document.createElement('li');li.textContent=`${i+1}.《${s.title}》 - ${s.artist} · @${s.user}`;return li;}));
   }catch{$('music-current').textContent='音乐服务尚未启动（重启 start.sh 后可用）';}})()
  ]);polling=false;
 }
 void poll();setInterval(poll,3000);
})();
