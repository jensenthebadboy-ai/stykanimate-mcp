import {createServer} from 'node:http';
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, rename, rm, stat} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const MAX_BODY = 5 * 1024 * 1024;
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 100 * 1024 * 1024);
const MAX_UPLOADS = Number(process.env.MAX_CONCURRENT_UPLOADS || 2);
const MAX_SESSIONS = 5;
const sessions = new Map();
let activeUploads = 0;
const ALLOWED_EXTENSIONS = new Set(['.mp3','.wav','.ogg','.m4a','.png','.jpg','.jpeg','.webp','.styk','.piv','.stk']);

function authorized(req, secret) {
  const parts = String(req.headers.authorization || '').split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) return false;
  const supplied = Buffer.from(parts[1]), expected = Buffer.from(secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
async function readJson(req) {
  let size=0; const chunks=[];
  for await (const chunk of req) { size+=chunk.length; if(size>MAX_BODY) throw Object.assign(new Error('Request body too large'),{status:413}); chunks.push(chunk); }
  if(!size) return undefined;
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('Invalid JSON body'),{status:400});}
}
function sendJson(res,status,value) {
  if(res.headersSent) return res.end();
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(value));
}
const uploadPage = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; script-src &apos;unsafe-inline&apos;; connect-src &apos;self&apos;; form-action &apos;none&apos;; base-uri &apos;none&apos;; frame-ancestors &apos;none&apos;"><title>StykAnimate upload</title><style>*{box-sizing:border-box}body{font:16px system-ui;background:#f4f6f8;color:#18212b;margin:0;padding:22px}main{max-width:520px;margin:5vh auto;background:white;padding:24px;border-radius:18px;box-shadow:0 8px 30px #15202b12}h1{font-size:1.45rem}p{color:#526170;line-height:1.5}label{display:block;font-weight:600;margin:18px 0 8px}input,button{font:inherit;width:100%;padding:13px;border:1px solid #cbd3dc;border-radius:10px}button{margin-top:18px;background:#18212b;color:white;border:0;font-weight:700}button:disabled{opacity:.55}small{display:block;color:#657384;margin-top:12px}progress{width:100%;height:12px;margin-top:18px}#status{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:14px;font-weight:600}</style></head><body><main><h1>Upload to StykAnimate</h1><p>Choose a voiceover, image, or StykAnimate/Pivot project file. Files are private and saved to your service storage.</p><label for="token">Upload access token</label><input id="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste your Railway MCP token"><label for="file">Choose file (maximum 100 MB)</label><input id="file" type="file" accept=".mp3,.wav,.ogg,.m4a,.png,.jpg,.jpeg,.webp,.styk,.piv,.stk,audio/*,image/*"><button id="send">Upload file</button><progress id="progress" value="0" max="100" hidden></progress><div id="status" role="status" aria-live="polite"></div><small>Use HTTPS. The token stays in this page memory and is not saved in browser storage. Do not share it.</small></main><script>const token=document.getElementById("token"),file=document.getElementById("file"),send=document.getElementById("send"),progress=document.getElementById("progress"),status=document.getElementById("status");send.addEventListener("click",async()=>{const f=file.files[0],t=token.value.trim();if(!f){status.textContent="Choose a file first.";return}if(!t){status.textContent="Enter your upload access token.";return}if(f.size>100*1024*1024){status.textContent="File is larger than 100 MB.";return}send.disabled=true;progress.hidden=false;progress.value=0;status.textContent="Uploading…";try{const response=await fetch("/upload?name="+encodeURIComponent(f.name),{method:"POST",headers:{Authorization:"Bearer "+t,"Content-Type":"application/octet-stream"},body:f});const result=await response.json();if(!response.ok)throw new Error(result.error||"Upload failed");progress.value=100;status.textContent="Upload complete.\\nFile ID: "+result.id+"\\nUse this relative path in StykAnimate: "+result.path}catch(e){status.textContent="Upload failed: "+e.message}finally{send.disabled=false}});</script></body></html>';

function validateHeader(ext,header) {
  if(!header.length) return false;
  if(['.styk','.piv','.stk'].includes(ext)) return true;
  if(ext==='.jpg'||ext==='.jpeg') return header.length>=3&&header[0]===0xff&&header[1]===0xd8&&header[2]===0xff;
  if(ext==='.png') return header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(ext==='.webp') return header.length>=12&&header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WEBP';
  if(ext==='.wav') return header.length>=12&&header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WAVE';
  if(ext==='.ogg') return header.toString('ascii',0,4)==='OggS';
  if(ext==='.m4a') return header.length>=8&&header.toString('ascii',4,8)==='ftyp';
  if(ext==='.mp3') return header.toString('ascii',0,3)==='ID3'||(header.length>=2&&header[0]===0xff&&(header[1]&0xe0)===0xe0);
  return false;
}
export function createDownloadUrl(filePath) {
  const root=path.resolve(process.env.STYK_OUTPUT_DIR||process.cwd()), absolute=path.resolve(filePath), relative=path.relative(root,absolute);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)) throw new Error('Downloads must be saved inside STYK_OUTPUT_DIR.');
  const expires=Math.floor(Date.now()/1000)+20*60, signature=createHmac('sha256',process.env.MCP_AUTH_TOKEN).update(relative+':'+expires).digest('hex');
  let base=process.env.PUBLIC_BASE_URL||process.env.RAILWAY_PUBLIC_DOMAIN||'';
  if(base&&!base.startsWith('https://')&&!base.startsWith('http://')) base='https://'+base;
  if(!base) return undefined;
  if(base.endsWith('/')) base=base.slice(0,-1);
  return base+'/files/'+relative.split(path.sep).map(encodeURIComponent).join('/')+'?expires='+expires+'&sig='+signature;
}
export async function startHttpMcp(createMcpServer) {
  const secret=process.env.MCP_AUTH_TOKEN;
  if(!secret||secret.length<32) throw new Error('MCP_AUTH_TOKEN is required and must contain at least 32 characters.');
  if(!Number.isSafeInteger(MAX_UPLOAD_BYTES)||MAX_UPLOAD_BYTES<1||MAX_UPLOAD_BYTES>500*1024*1024) throw new Error('MAX_UPLOAD_BYTES must be between 1 and 524288000.');
  if(!Number.isSafeInteger(MAX_UPLOADS)||MAX_UPLOADS<1||MAX_UPLOADS>5) throw new Error('MAX_CONCURRENT_UPLOADS must be between 1 and 5.');
  const outputRoot=path.resolve(process.env.STYK_OUTPUT_DIR||process.cwd()), uploadRoot=path.join(outputRoot,'uploads');
  await mkdir(uploadRoot,{recursive:true});
  const httpServer=createServer(async(req,res)=>{
    const url=new URL(req.url||'/','http://localhost');
    if(req.method==='GET'&&url.pathname==='/healthz') return sendJson(res,200,{ok:true,service:'stykanimate-mcp'});
    if(url.pathname==='/upload'&&req.method==='GET') {
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY'});
      return res.end(uploadPage);
    }
    if(url.pathname==='/upload') {
      if(req.method!=='POST'){res.setHeader('allow','GET, POST');return sendJson(res,405,{error:'Method not allowed'});}
      if(!authorized(req,secret)) return sendJson(res,401,{error:'Unauthorized'});
      if(req.headers['content-type']!=='application/octet-stream') return sendJson(res,415,{error:'Upload must use application/octet-stream'});
      if(activeUploads>=MAX_UPLOADS) return sendJson(res,429,{error:'Upload capacity is busy. Try again shortly.'});
      const declared=Number(req.headers['content-length']);
      if(Number.isFinite(declared)&&declared>MAX_UPLOAD_BYTES) return sendJson(res,413,{error:'File exceeds the configured upload limit.'});
      const rawName=url.searchParams.get('name')||'upload.bin';
      const originalName=path.basename(rawName.split(String.fromCharCode(92)).join('/')).replace(/[^a-zA-Z0-9._ -]/g,'_').slice(0,100)||'upload.bin';
      const ext=path.extname(originalName).toLowerCase();
      if(!ALLOWED_EXTENSIONS.has(ext)) return sendJson(res,415,{error:'Unsupported file type. Allowed: MP3, WAV, OGG, M4A, PNG, JPG, WEBP, STYK, PIV and STK.'});
      const id=randomUUID(), finalName=id+ext, tempPath=path.join(uploadRoot,id+'.part'), finalPath=path.join(uploadRoot,finalName);
      activeUploads++;
      let total=0,header=Buffer.alloc(0),validated=false;
      const limiter=new Transform({transform(chunk,encoding,callback){
        total+=chunk.length;
        if(total>MAX_UPLOAD_BYTES) return callback(Object.assign(new Error('File exceeds the configured upload limit.'),{status:413}));
        if(!validated&&header.length<16){header=Buffer.concat([header,chunk.subarray(0,16-header.length)]);if(header.length>=16){if(!validateHeader(ext,header)) return callback(Object.assign(new Error('File content does not match its extension.'),{status:415}));validated=true;}}
        callback(null,chunk);
      },flush(callback){if(!validated){if(!validateHeader(ext,header)) return callback(Object.assign(new Error('File content does not match its extension.'),{status:415}));validated=true;}callback();}});
      try {
        await pipeline(req,limiter,createWriteStream(tempPath,{flags:'wx',mode:0o600}));
        if(!total||!validated) throw Object.assign(new Error('Empty or invalid file.'),{status:415});
        await rename(tempPath,finalPath);
        return sendJson(res,201,{ok:true,id,path:'uploads/'+finalName,name:originalName,size:total});
      } catch(error) {
        await rm(tempPath,{force:true}).catch(()=>{});
        if(!res.headersSent) return sendJson(res,error.status||400,{error:error.status?error.message:'Upload was interrupted or could not be saved.'});
        res.destroy();
      } finally {activeUploads--;}
      return;
    }
    if(url.pathname.startsWith('/files/')) {
      if(req.method!=='GET') return sendJson(res,405,{error:'Method not allowed'});
      try {
        const relative=url.pathname.slice('/files/').split('/').map(decodeURIComponent).join(path.sep),target=path.resolve(outputRoot,relative),rel=path.relative(outputRoot,target);
        const expires=Number(url.searchParams.get('expires')),supplied=url.searchParams.get('sig')||'';
        const expected=createHmac('sha256',secret).update(rel+':'+expires).digest('hex'),a=Buffer.from(supplied),b=Buffer.from(expected);
        if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!Number.isSafeInteger(expires)||expires<Math.floor(Date.now()/1000)||expires>Math.floor(Date.now()/1000)+25*60||a.length!==b.length||!timingSafeEqual(a,b)) return sendJson(res,403,{error:'Invalid or expired download link'});
        const info=await stat(target);if(!info.isFile()) return sendJson(res,404,{error:'File not found'});
        const name=path.basename(target).replaceAll('"','_').replaceAll(String.fromCharCode(13),'_').replaceAll(String.fromCharCode(10),'_');
        const type=name.endsWith('.mp4')?'video/mp4':name.endsWith('.webm')?'video/webm':name.endsWith('.gif')?'image/gif':'application/octet-stream';
        res.writeHead(200,{'content-type':type,'content-length':info.size,'content-disposition':'attachment; filename="'+name+'"','cache-control':'private, no-store','x-content-type-options':'nosniff'});
        createReadStream(target).pipe(res);
      } catch {return sendJson(res,404,{error:'File not found'});}
      return;
    }
    if(url.pathname!=='/mcp') return sendJson(res,404,{error:'Not found'});
    if(!['GET','POST','DELETE'].includes(req.method||'')){res.setHeader('allow','GET, POST, DELETE');return sendJson(res,405,{error:'Method not allowed'});}
    if(!authorized(req,secret)) return sendJson(res,401,{error:'Unauthorized'});
    try {
      let body;
      if(req.method==='POST'){if(!String(req.headers['content-type']||'').toLowerCase().includes('application/json')) return sendJson(res,415,{error:'Content-Type must be application/json'});body=await readJson(req);}
      const sid=req.headers['mcp-session-id'],entry=sid?sessions.get(String(sid)):undefined;
      if(!entry&&!sid&&req.method==='POST'&&body?.method==='initialize'){
        if(sessions.size>=MAX_SESSIONS) return sendJson(res,503,{error:'Too many active MCP sessions'});
        const mcpServer=await createMcpServer();let newEntry;
        const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>randomUUID(),onsessioninitialized:id=>sessions.set(id,newEntry)});
        newEntry={transport,mcpServer,lastActive:Date.now()};
        transport.onclose=()=>{if(transport.sessionId)sessions.delete(transport.sessionId);void mcpServer.close().catch(error=>console.error('[stykanimate-mcp] MCP close:',error?.message||error));};
        await mcpServer.connect(transport);await transport.handleRequest(req,res,body);if(transport.sessionId)sessions.set(transport.sessionId,newEntry);return;
      }
      if(!entry) return sendJson(res,sid?404:400,{error:sid?'Unknown MCP session':'Initialize an MCP session first'});
      entry.lastActive=Date.now();await entry.transport.handleRequest(req,res,body);
    } catch(error){console.error('[stykanimate-mcp] HTTP request failed:',error?.message||error);sendJson(res,error.status||500,{error:error.status?error.message:'Internal server error'});}
  });
  const port=Number(process.env.PORT||8080);
  await new Promise((resolve,reject)=>{httpServer.once('error',reject);httpServer.listen(port,'0.0.0.0',resolve);});
  console.error('[stykanimate-mcp] Authenticated HTTP listening on 0.0.0.0:'+port+'/mcp (uploads: '+MAX_UPLOAD_BYTES+' bytes max)');
  return httpServer;
}
