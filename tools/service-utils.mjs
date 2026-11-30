import dns from 'node:dns/promises';
import net from 'node:net';
export async function readJSON(req) {
  let raw='';
  for await (const c of req) {raw+=c; if(Buffer.byteLength(raw)>32768) throw new Error('请求过大');}
  const data=JSON.parse(raw||'{}');
  if (!data || Array.isArray(data) || typeof data!=='object') throw new Error('需要 JSON 对象');
  return data;
}
export function send(res,code,obj) {res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
export async function post(url,data) {
  const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(url.includes('/api/music/')?19000:12000)});
  const obj=await res.json(); if(!res.ok) throw new Error(obj.error||'上游请求失败'); return obj;
}
function privateIP(ip) {
  if(net.isIP(ip)===6) return !/^[23]/.test(ip); // only public IPv6 unicast; mapped/local excluded
  const [a,b]=ip.split('.').map(Number);
  return a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127;
}
export async function publicFetch(input, options={}) {
  let url=new URL(input);
  for(let i=0;i<5;i++) {
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port&&!['80','443'].includes(url.port)) throw new Error('只支持公网音频 URL');
    const ips=await dns.lookup(url.hostname,{all:true});
    if(!ips.length||ips.some(x=>privateIP(x.address))) throw new Error('禁止访问内网音源');
    const res=await fetch(url,{...options,redirect:'manual',signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
    if([301,302,303,307,308].includes(res.status)) {await res.body?.cancel();url=new URL(res.headers.get('location'),url);continue;}
    if(!res.ok) {await res.body?.cancel();throw new Error('音源暂不可播');}return res;
  }
  throw new Error('音源重定向过多');
}
