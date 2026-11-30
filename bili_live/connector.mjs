import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateSync,brotliDecompressSync} from 'node:zlib';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {LRUCache} from 'lru-cache';
import {RateLimiterMemory} from 'rate-limiter-flexible';
import {readJSON,send,post} from '../tools/service-utils.mjs';
import {checkUnsafe,sanitizeNickname,isWaterDanmaku,safetyStats} from '../tools/safety.mjs';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const CONFIG=process.env.BILI_CONFIG||path.join(ROOT,'bili_config.json');
const MAIN=process.env.GOLDBACH_LOCAL_URL||'http://127.0.0.1:8787';
export function packet(op,body='',version=1) {
  const payload=Buffer.isBuffer(body)?body:Buffer.from(typeof body==='string'?body:JSON.stringify(body));
  const head=Buffer.alloc(16);head.writeUInt32BE(16+payload.length);head.writeUInt16BE(16,4);head.writeUInt16BE(version,6);head.writeUInt32BE(op,8);head.writeUInt32BE(1,12);
  return Buffer.concat([head,payload]);
}
export function unpack(input,depth=0) {
  if(depth>5) throw new Error('compression depth exceeded');
  const buf=Buffer.from(input),out=[];
  if(buf.length>8*1024*1024) throw new Error('packet too large');
  for(let offset=0;offset<buf.length;) {
    if(buf.length-offset<16) throw new Error('truncated header');
    const len=buf.readUInt32BE(offset),hl=buf.readUInt16BE(offset+4),version=buf.readUInt16BE(offset+6),op=buf.readUInt32BE(offset+8);
    if(hl<16||len<hl||offset+len>buf.length) throw new Error('invalid packet length');
    const body=buf.subarray(offset+hl,offset+len);
    if(version===2||version===3) out.push(...unpack((version===3?brotliDecompressSync:inflateSync)(body,{maxOutputLength:8*1024*1024}),depth+1));
    else if(op===5||op===8) {try {out.push({op,data:JSON.parse(body.toString())});} catch {throw new Error('invalid packet JSON');}}
    offset+=len;
  }
  return out;
}
export function parseEvent(obj) {
  const cmd=String(obj.cmd||'').split(':')[0],d=obj.data||{};
  if(cmd==='DANMU_MSG') {const rawUid=obj.info?.[2]?.[0];const uid=rawUid&&String(rawUid)!=='0'?String(rawUid):'';return {type:'chat',user:String(obj.info?.[2]?.[1]||'观众'),uid,text:String(obj.info?.[1]||'')};}
  if(cmd==='LIVE_OPEN_PLATFORM_DM') return {type:'chat',user:d.uname,uid:String(d.open_id||d.uid||''),text:d.msg};
  if(cmd==='SEND_GIFT'||cmd==='LIVE_OPEN_PLATFORM_SEND_GIFT') return {type:'gift',user:d.uname, text:`${d.giftName||d.gift_name||'礼物'} × ${d.num||d.gift_num||1}`};
  if(cmd==='INTERACT_WORD'&&Number(d.msg_type)===2) return {type:'follow',user:d.uname,text:''};
  if(cmd==='SUPER_CHAT_MESSAGE'||cmd==='LIVE_OPEN_PLATFORM_SUPER_CHAT') return {type:'sc',user:d.user_info?.uname||d.uname,text:d.message,price:d.price||d.rmb};
  return null;
}
// WBI signing used by current room endpoints; all primitives are native crypto.
export function signWBI(params,images,now=Math.floor(Date.now()/1000)) {
  const key=String(images.img_url).split('/').pop().split('.')[0]+String(images.sub_url).split('/').pop().split('.')[0];
  const order=[46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
  const mix=order.map(i=>key[i]||'').join('').slice(0,32),p={...params,wts:now};
  const query=Object.keys(p).sort().map(k=>`${encodeURIComponent(k)}=${encodeURIComponent(String(p[k]).replace(/[!'()*]/g,''))}`).join('&');
  return query+'&w_rid='+createHash('md5').update(query+mix).digest('hex');
}
export function signedHeaders(body,config, timestamp=Math.floor(Date.now()/1000),nonce=randomUUID()) {
  const headers={'x-bili-accesskeyid':String(config.access_key_id),'x-bili-content-md5':createHash('md5').update(body).digest('hex'),'x-bili-signature-method':'HMAC-SHA256','x-bili-signature-nonce':nonce,'x-bili-signature-version':'1.0','x-bili-timestamp':String(timestamp)};
  const canonical=Object.keys(headers).sort().map(k=>`${k}:${headers[k]}`).join('\n');
  return {...headers,Authorization:createHmac('sha256',config.access_key_secret).update(canonical).digest('hex'),'Content-Type':'application/json','Accept':'application/json'};
}
export class Connector {
  constructor() {
    this.config={mode:'room',room_id:'',sessdata:'',auth_code:'',app_id:'',access_key_id:'',access_key_secret:''};
    try {Object.assign(this.config,JSON.parse(fs.readFileSync(CONFIG)));}catch {}
    this.state={connected:false,connecting:false,counts:{chat:0,gift:0,follow:0,sc:0},filtered:{unsafe:0,water:0,rate:0,dup:0},error:'',retries:0};this.generation=0;this.wanted=false;this.timers=[];
    this.delivery=Promise.resolve();this.musicDelivery=Promise.resolve();this.pending=0;
    this.chatLimiter=new RateLimiterMemory({points:1,duration:20});
    this.recentChat=new LRUCache({max:200,ttl:15000});
  }
  status() {return {...this.state,safety:safetyStats(),mode:this.config.mode,room_id:this.config.room_id,configured:Object.fromEntries(['sessdata','auth_code','app_id','access_key_id','access_key_secret'].map(k=>[k,Boolean(this.config[k])]))};}
  async api(endpoint,body) {
    const raw=JSON.stringify(body);
    const res=await fetch('https://live-open.biliapi.com'+endpoint,{method:'POST',headers:signedHeaders(raw,this.config),body:raw,signal:AbortSignal.timeout(12000)});
    const obj=await res.json();if(!res.ok||obj.code!==0) throw new Error(`开放平台请求失败 (${obj.code??res.status})`);return obj.data;
  }
  async disconnect() {
    this.wanted=false;this.generation++;this.timers.forEach(clearInterval);this.timers=[];clearTimeout(this.retry);this.socket?.close();this.socket=null;
    this.state.connected=false;this.state.connecting=false;
    if(this.game) {const id=this.game;this.game=null;try {await this.api('/v2/app/end',{app_id:Number(this.config.app_id),game_id:id});}catch {}}
  }
  async connect(patch={}) {
    await this.disconnect();
    for(const k of Object.keys(this.config)) if(patch[k]!==undefined&&patch[k]!=='') this.config[k]=String(patch[k]).trim();
    if(!['room','open_live'].includes(this.config.mode)) throw new Error('连接模式无效');
    if(this.config.mode==='room'&&!/^\d+$/.test(this.config.room_id)) throw new Error('请输入直播间数字房间号');
    if(this.config.mode==='open_live'&&!/^\d+$/.test(this.config.app_id)) throw new Error('app_id 必须为数字');
    if(this.config.mode==='open_live'&&['auth_code','app_id','access_key_id','access_key_secret'].some(k=>!this.config[k])) throw new Error('请补齐开放平台参数');
    const temp=CONFIG+'.tmp';fs.writeFileSync(temp,JSON.stringify(this.config,null,2),{mode:0o600});fs.chmodSync(temp,0o600);fs.renameSync(temp,CONFIG);
    this.wanted=true;this.state.error='';this.state.retries=0;void this.open(this.generation);return this.status();
  }
  async open(gen) {
    if(!this.wanted||gen!==this.generation)return;
    this.state.connecting=true;
    try {
      let address,auth;
      if(this.config.mode==='open_live') {
        if(this.game) {try {await this.api('/v2/app/end',{app_id:Number(this.config.app_id),game_id:this.game});}catch {}this.game=null;}
        const d=await this.api('/v2/app/start',{code:this.config.auth_code,app_id:Number(this.config.app_id)});
        if(gen!==this.generation) {await this.api('/v2/app/end',{app_id:Number(this.config.app_id),game_id:d.game_info.game_id});return;}
        this.game=d.game_info.game_id;address=d.websocket_info.wss_link[0];auth=JSON.parse(d.websocket_info.auth_body);
        this.timers.push(setInterval(()=>{if(gen===this.generation)void this.api('/v2/app/heartbeat',{game_id:this.game}).catch(()=>{this.state.error='开放平台心跳失败';this.socket?.close();});},20000));
      } else {
        const headers={'User-Agent':'Mozilla/5.0','Referer':'https://live.bilibili.com/'};
        if(this.config.sessdata)headers.Cookie=`SESSDATA=${this.config.sessdata}`;
        const get=async (url,allowAnonymous=false)=>{const r=await fetch(url,{headers,signal:AbortSignal.timeout(12000)});const j=await r.json();if(j.code!==0&&!(allowAnonymous&&j.code===-101))throw new Error(`B站房间接口失败 (${j.code})`);return j.data;};
        const room=await get('https://api.live.bilibili.com/room/v1/Room/room_init?id='+this.config.room_id);
        const id=Number(room.room_id);
        let nav=null;
        try {nav=await get('https://api.bilibili.com/x/web-interface/nav',true);}catch {}
        let buvid='';
        try {buvid=(await get('https://api.bilibili.com/x/frontend/finger/spi')).b_3||'';}catch {}
        if(buvid)headers.Cookie=(headers.Cookie?headers.Cookie+'; ':'')+'buvid3='+buvid;
        const params={id:String(id),type:'0'};
        const d=await get('https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?'+(nav?.wbi_img?signWBI(params,nav.wbi_img):new URLSearchParams(params)));

        const host=d.host_list?.[0];if(!host||!host.host.endsWith('.bilibili.com'))throw new Error('B站未返回合法弹幕服务器');
        address=`wss://${host.host}:${host.wss_port||443}/sub`;
        const uid=Number(nav?.mid)||0;
        auth={uid,roomid:id,protover:3,platform:'web',type:2,key:d.token,buvid};
      }
      if(gen!==this.generation)return;
      const ws=new WebSocket(address);this.socket=ws;ws.binaryType='arraybuffer';
      const timeout=setTimeout(()=>ws.close(),15000);this.timers.push(timeout);
      let last=Date.now();
      ws.onopen=()=>{if(gen!==this.generation){ws.close();return;}ws.send(packet(7,auth));};
      ws.onmessage=e=>{
        if(gen!==this.generation)return;
        last=Date.now();
        try {for(const msg of unpack(e.data)) {
          if(msg.op===8) {if(Number(msg.data.code||0)!==0) {this.state.error='弹幕认证失败';ws.close();return;}clearTimeout(timeout);this.state.connected=true;this.state.connecting=false;this.state.retries=0;this.state.error='';}
          else {const event=parseEvent(msg.data);if(event)this.route(event);}
        }}catch {this.state.error='弹幕包解析失败';}
      };
      this.timers.push(setInterval(()=>{if(ws.readyState===WebSocket.OPEN){if(Date.now()-last>90000)ws.close();else ws.send(packet(2,'[object Object]'));}},30000));
      ws.onerror=()=>{this.state.error='弹幕连接失败';ws.close();};
      ws.onclose=()=>{if(gen===this.generation)this.reconnect(gen);};
    }catch {if(gen===this.generation){this.state.error='连接失败，请检查房间号、凭据或 B站接口限制';this.reconnect(gen);}}
  }
  reconnect(gen) {
    if(!this.wanted||gen!==this.generation)return;
    this.timers.forEach(clearInterval);this.timers=[];this.state.connected=false;this.state.connecting=true;
    this.state.retries++;clearTimeout(this.retry);this.retry=setTimeout(()=>this.open(gen),Math.min(60000,1000*2**Math.min(6,this.state.retries))+Math.random()*500);
  }
  route(event) {
    this.state.counts[event.type]=(this.state.counts[event.type]||0)+1;
    if(this.pending>=100){this.state.error='事件队列繁忙';return;}
    const safeUser=sanitizeNickname(event.user,'热心观众');
    const text=String(event.text||'').trim();
    const isSongCmd=event.type==='chat'&&(/^#?点歌\s+/.test(text)||/^#?切歌$/.test(text));
    if((event.type==='chat'||event.type==='sc')&&checkUnsafe(text).unsafe){
      this.state.filtered.unsafe++;
      return;
    }
    if(event.type==='chat'&&!isSongCmd){
      if(isWaterDanmaku(text)){this.state.filtered.water++;return;}
      const normKey=text.toLowerCase().replace(/\s+/g,'');
      if(this.recentChat.has(normKey)){this.state.filtered.dup++;return;}
      this.recentChat.set(normKey,true);
    }
    const cleanEvent={...event,user:safeUser,text};
    this.pending++;
    const lane=isSongCmd?'musicDelivery':'delivery';
    this[lane]=this[lane].then(async()=>{
      if(event.type==='chat'&&/^#?点歌\s+/.test(text)) await post(MAIN+'/api/music/request',{query:text.replace(/^#?点歌\s+/,''),user:safeUser,user_id:event.uid});
      else if(event.type==='chat'&&/^#?切歌$/.test(text)) await post(MAIN+'/api/music/skip',{user:safeUser,user_id:event.uid});
      else {
        if(event.type==='chat'){
          const key=String(event.uid||safeUser).slice(0,64);
          try {await this.chatLimiter.consume(key);}catch {this.state.filtered.rate++;return;}
        }
        await post(MAIN+'/api/event',{...cleanEvent,type:event.type==='sc'?'chat':event.type});
      }
    }).catch(()=>{this.state.error='本地事件投递失败或点歌请求被拒绝';}).finally(()=>this.pending--);
  }
}
export function createServer(connector=new Connector()) {
 return http.createServer(async(req,res)=>{try {
   const url=new URL(req.url,'http://localhost');
   if(req.method==='GET'&&url.pathname==='/api/bili/status')return send(res,200,connector.status());
   if(req.method==='POST'&&url.pathname==='/api/bili/connect')return send(res,200,await connector.connect(await readJSON(req)));
   if(req.method==='POST'&&url.pathname==='/api/bili/disconnect'){await connector.disconnect();return send(res,200,connector.status());}
   send(res,404,{error:'not found'});
 }catch {send(res,400,{ok:false,error:'连接参数无效，请检查配置'});}});
}
if(process.env.GOLDBACH_AUTORUN==='1'||(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))) {
 const connector=new Connector();
 if(connector.config.room_id || connector.config.mode==='open_live'&&connector.config.auth_code) void connector.connect().catch(()=>{});
 createServer(connector).listen(Number(process.env.BILI_PORT||8794),'127.0.0.1',()=>console.log('[bili] connector ready'));
 for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{void connector.disconnect().finally(()=>process.exit());});
}
