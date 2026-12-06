/* Shared map validation and transport; the JSON download format stays unchanged. */
((root) => {
  const CHUNK_SIZE = 128;
  const limits={terrainAxis:4096,minElevation:-1000,maxElevation:3000,referenceBytes:20*1024*1024,projectBytes:128*1024*1024};
  const fields = ["settings", "resolutionX", "resolutionY", "cellSize", "objects", "nextId", "hasTerrain", "reference", "layers", "snap"];
  const values = ["nextId", "hasTerrain", "reference", "layers", "snap"];
  const clone = value => structuredClone(value);
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const equalReference=(a,b)=>a===b||!!a&&!!b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>key==='src'?a[key]===b[key]:equal(a[key],b[key]));
  // Keep only bounded change metadata, never strong references to terrain snapshots.
  const heightIds=new WeakMap(),heightChanges=new Map();let nextHeightId=1;
  function heightId(array){
    let id=heightIds.get(array);
    if(!heightChanges.has(id)){
      id=nextHeightId++;heightIds.set(array,id);heightChanges.set(id,{parent:null,chunks:new Set()});
      if(heightChanges.size>128)heightChanges.delete(heightChanges.keys().next().value);
    }return id;
  }
  function forkHeights(source){
    const parent=heightId(source),copy=source.slice(),id=heightId(copy);heightChanges.get(id).parent=parent;return copy;
  }
  function markHeightBounds(array,bounds,w,h){
    const change=heightChanges.get(heightIds.get(array));if(!change)return;
    const x0=Math.max(0,Math.floor(bounds.x0/CHUNK_SIZE)),y0=Math.max(0,Math.floor(bounds.y0/CHUNK_SIZE));
    const x1=Math.min(Math.ceil(w/CHUNK_SIZE)-1,Math.floor(bounds.x1/CHUNK_SIZE)),y1=Math.min(Math.ceil(h/CHUNK_SIZE)-1,Math.floor(bounds.y1/CHUNK_SIZE));
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)change.chunks.add(`${x*CHUNK_SIZE}:${y*CHUNK_SIZE}`);
  }
  function changedHeightChunks(before,after){
    let left=typeof before==='number'?before:heightIds.get(before),right=typeof after==='number'?after:heightIds.get(after);
    if(!heightChanges.has(left)||!heightChanges.has(right))return null;
    const ancestors=new Set();
    for(let id=left;heightChanges.has(id);id=heightChanges.get(id).parent)ancestors.add(id);
    const chunks=new Set();
    while(!ancestors.has(right)){
      const change=heightChanges.get(right);if(!change)return null;
      for(const chunk of change.chunks)chunks.add(chunk);right=change.parent;
    }
    while(left!==right){const change=heightChanges.get(left);for(const chunk of change.chunks)chunks.add(chunk);left=change.parent;}
    return chunks;
  }
  const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
  const validId=v=>Number.isSafeInteger(v)&&v>0;
  function requireValue(ok,message){if(!ok)throw new Error(message);}
  function validateSettings(s){
    requireValue(record(s)&&typeof s.name==='string'&&finite(s.width,200,10000)&&finite(s.height,200,10000),'地图尺寸无效');
    requireValue(finite(s.minElevation,limits.minElevation,0)&&finite(s.maxElevation,1,limits.maxElevation)&&finite(s.contourStep,5,1e6)&&finite(s.gridStep,10,1e6),'地形设置无效');
    if(s.coastTransition!==undefined)requireValue(finite(s.coastTransition,1,1000),'海岸过渡距离应在 1—1000 m 之间');
    if(s.coastConstraint!==undefined)requireValue(typeof s.coastConstraint==='boolean','海岸约束设置无效');
  }
  function validateHeights(heights){for(const value of heights)requireValue(finite(value,limits.minElevation,limits.maxElevation),'地形包含无效海拔');}
  function validateObject(o){
    requireValue(record(o)&&validId(o.id)&&['land','region','water','road','building','route','poi','label','freehand'].includes(o.type),'对象类型或 ID 无效');
    const closed=['land','region','building'].includes(o.type)||(o.type==='water'&&o.kind==='lake');
    requireValue(Array.isArray(o.points)&&o.points.length>=(closed?3:['road','route','water','freehand'].includes(o.type)?2:1),'对象控制点不足');
    for(const p of o.points)requireValue(record(p)&&finite(p.x,-1e7,1e7)&&finite(p.y,-1e7,1e7),'对象坐标无效');
    if(o.width!==undefined)requireValue(finite(o.width,.0001,1e7),'对象线宽无效');
    if(o.angle!==undefined)requireValue(finite(o.angle,-1e9,1e9),'对象旋转无效');
    if(o.opacity!==undefined)requireValue(finite(o.opacity,0,1),'对象透明度无效');
    if(o.buildingHeight!==undefined)requireValue(finite(o.buildingHeight,0,10000),'建筑高度无效');
    if(o.hidden!==undefined)requireValue(typeof o.hidden==='boolean','对象可见性无效');
  }
  function validateReference(r){
    if(r===null)return;
    requireValue(record(r)&&typeof r.src==='string','参考图格式无效');
    requireValue(r.src.length<=Math.ceil(limits.referenceBytes/3)*4+32,'参考图超过 20 MB');
    const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(r.src);
    requireValue(match&&match[2].length%4===0&&match[2].length/4*3-(match[2].endsWith('==')?2:match[2].endsWith('=')?1:0)<=limits.referenceBytes,'参考图格式或大小无效');
    requireValue(finite(r.x,-1e7,1e7)&&finite(r.y,-1e7,1e7)&&finite(r.width,.0001,1e7)&&finite(r.height,.0001,1e7)&&finite(r.opacity,0,1),'参考图参数无效');
  }
  function validateProject(p,checkAllHeights=true){
    requireValue(record(p),'工程格式无效');validateSettings(p.settings);
    const s=p.settings,cell=Math.max(1,Math.ceil(Math.max(s.width,s.height)/limits.terrainAxis));
    requireValue(p.cellSize===cell&&p.resolutionX===Math.ceil(s.width/cell)&&p.resolutionY===Math.ceil(s.height/cell),'地形分辨率与地图尺寸不匹配');
    requireValue(p.heights instanceof Float32Array&&p.heights.length===p.resolutionX*p.resolutionY,'地形数据长度不匹配');
    if(checkAllHeights)validateHeights(p.heights);
    requireValue(Array.isArray(p.objects)&&p.objects.length<=100000,'对象列表无效');
    const ids=new Set();for(const o of p.objects){validateObject(o);requireValue(!ids.has(o.id),'对象 ID 重复');ids.add(o.id);}
    requireValue(validId(p.nextId)&&p.objects.every(o=>o.id<p.nextId),'下一个对象 ID 无效');
    requireValue(typeof p.snap==='boolean'&&typeof p.hasTerrain==='boolean'&&record(p.layers),'工程状态无效');
    for(const v of Object.values(p.layers))requireValue(typeof v==='boolean','图层状态无效');
    validateReference(p.reference);
  }
  function captureTerrain(state,previous){
    const w=state.resolutionX,h=state.resolutionY,token=heightId(state.heights);
    const sameGrid=previous&&previous.width===w&&previous.height===h;
    const known=sameGrid?changedHeightChunks(previous.token,token):null,tiles=sameGrid?previous.tiles.slice():[];
    let index=0;
    for(let y=0;y<h;y+=CHUNK_SIZE)for(let x=0;x<w;x+=CHUNK_SIZE){
      const old=sameGrid?tiles[index]:null,width=Math.min(CHUNK_SIZE,w-x),height=Math.min(CHUNK_SIZE,h-y);
      if(!old||!known||known.has(`${x}:${y}`)){
        let different=!old;
        for(let row=0;row<height&&!different;row++)for(let col=0;col<width;col++)if(old.cells[row*width+col]!==state.heights[(y+row)*w+x+col]){different=true;break;}
        if(different){const cells=new Float32Array(width*height);for(let row=0;row<height;row++)cells.set(state.heights.subarray((y+row)*w+x,(y+row)*w+x+width),row*width);tiles[index]={x,y,width,height,cells};}
      }index++;
    }
    return {width:w,height:h,token,tiles};
  }
  function restoreTerrain(terrain,current){
    const w=terrain.width,h=terrain.height,sameGrid=current&&current.resolutionX===w&&current.resolutionY===h;
    const known=sameGrid?changedHeightChunks(current.heights,terrain.token):null;
    if(known?.size===0)return current.heights;
    const heights=sameGrid?forkHeights(current.heights):new Float32Array(w*h);
    for(const tile of terrain.tiles){
      if(known&&!known.has(`${tile.x}:${tile.y}`))continue;
      for(let row=0;row<tile.height;row++)heights.set(tile.cells.subarray(row*tile.width,(row+1)*tile.width),(tile.y+row)*w+tile.x);
      if(sameGrid)markHeightBounds(heights,{x0:tile.x,y0:tile.y,x1:tile.x+tile.width-1,y1:tile.y+tile.height-1},w,h);
    }return heights;
  }
  function toBase64(bytes) {
    if(typeof Buffer!=="undefined")return Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString("base64");
    let result="";for(let i=0;i<bytes.length;i+=32768)result+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(result);
  }
  function fromBase64(text) {
    if(typeof text!=="string"||text.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(text))throw new Error("高度编码无效");
    if(typeof Buffer!=="undefined")return Uint8Array.from(Buffer.from(text,"base64"));
    const raw=atob(text),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return bytes;
  }
  function pack(array) { return toBase64(new Uint8Array(array.buffer,array.byteOffset,array.byteLength)); }
  function unpack(text, Type) {
    const bytes=fromBase64(text);if(bytes.length%Type.BYTES_PER_ELEMENT)throw new Error("高度字节数无效");return new Type(bytes.buffer);
  }
  function encode(snapshot, portable=false) {
    const data={version:3};for(const key of fields)data[key]=clone(snapshot[key]);
    if(portable){const heights=new Int16Array(snapshot.heights.length);for(let i=0;i<heights.length;i++){const value=snapshot.heights[i];requireValue(finite(value,limits.minElevation,limits.maxElevation),'地形包含无效海拔，未导出');heights[i]=Math.round(value*10);}data.heightEncoding="int16-decimeter-base64";data.heightData=pack(heights);}
    else{data.heightEncoding="float32-base64";data.heightData=pack(snapshot.heights);}
    return data;
  }
  function decode(data) {
    if(!data||typeof data!=="object")throw new Error("工程数据无效");
    requireValue(Number.isInteger(data.resolutionX)&&Number.isInteger(data.resolutionY)&&data.resolutionX>=2&&data.resolutionY>=2&&data.resolutionX<=limits.terrainAxis&&data.resolutionY<=limits.terrainAxis,'地形数据尺寸无效');
    const count=data.resolutionX*data.resolutionY;
    if(data.heightEncoding==='float32-base64'||data.heightEncoding==='int16-decimeter-base64')requireValue(typeof data.heightData==='string'&&data.heightData.length===Math.ceil(count*(data.heightEncoding==='float32-base64'?4:2)/3)*4,'地形数据长度不匹配');
    else requireValue(Array.isArray(data.heights)&&data.heights.length===count,'地形数据长度不匹配');
    const result={version:3};for(const key of fields)result[key]=clone(data[key]);
    if(data.heightEncoding==="float32-base64")result.heights=unpack(data.heightData,Float32Array);
    else if(data.heightEncoding==="int16-decimeter-base64"){const src=unpack(data.heightData,Int16Array);result.heights=Float32Array.from(src,n=>n/10);}
    else if(Array.isArray(data.heights))result.heights=Float32Array.from(data.heights);
    else throw new Error("工程缺少高度数据");
    return result;
  }
  function makeDelta(before, after) {
    if(before.resolutionX!==after.resolutionX||before.resolutionY!==after.resolutionY||before.cellSize!==after.cellSize)return {replace:encode(after)};
    const delta={};
    for(const key of Object.keys(after.settings))if(!equal(before.settings[key],after.settings[key]))(delta.settings??={})[key]=clone(after.settings[key]);
    for(const key of values)if(!(key==='reference'?equalReference(before[key],after[key]):equal(before[key],after[key])))(delta.values??={})[key]=clone(after[key]);
    const previous=new Map(before.objects.map(o=>[o.id,o])),current=new Set(after.objects.map(o=>o.id));
    const upsert=after.objects.filter(o=>!equal(previous.get(o.id),o)).map(clone),remove=before.objects.filter(o=>!current.has(o.id)).map(o=>o.id);
    if(upsert.length||remove.length)delta.objects={upsert,remove};
    if(before.heights!==after.heights){
      const chunks=[],w=after.resolutionX,h=after.resolutionY;
      const known=changedHeightChunks(before.heights,after.heights);
      const candidates=known?[...known].map(key=>key.split(':').map(Number)).sort((a,b)=>a[1]-b[1]||a[0]-b[0]):Array.from({length:Math.ceil(w/CHUNK_SIZE)*Math.ceil(h/CHUNK_SIZE)},(_,i)=>[(i%Math.ceil(w/CHUNK_SIZE))*CHUNK_SIZE,Math.floor(i/Math.ceil(w/CHUNK_SIZE))*CHUNK_SIZE]);
      for(const [x,y] of candidates){
        const width=Math.min(CHUNK_SIZE,w-x),height=Math.min(CHUNK_SIZE,h-y);let different=false;
        for(let row=0;row<height&&!different;row++)for(let col=0;col<width;col++){const i=(y+row)*w+x+col;if(before.heights[i]!==after.heights[i]){different=true;break;}}
        if(different){const cells=new Float32Array(width*height);for(let row=0;row<height;row++)cells.set(after.heights.subarray((y+row)*w+x,(y+row)*w+x+width),row*width);chunks.push({x,y,width,height,data:pack(cells)});}
      }
      if(chunks.length)delta.terrain=chunks;
    }
    return Object.keys(delta).length?delta:null;
  }
  function applyDelta(before, delta) {
    if(delta.replace)return decode(delta.replace);
    const result={...before,settings:{...before.settings,...clone(delta.settings||{})},objects:clone(before.objects),...clone(delta.values||{})};
    if(delta.objects){const remove=new Set(delta.objects.remove||[]),updated=new Map((delta.objects.upsert||[]).map(o=>[o.id,clone(o)]));result.objects=result.objects.filter(o=>!remove.has(o.id)).map(o=>{const next=updated.get(o.id);updated.delete(o.id);return next||o;});result.objects.push(...updated.values());}
    if(delta.terrain?.length){result.heights=forkHeights(before.heights);for(const tile of delta.terrain){const cells=unpack(tile.data,Float32Array);for(let row=0;row<tile.height;row++)result.heights.set(cells.subarray(row*tile.width,(row+1)*tile.width),(tile.y+row)*result.resolutionX+tile.x);markHeightBounds(result.heights,{x0:tile.x,y0:tile.y,x1:tile.x+tile.width-1,y1:tile.y+tile.height-1},result.resolutionX,result.resolutionY);}}
    result.nextId=result.objects.reduce((next,o)=>Math.max(next,o.id+1),result.nextId||1);return result;
  }
  function conflicts(a,b) {
    if(!a||!b)return [];
    if(a.replace||b.replace)return ["工程整体替换"];
    const entries=delta=>[
      ...Object.entries(delta.settings||{}).map(([k,v])=>["设置 "+k,JSON.stringify(v)]),
      ...Object.entries(delta.values||{}).filter(([k])=>k!=="nextId"&&k!=="hasTerrain").map(([k,v])=>["属性 "+k,JSON.stringify(v)]),
      ...(delta.objects?.upsert||[]).map(o=>["对象 "+o.id,JSON.stringify(o)]),...(delta.objects?.remove||[]).map(id=>["对象 "+id,"removed"]),
      ...(delta.terrain||[]).map(t=>[`地形 ${t.x}:${t.y}`,t.data])
    ];
    // Identical writes also cover a saved request whose acknowledgement was lost.
    const right=new Map(entries(b));return [...new Set(entries(a).filter(([k,v])=>right.has(k)&&right.get(k)!==v).map(([k])=>k))];
  }
  const api={CHUNK_SIZE,limits,fields,pack,unpack,encode,decode,makeDelta,applyDelta,conflicts,forkHeights,markHeightBounds,captureTerrain,restoreTerrain,validateSettings,validateHeights,validateObject,validateReference,validateProject};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.MapProjectProtocol=api;
})(globalThis);
