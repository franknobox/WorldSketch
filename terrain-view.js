/* Presentation only: the editor remains the owner of map data and history. */
(() => {
  "use strict";
  class TerrainView {
    constructor(wrap, surface, onUpdate, annotations) {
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
      this.annotationTexture = new T.CanvasTexture(annotations);
      this.annotationTexture.colorSpace = T.SRGBColorSpace;
      this.annotationTexture.anisotropy = this.texture.anisotropy;
      this.annotationMaterial = new T.MeshBasicMaterial({map:this.annotationTexture,transparent:true,depthTest:false,depthWrite:false,side:T.DoubleSide,toneMapped:false});
      this.annotationMesh = null;
      this.raycaster = new T.Raycaster();
      this.raycaster.firstHitOnly = true;
      this.ground = new T.Plane(new T.Vector3(0,1,0),0);
      this.keys = new Set();
      this.active = false;
      this.frame = 0;
      this.lastTime = 0;
      this.onUpdate = onUpdate;this.updatePending = false;this.drawPending = false;
      this.renderer.domElement.hidden = true;
    }
    resetProject() {
      clearTimeout(this.refineTimer);this.refineTimer=null;
      this.keys.clear();this.interacting=false;this.topologyDirty=false;
      this.updatePending=false;this.drawPending=false;this.initialized=false;
      if(this.annotationMesh){this.scene.remove(this.annotationMesh);this.annotationMesh=null;}
      if(this.mesh){this.scene.remove(this.mesh);this.mesh.geometry.dispose();this.mesh=null;}
      for(const mesh of this.buildingMeshes.values()){
        this.buildings.remove(mesh);mesh.geometry.dispose();mesh.material.dispose();
        mesh.children.forEach(child=>child.geometry.dispose());
      }
      this.buildingMeshes.clear();this.overlay.children.forEach(line=>line.visible=false);
      this.vertexBuckets=null;this.normalAt=null;this.heightAt=null;this.terrainState=null;
      this.width=undefined;this.height=undefined;this.shadowDirty=true;
      this.renderer.clear();
    }
    resize() {
      const el = this.renderer.domElement.parentElement;
      const w = Math.max(1,el.clientWidth), h = Math.max(1,el.clientHeight);
      if(this.viewportWidth!==w||this.viewportHeight!==h){this.renderer.setSize(w,h,false);this.viewportWidth=w;this.viewportHeight=h;}
      this.camera.aspect = w/h;
      this.camera.updateProjectionMatrix();
    }
    update(state, heightAt, bounds = null) {
      const {width,height}=state.settings,span=Math.max(width,height);
      const resized=this.width!==width||this.height!==height;
      this.width=width;this.height=height;this.span=span;this.nx=Math.max(2,Math.round(224*width/span));this.nz=Math.max(2,Math.round(224*height/span));
      this.heightAt=heightAt;
      this.terrainState=state;
      if(resized){
        this.sun.position.set(width/2+span,span*1.4,height/2-span);this.sun.target.position.set(width/2,0,height/2);
        Object.assign(this.sun.shadow.camera,{left:-span,right:span,top:span,bottom:-span,near:1,far:span*5});this.sun.shadow.camera.updateProjectionMatrix();
      }
      if(!this.mesh||resized||(!bounds&&!this.interacting)){this.rebuildTerrain();return;}
      this.updateVertices(bounds);
      this.topologyDirty=true;this.scheduleRefinement();
    }
    rebuildTerrain(){
      const result=window.buildTerrainGeometry(this.terrainState,(x,z)=>this.heightAt(x,z));
      const geometry=result.geometry;
      if(window.MeshBVHLib)geometry.boundsTree=new MeshBVHLib.MeshBVH(geometry);
      if(!this.mesh){
        this.mesh=new THREE.Mesh(geometry,this.material);
        if(window.MeshBVHLib)this.mesh.raycast=MeshBVHLib.acceleratedRaycast;
        this.mesh.castShadow=this.mesh.receiveShadow=true;this.scene.add(this.mesh);
      }else{this.mesh.geometry.dispose();this.mesh.geometry=geometry;}
      // Annotations share terrain geometry, but remain readable through building meshes.
      if(!this.annotationMesh){
        this.annotationMesh=new THREE.Mesh(geometry,this.annotationMaterial);this.annotationMesh.renderOrder=20;
        this.scene.add(this.annotationMesh);
      }else this.annotationMesh.geometry=geometry;
      this.vertexBuckets=result.buckets;this.normalAt=result.normalAt;this.topologyDirty=false;this.shadowDirty=true;
    }
    scheduleRefinement(){
      if(this.refineTimer)return;
      this.refineTimer=setTimeout(()=>{
        this.refineTimer=null;
        if(!this.active||!this.topologyDirty)return;
        if(this.interacting){this.scheduleRefinement();return;}
        this.rebuildTerrain();this.requestUpdate();
      },180);
    }
    updateVertices(bounds){
      const geometry=this.mesh.geometry,positions=geometry.attributes.position,normals=geometry.attributes.normal;
      const pad=geometry.userData.detail.spacing*2;
      const b=bounds?{x0:bounds.x0-pad,y0:bounds.y0-pad,x1:bounds.x1+pad,y1:bounds.y1+pad}:{x0:0,y0:0,x1:this.width,y1:this.height};
      const x0=Math.max(0,Math.floor(b.x0/this.width*64)),x1=Math.min(63,Math.floor(b.x1/this.width*64));
      const z0=Math.max(0,Math.floor(b.y0/this.height*64)),z1=Math.min(63,Math.floor(b.y1/this.height*64));
      let first=Infinity,last=-1;
      const tree=geometry.boundsTree,nodes=tree&&bounds?new Set():null;
      if(nodes)tree.shapecast({intersectsBounds:(box,isLeaf,score,depth,index)=>{
        const hit=box.max.x>=b.x0&&box.min.x<=b.x1&&box.max.z>=b.y0&&box.min.z<=b.y1;if(hit)nodes.add(index);return hit;
      },intersectsRange:()=>false});
      for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++)for(const id of this.vertexBuckets[z*64+x]){
        const wx=positions.getX(id),wz=positions.getZ(id);
        if(wx<b.x0||wx>b.x1||wz<b.y0||wz>b.y1)continue;
        const y=this.heightAt(wx,wz),normal=this.normalAt(wx,wz);
        positions.setY(id,y);normals.setXYZ(id,...normal);geometry.boundingBox.min.y=Math.min(geometry.boundingBox.min.y,y);geometry.boundingBox.max.y=Math.max(geometry.boundingBox.max.y,y);
        first=Math.min(first,id);last=Math.max(last,id);
      }
      if(last>=0){
        for(const attribute of [positions,normals]){attribute.clearUpdateRanges();attribute.addUpdateRange(first*3,(last-first+1)*3);attribute.needsUpdate=true;}
        geometry.boundingBox.getCenter(geometry.boundingSphere.center);geometry.boundingSphere.radius=geometry.boundingBox.min.distanceTo(geometry.boundingBox.max)/2;
        if(tree&&(!nodes||nodes.size))tree.refit(nodes);
        this.shadowDirty=true;
      }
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
        if(item.hidden){if(mesh?.visible){mesh.visible=false;this.shadowDirty=true;}continue;}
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
        if(!mesh.visible){mesh.visible=true;this.shadowDirty=true;}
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
      if(this.buildings.visible)for(const mesh of this.buildingMeshes.values())if(mesh.visible)box.union(new THREE.Box3().setFromObject(mesh));
      const center=box.getCenter(new THREE.Vector3());
      const halfHeight=Math.max(this.height/2,this.width/2/this.camera.aspect);
      const distance=(halfHeight+Math.max(0,box.max.y-box.min.y)) / Math.tan(THREE.MathUtils.degToRad(24))*1.18;
      this.camera.position.copy(center).add(new THREE.Vector3(0,.85,1).normalize().multiplyScalar(distance));
      this.camera.lookAt(center);
      this.draw();
    }
    focus(items){
      this.resize();this.camera.updateMatrixWorld();
      const box=new THREE.Box3();
      for(const o of items){
        const center=o.points.reduce((s,p)=>({x:s.x+p.x/o.points.length,y:s.y+p.y/o.points.length}),{x:0,y:0});
        const ground=this.heightAt(center.x,center.y),height=o.type==="building"?o.buildingHeight||0:0,pad=["road","water","freehand"].includes(o.type)?(o.width||0)/2:0;
        for(const p of o.points){const y=o.type==="building"?ground:this.heightAt(p.x,p.y);box.expandByPoint(new THREE.Vector3(p.x-pad,y,p.y-pad));box.expandByPoint(new THREE.Vector3(p.x+pad,y+height,p.y+pad));}
      }
      if(box.isEmpty())return;
      const center=box.getCenter(new THREE.Vector3()),forward=this.camera.getWorldDirection(new THREE.Vector3());
      const right=new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld,0),up=new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld,1),tan=Math.tan(THREE.MathUtils.degToRad(this.camera.fov/2));
      let distance=0;
      for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
        const v=new THREE.Vector3(x,y,z).sub(center),depth=v.dot(forward);
        distance=Math.max(distance,Math.abs(v.dot(right))/(tan*this.camera.aspect)-depth,Math.abs(v.dot(up))/tan-depth);
      }
      this.camera.position.copy(center).addScaledVector(forward,-Math.max(8,this.span*.025,distance*1.25));this.draw();
    }
    setOverlay(points, cursor, radius, selected = []) {
      let used=0;
      const add=(count,pointAt)=>{
        let line=this.overlay.children[used];
        if(!line){line=new THREE.Line(new THREE.BufferGeometry(),this.overlayMaterial);line.renderOrder=30;line.frustumCulled=false;this.overlay.add(line);}
        let positions=line.geometry.getAttribute('position');
        if(!positions||positions.count<count){
          const capacity=Math.max(65,2**Math.ceil(Math.log2(count)));
          line.geometry.dispose();line.geometry=new THREE.BufferGeometry();
          positions=new THREE.BufferAttribute(new Float32Array(capacity*3),3).setUsage(THREE.DynamicDrawUsage);line.geometry.setAttribute('position',positions);
        }
        for(let i=0;i<count;i++){const p=pointAt(i);positions.setXYZ(i,p.x,this.heightAt(p.x,p.y)+1,p.y);}
        positions.clearUpdateRanges();positions.addUpdateRange(0,count*3);positions.needsUpdate=true;
        line.geometry.setDrawRange(0,count);line.visible=true;used++;
      };
      if(points.length>1)add(points.length,i=>points[i]);
      selected.forEach(object=>{if(object.points.length>1)add(object.points.length+(window.MapShapes.isClosed(object)?1:0),i=>object.points[i%object.points.length]);});
      if(cursor&&Number.isFinite(cursor.x)&&radius)add(65,i=>({x:cursor.x+Math.cos(i*Math.PI/32)*radius,y:cursor.y+Math.sin(i*Math.PI/32)*radius}));
      // Keep a small reusable pool; deselecting a large group releases excess buffers.
      for(let i=used;i<Math.min(this.overlay.children.length,used+4);i++)this.overlay.children[i].visible=false;
      while(this.overlay.children.length>used+4){const line=this.overlay.children[this.overlay.children.length-1];this.overlay.remove(line);line.geometry.dispose();}
    }
    pick(point, width, height, includeBuildings = false) {
      this.camera.updateMatrixWorld();this.mesh.updateMatrixWorld();
      this.raycaster.setFromCamera(new THREE.Vector2(point.x/width*2-1,1-point.y/height*2),this.camera);
      let hit=this.raycaster.intersectObject(this.mesh)[0];
      // A ray exactly on a shared edge can miss both faces through rounding.
      if(!hit){this.raycaster.setFromCamera(new THREE.Vector2(point.x/width*2-1+1e-7,1-point.y/height*2+1e-7),this.camera);hit=this.raycaster.intersectObject(this.mesh)[0];}
      if(includeBuildings&&this.buildings.visible){
        this.buildings.updateMatrixWorld(true);
        const buildingHits=this.raycaster.intersectObjects([...this.buildingMeshes.values()].filter(mesh=>mesh.visible),false);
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
      if(value){this.resize();this.draw();if(this.topologyDirty)this.scheduleRefinement();this.frame=requestAnimationFrame(t=>this.animate(t));}
    }
    requestUpdate(){this.updatePending=true;this.draw();}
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
      if(this.updatePending){this.updatePending=false;this.onUpdate?.();}
      if(this.drawPending){this.drawPending=false;this.renderFrame();}
      this.frame=requestAnimationFrame(t=>this.animate(t));
    }
    draw(){this.drawPending=true;}
    renderFrame(){
      const now=performance.now();
      if(this.shadowDirty&&(!this.interacting||now-this.lastShadowTime>=120)){
        this.renderer.shadowMap.needsUpdate=true;this.shadowDirty=false;this.lastShadowTime=now;
      }
      this.renderer.render(this.scene,this.camera);
    }
  }
  window.TerrainView=TerrainView;
})();
