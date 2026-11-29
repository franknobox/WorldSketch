import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {ApiError,decodeProject,protocol,validateDelta,validateProject,type Delta,type Project} from './model.js';

interface Manifest {revision:number;createdAt:string;source:string;metadata:Record<string,unknown>;chunks:string[];referenceBlob?:string;referenceMime?:string}
export interface Change {revision:number;source:string;delta:Delta|null}
export class ProjectStore extends EventEmitter {
  revision=0;project:Project|null=null;serverId='';private manifest:Manifest|null=null;private headFile='';
  private chain:Promise<unknown>=Promise.resolve();private changes:Change[]=[];private lockOwned=false;
  constructor(readonly root:string,readonly historyLimit=30){super();}
  private location(...parts:string[]){return path.join(this.root,...parts);}
  private async atomicJson(file:string,value:unknown){
    const temp=file+'.'+randomUUID()+'.tmp',handle=await fs.open(temp,'wx');
    try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
    try{await fs.rename(temp,file);}catch(error){await fs.rm(temp,{force:true});throw error;}
  }
  async open(){
    await fs.mkdir(this.root,{recursive:true});await fs.mkdir(this.location('blobs'),{recursive:true});await fs.mkdir(this.location('history'),{recursive:true});
    const lock=this.location('service.lock');
    try{await fs.writeFile(lock,String(process.pid),{flag:'wx'});this.lockOwned=true;}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      const pid=Number(await fs.readFile(lock,'utf8'));let alive=true;
      try{process.kill(pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')alive=false;}
      if(alive||!Number.isSafeInteger(pid)||pid<=0)throw new Error('此工程目录已有服务在使用，或锁文件需要人工检查');
      await fs.unlink(lock);await fs.writeFile(lock,String(process.pid),{flag:'wx'});this.lockOwned=true;
    }
    try{
      try{const config=JSON.parse(await fs.readFile(this.location('service.json'),'utf8'));if(typeof config.serverId!=='string')throw new Error('服务标识损坏');this.serverId=config.serverId;}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;this.serverId=randomUUID();await this.atomicJson(this.location('service.json'),{serverId:this.serverId});}
      let head:{file:string}|null=null;
      try{head=JSON.parse(await fs.readFile(this.location('HEAD.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      if(head){
        if(!/^\d+-[a-f0-9-]+\.json$/.test(head.file))throw new Error('工程索引损坏');
        const manifest=JSON.parse(await fs.readFile(this.location('history',head.file),'utf8')) as Manifest;
        const project=await this.readManifest(manifest);this.project=project;this.revision=manifest.revision;this.manifest=manifest;this.headFile=head.file;
      }
      return this;
    }catch(error){await this.close();throw error;}
  }
  async close(){await this.chain.catch(()=>{});if(this.lockOwned){await fs.rm(this.location('service.lock'),{force:true});this.lockOwned=false;}}
  private async blob(bytes:Uint8Array){
    const hash=createHash('sha256').update(bytes).digest('hex'),file=this.location('blobs',hash+'.blob');
    // Publish blobs by rename; a crash must not leave a truncated content-addressed file.
    try{await fs.access(file);}catch{
      const temp=file+'.'+randomUUID()+'.tmp',handle=await fs.open(temp,'wx');try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
      try{await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}
    }return hash;
  }
  private async readBlob(hash:string){
    if(!/^[a-f0-9]{64}$/.test(hash))throw new Error('工程资源标识无效');
    const bytes=await fs.readFile(this.location('blobs',hash+'.blob'));
    if(createHash('sha256').update(bytes).digest('hex')!==hash)throw new Error('工程资源校验失败，未覆盖现有数据');return bytes;
  }
  private async readManifest(manifest:Manifest){
    if(!Number.isSafeInteger(manifest.revision)||manifest.revision<=0)throw new Error('工程版本索引损坏');
    const p=structuredClone(manifest.metadata) as unknown as Project,w=p.resolutionX,h=p.resolutionY;
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<2||h<2||w>4096||h>4096)throw new Error('工程网格索引损坏');
    p.heights=new Float32Array(w*h);let i=0;
    if(manifest.chunks.length!==Math.ceil(w/128)*Math.ceil(h/128))throw new Error('工程分块索引损坏');
    for(let y=0;y<h;y+=128)for(let x=0;x<w;x+=128){
      const width=Math.min(128,w-x),height=Math.min(128,h-y),bytes=await this.readBlob(manifest.chunks[i++]);
      if(bytes.length!==width*height*4)throw new Error('工程分块长度损坏');
      const cells=new Float32Array(Uint8Array.from(bytes).buffer);for(let row=0;row<height;row++)p.heights.set(cells.subarray(row*width,(row+1)*width),(y+row)*w+x);
    }
    if(p.reference){if(!manifest.referenceBlob||!manifest.referenceMime)throw new Error('参考图索引损坏');p.reference.src=`data:image/${manifest.referenceMime};base64,${(await this.readBlob(manifest.referenceBlob)).toString('base64')}`;}
    validateProject(p);return p;
  }
  commit(baseRevision:number,delta:Delta,source:string){
    const operation=this.chain.then(async()=>{
      if(baseRevision!==this.revision)throw new ApiError(409,`工程版本已变化，当前版本为 ${this.revision}`);
      if(!delta||typeof delta!=='object'||Array.isArray(delta))throw new ApiError(400,'修改格式无效');
      let next:Project;
      if(!this.project){if(!delta.replace)throw new ApiError(404,'尚未建立工程');next=decodeProject(delta.replace);}
      else{validateDelta(delta,this.project);next=delta.replace?decodeProject(delta.replace):protocol.applyDelta(this.project,delta);validateProject(next,!!delta.replace);}
      const revision=this.revision+1,metadata:Record<string,unknown>={version:3};
      for(const key of protocol.fields){
        if(key==='reference'&&next.reference){const {src,...details}=next.reference;metadata.reference=structuredClone(details);}
        else metadata[key]=structuredClone(next[key as keyof Project]);
      }
      let referenceBlob=this.manifest?.referenceBlob,referenceMime=this.manifest?.referenceMime;
      if(next.reference){
        if(next.reference.src!==this.project?.reference?.src){const match=/^data:image\/(png|jpeg|webp);base64,(.*)$/.exec(next.reference.src)!;referenceMime=match[1];referenceBlob=await this.blob(Buffer.from(match[2],'base64'));}
      }else{referenceBlob=undefined;referenceMime=undefined;}
      const sameGrid=this.manifest&&this.project&&this.project.resolutionX===next.resolutionX&&this.project.resolutionY===next.resolutionY&&!delta.replace;
      const chunks=sameGrid?this.manifest!.chunks.slice():[],changed=new Set((delta.terrain||[]).map(t=>`${t.x}:${t.y}`));let index=0;
      for(let y=0;y<next.resolutionY;y+=128)for(let x=0;x<next.resolutionX;x+=128){
        if(!sameGrid||changed.has(`${x}:${y}`)){
          const width=Math.min(128,next.resolutionX-x),height=Math.min(128,next.resolutionY-y),cells=new Float32Array(width*height);
          for(let row=0;row<height;row++)cells.set(next.heights.subarray((y+row)*next.resolutionX+x,(y+row)*next.resolutionX+x+width),row*width);
          chunks[index]=await this.blob(new Uint8Array(cells.buffer));
        }index++;
      }
      const manifest:Manifest={revision,createdAt:new Date().toISOString(),source,metadata,chunks,referenceBlob,referenceMime};
      const file=`${String(revision).padStart(10,'0')}-${randomUUID()}.json`;
      await this.atomicJson(this.location('history',file),manifest);
      await this.atomicJson(this.location('HEAD.json'),{file});
      this.project=next;this.manifest=manifest;this.revision=revision;this.headFile=file;
      const cached=delta.replace||JSON.stringify(delta).length>2*1024*1024?null:structuredClone(delta);
      this.changes.push({revision,source,delta:cached});while(this.changes.length>32)this.changes.shift();
      this.emit('change',{revision,source});
      // Cleanup is serialized with commits, after the new HEAD is safely published.
      try{await this.prune(revision%20===0);}catch{this.emit('warning','旧版本清理失败，当前工程已保存');}
      return {revision,serverId:this.serverId};
    });this.chain=operation.catch(()=>{});return operation;
  }
  changesSince(since:number){
    if(since===this.revision)return {revision:this.revision,changes:[]};
    const changes=this.changes.filter(c=>c.revision>since);
    if(!changes.length||changes[0].revision!==since+1||changes.some(c=>!c.delta))return {revision:this.revision,resync:true};
    return {revision:this.revision,changes};
  }
  private async prune(collectBlobs:boolean){
    const files=(await fs.readdir(this.location('history'))).filter(f=>/^\d+-[a-f0-9-]+\.json$/.test(f)).sort().reverse();
    const keep=[this.headFile,...files.filter(f=>f!==this.headFile&&Number(f.split('-')[0])<this.revision)].slice(0,Math.max(1,this.historyLimit));
    for(const file of files)if(!keep.includes(file))await fs.unlink(this.location('history',file));
    if(!collectBlobs)return;
    const used=new Set<string>();for(const file of keep){const m=JSON.parse(await fs.readFile(this.location('history',file),'utf8')) as Manifest;m.chunks.forEach(h=>used.add(h));if(m.referenceBlob)used.add(m.referenceBlob);}
    for(const file of await fs.readdir(this.location('blobs')))if(/^[a-f0-9]{64}\.blob$/.test(file)&&!used.has(file.slice(0,-5)))await fs.unlink(this.location('blobs',file));
  }
  async history(){
    const files=(await fs.readdir(this.location('history'))).filter(f=>/^\d+-[a-f0-9-]+\.json$/.test(f)).sort().reverse();
    return Promise.all(files.filter(f=>f===this.headFile||Number(f.split('-')[0])<this.revision).map(async file=>{const m=JSON.parse(await fs.readFile(this.location('history',file),'utf8')) as Manifest;return {revision:m.revision,createdAt:m.createdAt,source:m.source};}));
  }
  async restore(baseRevision:number,revision:number,source:string){
    const file=(await fs.readdir(this.location('history'))).find(f=>f.startsWith(String(revision).padStart(10,'0')+'-'));
    if(!file)throw new ApiError(404,'备份版本不存在');const m=JSON.parse(await fs.readFile(this.location('history',file),'utf8')) as Manifest;
    return this.commit(baseRevision,{replace:protocol.encode(await this.readManifest(m))},source);
  }
}
