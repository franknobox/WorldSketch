import Fastify, {type FastifyReply} from 'fastify';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import type {ServerResponse} from 'node:http';
import {ApiError,protocol,type Delta} from './model.js';
import {ProjectStore} from './store.js';

export interface AppOptions {root:string;dataRoot:string;logger?:boolean;historyLimit?:number}
export async function createApp(options:AppOptions){
  const store=await new ProjectStore(path.resolve(options.dataRoot),options.historyLimit).open();
  const app=Fastify({logger:options.logger??false,bodyLimit:protocol.limits.projectBytes,requestTimeout:30000});
  const token=randomBytes(32).toString('hex'),clients=new Set<ServerResponse>();
  const authorized=(value:unknown)=>typeof value==='string'&&Buffer.byteLength(value)===token.length&&timingSafeEqual(Buffer.from(value),Buffer.from(token));
  app.addHook('onRequest',async(request,reply)=>{
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer');
    const host=request.headers.host||'';let hostname='';try{hostname=new URL('http://'+host).hostname;}catch{}
    if(!['localhost','127.0.0.1','[::1]'].includes(hostname))throw new ApiError(403,'仅允许本机访问');
    if(request.headers.origin&&request.headers.origin!==`http://${host}`)throw new ApiError(403,'禁止跨来源访问');
    if(request.url.startsWith('/api/')){
      reply.header('Cache-Control','no-store');
      if(!['/api/health','/api/session'].includes(request.url.split('?')[0])){
        const bearer=request.headers.authorization?.replace(/^Bearer /,''),cookie=/(?:^|;\s*)map_session=([a-f0-9]+)/.exec(request.headers.cookie||'')?.[1];
        if(!authorized(bearer)&&!authorized(cookie))throw new ApiError(401,'本地会话已失效，请重新连接');
      }
    }
  });
  app.setErrorHandler((error,request,reply)=>{
    const failure=error as {statusCode?:number;message?:string};
    const status=failure.statusCode&&failure.statusCode>=400?failure.statusCode:500;
    if(status===500)request.log.error(error);
    reply.code(status).send({error:status===500?'保存失败，原工程未被覆盖':failure.message,revision:store.revision});
  });
  app.get('/api/health',async()=>({service:'webtool-map-editor',version:1}));
  app.get('/api/session',async(_request,reply)=>{
    reply.header('Set-Cookie',`map_session=${token}; HttpOnly; SameSite=Strict; Path=/api`);
    return {service:'webtool-map-editor',serverId:store.serverId,revision:store.revision,hasProject:!!store.project,token};
  });
  app.get('/api/project',async()=>({serverId:store.serverId,revision:store.revision,project:store.project?protocol.encode(store.project):null}));
  app.get('/api/project/export',async()=>{
    if(!store.project)throw new ApiError(404,'尚未建立工程');return protocol.encode(store.project,true);
  });
  app.get<{Querystring:{since?:string}}>('/api/project/changes',async request=>{
    const since=Number(request.query.since);if(!Number.isSafeInteger(since)||since<0||since>store.revision)throw new ApiError(400,'版本号无效');
    return {serverId:store.serverId,...store.changesSince(since)};
  });
  function revisionOf(body:unknown):{baseRevision:number;clientId:string}{
    const input=body as Record<string,unknown>;
    if(!input||!Number.isSafeInteger(input.baseRevision)||Number(input.baseRevision)<0)throw new ApiError(400,'必须提供 baseRevision');
    if(typeof input.clientId!=='string'||!input.clientId.length||input.clientId.length>128)throw new ApiError(400,'必须提供 clientId');
    return {baseRevision:input.baseRevision as number,clientId:input.clientId};
  }
  app.put<{Body:{baseRevision:number;clientId:string;project:unknown}}>('/api/project',async request=>{
    const {baseRevision,clientId}=revisionOf(request.body);return store.commit(baseRevision,{replace:request.body.project},clientId);
  });
  app.patch<{Body:{baseRevision:number;clientId:string;delta:Delta}}>('/api/project',async request=>{
    const {baseRevision,clientId}=revisionOf(request.body);return store.commit(baseRevision,request.body.delta,clientId);
  });
  app.get('/api/history',async()=>({revisions:await store.history()}));
  app.post<{Body:{baseRevision:number;clientId:string;revision:number}}>('/api/project/restore',async request=>{
    const {baseRevision,clientId}=revisionOf(request.body);if(!Number.isSafeInteger(request.body.revision)||request.body.revision<=0)throw new ApiError(400,'备份版本号无效');
    return store.restore(baseRevision,request.body.revision,clientId);
  });
  app.get('/api/events',(request,reply)=>{
    reply.hijack();const raw=reply.raw;
    raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Content-Type-Options':'nosniff'});
    raw.write(`data: ${JSON.stringify({revision:store.revision,serverId:store.serverId})}\n\n`);clients.add(raw);
    const heartbeat=setInterval(()=>raw.write(': heartbeat\n\n'),15000);heartbeat.unref();
    request.raw.on('close',()=>{clearInterval(heartbeat);clients.delete(raw);});
  });
  store.on('change',event=>{const message=`data: ${JSON.stringify({...event,serverId:store.serverId})}\n\n`;for(const client of clients){if(client.writableLength>1024*1024){client.end();clients.delete(client);}else client.write(message);}});
  store.on('warning',message=>app.log.warn(message));
  app.addHook('preClose',async()=>{for(const client of clients)client.end();clients.clear();});
  app.addHook('onClose',async()=>{await store.close();});
  const publicFiles=new Set(['index.html','styles.css','script.js','terrain-view.js','adaptive-terrain.js','map-shapes.js','water-surface.js','coast-terrain.js','project-sync.js','editor-storage.js','shared/project-protocol.cjs']);
  const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.cjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.txt':'text/plain; charset=utf-8'};
  async function serve(relative:string,reply:FastifyReply){
    if(!publicFiles.has(relative)&&!/^vendor\/[A-Za-z0-9_./-]+$/.test(relative))throw new ApiError(404,'文件不存在');
    const target=path.resolve(options.root,relative),root=await fs.realpath(options.root);
    let real:string;try{real=await fs.realpath(target);}catch{throw new ApiError(404,'文件不存在');}
    if(!real.startsWith(root+path.sep)||relative.split(/[\\/]/).includes('..'))throw new ApiError(403,'文件路径无效');
    const bytes=await fs.readFile(real);reply.header('Cache-Control','no-cache').type(mime[path.extname(real)]||'text/plain; charset=utf-8').send(bytes);
  }
  app.get('/',async(_request,reply)=>serve('index.html',reply));
  app.get<{Params:{'*':string}}> ('/*',async(request,reply)=>serve(request.params['*'],reply));
  return {app,store};
}
