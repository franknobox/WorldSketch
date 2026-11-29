import rawProtocol from '../shared/project-protocol.cjs';

export interface Settings extends Record<string, unknown> {
  name: string; width: number; height: number; minElevation: number; maxElevation: number;
  contourStep: number; gridStep: number; landMode?: string; mapAppearance?: boolean; coastTransition?:number;coastConstraint?:boolean;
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
  forkHeights(source:Float32Array):Float32Array;
  markHeightBounds(array:Float32Array,bounds:{x0:number;y0:number;x1:number;y1:number},width:number,height:number):void;
  limits:{terrainAxis:number;minElevation:number;maxElevation:number;referenceBytes:number;projectBytes:number};
  validateProject(project:Project,checkAllHeights?:boolean):void;validateObject(object:MapObject):void;
  validateHeights(heights:Float32Array):void;
};
export class ApiError extends Error {
  constructor(public statusCode:number,message:string){super(message);}
}
function requireValue(ok:unknown,message:string):asserts ok {if(!ok)throw new ApiError(400,message);}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>0;
const settingsKeys=new Set(['name','width','height','minElevation','maxElevation','contourStep','gridStep','landMode','mapAppearance','coastTransition','coastConstraint']);
function checked(operation:()=>void){try{operation();}catch(error){throw new ApiError(400,error instanceof Error?error.message:'工程数据无效');}}
function validateObject(o:MapObject){checked(()=>protocol.validateObject(o));}
export function validateProject(p:Project,checkAllHeights=true){
  checked(()=>protocol.validateProject(p,checkAllHeights));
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
      requireValue(cells.length===width*height,'地形块长度无效');checked(()=>protocol.validateHeights(cells));
    }
  }
}
