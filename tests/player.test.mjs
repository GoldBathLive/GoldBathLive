import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const script=fs.readFileSync(new URL('../web/music-player.js',import.meta.url),'utf8');
async function player(muted=false,options={}) {
 const events={},audioEvents={},documentEvents={},handlers={},frames=new Map();let sequence=0;
 const audio={volume:0,paused:true,playCount:0,addEventListener:(k,f)=>audioEvents[k]=f,pause(){this.paused=true;},async play(){this.playCount++;if(options.reject){throw new Error('blocked');}this.paused=false;},load(){},removeAttribute(){},getAttribute(){return this.src;}};
 const badge={textContent:'',addEventListener:(k,f)=>handlers[k]=f};
 const state={current:{play_id:'play1',title:'月光',artist:'本地',user:'A',url:'/api/music/stream?id=one'},paused:false,volume:.24};
 const sandbox={URLSearchParams,location:{search:muted?'?mute=1':''},performance:{now:()=>0},document:{hidden:!!options.hidden,getElementById:id=>id==='bgm-player'?audio:badge,addEventListener:(k,f)=>documentEvents[k]=f},addEventListener:(k,f)=>events[k]=f,requestAnimationFrame:f=>{const id=++sequence;frames.set(id,f);return id;},cancelAnimationFrame:id=>frames.delete(id),setInterval(){},clearInterval(){},fetch:async()=>({ok:true,json:async()=>state})};
 vm.runInNewContext(script,sandbox);await new Promise(resolve=>setImmediate(resolve));
 const flush=()=>{const callbacks=[...frames.values()];frames.clear();callbacks.forEach(f=>f(300));};
 return {audio,badge,events,flush,audioEvents,documentEvents,handlers,options,state};
}
test('BGM smoothly ducks to .06 and restores .24 using existing speech events',async()=>{
 const p=await player();p.flush();assert.equal(p.audio.volume,.24);assert.equal(p.audio.playCount,1);assert.match(p.badge.textContent,/月光.*点歌 @A/);
 p.events['anchorvoice:start']();p.flush();assert.ok(Math.abs(p.audio.volume-.06)<1e-9);
 p.events['anchorvoice:end']();p.flush();assert.ok(Math.abs(p.audio.volume-.24)<1e-9);
});
test('muted director preview never starts BGM and stays silent during speech',async()=>{
 const p=await player(true);p.flush();assert.equal(p.audio.playCount,0);assert.equal(p.audio.volume,0);p.events['anchorvoice:start']();p.flush();assert.equal(p.audio.volume,0);
});

test('hidden player starts audibly without any animation frames and honors server volume',async()=>{
 const p=await player(false,{hidden:true});assert.equal(p.audio.volume,.24);assert.equal(p.audio.playCount,1);
 p.events['anchorvoice:start']();assert.equal(p.audio.volume,.06);
 p.events['anchorvoice:end']();assert.equal(p.audio.volume,.24);
});
test('blocked unlock calls play synchronously and remains retryable until play resolves',async()=>{
 const p=await player(false,{reject:true});assert.equal(p.audio.playCount,1);
 p.handlers.click();assert.equal(p.audio.playCount,2);
 await new Promise(resolve=>setImmediate(resolve));
 p.options.reject=false;p.events['goldbach:unlock-audio']();assert.equal(p.audio.playCount,3);
 await new Promise(resolve=>setImmediate(resolve));
 p.documentEvents.click();assert.equal(p.audio.playCount,3);
});

