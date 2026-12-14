import { project } from './projection';
type Transform={scale:number;x:number;y:number};
type Frame={time:string;image:HTMLCanvasElement};
type P=[number,number];
const endpoint='https://geo.weather.gc.ca/geomet';
const layer='Radar_1km_SfcPrecipType';
const box={west:-142,east:-52,south:40,north:84};
const width=960,height=480,resolution=1400;
const nodes=Array.from({length:25*13},(_,i)=>project(box.west+(box.east-box.west)*(i%25)/24,box.north-(box.north-box.south)*Math.floor(i/25)/12));
const minX=Math.min(...nodes.map(p=>p[0])),maxX=Math.max(...nodes.map(p=>p[0]));
const minY=Math.min(...nodes.map(p=>p[1])),maxY=Math.max(...nodes.map(p=>p[1]));
const scale=resolution/(maxX-minX);
let frames:Frame[]=[], selected=0, playing=false, active=false, busy=false, error=false, fetched=0;
let redraw=()=>{}, notify=()=>{};
const query=(params:Record<string,string>)=>endpoint+'?'+new URLSearchParams({service:'WMS',version:'1.3.0',...params});
function timestamps(xml:string):string[]{
 const doc=new DOMParser().parseFromString(xml,'application/xml');
 const target=Array.from(doc.getElementsByTagNameNS('*','Layer')).find(n=>Array.from(n.children).some(c=>c.localName==='Name'&&c.textContent?.trim()===layer));
 const dim=target&&Array.from(target.getElementsByTagNameNS('*','Dimension')).find(n=>n.getAttribute('name')?.toLowerCase()==='time');
 if(!dim)throw Error('Radar time dimension missing');
 const times:number[]=[];
 for(const entry of (dim.textContent??'').trim().split(',')){
  const [start,end,period]=entry.trim().split('/');
  if(end&&period){
   const p=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(period);
   if(!p)continue;const step=(Number(p[1]||0)*3600+Number(p[2]||0)*60+Number(p[3]||0))*1000,a=Date.parse(start),b=Date.parse(end);
   if(step>0&&Number.isFinite(a)&&Number.isFinite(b)&&b>=a)for(let t=b;t>=a&&t>=b-3*3600000&&times.length<100;t-=step)times.push(t);
  }else if(Number.isFinite(Date.parse(start)))times.push(Date.parse(start));
 }
 const now=Date.now(),result=Array.from(new Set(times)).filter(t=>t<=now+5*60000&&t>=now-4*3600000).sort((a,b)=>a-b).slice(-8);
 if(!result.length)throw Error('No recent radar frames');
 return result.map(t=>new Date(t).toISOString());
}
function triangle(ctx:CanvasRenderingContext2D,img:ImageBitmap,s:P[],d:P[]){
 const [a,b,c]=s,[u,v,w]=d,det=(b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]);
 if(!det)return;
 const A=((v[0]-u[0])*(c[1]-a[1])-(w[0]-u[0])*(b[1]-a[1]))/det;
 const C=((w[0]-u[0])*(b[0]-a[0])-(v[0]-u[0])*(c[0]-a[0]))/det;
 const B=((v[1]-u[1])*(c[1]-a[1])-(w[1]-u[1])*(b[1]-a[1]))/det;
 const D=((w[1]-u[1])*(b[0]-a[0])-(v[1]-u[1])*(c[0]-a[0]))/det;
 ctx.save();ctx.beginPath();ctx.moveTo(...u);ctx.lineTo(...v);ctx.lineTo(...w);ctx.closePath();ctx.clip();
 ctx.setTransform(A,B,C,D,u[0]-A*a[0]-C*a[1],u[1]-B*a[0]-D*a[1]);ctx.drawImage(img,0,0,width,height);ctx.restore();
}
function reproject(img:ImageBitmap){
 const out=document.createElement('canvas');out.width=resolution;out.height=Math.ceil((maxY-minY)*scale);
 const ctx=out.getContext('2d')!;
 const dest=(i:number):P=>[(nodes[i][0]-minX)*scale,(nodes[i][1]-minY)*scale];
 for(let y=0;y<12;y++)for(let x=0;x<24;x++){
  const i=y*25+x,a:P=[x*width/24,y*height/12],b:P=[(x+1)*width/24,y*height/12],c:P=[x*width/24,(y+1)*height/12],d:P=[(x+1)*width/24,(y+1)*height/12];
  triangle(ctx,img,[a,b,c],[dest(i),dest(i+1),dest(i+25)]);
  triangle(ctx,img,[b,d,c],[dest(i+1),dest(i+26),dest(i+25)]);
 }
 return out;
}
async function image(time:string):Promise<Frame>{
 const url=query({request:'GetMap',layers:layer,styles:'',crs:'EPSG:4326',bbox:[box.south,box.west,box.north,box.east].join(','),width:String(width),height:String(height),format:'image/png',transparent:'true',time});
 const r=await fetch(url,{signal:AbortSignal.timeout(15000)});
 if(!r.ok||!r.headers.get('content-type')?.includes('image/'))throw Error('Radar image unavailable');
 const bitmap=await createImageBitmap(await r.blob());
 try{return {time,image:reproject(bitmap)}}finally{bitmap.close()}
}
async function refresh(){
 if(!active||busy)return;
 busy=true;error=false;notify();
 try{
  const r=await fetch(query({request:'GetCapabilities',layer}),{signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('Radar capabilities unavailable');
  const times=timestamps(await r.text()), previous=new Map(frames.map(f=>[f.time,f]));
  const result:Frame[]=[];
  // Newest first, two concurrent frames per batch; stop when closed.
  for(let i=times.length;i>0&&active;i-=2){
   const batch=times.slice(Math.max(0,i-2),i);
   const next=await Promise.allSettled(batch.map(t=>previous.get(t)??image(t)));
   for(const item of next)if(item.status==='fulfilled')result.push(item.value);
   if(result.length){const current=frames[selected]?.time;frames=result.slice().sort((a,b)=>a.time.localeCompare(b.time));selected=playing?Math.max(0,frames.findIndex(f=>f.time===current)):frames.length-1;notify();redraw()}
  }
  if(!result.length&&active)throw Error('No radar images');
  fetched=Date.now();
 }catch{error=true}finally{busy=false;notify();redraw()}
}
export function initRadar(draw:()=>void,change:()=>void){
 redraw=draw;notify=change;
 const slider=document.getElementById('radar-frame') as HTMLInputElement,play=document.getElementById('radar-play') as HTMLButtonElement;
 slider.oninput=()=>{playing=false;selected=Number(slider.value);notify();redraw()};
 play.onclick=()=>{playing=!playing;notify()};
 setInterval(()=>{if(active&&playing&&frames.length>1){selected=(selected+1)%frames.length;notify();redraw()}},650);
 setInterval(()=>{if(active)void refresh()},6*60000);
}
export function enableRadar(value:boolean){
 const was=active;active=value;if(!value)playing=false;
 if(value&&!was&&(!frames.length||Date.now()-fetched>6*60000))void refresh();
}
export function radarState(){
 return {count:frames.length,selected,playing,busy,error,time:frames[selected]?.time??'',stale:!frames.length||Date.now()-Date.parse(frames[frames.length-1].time)>45*60000};
}
export function drawRadar(ctx:CanvasRenderingContext2D,tr:Transform){
 ctx.canvas.dataset.radarFrames=String(frames.length);
 const f=frames[selected];ctx.canvas.dataset.radarTimestamp='';
 if(!active||!f||radarState().stale)return;
 ctx.save();ctx.globalAlpha=.73;ctx.drawImage(f.image,minX*tr.scale+tr.x,minY*tr.scale+tr.y,(maxX-minX)*tr.scale,(f.image.height/scale)*tr.scale);ctx.restore();
 ctx.canvas.dataset.radarTimestamp=f.time;
}
