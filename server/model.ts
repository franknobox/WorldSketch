import rawProtocol from '../shared/project-protocol.cjs';

export interface Settings extends Record<string, unknown> {
  name: string; width: number; height: number; minElevation: number; maxElevation: number;
  contourStep: number; gridStep: number; landMode?: string; mapAppearance?: boolean;
}
export interface MapObject extends Record<string, unknown> {
  id: number; type: string; points: {x:number;y:number}[];
}
export interface ReferenceImage extends Record<string, unknown> {
  src: string; x:number; y:number; width:number; height:number; opacity:number;
}
export interface Project {
  version: number; settings: Settings; resolutionX:number; resolutionY:number; cellSize:number;
  heights: Float32Array; objects: MapObject[]; nextId:number; hasTerrain:boolean;
  reference: ReferenceImage|null; layers:Record<string,boolean>; snap:boolean;
}
export interface Tile {x:number;y:number;width:number;height:number;data:string}
export interface Delta {
  replace?: unknown; settings?: Partial<Settings>;
  values?: Partial<Pick<Project,'nextId'|'hasTerrain'|'reference'|'layers'|'snap'>>;
  objects?: {upsert?:MapObject[];remove?:number[]}; terrain?:Tile[];
}
export const protocol = rawProtocol as unknown as {
  CHUNK_SIZE:number; fields:string[]; pack(array:Float32Array|Int16Array):string;
  unpack(text:string,type:Float32ArrayConstructor):Float32Array;
  encode(project:Project,portable?:boolean):Record<string,unknown>;
  decode(data:unknown):Project; makeDelta(before:Project,after:Project):Delta|null;
  applyDelta(before:Project,delta:Delta):Project; conflicts(a:Delta|null,b:Delta|null):string[];
};
export class ApiError extends Error {
  constructor(public statusCode:number,message:string){super(message);}
}
function requireValue(ok:unknown,message:string):asserts ok {if(!ok)throw new ApiError(400,message);}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const finite=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const id=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
const settingsKeys=new Set(['name','width','height','minElevation','maxElevation','contourStep','gridStep','landMode','mapAppearance']);
const objectTypes=new Set(['land','region','water','road','building','route','poi','label','freehand']);

