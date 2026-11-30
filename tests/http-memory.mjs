// Exercise the real HTTP request listener without opening sockets (sandbox disallows listen).
import {Readable,Writable} from 'node:stream';
export function request(server,url,body,headers={}) {
 return new Promise((resolve,reject)=>{
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);req.url=url;req.method=body===undefined?'GET':'POST';req.headers=headers;
  const chunks=[];
  const res=new Writable({write(c,e,done){chunks.push(Buffer.from(c));done();}});
  res.writeHead=(status,h)=>{res.statusCode=status;res.headers=h;return res;};
  res.on('error',reject);res.on('finish',()=>{const bytes=Buffer.concat(chunks);let data;try{data=JSON.parse(bytes.toString());}catch{}resolve({status:res.statusCode,data,bytes,headers:res.headers});});
  server.emit('request',req,res);
 });
}
