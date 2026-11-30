import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {LRUCache} from 'lru-cache';
import {RateLimiterMemory} from 'rate-limiter-flexible';
import {readJSON,send,post,publicFetch} from '../tools/service-utils.mjs';
import {checkUnsafe,sanitizeNickname} from '../tools/safety.mjs';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const MIME={'.mp3':'audio/mpeg','.ogg':'audio/ogg','.m4a':'audio/mp4','.wav':'audio/wav','.aac':'audio/aac','.webm':'audio/webm'};
const MAIN=process.env.GOLDBACH_LOCAL_URL||'http://127.0.0.1:8787';
const QQMUSIC_API=(process.env.QQMUSIC_API||'http://127.0.0.1:3300').replace(/\/$/,'');
const MAX_QUEUE=Number(process.env.MUSIC_MAX_QUEUE||15);
const MAX_DURATION_SEC=Number(process.env.MUSIC_MAX_DURATION_SEC||600);
const MAX_PER_USER=Number(process.env.MUSIC_MAX_PER_USER||2);
const MAX_PER_USER_MASKED=Number(process.env.MUSIC_MAX_PER_USER_MASKED||4);
const SKIP_VOTES_REQUIRED=Number(process.env.MUSIC_SKIP_VOTES||3);
const CACHE_MAX_BYTES=Number(process.env.MUSIC_CACHE_MAX_MB||2048)*1024*1024;
const isMaskedIdentity=(user,rawUid)=>(!rawUid||String(rawUid)==='0')&&(/\*{2,}$/.test(String(user||''))||user==='观众'||user==='热心观众');
export class MusicService {
  constructor({playlist=process.env.MUSIC_PLAYLIST||path.join(ROOT,'music/playlist'),cache=process.env.MUSIC_CACHE||path.join(ROOT,'cache/music'),notify=true,resolver=null,qqAutoIdle=null}={}) {
    this.playlist=playlist;this.cache=cache;this.notify=notify;this.resolver=resolver;this.queue=[];this.current=null;this.paused=false;this.volume=.35;this.catalog=new Map();this.pending=0;this.idleIndex=0;this.idleSuppressed=false;this.errors='';
    this.reqLimiter=new RateLimiterMemory({points:1,duration:15});
    this.maskedReqLimiter=new RateLimiterMemory({points:1,duration:3});
    this.skipLimiter=new RateLimiterMemory({points:1,duration:10});
    this.maskedSkipLimiter=new RateLimiterMemory({points:1,duration:3});
    this.skipVotes=new LRUCache({max:100,ttl:5*60*1000});
    this.enqueueChain=Promise.resolve();
    this.lastNotice=null;
    this.cacheWrites=0;
    this.qqAutoIdle=qqAutoIdle!==null?Boolean(qqAutoIdle):(!resolver&&process.env.QQMUSIC_AUTO_IDLE!=='0');
    this.qqPool=[];this.qqPoolAt=0;this.qqPoolIdx=0;this.qqNextIdle=null;this.qqLoading=false;this.qqRetryAfter=0;this.qqFailStreak=0;
    this.scan();
    this.pruneCache();
  }
  setNotice(text) {
    const clean=String(text||'').trim().slice(0,80);
    if(clean)this.lastNotice={text:clean,at:Date.now()};
  }
  scan() {
    fs.mkdirSync(this.playlist,{recursive:true});fs.mkdirSync(this.cache,{recursive:true});
    this.locals=fs.readdirSync(this.playlist).filter(f=>MIME[path.extname(f).toLowerCase()]).sort().map(f=>{
      const file=path.resolve(this.playlist,f),id=createHash('sha256').update(file).digest('hex').slice(0,24);
      const song={id,title:path.basename(f,path.extname(f)),artist:'本地歌单',file,mime:MIME[path.extname(f).toLowerCase()],user:'轻音乐歌单'};this.catalog.set(id,song);return song;
    });
  }
  publicSong(s) {if(!s)return null;const {file,mime,...rest}=s;return {...rest,url:'/api/music/stream?id='+s.id};}
  _shuffle(arr) {
    const out=[...arr];
    for(let i=out.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[out[i],out[j]]=[out[j],out[i]];}
    return out;
  }
  async _loadQQRecommendPool() {
    const items=[];const seen=new Set();
    const pushRows=(rows,label)=>{
      for(const it of (rows||[])) {
        const mid=it?.songmid||it?.mid;
        if(!mid||seen.has(mid))continue;
        seen.add(mid);
        const artist=Array.isArray(it.singer)?it.singer.map(s=>s.name).filter(Boolean).join(' / '):(it.singerName||'未知歌手');
        const albummid=it.albummid||it.albumMid||'';
        items.push({
          songmid:mid,
          mediaId:it.strMediaMid||it.media_mid||mid,
          title:it.songname||it.title||it.name||'推荐歌曲',
          artist:artist||'未知歌手',
          duration:Number(it.interval)||0,
          cover:albummid?`https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg`:'',
          sourceLabel:label,
        });
      }
    };
    // 1. 优先拉取登录账号的 QQ音乐「今日私享」每日推荐歌单
    try {
      const r=await fetch(`${QQMUSIC_API}/recommend/daily`,{signal:AbortSignal.timeout(8000)});
      if(r.ok){
        const d=await r.json();
        if(d?.result===100&&Array.isArray(d?.data?.songlist)){
          pushRows(d.data.songlist,'每日推荐');
        }
      }
    }catch {}
    // 2. 再补充 1 个 QQ音乐个性化推荐歌单，让 24H 曲库更丰富不单调
    try {
      const r=await fetch(`${QQMUSIC_API}/recommend/playlist/u`,{signal:AbortSignal.timeout(8000)});
      if(r.ok){
        const d=await r.json();
        const playlists=(d?.data?.list||[]).filter(p=>p&&p.content_id);
        if(playlists.length){
          const pick=playlists[Math.floor(Math.random()*Math.min(6,playlists.length))];
          const sr=await fetch(`${QQMUSIC_API}/songlist?id=${encodeURIComponent(String(pick.content_id))}`,{signal:AbortSignal.timeout(8000)});
          if(sr.ok){
            const sd=await sr.json();
            if(sd?.result===100&&Array.isArray(sd?.data?.songlist)){
              pushRows(sd.data.songlist,'推荐歌单');
            }
          }
        }
      }
    }catch {}
    // 3. 兜底：QQ音乐热歌榜
    if(!items.length){
      try {
        const r=await fetch(`${QQMUSIC_API}/top?id=26&pageSize=30`,{signal:AbortSignal.timeout(8000)});
        if(r.ok){
          const d=await r.json();
          if(d?.result===100&&Array.isArray(d?.data?.list)){
            pushRows(d.data.list,'热歌推荐');
          }
        }
      }catch {}
    }
    if(items.length){
      this.qqPool=this._shuffle(items);
      this.qqPoolIdx=0;
      this.qqPoolAt=Date.now();
    }
    return this.qqPool.length>0;
  }
  async _fetchOneQQIdleSong() {
    if(!this.qqPool.length||this.qqPoolIdx>=this.qqPool.length||Date.now()-this.qqPoolAt>3*3600*1000){
      await this._loadQQRecommendPool();
    }
    let tries=0;
    while(this.qqPoolIdx<this.qqPool.length&&tries<6){
      const item=this.qqPool[this.qqPoolIdx++];tries++;
      try {
        const uRes=await fetch(`${QQMUSIC_API}/song/url?`+new URLSearchParams({id:item.songmid,mediaId:item.mediaId}),{signal:AbortSignal.timeout(10000)});
        if(!uRes.ok)continue;
        const uObj=await uRes.json();
        if(uObj?.result===100&&uObj?.data){
          const cached=await this.cacheRemote(uObj.data,{
            title:item.title,
            artist:item.artist,
            platform:'qq',
            duration:item.duration,
            cover:item.cover,
            user:item.sourceLabel||'推荐歌单',
            idle:true,
            qqIdle:true,
          },AbortSignal.timeout(18000));
          this.catalog.set(cached.id,cached);
          this.qqFailStreak=0;
          return cached;
        }
      }catch {}
    }
    return null;
  }
  ensureQQIdle() {
    if(!this.qqAutoIdle||this.idleSuppressed||this.qqLoading||Date.now()<this.qqRetryAfter)return;
    const needCurrent=!this.current&&!this.queue.length;
    const needNext=Boolean(this.current)&&!this.queue.length&&!this.qqNextIdle;
    if(!needCurrent&&!needNext)return;
    this.qqLoading=true;
    void (async()=>{
      try {
        const song=await this._fetchOneQQIdleSong();
        if(song){
          if(!this.current&&!this.queue.length&&!this.idleSuppressed){
            this.current={...song,started_at:Date.now(),play_id:crypto.randomUUID()};
            // 再顺手预取下一首，切歌零间隔
            if(!this.qqNextIdle){
              const next=await this._fetchOneQQIdleSong();
              if(next)this.qqNextIdle=next;
            }
          } else if(!this.qqNextIdle){
            this.qqNextIdle=song;
          }
        } else {
          this.qqRetryAfter=Date.now()+15000;
        }
      }catch {
        this.qqRetryAfter=Date.now()+15000;
      }finally {
        this.qqLoading=false;
      }
    })();
  }
  advance() {
    const queued=this.queue.shift();
    if(queued){
      this.current={...queued,started_at:Date.now(),play_id:crypto.randomUUID()};
      return;
    }
    if(!this.idleSuppressed&&this.qqNextIdle){
      const next=this.qqNextIdle;this.qqNextIdle=null;
      this.current={...next,started_at:Date.now(),play_id:crypto.randomUUID()};
      this.ensureQQIdle();
      return;
    }
    if(!this.idleSuppressed&&this.locals.length){
      this.current={...this.locals[this.idleIndex++%this.locals.length],idle:true,started_at:Date.now(),play_id:crypto.randomUUID()};
      return;
    }
    this.current=null;
    if(!this.idleSuppressed&&this.qqAutoIdle)this.ensureQQIdle();
  }
  state() {
    if(!this.current)this.advance();
    else if(this.qqAutoIdle&&!this.queue.length&&!this.qqNextIdle)this.ensureQQIdle();
    const notice=this.lastNotice&&(Date.now()-this.lastNotice.at<5000)?this.lastNotice.text:'';
    return {ok:true,current:this.publicSong(this.current),queue:this.queue.map(s=>this.publicSong(s)),max_queue:MAX_QUEUE,notice,paused:this.paused,volume:this.volume,error:this.errors};
  }
  async rate(user,kind='request',masked=false) {
    const key=String(user||'anonymous').slice(0,100);
    const limiter=kind==='skip'?(masked?this.maskedSkipLimiter:this.skipLimiter):(masked?this.maskedReqLimiter:this.reqLimiter);
    try {await limiter.consume(key);}catch {throw new Error(kind==='skip'?'切歌操作太快啦，请稍后再试':'点歌太快啦，请稍后再试');}
  }
  pruneCache() {
    try {
      const protectedFiles=new Set([this.current?.file,this.qqNextIdle?.file,...this.queue.map(s=>s.file)].filter(Boolean));
      const entries=fs.readdirSync(this.cache)
        .filter(f=>f.endsWith('.audio'))
        .map(f=>{
          const p=path.join(this.cache,f);
          try {const st=fs.statSync(p);return {p,size:st.size,mtime:st.mtimeMs};}catch {return null;}
        })
        .filter(Boolean)
        .sort((a,b)=>a.mtime-b.mtime);
      let total=entries.reduce((s,e)=>s+e.size,0);
      for(const e of entries) {
        if(total<=CACHE_MAX_BYTES)break;
        if(protectedFiles.has(e.p))continue;
        try {fs.unlinkSync(e.p);total-=e.size;}catch {}
        try {fs.unlinkSync(e.p+'.json');}catch {}
      }
    }catch {}
  }
  async cacheRemote(url,meta,signal) {
    const id=createHash('sha256').update(url).digest('hex').slice(0,24),file=path.join(this.cache,id+'.audio'),side=file+'.json';
    try {
      if(Date.now()-fs.statSync(file).mtimeMs<86400000){const obj=JSON.parse(fs.readFileSync(side));return {...meta,id,file,mime:obj.mime};}
    }catch {}
    const referer=url.includes('qq.com')?'https://y.qq.com/':'https://music.163.com/';
    const res=await publicFetch(url,{signal,headers:{'User-Agent':'Mozilla/5.0','Referer':referer}});
    const mime=(res.headers.get('content-type')||'').split(';')[0];
    if(!mime.startsWith('audio/')&&mime!=='application/octet-stream') {await res.body?.cancel();throw new Error('音源不是可播放音频');}
    if(Number(res.headers.get('content-length'))>80*1024*1024){await res.body?.cancel();throw new Error('音频超过 80MB 上限');}
    const temp=file+'.'+crypto.randomUUID()+'.tmp';let bytes=0;
    const timeout=setTimeout(()=>void res.body?.cancel().catch(()=>{}),30000);
    try {
      const out=fs.createWriteStream(temp,{flags:'wx'});
      async function* limited(){for await(const chunk of Readable.fromWeb(res.body)){bytes+=chunk.length;if(bytes>80*1024*1024)throw new Error('音频超过 80MB 上限');yield chunk;}}
      await pipeline(limited(),out);
      if(bytes<128)throw new Error('音频为空');
      fs.renameSync(temp,file);fs.writeFileSync(side,JSON.stringify({mime}));
      if(++this.cacheWrites%10===0)this.pruneCache();
    }catch(e){try{fs.unlinkSync(temp);}catch {}throw e;}finally {clearTimeout(timeout);}
    return {...meta,id,file,mime};
  }
  async resolveQQ(query,signal) {
    try {
      const sRes=await fetch(`${QQMUSIC_API}/search?`+new URLSearchParams({key:query,pageSize:'5',pageNo:'1'}),{signal});
      if(!sRes.ok)return {song:null,err:''};
      const sObj=await sRes.json();
      const list=sObj?.data?.list||[];
      let lastErr='';
      for(const item of list.slice(0,5)) {
        signal?.throwIfAborted();
        const mid=item.songmid;
        if(!mid)continue;
        const mediaId=item.media_mid||mid;
        const uRes=await fetch(`${QQMUSIC_API}/song/url?`+new URLSearchParams({id:mid,mediaId}),{signal});
        if(!uRes.ok)continue;
        const uObj=await uRes.json();
        if(uObj?.result===100&&uObj?.data) {
          const artist=(item.singer||[]).map(s=>s.name).filter(Boolean).join(' / ')||'未知歌手';
          const cover=item.albummid?`https://y.gtimg.cn/music/photo_new/T002R300x300M000${item.albummid}.jpg`:'';
          try {
            const cached=await this.cacheRemote(uObj.data,{title:item.songname||query,artist,platform:'qq',duration:Number(item.interval)||0,cover},signal);
            return {song:cached,err:''};
          }catch {}
        } else if(uObj?.errMsg) {
          lastErr=uObj.errMsg;
          if(lastErr.includes('Cookie')||lastErr.includes('未登录'))break;
        }
      }
      return {song:null,err:lastErr};
    }catch {
      return {song:null,err:''};
    }
  }
  async resolve(body,signal) {
    let query=String(body.query||body.title||'').trim().slice(0,160);
    if(!query)throw new Error('请输入歌名');
    if(this.resolver)return this.resolver(body);
    if(body.url)return this.cacheRemote(String(body.url),{title:String(body.title||query).slice(0,100),artist:String(body.artist||'外部音源').slice(0,80)},signal);
    let platform=String(body.platform||'').toLowerCase();
    const m=/^(qq|wy)\s+(.+)$/i.exec(query);
    if(m){platform=m[1].toLowerCase();query=m[2].trim();}
    this.scan();
    const normalize=s=>s.toLowerCase().replace(/[\s_-]/g,'');
    const local=this.locals.find(s=>normalize(s.title).includes(normalize(query))||normalize(query).includes(normalize(s.title)));
    if(local&&!platform)return {...local};
    let qqErr='';
    if(platform!=='wy') {
      const qq=await this.resolveQQ(query,signal);
      if(qq.song)return qq.song;
      qqErr=qq.err;
      if(platform==='qq')throw new Error(qqErr||'QQ音乐未找到可播放音源，请检查 QQ音乐 Cookie');
    }
    try {
      const res=await publicFetch('https://music.163.com/api/search/get/web?'+new URLSearchParams({s:query,type:'1',offset:'0',total:'true',limit:'5'}),{signal});
      const obj=await res.json();
      for(const song of (obj.result?.songs||[]).slice(0,5)) {
        signal?.throwIfAborted();
        try {
          return await this.cacheRemote(`https://music.163.com/song/media/outer/url?id=${Number(song.id)}.mp3`,{title:song.name,artist:(song.artists||[]).map(a=>a.name).join(' / '),platform:'wy'},signal);
        }catch {}
      }
    }catch {}
    throw new Error(qqErr||'未找到可播放音源，请先在导播台配置 QQ音乐 Cookie 或放入本地歌单');
  }
  async request(body) {
    const user=sanitizeNickname(body.user,'观众');
    const rawUid=body.user_id&&String(body.user_id)!=='0'?String(body.user_id):'';
    const masked=isMaskedIdentity(user,rawUid);
    const uid=String(rawUid||user).slice(0,100);
    const rawQuery=String(body.query||body.title||'').trim();
    if(rawQuery&&checkUnsafe(rawQuery).unsafe){this.setNotice('点歌未通过：包含不适合直播的内容');throw new Error('该点歌内容不适合直播间播放');}
    if(this.queue.length+this.pending>=MAX_QUEUE){this.setNotice(`歌单已满，最多排队 ${MAX_QUEUE} 首`);throw new Error(`歌单已满，最多排队 ${MAX_QUEUE} 首`);}
    try {await this.rate(uid,'request',masked);}catch(e){this.setNotice(e.message);throw e;}
    this.pending++;
    // Resolve network audio in parallel, then serialize queue insertion in strict arrival (FIFO) order.
    const resolvePromise=this.resolve(body,AbortSignal.timeout(16000)).then(song=>({song}),err=>({err}));
    const task=this.enqueueChain.then(async()=>{
      const out=await resolvePromise;
      if(out.err){this.setNotice(`点歌失败：${out.err.message}`);throw out.err;}
      const resolved=out.song;
      if(checkUnsafe(`${resolved.title||''} ${resolved.artist||''}`).unsafe){this.setNotice('点歌未通过：歌名不适合直播');throw new Error('该歌曲名称不适合直播间播放');}
      if(resolved.duration&&Number(resolved.duration)>MAX_DURATION_SEC){const msg=`单曲时长不能超过 ${Math.floor(MAX_DURATION_SEC/60)} 分钟哦`;this.setNotice(`点歌未通过：${msg}`);throw new Error(msg);}
      if(this.queue.length>=MAX_QUEUE){const msg=`歌单已满，最多排队 ${MAX_QUEUE} 首`;this.setNotice(msg);throw new Error(msg);}
      const perUserCap=masked?MAX_PER_USER_MASKED:MAX_PER_USER;
      const userQueued=this.queue.filter(s=>(s.user_id||s.user)===uid).length;
      if(userQueued>=perUserCap){const msg=`每位观众同时最多排队 ${perUserCap} 首，请等播完再点哦`;this.setNotice(msg);throw new Error(msg);}
      if(resolved.platform){
        const norm=s=>String(s||'').toLowerCase().replace(/\s+/g,'');
        const dup=[this.current,...this.queue].some(s=>s&&!s.idle&&(s.id===resolved.id||(norm(s.title)===norm(resolved.title)&&norm(s.artist)===norm(resolved.artist))));
        if(dup){this.setNotice('这首歌已经在播放或排队中啦');throw new Error('这首歌已经在播放或排队中啦');}
      }
      const song={...resolved,user,user_id:uid,masked};
      this.catalog.set(song.id,song);this.idleSuppressed=false;
      this.queue.push(song);let position=this.queue.length;
      if(!this.current||this.current.idle){this.advance();position=0;}
      this.setNotice(position===0?`即将播放：《${song.title}》`:`已入队 #${position}：《${song.title}》`);
      if(this.notify)void post(MAIN+'/api/event',{type:'music',user,text:song.title}).catch(()=>{this.errors='点歌已入队，主播播报服务暂不可用';});
      return {ok:true,song:this.publicSong(song),position};
    });
    this.enqueueChain=task.catch(()=>{});
    try {return await task;}finally {this.pending--;}
  }
  async skip(body={}) {
    const hasViewer=Boolean(body.user||body.user_id);
    const rawUid=body.user_id&&String(body.user_id)!=='0'?String(body.user_id):'';
    const masked=isMaskedIdentity(body.user,rawUid);
    const voter=String(rawUid||body.user||'').slice(0,100);
    if(hasViewer)await this.rate(voter,'skip',masked);
    if(body.play_id&&body.play_id!==this.current?.play_id)return this.state();
    if(hasViewer&&this.current&&!this.current.idle&&!body.failed){
      const owner=String(this.current.user_id||this.current.user||'');
      const isOwner=!masked&&!this.current.masked&&owner&&(voter===owner||String(body.user||'')===String(this.current.user||''));
      if(!isOwner){
        const pid=this.current.play_id||this.current.id;
        let voters=this.skipVotes.get(pid);
        if(!voters){voters=new Set();this.skipVotes.set(pid,voters);}
        // For masked viewers without real UID, count each distinct request (cooldown-gated) toward the 3-vote threshold
        voters.add(masked?`${voter}#${Date.now()}`:voter);
        if(voters.size<SKIP_VOTES_REQUIRED){
          this.setNotice(`切歌投票 ${voters.size}/${SKIP_VOTES_REQUIRED}（满 ${SKIP_VOTES_REQUIRED} 票切歌）`);
          return {...this.state(),voted:true,votes:voters.size,needed:SKIP_VOTES_REQUIRED};
        }
        this.skipVotes.delete(pid);
      }
    }
    if(body.failed&&this.current?.idle){
      if(this.current?.qqIdle){
        this.qqFailStreak=(this.qqFailStreak||0)+1;
        if(this.qqFailStreak>=5){this.idleSuppressed=true;this.errors='QQ推荐歌单连续播放失败，请检查 QQ音乐 Cookie';}
      } else {
        this.idleSuppressed=true;this.errors='本地歌单音频不可播放，请检查音频文件';
      }
    }
    this.advance();return this.state();
  }
  control(body) {
    if(body.paused!==undefined)this.paused=Boolean(body.paused);
    if(body.volume!==undefined){const v=Number(body.volume);if(!Number.isFinite(v))throw new Error('音量无效');this.volume=Math.max(0,Math.min(1,v));}
    if(body.clear)this.queue=[];
    return this.state();
  }
  stream(req,res,id) {
    const song=this.catalog.get(id);if(!song||!fs.existsSync(song.file))return send(res,404,{error:'音频不存在'});
    const size=fs.statSync(song.file).size,range=req.headers.range;
    let start=0,end=size-1,status=200;
    if(range) {
      const m=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!m||!m[1]&&!m[2]){res.writeHead(416,{'Content-Range':`bytes */${size}`});return res.end();}
      if(!m[1])start=Math.max(0,size-Number(m[2]));else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
      if(start>end||start>=size){res.writeHead(416,{'Content-Range':`bytes */${size}`});return res.end();}status=206;
    }
    const headers={'Content-Type':song.mime,'Content-Length':end-start+1,'Accept-Ranges':'bytes','Cache-Control':'public, max-age=86400'};
    if(status===206)headers['Content-Range']=`bytes ${start}-${end}/${size}`;
    res.writeHead(status,headers);const stream=fs.createReadStream(song.file,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  }
}
export function createServer(service=new MusicService()) {
  return http.createServer(async(req,res)=>{try {
    const url=new URL(req.url,'http://localhost'),route=url.pathname;
    if(req.method==='GET'&&route==='/api/music/state')return send(res,200,service.state());
    if(req.method==='GET'&&route==='/api/music/stream')return service.stream(req,res,url.searchParams.get('id'));
    if(req.method==='POST') {
      const body=await readJSON(req);
      if(route==='/api/music/request')return send(res,200,await service.request(body));
      if(route==='/api/music/skip')return send(res,200,await service.skip(body));
      if(route==='/api/music/control')return send(res,200,service.control(body));
    }
    send(res,404,{error:'not found'});
  }catch(e){send(res,400,{ok:false,error:e.message});}});
}
if(process.env.GOLDBACH_AUTORUN==='1'||(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))){
  const svc=new MusicService();
  createServer(svc).listen(Number(process.env.MUSIC_PORT||8793),'127.0.0.1',()=>{console.log('[music] ready (QQ推荐歌单自动空闲播放已启用)');svc.ensureQQIdle();});
  setInterval(()=>{fetch(`${QQMUSIC_API}/user/refresh`,{signal:AbortSignal.timeout(10000)}).catch(()=>{});},6*3600*1000).unref();
}
