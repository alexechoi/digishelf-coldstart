// Plan in ground-plane coordinates. Each actor keeps a clear patch of snow around their feet.
const footClearance = 10;
const groundScale = 1.55;
const distance = (a,b) => Math.hypot((a[0]-b[0])*groundScale,a[1]-b[1]);

function clearSegment(from,to,obstacles) {
  const dx=(to[0]-from[0])*groundScale, dy=to[1]-from[1], length=dx*dx+dy*dy;
  return obstacles.every(center=>{
    const x=(center[0]-from[0])*groundScale,y=center[1]-from[1];
    const along=length?Math.max(0,Math.min(1,(x*dx+y*dy)/length)):0;
    // Allow someone already inside a footprint (e.g. an old save) to step out.
    if(x*x+y*y<footClearance**2 && x*dx+y*dy<0)return true;
    return Math.hypot(x-along*dx,y-along*dy)>=footClearance-.00001;
  });
}
function ring(center) {
  const samples=12,r=(footClearance+.45)/Math.cos(Math.PI/samples);
  return Array.from({length:samples},(_,i)=>{
    const angle=i*2*Math.PI/samples;
    return [center[0]+r*Math.cos(angle)/groundScale,center[1]+r*Math.sin(angle)];
  });
}
function planWalk(from,wanted,obstacles) {
  const onSnow=p=>distance(p,ground(p))<.001;
  const free=p=>onSnow(p)&&obstacles.every(o=>distance(p,o)>=footClearance);
  if(free(wanted)&&clearSegment(from,wanted,obstacles))return [wanted];
  const detours=obstacles.flatMap(ring).filter(free);
  // A shared stall or a tap on occupied snow resolves to the closest free standing spot.
  const goal=free(wanted)?wanted:detours.slice().sort((a,b)=>
    distance(a,wanted)-distance(b,wanted)||distance(a,from)-distance(b,from))[0];
  if(!goal)return [];
  if(clearSegment(from,goal,obstacles))return [goal];
  const points=[from,goal,...detours],cost=points.map(()=>Infinity),parent=[],visited=new Set();
  cost[0]=0;
  while(true){
    let best=-1;
    for(let i=0;i<points.length;i++){
      if(!visited.has(i)&&cost[i]<Infinity&&(best<0||cost[i]<cost[best]))best=i;
    }
    if(best<0)return [];
    if(best===1)break;
    visited.add(best);
    for(let i=1;i<points.length;i++){
      if(visited.has(i))continue;
      const next=cost[best]+distance(points[best],points[i]);
      if(next<cost[i]&&clearSegment(points[best],points[i],obstacles)){
        cost[i]=next;parent[i]=best;
      }
    }
  }
  const route=[];
  for(let i=1;i!==0;i=parent[i])route.unshift(points[i]);
  return route;
}
