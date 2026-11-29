import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../server/app.js';
import {ProjectStore} from '../server/store.js';
import {protocol,type Project} from '../server/model.js';

function project():Project {
  return {version:3,settings:{name:'测试',width:200,height:200,minElevation:-100,maxElevation:800,contourStep:20,gridStep:50,landMode:'full',mapAppearance:true},resolutionX:200,resolutionY:200,cellSize:1,heights:new Float32Array(40000).fill(12.34567),objects:[],nextId:1,hasTerrain:true,reference:null,layers:{},snap:false};
}
async function setup(t:TestContext) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'webtool-test-'));
  const {app,store}=await createApp({root:process.cwd(),dataRoot:dir});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  const headers={host:'127.0.0.1:4317',authorization:''};
  const session=(await app.inject({url:'/api/session',headers})).json();headers.authorization=`Bearer ${session.token}`;
  const send=(method:'GET'|'PUT'|'PATCH'|'POST',url:string,payload?:unknown)=>app.inject({method,url,headers:{...headers,'content-type':'application/json'},payload:payload===undefined?undefined:JSON.stringify(payload)});
  const commit=(baseRevision:number,delta:unknown)=>send('PATCH','/api/project',{baseRevision,clientId:'test',delta});
  return {app,store,dir,headers,send,commit};
}

test('float codec, edge chunks, metadata deltas and conflict detection',()=>{
  const p=project(),copy=protocol.decode(protocol.encode(p));assert.deepEqual(copy.heights,p.heights);
  const portable=protocol.decode(protocol.encode(p,true));assert.ok(Math.abs(portable.heights[0]-12.3)<.0001);
  const after={...p,heights:p.heights.slice()};after.heights[39999]=37;
  const delta=protocol.makeDelta(p,after)!;assert.equal(delta.terrain?.length,1);assert.equal(delta.terrain?.[0].width,72);
  assert.deepEqual(protocol.applyDelta(p,delta).heights,after.heights);
  assert.equal(protocol.makeDelta(p,p),null);
  assert.deepEqual(protocol.conflicts({settings:{name:'a'}},delta),[]);
  assert.deepEqual(protocol.conflicts(delta,delta),[]);
  assert.ok(protocol.conflicts({settings:{name:'a'}},{settings:{name:'b'}}).length);
});

test('save, incremental edit, concurrent revision guards, immutable blobs, restart',async t=>{
  const {store,dir,send,commit}=await setup(t),p=project();
  assert.equal((await commit(0,{replace:protocol.encode(p)})).statusCode,200);
  const blobs=await fs.readdir(path.join(dir,'blobs'));
  assert.equal((await commit(1,{settings:{name:'新名称'}})).statusCode,200);
  assert.deepEqual(await fs.readdir(path.join(dir,'blobs')),blobs);
  const results=await Promise.all([commit(2,{values:{snap:true}}),commit(2,{settings:{name:'另一方'}})]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  const next={...store.project!,heights:store.project!.heights.slice()};next.heights[39999]=25.123456;
  assert.equal((await commit(3,protocol.makeDelta(store.project!,next))).statusCode,200);
  const changes=(await send('GET','/api/project/changes?since=3')).json();assert.equal(changes.changes.length,1);
  assert.equal(changes.changes[0].delta.terrain.length,1);
  const exported=(await send('GET','/api/project/export')).json();assert.equal(exported.heightEncoding,'int16-decimeter-base64');
  await store.close();const reopened=await new ProjectStore(dir).open();
  assert.equal(reopened.revision,4);assert.deepEqual(reopened.project!.heights,next.heights);
  await reopened.close();
});

test('invalid requests never overwrite a valid revision',async t=>{
  const {store,commit}=await setup(t);await commit(0,{replace:protocol.encode(project())});
  for(const delta of [null, {terrain:[null]}, {terrain:[{x:1,y:0,width:128,height:128,data:''}]}, {objects:{upsert:[null]}}, {settings:{width:201}}, {settings:{unknown:5}}, {settings:{coastTransition:0}}, {settings:{coastTransition:1001}}, {settings:{coastTransition:'50'}}, {objects:{upsert:[{id:1,type:'poi',points:[]}]}}, {replace:{}}]) {
    const result=await commit(1,delta);
    assert.equal(result.statusCode,400,result.body);assert.equal(store.revision,1);
  }
});

test('coast distance syncs, exports and survives restart with legacy projects',async t=>{
  const {store,dir,send,commit}=await setup(t);
  assert.equal((await commit(0,{replace:protocol.encode(project())})).statusCode,200);
  assert.equal((await commit(1,{settings:{coastTransition:120}})).statusCode,200);
  assert.equal(store.project!.settings.coastTransition,120);
  assert.equal((await send('GET','/api/project/export')).json().settings.coastTransition,120);
  const changes=(await send('GET','/api/project/changes?since=1')).json();assert.equal(changes.changes[0].delta.settings.coastTransition,120);
  await store.close();const reopened=await new ProjectStore(dir).open();
  try{assert.equal(reopened.project!.settings.coastTransition,120);}finally{await reopened.close();}
});

test('same-origin authorization and static file boundary',async t=>{
  const {app,headers}=await setup(t);
  assert.equal((await app.inject({url:'/api/project',headers:{host:headers.host}})).statusCode,401);
  assert.equal((await app.inject({url:'/api/session',headers:{host:headers.host,origin:'http://malicious.invalid'}})).statusCode,403);
  assert.equal((await app.inject({url:'/api/session',headers:{host:'malicious.invalid'}})).statusCode,403);
  for(const url of ['/.data/HEAD.json','/server/model.ts','/package.json','/node_modules/fastify/package.json'])assert.equal((await app.inject({url,headers})).statusCode,404);
  assert.equal((await app.inject({url:'/project-sync.js',headers})).statusCode,200);
});

test('bounded history, restoration and process lock',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'webtool-history-'));const store=await new ProjectStore(dir,2).open();
  t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});
  await assert.rejects(()=>new ProjectStore(dir).open());
  await store.commit(0,{replace:protocol.encode(project())},'test');
  await store.commit(1,{settings:{name:'二'}},'test');await store.commit(2,{settings:{name:'三'}},'test');
  assert.deepEqual((await store.history()).map(r=>r.revision),[3,2]);
  await store.restore(3,2,'restore');assert.equal(store.revision,4);assert.equal(store.project!.settings.name,'二');
});

