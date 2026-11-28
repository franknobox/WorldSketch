/* Shared transport only; it does not change the editor's JSON download format. */
((root) => {
  const CHUNK_SIZE = 128;
  const fields = ["settings", "resolutionX", "resolutionY", "cellSize", "objects", "nextId", "hasTerrain", "reference", "layers", "snap"];
  const values = ["nextId", "hasTerrain", "reference", "layers", "snap"];
  const clone = value => structuredClone(value);
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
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
    if(portable){const heights=new Int16Array(snapshot.heights.length);for(let i=0;i<heights.length;i++)heights[i]=Math.max(-32768,Math.min(32767,Math.round(snapshot.heights[i]*10)));data.heightEncoding="int16-decimeter-base64";data.heightData=pack(heights);}
    else{data.heightEncoding="float32-base64";data.heightData=pack(snapshot.heights);}
    return data;
  }
  function decode(data) {
    if(!data||typeof data!=="object")throw new Error("工程数据无效");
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
    for(const key of values)if(!equal(before[key],after[key]))(delta.values??={})[key]=clone(after[key]);
    const previous=new Map(before.objects.map(o=>[o.id,o])),current=new Set(after.objects.map(o=>o.id));
    const upsert=after.objects.filter(o=>!equal(previous.get(o.id),o)).map(clone),remove=before.objects.filter(o=>!current.has(o.id)).map(o=>o.id);
    if(upsert.length||remove.length)delta.objects={upsert,remove};
    if(before.heights!==after.heights){
      const chunks=[],w=after.resolutionX,h=after.resolutionY;
      for(let y=0;y<h;y+=CHUNK_SIZE)for(let x=0;x<w;x+=CHUNK_SIZE){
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
    if(delta.terrain?.length){result.heights=before.heights.slice();for(const tile of delta.terrain){const cells=unpack(tile.data,Float32Array);for(let row=0;row<tile.height;row++)result.heights.set(cells.subarray(row*tile.width,(row+1)*tile.width),(tile.y+row)*result.resolutionX+tile.x);}}
    result.nextId=Math.max(result.nextId||1,...result.objects.map(o=>o.id+1));return result;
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
  const api={CHUNK_SIZE,fields,pack,unpack,encode,decode,makeDelta,applyDelta,conflicts};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.MapProjectProtocol=api;
})(globalThis);
