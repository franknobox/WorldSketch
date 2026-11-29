import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function setup(){
  const context={window:{} as Record<string,any>,THREE:{MathUtils:{clamp:(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v))}}};
  runInNewContext(readFileSync('terrain-view.js','utf8'),context);
  const view=Object.create(context.window.TerrainView.prototype);
  Object.assign(view,{width:2000,height:1000,nx:200,nz:100});
  const state={settings:{landMode:'outline'},objects:[{type:'land',points:[{x:100,y:0},{x:2000,y:0},{x:2000,y:1000},{x:100,y:1000}]}]};
  return {view,state};
}

test('coast smoothly tapers to sea level without a one-cell vertical drop',()=>{
  const {view,state}=setup();view.updateCoast(state,(x:number)=>x>=100);
  let previous=0;
  for(const x of [100,110,120,150,180,220,250]){
    const weight=view.coastWeightAt(x,500);
    assert.ok(weight>=previous&&weight>=0&&weight<=1);previous=weight;
  }
  assert.equal(view.coastWidth,50);
  assert.ok(view.coastWeightAt(110,500)>0&&view.coastWeightAt(110,500)<.5);
  assert.ok(view.coastWeightAt(130,500)>.5&&view.coastWeightAt(130,500)<1);
  assert.equal(view.coastWeightAt(150,500),1);
  assert.equal(view.coastWeightAt(250,500),1);
  assert.equal(view.coastWeightAt(500,0),0);
  assert.equal(view.coastWeightAt(500,1000),0);
  assert.equal(view.coastWeightAt(80,500),0);
});

test('coastal peak keeps its height outside the narrow transition',()=>{
  const {view,state}=setup();view.updateCoast(state,(x:number)=>x>=100);
  assert.equal(320*view.coastWeightAt(160,500),320);
  assert.equal(view.coastWeightAt(100,500),0);
  assert.equal(view.coastWidth,50);
});

test('shore transition remains 50 meters when map dimensions change',()=>{
  const {view,state}=setup();
  for(const size of [400,2000,10000]){
    Object.assign(view,{width:size,height:size,nx:224,nz:224});
    view.updateCoast(state,(x:number)=>x>=size*.25);
    assert.equal(view.coastWidth,50);
  }
});

test('coast cache and full-land mode retain their behavior',()=>{
  const {view,state}=setup();view.updateCoast(state,(x:number)=>x>=100);
  assert.equal(view.coastWeightAt(95,500),0);
  assert.equal(view.updateCoast(state,()=>true),false);
  state.settings.landMode='full';view.updateCoast(state,()=>false);
  assert.equal(view.coastWeightAt(0,500),1);
});

test('changing coast distance refreshes the cached transition',()=>{
  const {view,state}=setup();
  const settings=state.settings as typeof state.settings&{coastTransition?:number};
  view.updateCoast(state,(x:number)=>x>=100);const initial=view.coastWeightAt(140,500);
  settings.coastTransition=120;
  assert.equal(view.updateCoast(state,(x:number)=>x>=100),true);
  assert.equal(view.coastWidth,120);assert.ok(view.coastWeightAt(140,500)<initial);
  assert.equal(view.updateCoast(state,(x:number)=>x>=100),false);
  settings.coastTransition=20;view.updateCoast(state,(x:number)=>x>=100);
  assert.equal(view.coastWidth,20);assert.equal(view.coastWeightAt(140,500),1);
});
