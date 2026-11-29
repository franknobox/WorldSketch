/* Derived water surfaces: source elevations stay editable and reversible. */
(() => {
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const smooth=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
  class WaterSurface {
    constructor(){this.key='';this.items=[];this.version=-1;}
    prepare(state,version,rawAt,bounds=null){
      const waters=state.objects.filter(o=>o.type==='water');
      const key=JSON.stringify([state.settings.width,state.settings.height,waters.map(o=>[o.id,o.kind,o.width,o.smooth,o.points])]);
      const geometryChanged=key!==this.key;
      if(geometryChanged){this.key=key;this.items=waters.map(o=>this.build(o,state.settings));}
      if(!geometryChanged&&this.version===version)return false;
      this.version=version;
      for(const item of this.items){
        if(!geometryChanged&&bounds){
          const dx=state.settings.width/(state.resolutionX-1),dy=state.settings.height/(state.resolutionY-1);
          if(item.x0>bounds.x1*dx||item.y0>bounds.y1*dy||item.x1<bounds.x0*dx||item.y1<bounds.y0*dy)continue;
        }
        if(item.lake){
          const samples=[];
          for(let i=0;i<item.path.length;i++){
            const a=item.path[i],b=item.path[(i+1)%item.path.length],count=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/8));
            for(let k=0;k<count;k++)samples.push(rawAt(a.x+(b.x-a.x)*k/count,a.y+(b.y-a.y)*k/count));
          }
          samples.sort((a,b)=>a-b);item.level=samples[Math.floor((samples.length-1)*.2)];
        }else item.levels=item.path.map(p=>rawAt(p.x,p.y));
      }
      return true;
    }
    build(object,settings){
      const path=MapShapes.path(object),lake=object.kind==='lake',radius=lake?0:(object.width||16)/2;
      const blend=clamp(Math.min(settings.width,settings.height)*.018,8,30);
      const xs=path.map(p=>p.x),ys=path.map(p=>p.y),pad=radius+blend+3;
      const x0=Math.max(0,Math.min(...xs)-pad),y0=Math.max(0,Math.min(...ys)-pad);
      const x1=Math.min(settings.width,Math.max(...xs)+pad),y1=Math.min(settings.height,Math.max(...ys)+pad);
      const step=Math.max(1,Math.max(x1-x0,y1-y0)/256),w=Math.max(2,Math.ceil((x1-x0)/step)+1),h=Math.max(2,Math.ceil((y1-y0)/step)+1);
      const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.translate(-x0/step+.5,-y0/step+.5);ctx.scale(1/step,1/step);
      ctx.beginPath();ctx.moveTo(path[0].x,path[0].y);for(const p of path.slice(1))ctx.lineTo(p.x,p.y);
      if(lake){ctx.closePath();ctx.fill();}else{ctx.lineWidth=radius*2;ctx.lineCap=ctx.lineJoin='round';ctx.stroke();}
      const mask=ctx.getImageData(0,0,w,h).data,dist=new Float32Array(w*h),weight=new Float32Array(w*h);
      for(let i=0;i<dist.length;i++)dist[i]=mask[i*4+3]>127?0:1e8;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;if(x)dist[i]=Math.min(dist[i],dist[i-1]+step);if(y){dist[i]=Math.min(dist[i],dist[i-w]+step);if(x)dist[i]=Math.min(dist[i],dist[i-w-1]+step*Math.SQRT2);if(x+1<w)dist[i]=Math.min(dist[i],dist[i-w+1]+step*Math.SQRT2);}
      }
      for(let y=h-1;y>=0;y--)for(let x=w-1;x>=0;x--){
        const i=y*w+x;if(x+1<w)dist[i]=Math.min(dist[i],dist[i+1]+step);if(y+1<h){dist[i]=Math.min(dist[i],dist[i+w]+step);if(x)dist[i]=Math.min(dist[i],dist[i+w-1]+step*Math.SQRT2);if(x+1<w)dist[i]=Math.min(dist[i],dist[i+w+1]+step*Math.SQRT2);}
        weight[i]=1-smooth(dist[i]/blend);
      }
      const segments=lake?null:new Uint32Array(w*h),fractions=lake?null:new Float32Array(w*h);
      if(!lake)for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x;if(!weight[i])continue;let best=Infinity;
        for(let s=1;s<path.length;s++){
          const a=path[s-1],b=path[s],dx=b.x-a.x,dy=b.y-a.y,t=clamp(((x0+x*step-a.x)*dx+(y0+y*step-a.y)*dy)/(dx*dx+dy*dy||1),0,1);
          const d=(x0+x*step-a.x-t*dx)**2+(y0+y*step-a.y-t*dy)**2;
          if(d<best){best=d;segments[i]=s-1;fractions[i]=t;}
        }
      }
      return {lake,path,x0,y0,x1,y1,step,w,h,weight,segments,fractions,level:0,levels:[]};
    }
    applyItem(item,x,y,value){
      if(x<item.x0||y<item.y0||x>item.x1||y>item.y1)return value;
      const gx=clamp((x-item.x0)/item.step,0,item.w-1),gy=clamp((y-item.y0)/item.step,0,item.h-1),ix=Math.min(item.w-2,Math.floor(gx)),iy=Math.min(item.h-2,Math.floor(gy)),fx=gx-ix,fy=gy-iy;
      const base=iy*item.w+ix;
      if(item.lake){const a=item.weight[base]*(1-fx)+item.weight[base+1]*fx,b=item.weight[base+item.w]*(1-fx)+item.weight[base+item.w+1]*fx;return value+(item.level-value)*(a*(1-fy)+b*fy);}
      let correction=0;
      for(let row=0;row<2;row++)for(let col=0;col<2;col++){
        const i=base+row*item.w+col,k=(col?fx:1-fx)*(row?fy:1-fy),s=item.segments[i],t=item.fractions[i];
        const level=item.levels[s]*(1-t)+item.levels[s+1]*t;
        correction+=(level-value)*item.weight[i]*k;
      }return value+correction;
    }
    apply(x,y,value){for(const item of this.items)value=this.applyItem(item,x,y,value);return value;}
    expandBounds(bounds,state){
      const b={...bounds},sx=(state.resolutionX-1)/state.settings.width,sy=(state.resolutionY-1)/state.settings.height;
      const used=new Set();let grew=true;
      while(grew){grew=false;for(const item of this.items){
        if(used.has(item))continue;
        const x0=Math.floor(item.x0*sx),y0=Math.floor(item.y0*sy),x1=Math.ceil(item.x1*sx),y1=Math.ceil(item.y1*sy);
        if(x0>b.x1||y0>b.y1||x1<b.x0||y1<b.y0)continue;
        used.add(item);b.x0=Math.min(b.x0,x0);b.y0=Math.min(b.y0,y0);b.x1=Math.max(b.x1,x1);b.y1=Math.max(b.y1,y1);grew=true;
      }}return b;
    }
    field(state,bounds=null){
      if(!this.items.length){this.cachedField=null;return state.heights;}
      const w=state.resolutionX,h=state.resolutionY,dx=state.settings.width/(w-1),dy=state.settings.height/(h-1);
      const partial=bounds&&this.fieldKey===this.key&&this.fieldWidth===w&&this.fieldHeight===h&&this.cachedField;
      const area=partial?this.expandBounds(bounds,state):{x0:0,y0:0,x1:w-1,y1:h-1};
      const ax=Math.max(0,area.x0),ay=Math.max(0,area.y0),bx=Math.min(w-1,area.x1),by=Math.min(h-1,area.y1);
      const result=partial?this.cachedField:state.heights.slice();
      if(partial)for(let y=ay;y<=by;y++)result.set(state.heights.subarray(y*w+ax,y*w+bx+1),y*w+ax);
      for(const item of this.items){
        const x0=Math.max(ax,Math.floor(item.x0/dx)),x1=Math.min(bx,Math.ceil(item.x1/dx)),y0=Math.max(ay,Math.floor(item.y0/dy)),y1=Math.min(by,Math.ceil(item.y1/dy));
        for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const i=y*w+x;result[i]=this.applyItem(item,x*dx,y*dy,result[i]);}
      }
      this.cachedField=result;this.fieldKey=this.key;this.fieldWidth=w;this.fieldHeight=h;
      return result;
    }
  }
  globalThis.WaterSurface=WaterSurface;
})();
