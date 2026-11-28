import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function setup(lake:boolean){
  const context={globalThis:{} as Record<string,any>};
  runInNewContext(readFileSync('water-surface.js','utf8'),context);
  const model=new context.globalThis.WaterSurface();
  const path=[{x:0,y:50},{x:100,y:50}];
  const item={lake,path:lake?[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}]:path,x0:0,y0:0,x1:100,y1:100,step:10,w:11,h:11,weight:new Float32Array(121).fill(1),segments:new Uint32Array(121),fractions:Float32Array.from({length:121},(_,i)=>(i%11)/10)};
  model.build=()=>item;
  const state={settings:{width:100,height:100},resolutionX:101,resolutionY:101,heights:new Float32Array(10201),objects:[{id:1,type:'water',kind:lake?'lake':'river',points:path,width:20}]};
  return {model,state};
}

test('lake surface is flat without destroying the original pit',()=>{
  const {model,state}=setup(true),raw=(x:number,y:number)=>100-80*Math.exp(-((x-50)**2+(y-50)**2)/100);
  for(let y=0;y<=100;y++)for(let x=0;x<=100;x++)state.heights[y*101+x]=raw(x,y);
  const original=state.heights.slice();model.prepare(state,1,raw);
  assert.ok(Math.abs(model.apply(40,40,raw(40,40))-model.apply(60,60,raw(60,60)))<1e-6);
  assert.ok(model.field(state)[50*101+50]>95);assert.deepEqual(state.heights,original);
  state.objects=[];model.prepare(state,2,raw);assert.equal(model.field(state),state.heights);
});

test('river cross-section is level while longitudinal grade survives',()=>{
  const {model,state}=setup(false),raw=(x:number,y:number)=>x*.3+(y-50)**2;
  model.prepare(state,1,raw);
  assert.ok(Math.abs(model.apply(40,25,raw(40,25))-12)<1e-5);
  assert.ok(Math.abs(model.apply(40,75,raw(40,75))-12)<1e-5);
  assert.ok(model.apply(90,50,raw(90,50))-model.apply(10,50,raw(10,50))>23);
});
