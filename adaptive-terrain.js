/* Shared-edge quadtree triangulation: coarse flats, fine shores and steep slopes. */
(() => {
  function normalSampler(heightAt,width,height,epsilon){
    return (x,z)=>{
      const l=Math.max(0,x-epsilon),r=Math.min(width,x+epsilon),u=Math.max(0,z-epsilon),d=Math.min(height,z+epsilon);
      const gx=(heightAt(r,z)-heightAt(l,z))/(r-l),gz=(heightAt(x,d)-heightAt(x,u))/(d-u),inv=1/Math.hypot(gx,1,gz);
      return [-gx*inv,inv,-gz*inv];
    };
  }
  function buildTerrainGeometry(state,heightAt){
    const T=window.THREE,{width,height}=state.settings,span=Math.max(width,height);
    const n=Math.min(2048,2**Math.ceil(Math.log2(span/Math.max(2,state.cellSize*2))));
    const segments=[];
    for(const o of state.objects){
      if(o.type!=='land'&&o.type!=='water')continue;
      if(o.type==='land'&&state.settings.landMode!=='outline')continue;
      const path=MapShapes.path(o),closed=MapShapes.isClosed(o),pad=o.type==='land'?(state.settings.coastTransition??50):Math.max(8,(o.width||16)/2);
      for(let i=1;i<path.length+(closed?1:0);i++){
        const a=path[i-1],b=path[i%path.length];segments.push({a,b,pad,x0:Math.min(a.x,b.x)-pad,x1:Math.max(a.x,b.x)+pad,z0:Math.min(a.y,b.y)-pad,z1:Math.max(a.y,b.y)+pad});
      }
    }
    const cache=new Map(),sample=(x,z)=>{const key=x*2*(n*2+1)+z*2;if(!cache.has(key))cache.set(key,heightAt(x/n*width,z/n*height));return cache.get(key);};
    const queue=[{x:0,z:0,size:n,segments}],leaves=[];let count=1;
    for(let i=0;i<queue.length;i++){
      const node=queue[i],{x,z,size}=node,half=size/2,x1=x+size,z1=z+size;
      let split=size>n/64;
      if(!split&&size>1&&count<60000){
        const a=sample(x,z),b=sample(x1,z),c=sample(x,z1),d=sample(x1,z1);
        const center=sample(x+half,z+half),top=sample(x+half,z),bottom=sample(x+half,z1),left=sample(x,z+half),right=sample(x1,z+half);
        const error=Math.max(Math.abs(center-(a+b+c+d)/4),Math.abs(top-(a+b)/2),Math.abs(bottom-(c+d)/2),Math.abs(left-(a+c)/2),Math.abs(right-(b+d)/2));
        const steep=(Math.max(a,b,c,d,center)-Math.min(a,b,c,d,center))/Math.hypot(size/n*width,size/n*height)>.45;
        split=error>1||steep||node.segments.length>0;
      }
      if(split&&size>1&&count<60000){
        count+=3;
        for(const [cx,cz] of [[x,z],[x+half,z],[x,z+half],[x+half,z+half]]){
          const wx=cx/n*width,wz=cz/n*height,ex=(cx+half)/n*width,ez=(cz+half)/n*height,mx=(wx+ex)/2,mz=(wz+ez)/2,radius=Math.hypot(ex-wx,ez-wz)/2;
          const nearby=node.segments.filter(s=>{
            if(s.x0>ex||s.x1<wx||s.z0>ez||s.z1<wz)return false;
            const dx=s.b.x-s.a.x,dz=s.b.y-s.a.y,t=Math.max(0,Math.min(1,((mx-s.a.x)*dx+(mz-s.a.y)*dz)/(dx*dx+dz*dz||1)));
            return Math.hypot(mx-s.a.x-t*dx,mz-s.a.y-t*dz)<=radius+s.pad;
          });
          queue.push({x:cx,z:cz,size:half,segments:nearby});
        }
      }else leaves.push(node);
    }
    const horizontal=new Map(),vertical=new Map(),edge=(map,k,a,b)=>{if(!map.has(k))map.set(k,new Set());map.get(k).add(a).add(b);};
    for(const {x,z,size} of leaves){edge(horizontal,z,x,x+size);edge(horizontal,z+size,x,x+size);edge(vertical,x,z,z+size);edge(vertical,x+size,z,z+size);}
    for(const map of [horizontal,vertical])for(const [key,set] of map)map.set(key,[...set].sort((a,b)=>a-b));
    const positions=[],normals=[],uvs=[],indices=[],vertices=new Map(),buckets=Array.from({length:4096},()=>[]);
    const epsilon=Math.max(width,height)/n;
    const normalAt=normalSampler(heightAt,width,height,epsilon);
    const vertex=(x,z)=>{
      const key=x*2*(n*2+1)+z*2;if(vertices.has(key))return vertices.get(key);
      const id=positions.length/3,wx=x/n*width,wz=z/n*height;
      positions.push(wx,sample(x,z),wz);normals.push(...normalAt(wx,wz));uvs.push(x/n,1-z/n);vertices.set(key,id);
      buckets[Math.min(63,Math.floor(z/n*64))*64+Math.min(63,Math.floor(x/n*64))].push(id);return id;
    };
    const range=(values,a,b,reverse,visit)=>{
      let lo=0,hi=values.length;while(lo<hi){const mid=(lo+hi)>>1;if(values[mid]<a)lo=mid+1;else hi=mid;}
      let end=lo;while(end<values.length&&values[end]<=b)end++;
      if(reverse){for(let i=end-1;i>=lo;i--)if(values[i]>a)visit(values[i]);}
      else for(let i=lo;i<end;i++)if(values[i]<b)visit(values[i]);
    };
    // Every leaf consumes all split points on its boundary, avoiding T-junction cracks.
    for(const {x,z,size} of leaves){
      const x1=x+size,z1=z+size,ring=[];
      range(vertical.get(x),z,z1,false,v=>ring.push(vertex(x,v)));
      range(horizontal.get(z1),x,x1,false,v=>ring.push(vertex(v,z1)));
      range(vertical.get(x1),z,z1,true,v=>ring.push(vertex(x1,v)));
      range(horizontal.get(z),x,x1,true,v=>ring.push(vertex(v,z)));
      const center=vertex(x+size/2,z+size/2);
      for(let i=0;i<ring.length;i++)indices.push(center,ring[i],ring[(i+1)%ring.length]);
    }
    const geometry=new T.BufferGeometry();geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3).setUsage(T.DynamicDrawUsage));
    geometry.setAttribute('normal',new T.Float32BufferAttribute(normals,3).setUsage(T.DynamicDrawUsage));geometry.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));geometry.setIndex(indices);
    geometry.computeBoundingBox();geometry.computeBoundingSphere();geometry.userData.detail={leaves:leaves.length,spacing:epsilon,vertices:positions.length/3};
    return {geometry,buckets,normalAt};
  }
  window.buildTerrainGeometry=buildTerrainGeometry;
})();
