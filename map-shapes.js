/* Shared map geometry: same sampled paths are used for drawing and picking. */
((root) => {
  const TYPES = ["land", "region", "water", "road", "building", "route", "poi", "label", "freehand"];
  const SHAPES = {
    rectangle: [[0,0],[1,0],[1,1],[0,1]],
    l: [[0,0],[.4,0],[.4,.6],[1,.6],[1,1],[0,1]],
    u: [[0,0],[.3,0],[.3,.7],[.7,.7],[.7,0],[1,0],[1,1],[0,1]],
    t: [[0,0],[1,0],[1,.35],[.65,.35],[.65,1],[.35,1],[.35,.35],[0,.35]]
  };
  function center(points) { return points.reduce((a,p)=>({x:a.x+p.x/points.length,y:a.y+p.y/points.length}),{x:0,y:0}); }
  function rotate(points, degrees, pivot = center(points)) {
    const c=Math.cos(degrees*Math.PI/180),s=Math.sin(degrees*Math.PI/180);
    return points.map(p=>({x:pivot.x+(p.x-pivot.x)*c-(p.y-pivot.y)*s,y:pivot.y+(p.x-pivot.x)*s+(p.y-pivot.y)*c}));
  }
  function shapePoints(shape,x,y,width,height,angle=0) {
    const template=shape==="ellipse"?Array.from({length:48},(_,i)=>[.5+.5*Math.cos(i*Math.PI/24),.5+.5*Math.sin(i*Math.PI/24)]):SHAPES[shape]||SHAPES.rectangle;
    return rotate(template.map(([px,py])=>({x:x+px*width,y:y+py*height})),angle);
  }
  function isClosed(o) { return ["region","land","building"].includes(o.type)||(o.type==="water"&&o.kind==="lake"); }
  function canEditVertices(o) { return o.type!=="freehand" && o.type!=="poi" && o.type!=="label" && !(o.type==="building"&&o.shape==="ellipse"); }
  function smoothPoints(points, closed=false, steps=12) {
    if(points.length<3)return points.map(p=>({...p}));
    const result=[],n=points.length,count=closed?n:n-1;
    const at=i=>points[closed?(i+n)%n:Math.max(0,Math.min(n-1,i))];
    for(let i=0;i<count;i++) {
      const a=at(i-1),b=at(i),c=at(i+1),d=at(i+2);
      // Hermite tangents pass through every control point with restrained curvature.
      for(let j=0;j<steps;j++){const t=j/steps,t2=t*t,t3=t2*t;const h0=2*t3-3*t2+1,h1=t3-2*t2+t,h2=-2*t3+3*t2,h3=t3-t2;
        result.push({x:h0*b.x+h1*(c.x-a.x)*.35+h2*c.x+h3*(d.x-b.x)*.35,y:h0*b.y+h1*(c.y-a.y)*.35+h2*c.y+h3*(d.y-b.y)*.35});}
    }
    result.push({...points[closed?0:n-1]});return result;
  }
  function path(o) { return o.smooth && ["road","water"].includes(o.type)?smoothPoints(o.points,isClosed(o)):o.points; }
  function dimensions(o) {
    const pts=rotate(o.points,-(o.angle||0));const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
    return {width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)};
  }
  function resizeBuilding(o,width,height,angle) {
    const pivot=center(o.points),local=rotate(o.points,-(o.angle||0),pivot),old=dimensions(o);
    return rotate(local.map(p=>({x:pivot.x+(p.x-pivot.x)*width/Math.max(.001,old.width),y:pivot.y+(p.y-pivot.y)*height/Math.max(.001,old.height)})),angle,pivot);
  }
  function simplify(points,tolerance) {
    if(points.length<3)return points.map(p=>({...p}));
    const result=[points[0]];let last=points[0];
    for(let i=1;i<points.length-1;i++)if(Math.hypot(points[i].x-last.x,points[i].y-last.y)>=tolerance){last=points[i];result.push(last);}
    result.push(points[points.length-1]);return result;
  }
  const api={TYPES,shapePoints,isClosed,canEditVertices,smoothPoints,path,dimensions,resizeBuilding,rotate,simplify};
  if(typeof module!=="undefined"&&module.exports)module.exports=api;else root.MapShapes=api;
})(globalThis);
