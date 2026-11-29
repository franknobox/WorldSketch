/* A cached distance to the land union, in world meters, independent of the 3D mesh. */
(() => {
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  class CoastTerrain {
    prepare(state){
      const s=state.settings,lands=state.objects.filter(o=>o.type==='land');
      const key=JSON.stringify([s.width,s.height,state.resolutionX,state.resolutionY,s.landMode,lands.map(o=>o.points)]);
      if(key===this.key)return;
      this.key=key;this.distance=null;this.width=s.width;this.height=s.height;
      if(s.landMode!=='outline')return;
      const ratio=Math.min(1,2048/Math.max(state.resolutionX,state.resolutionY));
      const w=Math.max(2,Math.round(state.resolutionX*ratio)),h=Math.max(2,Math.round(state.resolutionY*ratio));
      const dx=s.width/(w-1),dy=s.height/(h-1),diagonal=Math.hypot(dx,dy);
      const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.translate(.5,.5);ctx.scale(1/dx,1/dy);
      for(const land of lands){ctx.beginPath();land.points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.fill();}
      const mask=ctx.getImageData(0,0,w,h).data,d=new Float32Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)d[y*w+x]=mask[(y*w+x)*4+3]>127?Math.min(x*dx,y*dy,(w-1-x)*dx,(h-1-y)*dy):0;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;let v=d[i];if(x)v=Math.min(v,d[i-1]+dx);
        if(y){v=Math.min(v,d[i-w]+dy);if(x)v=Math.min(v,d[i-w-1]+diagonal);if(x+1<w)v=Math.min(v,d[i-w+1]+diagonal);}d[i]=v;
      }
      for(let y=h-1;y>=0;y--)for(let x=w-1;x>=0;x--){
        const i=y*w+x;let v=d[i];if(x+1<w)v=Math.min(v,d[i+1]+dx);
        if(y+1<h){v=Math.min(v,d[i+w]+dy);if(x)v=Math.min(v,d[i+w-1]+diagonal);if(x+1<w)v=Math.min(v,d[i+w+1]+diagonal);}d[i]=v;
      }
      this.distance=d;this.columns=w;this.rows=h;this.dx=dx;this.dy=dy;
    }
    weightAt(x,y,width){
      if(!this.distance)return 1;
      const gx=clamp(x/this.dx,0,this.columns-1),gy=clamp(y/this.dy,0,this.rows-1);
      const ix=Math.min(this.columns-2,Math.floor(gx)),iy=Math.min(this.rows-2,Math.floor(gy)),fx=gx-ix,fy=gy-iy,i=iy*this.columns+ix,d=this.distance;
      const distance=(d[i]*(1-fx)+d[i+1]*fx)*(1-fy)+(d[i+this.columns]*(1-fx)+d[i+this.columns+1]*fx)*fy;
      const t=clamp((distance-Math.min(this.dx,this.dy)*.5)/width,0,1);
      return t*t*t*(t*(t*6-15)+10);
    }
    displayField(state,version,bounds=null){
      const source=state.heights,s=state.settings,w=state.resolutionX,h=state.resolutionY;
      if(s.coastConstraint||s.landMode!=='outline'){this.display=null;return source;}
      const policy=`${this.key}:${s.coastTransition??50}`;
      if(this.display&&this.displayPolicy===policy&&this.displayVersion===version&&this.displaySource?.deref()===source)return this.display;
      const partial=bounds&&this.display&&this.displayPolicy===policy&&this.display.length===source.length;
      const result=partial?this.display:source.slice(),area=partial?bounds:{x0:0,y0:0,x1:w-1,y1:h-1};
      for(let y=Math.max(0,area.y0);y<=Math.min(h-1,area.y1);y++)for(let x=Math.max(0,area.x0);x<=Math.min(w-1,area.x1);x++){
        const i=y*w+x;result[i]=source[i]*this.weightAt(x*s.width/(w-1),y*s.height/(h-1),s.coastTransition??50);
      }
      this.display=result;this.displayPolicy=policy;this.displayVersion=version;this.displaySource=new WeakRef(source);return result;
    }
    constrain(state,bounds=null,copy=true){
      if(!state.settings.coastConstraint||state.settings.landMode!=='outline')return null;
      this.prepare(state);
      const s=state.settings,w=state.resolutionX,h=state.resolutionY,source=state.heights;
      const policy=`${this.key}:${s.coastTransition}:${s.minElevation}:${s.maxElevation}`;
      if(!bounds&&this.appliedPolicy===policy&&this.appliedSource?.deref()===source)return null;
      const area=bounds||{x0:0,y0:0,x1:w-1,y1:h-1};let result=null,dirty=null;
      for(let y=Math.max(0,area.y0);y<=Math.min(h-1,area.y1);y++)for(let x=Math.max(0,area.x0);x<=Math.min(w-1,area.x1);x++){
        const weight=this.weightAt(x*s.width/(w-1),y*s.height/(h-1),s.coastTransition??50),i=y*w+x;
        const value=Math.fround(clamp(source[i],s.minElevation*weight,s.maxElevation*weight));
        if(value===source[i])continue;
        if(!result)result=copy?MapProjectProtocol.forkHeights(source):source;
        result[i]=value;
        if(!dirty)dirty={x0:x,y0:y,x1:x,y1:y};else{dirty.x0=Math.min(dirty.x0,x);dirty.y0=Math.min(dirty.y0,y);dirty.x1=Math.max(dirty.x1,x);dirty.y1=Math.max(dirty.y1,y);}
      }
      if(result){state.heights=result;MapProjectProtocol.markHeightBounds(result,dirty,w,h);}
      this.appliedPolicy=policy;this.appliedSource=new WeakRef(state.heights);
      return dirty;
    }
  }
  globalThis.CoastTerrain=CoastTerrain;
})();
