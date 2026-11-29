import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {protocol,type Project} from '../server/model.js';

function project():Project {
  return {version:3,settings:{name:'test',width:513,height:385,minElevation:-100,maxElevation:500,contourStep:50,gridStep:100},resolutionX:513,resolutionY:385,cellSize:1,heights:new Float32Array(513*385),objects:[],nextId:1,hasTerrain:true,reference:null,layers:{},snap:false};
}
function edit(before:Project,x:number,y:number,value:number):Project {
  const after={...before,heights:protocol.forkHeights(before.heights)};
  after.heights[y*after.resolutionX+x]=value;
  protocol.markHeightBounds(after.heights,{x0:x,y0:y,x1:x,y1:y},after.resolutionX,after.resolutionY);
  return after;
}
function checkDelta(before:Project,after:Project){
  const delta=protocol.makeDelta(before,after);
  const full=protocol.makeDelta({...before,heights:before.heights.slice()},{...after,heights:after.heights.slice()});
  assert.deepEqual(delta,full);
  assert.deepEqual(delta?protocol.applyDelta(before,delta).heights:before.heights,after.heights);
}

test('known terrain chunks match full scans across multiple strokes, undo, forks and remote merges',()=>{
  const a=project(),b=edit(a,512,384,30),c=edit(b,128,127,40),d=edit(b,0,0,50);
  for(const [before,after] of [[a,b],[a,c],[c,a],[c,b],[c,d],[b,d]])checkDelta(before,after);
  const merged=protocol.applyDelta(c,protocol.makeDelta(b,d)!);checkDelta(a,merged);
  assert.equal(protocol.makeDelta(a,c)?.terrain?.length,2);
  const reverted=edit(c,128,127,0);checkDelta(b,reverted);
  assert.equal(protocol.makeDelta(b,reverted),null);
});

test('expired terrain lineage and imported arrays fall back to full comparison',()=>{
  const a=project();let b=edit(a,512,384,30);
  for(let i=0;i<140;i++)b=edit(b,i%120,0,i+1);
  checkDelta(a,b);checkDelta({...a,heights:a.heights.slice()},b);
});

test('known localized edits do not read unrelated terrain chunks',()=>{
  const a=project();let reads=0;
  a.heights=new Proxy(a.heights,{get(target,key){if(typeof key==='string'&&/^\d+$/.test(key))reads++;const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
  const b=edit(a,512,384,20);reads=0;
  assert.equal(protocol.makeDelta(a,b)?.terrain?.length,1);
  assert.ok(reads<=128*128,`Read ${reads} cells for a one-cell edge chunk`);
});

test('reference metadata and image changes still produce the same transport delta',()=>{
  const a=project();a.reference={src:'data:image/png;base64,'+'a'.repeat(1024*1024),x:0,y:0,width:10,height:10,opacity:.5};
  assert.equal(protocol.makeDelta(a,{...a,reference:{...a.reference}}),null);
  for(const reference of [null,{...a.reference,x:2},{...a.reference,src:'data:image/png;base64,YQ=='}]){
    const b={...a,reference};assert.deepEqual(protocol.makeDelta(a,b)?.values?.reference,reference);
  }
});

function waterSetup(){
  const context={globalThis:{} as Record<string,any>};runInNewContext(readFileSync('water-surface.js','utf8'),context);
  const model=new context.globalThis.WaterSurface();
  model.build=(o:any)=>{
    const x0=o.points[0].x,x1=x0+45,y0=20,y1=65,w=10,h=10;
    return {lake:o.kind==='lake',path:[{x:x0+5,y:25},{x:x1-5,y:25},{x:x1-5,y:60},{x:x0+5,y:60}],x0,y0,x1,y1,step:5,w,h,weight:Float32Array.from({length:w*h},(_,i)=>.1+(i%9)/10),segments:new Uint32Array(w*h),fractions:new Float32Array(w*h).fill(.3),level:0,levels:[]};
  };
  const state={settings:{width:200,height:100},resolutionX:201,resolutionY:101,heights:Float32Array.from({length:20301},(_,i)=>20+Math.sin(i)*10),objects:[{id:1,type:'water',kind:'lake',points:[{x:15,y:25}]},{id:2,type:'water',kind:'lake',points:[{x:45,y:25}]},{id:3,type:'water',kind:'river',points:[{x:100,y:25}]}]};
  return {model,state,raw:(x:number,y:number)=>state.heights[Math.round(y)*201+Math.round(x)]};
}

test('incremental water field is exactly equal to full evaluation, including overlapping lakes and rivers',()=>{
  const {model,state,raw}=waterSetup();let version=1;
  model.prepare(state,version,raw);const cached=model.field(state);
  for(const bounds of [{x0:190,y0:80,x1:195,y1:85},{x0:20,y0:25,x1:55,y1:35},{x0:105,y0:25,x1:115,y1:30}]){
    state.heights=state.heights.slice();
    for(let y=bounds.y0;y<=bounds.y1;y++)for(let x=bounds.x0;x<=bounds.x1;x++)state.heights[y*201+x]+=12;
    model.prepare(state,++version,raw,bounds);const partial=model.field(state,bounds);
    assert.equal(partial,cached);
    const full=waterSetup().model;full.prepare(state,version,raw);
    assert.deepEqual(Array.from(partial),Array.from(full.field(state)));
  }
  state.objects.splice(1,1);model.prepare(state,++version,raw);
  const full=waterSetup().model;full.prepare(state,version,raw);
  assert.deepEqual(Array.from(model.field(state)),Array.from(full.field(state)));
});

test('3D app updates and camera draw requests share a single render per animation frame',()=>{
  const context={window:{} as Record<string,any>,requestAnimationFrame:()=>1};
  runInNewContext(readFileSync('terrain-view.js','utf8'),context);
  const view=Object.create(context.window.TerrainView.prototype);let updates=0,draws=0;
  Object.assign(view,{active:true,keys:new Set(),lastTime:0,onUpdate:()=>{updates++;view.draw();},renderFrame:()=>{draws++;}});
  view.draw();view.requestUpdate();view.requestUpdate();view.animate(16);
  assert.equal(updates,1);assert.equal(draws,1);
  view.animate(32);assert.equal(draws,1);
  view.requestUpdate();view.draw();view.animate(48);assert.equal(draws,2);
  view.active=false;view.requestUpdate();view.animate(64);assert.equal(draws,2);
});