function validateObject(o:MapObject){
  requireValue(record(o)&&id(o.id)&&objectTypes.has(o.type),'对象类型或 ID 无效');
  const closed=['land','region','building'].includes(o.type)||(o.type==='water'&&o.kind==='lake');
  const minimum=closed?3:['road','route','water','freehand'].includes(o.type)?2:1;
  requireValue(Array.isArray(o.points)&&o.points.length>=minimum,'对象控制点不足');
  for(const p of o.points)requireValue(record(p)&&finite(p.x,-1e7,1e7)&&finite(p.y,-1e7,1e7),'对象坐标无效');
  if(o.width!==undefined)requireValue(finite(o.width,.0001,1e7),'对象线宽无效');
  if(o.angle!==undefined)requireValue(finite(o.angle,-1e9,1e9),'对象旋转无效');
  if(o.opacity!==undefined)requireValue(finite(o.opacity,0,1),'对象透明度无效');
  if(o.buildingHeight!==undefined)requireValue(finite(o.buildingHeight,0,10000),'建筑高度无效');
}
function validateReference(reference:ReferenceImage|null){
  if(reference===null)return;
  requireValue(record(reference)&&typeof reference.src==='string'&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(reference.src),'参考图格式无效');
  requireValue(reference.src.length<=28*1024*1024,'参考图超过 20 MB');
  requireValue(finite(reference.x,-1e7,1e7)&&finite(reference.y,-1e7,1e7)&&finite(reference.width,.0001,1e7)&&finite(reference.height,.0001,1e7)&&finite(reference.opacity,0,1),'参考图参数无效');
}
export function validateProject(p:Project,checkAllHeights=true){
  requireValue(record(p)&&record(p.settings),'工程格式无效');
  const s=p.settings;
  requireValue(typeof s.name==='string'&&finite(s.width,200,10000)&&finite(s.height,200,10000),'地图尺寸无效');
  requireValue(finite(s.minElevation,-1000,0)&&finite(s.maxElevation,1,3000)&&finite(s.contourStep,5,1e6)&&finite(s.gridStep,10,1e6),'地形设置无效');
  const cell=Math.max(1,Math.ceil(Math.max(s.width,s.height)/4096));
  requireValue(p.cellSize===cell&&p.resolutionX===Math.ceil(s.width/cell)&&p.resolutionY===Math.ceil(s.height/cell),'地形分辨率与地图尺寸不匹配');
  requireValue(p.heights instanceof Float32Array&&p.heights.length===p.resolutionX*p.resolutionY,'地形数据长度不匹配');
  if(checkAllHeights)for(const value of p.heights)requireValue(finite(value,-1000,3000),'地形包含无效海拔');
  requireValue(Array.isArray(p.objects)&&p.objects.length<=100000,'对象列表无效');
  const ids=new Set<number>();for(const o of p.objects){validateObject(o);requireValue(!ids.has(o.id),'对象 ID 重复');ids.add(o.id);}
  requireValue(id(p.nextId)&&p.objects.every(o=>o.id<p.nextId),'下一个对象 ID 无效');
  requireValue(typeof p.snap==='boolean'&&typeof p.hasTerrain==='boolean'&&record(p.layers),'工程状态无效');
  for(const v of Object.values(p.layers))requireValue(typeof v==='boolean','图层状态无效');
  validateReference(p.reference);
}
export function decodeProject(data:unknown){
  try{const p=protocol.decode(data);validateProject(p);return p;}
  catch(error){if(error instanceof ApiError)throw error;throw new ApiError(400,error instanceof Error?error.message:'工程解码失败');}
}
export function validateDelta(value:unknown,project:Project):asserts value is Delta {
  requireValue(record(value),'修改格式无效');
  requireValue(Object.keys(value).every(k=>['replace','settings','values','objects','terrain'].includes(k)),'修改包含未知字段');
  if(value.replace!==undefined){requireValue(Object.keys(value).length===1,'整体替换不能同时包含局部修改');return;}
  if(value.settings!==undefined)requireValue(record(value.settings)&&Object.keys(value.settings).every(k=>settingsKeys.has(k)),'设置字段无效');
  if(value.values!==undefined)requireValue(record(value.values)&&Object.keys(value.values).every(k=>['nextId','hasTerrain','reference','layers','snap'].includes(k)),'工程属性无效');
  if(value.objects!==undefined){
    requireValue(record(value.objects)&&Object.keys(value.objects).every(k=>['upsert','remove'].includes(k)),'对象修改无效');
    const upsert=value.objects.upsert??[],remove=value.objects.remove??[];
    requireValue(Array.isArray(upsert)&&Array.isArray(remove),'对象修改必须是列表');
    const touched=new Set<number>();for(const o of upsert){validateObject(o as MapObject);requireValue(!touched.has(o.id),'重复修改同一对象');touched.add(o.id);}
    for(const key of remove){requireValue(id(key)&&!touched.has(key),'删除对象 ID 无效或重复');touched.add(key);}
  }
  if(value.terrain!==undefined){
    requireValue(Array.isArray(value.terrain),'地形修改必须是列表');const seen=new Set<string>();
    for(const tile of value.terrain){
      requireValue(record(tile),'地形块格式无效');
      const {x,y,width,height}=tile as unknown as Tile;
      requireValue(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x%128===0&&y%128===0&&x<project.resolutionX&&y<project.resolutionY,'地形块坐标无效');
      requireValue(width===Math.min(128,project.resolutionX-x)&&height===Math.min(128,project.resolutionY-y),'地形块尺寸无效');
      requireValue(!seen.has(`${x}:${y}`),'地形块重复');seen.add(`${x}:${y}`);
      requireValue(typeof tile.data==='string','地形块编码无效');
      let cells:Float32Array;try{cells=protocol.unpack(tile.data,Float32Array);}catch{throw new ApiError(400,'地形块编码无效');}
      requireValue(cells.length===width*height,'地形块长度无效');for(const h of cells)requireValue(finite(h,-1000,3000),'地形块包含无效海拔');
    }
  }
}
