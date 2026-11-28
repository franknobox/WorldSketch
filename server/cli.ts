import {promises as fs} from 'node:fs';

const base=process.env.MAP_URL||'http://127.0.0.1:4317';
const [command,file,revision]=process.argv.slice(2);
async function request(route:string,options:RequestInit={}){
  const response=await fetch(base+route,options),body=await response.json() as Record<string,unknown>;
  if(!response.ok)throw new Error(JSON.stringify(body));return body;
}
const session=await request('/api/session');
const headers={'Content-Type':'application/json','Authorization':`Bearer ${session.token}`};
if(command==='status')console.log(JSON.stringify({serverId:session.serverId,revision:session.revision,hasProject:session.hasProject},null,2));
else if(command==='read'){
  const result=await request('/api/project',{headers});if(file)await fs.writeFile(file,JSON.stringify(result));else console.log(JSON.stringify(result));
}else if(command==='export'){
  if(!file)throw new Error('用法：npm run project -- export 文件.topdown.json');
  await fs.writeFile(file,JSON.stringify(await request('/api/project/export',{headers})));console.log(file);
}else if(command==='apply'){
  if(!file)throw new Error('用法：npm run project -- apply 修改.json');
  const patch=JSON.parse(await fs.readFile(file,'utf8')) as Record<string,unknown>;
  if(!Number.isSafeInteger(patch.baseRevision))throw new Error('修改文件必须显式包含 baseRevision，不能使用过期数据覆盖当前工程');
  console.log(await request('/api/project',{method:'PATCH',headers,body:JSON.stringify({...patch,clientId:patch.clientId||'local-agent'})}));
}else if(command==='import'){
  if(!file||!/^\d+$/.test(revision||''))throw new Error('用法：npm run project -- import 文件.topdown.json 基础版本号');
  const project=JSON.parse(await fs.readFile(file,'utf8'));
  console.log(await request('/api/project',{method:'PUT',headers,body:JSON.stringify({baseRevision:Number(revision),clientId:'local-agent',project})}));
}else if(command==='history')console.log(JSON.stringify(await request('/api/history',{headers}),null,2));
else throw new Error('命令：status / read [文件] / export 文件 / apply 修改.json / import 文件 基础版本号 / history');
