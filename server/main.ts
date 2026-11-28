import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {createApp} from './app.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const dataRoot=path.resolve(process.env.MAP_DATA_DIR||path.join(root,'.data'));
const requestedPort=Number(process.env.MAP_PORT||4317);
if(!Number.isInteger(requestedPort)||requestedPort<1||requestedPort>65535)throw new Error('MAP_PORT 无效');
const {app}=await createApp({root,dataRoot,logger:true});
try{
  let url='';for(let offset=0;offset<10;offset++){
    try{url=await app.listen({host:'127.0.0.1',port:requestedPort+offset});break;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EADDRINUSE'||offset===9)throw error;}
  }
  console.log(`地图工具：${url}\n工程目录：${dataRoot}`);
  if(process.argv.includes('--open')){
    if(process.platform==='win32')execFile('cmd.exe',['/c','start','',url]);
    else execFile(process.platform==='darwin'?'open':'xdg-open',[url]);
  }
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close().then(()=>process.exit(0));});
}catch(error){await app.close();throw error;}