test('SSE announces durable revisions and closes cleanly',async t=>{
  const {app,commit}=await setup(t);const url=await app.listen({host:'127.0.0.1',port:0});
  const session=await fetch(url+'/api/session').then(r=>r.json()) as {token:string};
  const controller=new AbortController();
  const response=await fetch(url+'/api/events',{headers:{authorization:'Bearer '+session.token},signal:controller.signal});
  const reader=response.body!.getReader();await reader.read();
  await commit(0,{replace:protocol.encode(project())});
  const event=new TextDecoder().decode((await reader.read()).value);assert.match(event,/"revision":1/);
  controller.abort();await reader.cancel().catch(()=>{});
});

test('reference images are separate resources and corruption is not silently reset',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'webtool-resource-'));let store=await new ProjectStore(dir).open();
  t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});
  const p=project();p.reference={src:'data:image/png;base64,aGVsbG8=',x:0,y:0,width:200,height:100,opacity:.5};
  await store.commit(0,{replace:protocol.encode(p)},'test');await store.close();
  store=await new ProjectStore(dir).open();assert.deepEqual(store.project!.reference,p.reference);
  const head=JSON.parse(await fs.readFile(path.join(dir,'HEAD.json'),'utf8'));
  const manifest=JSON.parse(await fs.readFile(path.join(dir,'history',head.file),'utf8'));
  assert.equal(manifest.metadata.reference.src,undefined);assert.ok(manifest.referenceBlob);
  await store.close();await fs.writeFile(path.join(dir,'blobs',manifest.referenceBlob+'.blob'),'corrupt');
  await assert.rejects(()=>new ProjectStore(dir).open(),/校验失败/);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'HEAD.json'),'utf8')),head);
});

test('metadata saves reuse the reference blob and never copy its source into manifests',async t=>{
  const {store,dir,commit}=await setup(t),p=project();
  p.reference={src:'data:image/png;base64,aGVsbG8=',x:0,y:0,width:200,height:100,opacity:.5};
  await commit(0,{replace:protocol.encode(p)});
  const readManifest=async()=>{const head=JSON.parse(await fs.readFile(path.join(dir,'HEAD.json'),'utf8'));return JSON.parse(await fs.readFile(path.join(dir,'history',head.file),'utf8'));};
  const initial=await readManifest(),blobs=await fs.readdir(path.join(dir,'blobs'));
  await commit(1,{settings:{name:'renamed'}});
  const saved=await readManifest();assert.equal(saved.referenceBlob,initial.referenceBlob);assert.equal(saved.metadata.reference.src,undefined);
  assert.deepEqual(await fs.readdir(path.join(dir,'blobs')),blobs);assert.equal(store.project!.reference!.src,p.reference.src);
  await store.close();const reopened=await new ProjectStore(dir).open();
  try{assert.deepEqual(reopened.project!.reference,p.reference);}finally{await reopened.close();}
});
