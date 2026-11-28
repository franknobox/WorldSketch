/* Presentation only: the editor remains the owner of map data and history. */
(() => {
  "use strict";
  class TerrainView {
    constructor(wrap, surface) {
      const T = window.THREE;
      if (!T) throw new Error("Three.js 未能载入");
      this.renderer = new T.WebGLRenderer({antialias:true, preserveDrawingBuffer:true});
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      this.renderer.setClearColor(0xe4e8e5);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = T.PCFSoftShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.shadowDirty = true;this.lastShadowTime = 0;
      this.renderer.domElement.className = "terrain-viewport";
      wrap.prepend(this.renderer.domElement);
      this.scene = new T.Scene();
      this.camera = new T.PerspectiveCamera(48, 1, 1, 100000);
      this.camera.rotation.order = "YXZ";
      this.scene.add(new T.HemisphereLight(0xffffff, 0x879386, 2));
      this.sun = new T.DirectionalLight(0xfff5dc, 2.3);
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(2048,2048);
      this.sun.shadow.normalBias = 2;
      this.scene.add(this.sun, this.sun.target);
      this.overlay = new T.Group();this.scene.add(this.overlay);
      this.buildings = new T.Group();this.scene.add(this.buildings);this.buildingMeshes=new Map();
      this.buildingEdgeMaterial=new T.LineBasicMaterial({color:0x69756d,transparent:true,opacity:.55});
      this.overlayMaterial=new T.LineBasicMaterial({color:0x345968,depthTest:false,transparent:true,opacity:.9});
      this.texture = new T.CanvasTexture(surface);
      this.texture.colorSpace = T.SRGBColorSpace;
      this.texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      this.material = new T.MeshStandardMaterial({map:this.texture, roughness:1, side:T.DoubleSide});
      this.raycaster = new T.Raycaster();
      this.raycaster.firstHitOnly = true;
      this.ground = new T.Plane(new T.Vector3(0,1,0),0);
      this.keys = new Set();
      this.active = false;
      this.frame = 0;
      this.lastTime = 0;
      this.renderer.domElement.hidden = true;
    }
    resize() {
      const el = this.renderer.domElement.parentElement;
      const w = Math.max(1,el.clientWidth), h = Math.max(1,el.clientHeight);
      if(this.viewportWidth!==w||this.viewportHeight!==h){this.renderer.setSize(w,h,false);this.viewportWidth=w;this.viewportHeight=h;}
      this.camera.aspect = w/h;
      this.camera.updateProjectionMatrix();
    }
    update(state, heightAt, isLand, bounds = null, surfaceHeight = (x,z,h)=>h) {
      const T = window.THREE, {width,height} = state.settings;
      const span = Math.max(width,height);
      const nx = Math.max(2,Math.round(224*width/span)), nz = Math.max(2,Math.round(224*height/span));
      if (!this.mesh || this.width!==width || this.height!==height) {
        if(this.mesh){this.scene.remove(this.mesh);this.mesh.geometry.dispose();}
        const geometry = new T.PlaneGeometry(width,height,nx,nz);
        geometry.rotateX(-Math.PI/2);
        geometry.translate(width/2,0,height/2);
        this.mesh = new T.Mesh(geometry,this.material);
        if(window.MeshBVHLib)this.mesh.raycast=MeshBVHLib.acceleratedRaycast;
        this.mesh.castShadow = this.mesh.receiveShadow = true;
        this.scene.add(this.mesh);
        this.width=width;this.height=height;this.nx=nx;this.nz=nz;bounds=null;
        this.span=span;
        this.sun.position.set(width/2+span,span*1.4,height/2-span);
        this.sun.target.position.set(width/2,0,height/2);
        Object.assign(this.sun.shadow.camera,{left:-span,right:span,top:span,bottom:-span,near:1,far:span*5});
        this.sun.shadow.camera.updateProjectionMatrix();
      }
      if(this.updateCoast(state,isLand))bounds=null;
      this.heightAt=(x,z)=>surfaceHeight(x,z,heightAt(x,z)*this.coastWeightAt(x,z));
      const positions=this.mesh.geometry.attributes.position;
      const normals=this.mesh.geometry.attributes.normal, columns=this.nx+1;
      const x0=bounds?Math.max(0,Math.floor(bounds.x0/width*this.nx)-1):0;
      const x1=bounds?Math.min(this.nx,Math.ceil(bounds.x1/width*this.nx)+1):this.nx;
      const z0=bounds?Math.max(0,Math.floor(bounds.y0/height*this.nz)-1):0;
      const z1=bounds?Math.min(this.nz,Math.ceil(bounds.y1/height*this.nz)+1):this.nz;
      const tree=this.mesh.geometry.boundsTree,refitNodes=tree&&bounds?new Set():null;
      if(refitNodes){
        const minX=Math.max(0,x0-1)*width/this.nx,maxX=Math.min(this.nx,x1+1)*width/this.nx;
        const minZ=Math.max(0,z0-1)*height/this.nz,maxZ=Math.min(this.nz,z1+1)*height/this.nz;
        tree.shapecast({intersectsBounds:(box,isLeaf,score,depth,nodeIndex)=>{
          const hit=box.max.x>=minX&&box.min.x<=maxX&&box.max.z>=minZ&&box.min.z<=maxZ;
          if(hit)refitNodes.add(nodeIndex);return hit;
        },intersectsRange:()=>false});
      }
      for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++) {
        const i=z*columns+x,wx=positions.getX(i),wz=positions.getZ(i);
        positions.setY(i,this.heightAt(wx,wz));
      }
      // Heightfield gradients avoid rebuilding normals for every triangle on each dab.
      const ax=Math.max(0,x0-1),bx=Math.min(this.nx,x1+1),az=Math.max(0,z0-1),bz=Math.min(this.nz,z1+1);
      for(let z=az;z<=bz;z++)for(let x=ax;x<=bx;x++) {
        const left=Math.max(0,x-1),right=Math.min(this.nx,x+1),up=Math.max(0,z-1),down=Math.min(this.nz,z+1);
        const gx=(positions.getY(z*columns+right)-positions.getY(z*columns+left))/((right-left)*width/this.nx);
        const gz=(positions.getY(down*columns+x)-positions.getY(up*columns+x))/((down-up)*height/this.nz);
        const inv=1/Math.hypot(gx,1,gz);normals.setXYZ(z*columns+x,-gx*inv,inv,-gz*inv);
      }
      positions.clearUpdateRanges();positions.addUpdateRange((z0*columns+x0)*3,((z1-z0)*columns+x1-x0+1)*3);
      normals.clearUpdateRanges();normals.addUpdateRange((az*columns+ax)*3,((bz-az)*columns+bx-ax+1)*3);
      positions.needsUpdate=true;
      normals.needsUpdate=true;
      const geometry=this.mesh.geometry;
      if(!bounds)geometry.computeBoundingBox();
      else for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++){
        const y=positions.getY(z*columns+x);
        geometry.boundingBox.min.y=Math.min(geometry.boundingBox.min.y,y);
        geometry.boundingBox.max.y=Math.max(geometry.boundingBox.max.y,y);
      }
      if(!geometry.boundingSphere)geometry.boundingSphere=new T.Sphere();
      geometry.boundingBox.getCenter(geometry.boundingSphere.center);
      geometry.boundingSphere.radius=geometry.boundingBox.min.distanceTo(geometry.boundingBox.max)/2;
      if(window.MeshBVHLib){
        if(geometry.boundsTree){if(!refitNodes||refitNodes.size)geometry.boundsTree.refit(refitNodes);}
        else geometry.boundsTree=new MeshBVHLib.MeshBVH(geometry);
      }
      this.shadowDirty=true;
    }
    updateCoast(state,isLand) {
      const outline=state.settings.landMode==="outline";
      const key=`${this.width}:${this.height}:`+(outline?JSON.stringify(state.objects.filter(o=>o.type==="land").map(o=>o.points)):"full");
      if(this.coastKey===key)return false;
      this.coastKey=key;this.coastWeights=null;
      if(!outline)return true;
      const columns=this.nx+1,count=columns*(this.nz+1),distance=new Float32Array(count);
      const dx=this.width/this.nx,dz=this.height/this.nz,diagonal=Math.hypot(dx,dz);
      // Use world units so resizing the map does not widen the shore transition.
      this.coastWidth=50;
      for(let z=0;z<=this.nz;z++)for(let x=0;x<=this.nx;x++){
        distance[z*columns+x]=isLand(x*dx,z*dz)?Math.min(x*dx,(this.nx-x)*dx,z*dz,(this.nz-z)*dz):0;
      }
      // Distance to the union's ocean cells keeps overlapping islands free of internal seams.
      for(let z=0;z<=this.nz;z++)for(let x=0;x<=this.nx;x++){
        const i=z*columns+x;let d=distance[i];
        if(x)d=Math.min(d,distance[i-1]+dx);
        if(z){d=Math.min(d,distance[i-columns]+dz);if(x)d=Math.min(d,distance[i-columns-1]+diagonal);if(x<this.nx)d=Math.min(d,distance[i-columns+1]+diagonal);}
        distance[i]=d;
      }
      for(let z=this.nz;z>=0;z--)for(let x=this.nx;x>=0;x--){
        const i=z*columns+x;let d=distance[i];
        if(x<this.nx)d=Math.min(d,distance[i+1]+dx);
        if(z<this.nz){d=Math.min(d,distance[i+columns]+dz);if(x)d=Math.min(d,distance[i+columns-1]+diagonal);if(x<this.nx)d=Math.min(d,distance[i+columns+1]+diagonal);}
        distance[i]=d;
      }
      this.coastWeights=new Float32Array(count);
      for(let i=0;i<count;i++){
        const t=THREE.MathUtils.clamp((distance[i]-Math.min(dx,dz))/this.coastWidth,0,1);
        this.coastWeights[i]=t*t*t*(t*(t*6-15)+10);
      }
      return true;
    }
    coastWeightAt(x,z) {
      if(!this.coastWeights)return 1;
      const gx=THREE.MathUtils.clamp(x/this.width*this.nx,0,this.nx),gz=THREE.MathUtils.clamp(z/this.height*this.nz,0,this.nz);
      const x0=Math.floor(gx),z0=Math.floor(gz),x1=Math.min(this.nx,x0+1),z1=Math.min(this.nz,z0+1),fx=gx-x0,fz=gz-z0,c=this.nx+1,w=this.coastWeights;
      return (w[z0*c+x0]*(1-fx)+w[z0*c+x1]*fx)*(1-fz)+(w[z1*c+x0]*(1-fx)+w[z1*c+x1]*fx)*fz;
    }
    syncBuildings(state,visible,selected) {
      const items=state.objects.filter(o=>o.type==="building"&&o.buildingHeight>0),ids=new Set(items.map(o=>o.id));
      const remove=mesh=>{this.buildings.remove(mesh);mesh.geometry.dispose();mesh.material.dispose();mesh.children.forEach(child=>child.geometry.dispose());this.shadowDirty=true;};
      for(const [id,mesh] of this.buildingMeshes)if(!ids.has(id)){remove(mesh);this.buildingMeshes.delete(id);}
      if(this.buildings.visible!==visible)this.shadowDirty=true;
      this.buildings.visible=visible;if(!visible)return;
      for(const item of items){
        const key=JSON.stringify([item.points,item.buildingHeight]);
        let mesh=this.buildingMeshes.get(item.id);
        const center=item.points.reduce((sum,p)=>({x:sum.x+p.x/item.points.length,y:sum.y+p.y/item.points.length}),{x:0,y:0});
        if(!mesh||mesh.userData.shapeKey!==key){
          if(mesh)remove(mesh);
          const shape=new THREE.Shape();
          item.points.forEach((p,i)=>{const x=p.x-center.x,y=-(p.y-center.y);if(i)shape.lineTo(x,y);else shape.moveTo(x,y);});shape.closePath();
          const geometry=new THREE.ExtrudeGeometry(shape,{depth:item.buildingHeight,bevelEnabled:false,steps:1});
          geometry.rotateX(-Math.PI/2);geometry.computeBoundingBox();
          mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:item.color||0xe4e3dc,roughness:1}));
          mesh.castShadow=mesh.receiveShadow=true;mesh.userData={objectId:item.id,shapeKey:key};
          mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry,35),this.buildingEdgeMaterial));
          this.buildings.add(mesh);this.buildingMeshes.set(item.id,mesh);this.shadowDirty=true;
        }
        const ground=this.heightAt(center.x,center.y);
        if(mesh.position.x!==center.x||mesh.position.y!==ground||mesh.position.z!==center.y){mesh.position.set(center.x,ground,center.y);this.shadowDirty=true;}
        mesh.material.color.set(item.color||0xe4e3dc);
        mesh.material.emissive.setHex(selected.has(item.id)?0x15232b:0);
      }
    }
    fit() {
      this.resize();
      this.mesh.geometry.computeBoundingBox();
      const box=this.mesh.geometry.boundingBox.clone();
      if(this.buildings.visible&&this.buildings.children.length)box.union(new THREE.Box3().setFromObject(this.buildings));
      const center=box.getCenter(new THREE.Vector3());
      const halfHeight=Math.max(this.height/2,this.width/2/this.camera.aspect);
      const distance=(halfHeight+Math.max(0,box.max.y-box.min.y)) / Math.tan(THREE.MathUtils.degToRad(24))*1.18;
      this.camera.position.copy(center).add(new THREE.Vector3(0,.85,1).normalize().multiplyScalar(distance));
      this.camera.lookAt(center);
      this.draw();
    }
    setOverlay(points, cursor, radius, selected = []) {
      while(this.overlay.children.length){const line=this.overlay.children[0];this.overlay.remove(line);line.geometry.dispose();}
      const add=path=>{
        const geometry=new THREE.BufferGeometry().setFromPoints(path.map(p=>new THREE.Vector3(p.x,this.heightAt(p.x,p.y)+1,p.y)));
        const line=new THREE.Line(geometry,this.overlayMaterial);line.renderOrder=5;this.overlay.add(line);
      };
      if(points.length>1)add(points);
      selected.forEach(object=>{if(object.points.length>1)add(window.MapShapes.isClosed(object)?[...object.points,object.points[0]]:object.points);});
      if(cursor&&Number.isFinite(cursor.x)&&radius)add(Array.from({length:65},(_,i)=>({x:cursor.x+Math.cos(i*Math.PI/32)*radius,y:cursor.y+Math.sin(i*Math.PI/32)*radius})));
    }
    pick(point, width, height, includeBuildings = false) {
      this.camera.updateMatrixWorld();this.mesh.updateMatrixWorld();
      this.raycaster.setFromCamera(new THREE.Vector2(point.x/width*2-1,1-point.y/height*2),this.camera);
      let hit=this.raycaster.intersectObject(this.mesh)[0];
      if(includeBuildings&&this.buildings.visible){
        this.buildings.updateMatrixWorld(true);
        const buildingHits=this.raycaster.intersectObjects([...this.buildingMeshes.values()],false);
        if(buildingHits.length&&(!hit||buildingHits[0].distance<hit.distance))hit=buildingHits[0];
      }
      return hit?{x:hit.point.x,y:hit.point.z}:null;
    }
    rotate(dx,dy) {
      this.camera.rotation.y-=dx*.004;
      this.camera.rotation.x=THREE.MathUtils.clamp(this.camera.rotation.x-dy*.004,-Math.PI*.49,Math.PI*.49);
      this.draw();
    }
    pan(dx,dy) {
      const distance=Math.max(this.span*.1,Math.abs(this.camera.position.y));
      const scale=distance*2*Math.tan(THREE.MathUtils.degToRad(24))/this.renderer.domElement.clientHeight;
      const right=new THREE.Vector3().setFromMatrixColumn(this.camera.matrix,0);
      const up=new THREE.Vector3().setFromMatrixColumn(this.camera.matrix,1);
      this.camera.position.addScaledVector(right,-dx*scale).addScaledVector(up,dy*scale);
      this.draw();
    }
    dolly(factor) {
      this.camera.position.addScaledVector(this.camera.getWorldDirection(new THREE.Vector3()),this.span*factor);
      this.draw();
    }
    setActive(value) {
      this.active=value;this.renderer.domElement.hidden=!value;this.keys.clear();
      cancelAnimationFrame(this.frame);this.lastTime=0;
      if(value){this.resize();this.animate(0);}
    }
    animate(time) {
      if(!this.active)return;
      const dt=this.lastTime?Math.min(.05,(time-this.lastTime)/1000):0;this.lastTime=time;
      if(this.keys.size){
        const delta=new THREE.Vector3();
        const forward=this.camera.getWorldDirection(new THREE.Vector3());
        const right=new THREE.Vector3().setFromMatrixColumn(this.camera.matrix,0);
        if(this.keys.has("w"))delta.add(forward);
        if(this.keys.has("s"))delta.sub(forward);
        if(this.keys.has("d"))delta.add(right);
        if(this.keys.has("a"))delta.sub(right);
        this.camera.position.addScaledVector(delta.normalize(),this.span*.4*dt*(this.keys.has("shift")?3:1));
        this.draw();
      }
      this.frame=requestAnimationFrame(t=>this.animate(t));
    }
    draw(){
      const now=performance.now();
      if(this.shadowDirty&&(!this.interacting||now-this.lastShadowTime>=120)){
        this.renderer.shadowMap.needsUpdate=true;this.shadowDirty=false;this.lastShadowTime=now;
      }
      this.renderer.render(this.scene,this.camera);
    }
  }
  window.TerrainView=TerrainView;
})();