const voiceScript=fs.readFileSync(new URL('../web/anchor-voice.js',import.meta.url),'utf8');
function voiceHarness({running=true,decodeFails=false,fetchFails=false}={}) {
 const emitted=[],sources=[],native=[],revoked=[],timers=new Map();let serial=0,requests=0;
 const window={addEventListener(){},dispatchEvent:e=>emitted.push(e.type)};
 class Context {
  state=running?'running':'suspended'; destination={};
  resume(){this.state='running';return Promise.resolve();}
  async decodeAudioData(){if(decodeFails)throw new Error('decode');return {};}
  createAnalyser(){return {fftSize:1024,connect(){},getByteTimeDomainData(a){a.fill(140);}};}
  createBufferSource(){const s={connect(){},disconnect(){},start(){},stop(){}};sources.push(s);return s;}
 }
 window.AudioContext=Context;
 class Audio {
  constructor(url){this.url=url;native.push(this);}
  async play(){this.onplaying?.();}pause(){}removeAttribute(){}load(){}
 }
 const sandbox={window,Audio,Blob,AbortController,Uint8Array,performance,CustomEvent:class {constructor(type,init){this.type=type;this.detail=init?.detail;}},URL:{createObjectURL:()=> 'blob:tts',revokeObjectURL:u=>revoked.push(u)},setTimeout:f=>{timers.set(++serial,f);return serial;},clearTimeout:id=>timers.delete(id),setInterval:()=>++serial,clearInterval(){},fetch:async()=>{requests++;return {ok:!fetchFails,status:502,arrayBuffer:async()=>new ArrayBuffer(10)};}};
 vm.runInNewContext(voiceScript,sandbox);
 return {window,voice:window.AnchorVoice,emitted,sources,native,revoked,timers,get requests(){return requests;}};
}
test('buffered TTS decodes through buffer source and ends once without media-element nodes',async()=>{
 const v=voiceHarness();v.voice.unlock();assert.ok(v.emitted.includes('goldbach:unlock-audio'));
 assert.equal(await v.voice.say('你好'),true);assert.equal(v.requests,1);assert.equal(v.sources.length,1);assert.equal(v.native.length,0);assert.equal(v.voice.speaking,true);assert.ok(v.voice.level>0);
 v.sources[0].onended();assert.equal(v.voice.speaking,false);assert.equal(v.emitted.filter(e=>e==='anchorvoice:end').length,1);assert.equal(v.timers.size,0);
});
for(const mode of [{running:false},{decodeFails:true}])test(`native Blob fallback cleans up (${JSON.stringify(mode)})`,async()=>{
 const v=voiceHarness(mode);if(mode.running!==false)v.voice.unlock();
 assert.equal(await v.voice.say('你好'),true);assert.equal(v.native.length,1);assert.equal(v.native[0].url,'blob:tts');
 v.native[0].onended();assert.deepEqual(v.revoked,['blob:tts']);assert.equal(v.voice.speaking,false);
});
test('TTS retries a failed server once before silent caption and stop clears lifecycle',async()=>{
 const v=voiceHarness({fetchFails:true});assert.equal(await v.voice.say('你好'),true);assert.equal(v.requests,2);assert.equal(v.voice.speaking,true);v.voice.stop();assert.equal(v.voice.speaking,false);assert.equal(v.timers.size,0);
});
test('TTS first-byte watchdog retries with a fresh connection and ignores late chunks',async()=>{
 const source=fs.readFileSync(new URL('../tts/server.mjs',import.meta.url),'utf8');
 const segment=source.slice(source.indexOf('function synthWithClient'),source.indexOf('function enqueueSynth'));
 const timers=new Map(),streams=[];let serial=0,dropped=0;
 const fake={toStream(){const handlers={};streams.push(handlers);return {audioStream:{on:(k,f)=>handlers[k]=f}};}};
 const sandbox={Buffer,TIMEOUT_MS:10000,DEFAULT_VOICE:'zh-CN',clients:new Map(),cacheGet:()=>null,cacheSet(){},getClient:async()=>fake,dropClient:()=>dropped++,setTimeout:(f,ms)=>{const id=++serial;timers.set(id,{f,ms});return id;},clearTimeout:id=>timers.delete(id)};
 vm.runInNewContext(segment+';globalThis.synth=synthSmart',sandbox);
 const pending=sandbox.synth('你好');await new Promise(r=>setImmediate(r));
 const first=[...timers.values()].find(t=>t.ms===3500);assert.ok(first);first.f();await new Promise(r=>setImmediate(r));assert.equal(dropped,1);assert.equal(streams.length,2);
 streams[0].data(Buffer.from('stale'));streams[1].data(Buffer.from('mp3'));streams[1].end();assert.equal((await pending).toString(),'mp3');assert.equal(timers.size,0);
});

test('failed TTS prefers an available zh-CN speech synthesis voice before captions',async()=>{
 const v=voiceHarness({fetchFails:true});let spoken,cancelled=0;
 v.window.SpeechSynthesisUtterance=class {constructor(text){this.text=text;}};
 v.window.speechSynthesis={getVoices:()=>[{lang:'zh-CN'}],speak:u=>{spoken=u;u.onstart();},cancel:()=>cancelled++};
 await v.voice.say('欢迎');assert.equal(v.requests,2);assert.equal(spoken.text,'欢迎');assert.equal(v.voice.speaking,true);spoken.onend();assert.equal(v.voice.speaking,false);assert.equal(cancelled,1);assert.equal(v.timers.size,0);
});
