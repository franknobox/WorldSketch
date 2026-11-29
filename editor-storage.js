/* One current browser draft; terrain chunks are also shared by undo snapshots. */
(() => {
  'use strict';
  const P=globalThis.MapProjectProtocol;
  const tileKey=tile=>`terrain:${tile.x}:${tile.y}`;
  class DraftStore {
    constructor(database){this.database=database;this.terrain=null;this.reference=null;this.chunked=false;this.token=null;}
    async read(){
      const db=await this.database();
      const saved=await new Promise((resolve,reject)=>{
        const tx=db.transaction('projects'),store=tx.objectStore('projects');let result=null,failure=null;
        const fail=message=>{failure=new Error(message);tx.abort();};
        const request=store.get('current');
        request.onsuccess=()=>{
          result=request.result;if(!result||result._draftFormat!==1)return;
          try{
            P.validateSettings(result.settings);
            const w=result.resolutionX,h=result.resolutionY;
            if(!Number.isInteger(w)||!Number.isInteger(h)||w<2||h<2||w>P.limits.terrainAxis||h>P.limits.terrainAxis)throw new Error('草稿地形尺寸无效');
            result.heights=new Float32Array(w*h);
            for(let y=0;y<h;y+=P.CHUNK_SIZE)for(let x=0;x<w;x+=P.CHUNK_SIZE){
              const width=Math.min(P.CHUNK_SIZE,w-x),height=Math.min(P.CHUNK_SIZE,h-y),part=store.get(tileKey({x,y}));
              part.onsuccess=()=>{
                const cells=part.result;
                if(!(cells instanceof Float32Array)||cells.length!==width*height){fail('草稿地形分块缺失或损坏');return;}
                for(let row=0;row<height;row++)result.heights.set(cells.subarray(row*width,(row+1)*width),(y+row)*w+x);
              };
            }
            if(result.reference){const image=store.get('reference');image.onsuccess=()=>{if(typeof image.result!=='string'){fail('草稿参考图缺失');return;}result.reference.src=image.result;};}
          }catch(error){failure=error;tx.abort();}
        };
        tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(failure||tx.error);tx.onabort=()=>reject(failure||tx.error);
      });
      if(saved){
        P.validateProject(saved);this.chunked=saved._draftFormat===1;this.token=saved._draftToken??null;delete saved._draftFormat;delete saved._draftToken;
        this.terrain=P.captureTerrain(saved,null);this.reference=saved.reference?.src??null;
      }
      return saved;
    }
    async write(saved){
      P.validateProject(saved,false);
      const terrain=P.captureTerrain(saved,this.terrain),sameGrid=this.terrain?.width===terrain.width&&this.terrain?.height===terrain.height;
      const changed=terrain.tiles.filter((tile,i)=>!this.chunked||!sameGrid||tile!==this.terrain.tiles[i]);
      for(const tile of changed)P.validateHeights(tile.cells);
      const {heights,...metadata}=saved,reference=saved.reference?.src??null;
      metadata._draftFormat=1;metadata._draftToken=crypto.randomUUID();
      if(saved.reference){const {src,...details}=saved.reference;metadata.reference=details;}
      const db=await this.database();
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('projects','readwrite'),store=tx.objectStore('projects');let failure=null;
        const request=store.get('current');
        request.onsuccess=()=>{try{
          // Another tab may have replaced the draft since this instance last saved.
          const replaced=!this.token||request.result?._draftFormat!==1||(request.result?._draftToken??null)!==this.token,full=!this.chunked||replaced;
          for(const tile of full?terrain.tiles:changed)store.put(tile.cells,tileKey(tile));
          if(full||!sameGrid){
            const keep=new Set(terrain.tiles.map(tileKey)),cursor=store.openKeyCursor(IDBKeyRange.bound('terrain:','terrain:\uffff'));
            cursor.onsuccess=()=>{const entry=cursor.result;if(!entry)return;if(!keep.has(entry.key))store.delete(entry.key);entry.continue();};
          }
          if(full||reference!==this.reference){if(reference===null)store.delete('reference');else store.put(reference,'reference');}
          store.put(metadata,'current');
        }catch(error){failure=error;tx.abort();}};
        tx.oncomplete=resolve;tx.onerror=()=>reject(failure||tx.error);tx.onabort=()=>reject(failure||tx.error);
      });
      this.terrain=terrain;this.reference=reference;this.chunked=true;this.token=metadata._draftToken;
    }
  }
  globalThis.DraftStore=DraftStore;
})();
