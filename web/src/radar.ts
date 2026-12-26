// Observed radar: what has fallen in the last hours, from GeoMet. Never a forecast.
import { CANADA, boxKey, drawPicture, picture, query, viewBox, type Box, type Picture, type Transform } from './wms';
type Frame={time:string;image:Picture};
export const RADAR='Radar_1km_SfcPrecipType';
const layer=RADAR;
let box:Box=CANADA;let opacity=.73;
export const setRadarOpacity=(v:number)=>{opacity=v;redraw()};
let frames:Frame[]=[], selected=0, playing=false, active=false, busy=false, error=false, fetched=0;
let redraw=()=>{}, notify=()=>{};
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
 return result.map(t=>new Date(t).toISOString().slice(0,19)+'Z'); // GeoMet lists whole seconds
}
const image=async(time:string):Promise<Frame>=>({time,image:await picture(layer,time,box)});
async function refresh(){
 if(!active||busy)return;
 busy=true;error=false;notify();const used=boxKey(box);
 try{
  const r=await fetch(query({request:'GetCapabilities',layer}),{signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('Radar capabilities unavailable');
  const times=timestamps(await r.text());
  const result:Frame[]=[];
  // Newest first, two concurrent frames per batch; stop when closed.
  for(let i=times.length;i>0&&active;i-=2){
   const batch=times.slice(Math.max(0,i-2),i);
   const next=await Promise.allSettled(batch.map(image));
   for(const item of next)if(item.status==='fulfilled')result.push(item.value);
   if(result.length){const current=frames[selected]?.time;frames=result.slice().sort((a,b)=>a.time.localeCompare(b.time));selected=playing?Math.max(0,frames.findIndex(f=>f.time===current)):frames.length-1;notify();redraw()}
  }
  if(!result.length&&active)throw Error('No radar images');
  fetched=Date.now();
 }catch{error=true}finally{busy=false;notify();redraw();if(active&&used!==boxKey(box))void refresh()}
}
export function initRadar(draw:()=>void,change:()=>void){
 redraw=draw;notify=change;
 const slider=document.getElementById('radar-frame') as HTMLInputElement,play=document.getElementById('radar-play') as HTMLButtonElement;
 slider.oninput=()=>{playing=false;selected=Number(slider.value);notify();redraw()};
 play.onclick=()=>{playing=!playing;notify()};
 setInterval(()=>{if(active&&playing&&frames.length>1){selected=(selected+1)%frames.length;notify();redraw()}},650);
 setInterval(()=>{if(active)void refresh()},6*60000);
}
/** The map stopped moving: ask for sharper images if it is now closer in. */
export function radarView(tr:Transform){
 const next=viewBox(tr);if(boxKey(next)===boxKey(box))return;
 box=next;fetched=0;if(active)void refresh();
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
 drawPicture(ctx,f.image,tr,opacity);
 ctx.canvas.dataset.radarTimestamp=f.time;
}
