import { loadResilience } from './resilience-feed';
import { project } from './projection';
import { initRadar, enableRadar, radarState, drawRadar } from './radar';
type Frame = { time?:string; temp?:number|null; condition?:string; conditionFr?:string; wind?:number|null; gust?:number|null; pop?:number|null };
type Place = { lon:number; lat:number; name:string; nameFr:string; time:string; current:Frame; hours:Frame[] };
let places:Place[]=[]; let updated=''; let available=false;
let enabled=false; let hour=0; let mode:'conditions'|'temp'|'wind'|'radar'='conditions';
let callback=()=>{};
export function weatherMoving(){return enabled&&available&&mode==='conditions'&&places.length>0&&Date.now()-Date.parse(updated)<3*3600000}
let openWeather:(v:boolean)=>void=()=>{};
/** Turn the weather overlay on or off (used by the Risks tab). */
export function setWeather(on:boolean){openWeather(on)}
export const weatherOn=()=>enabled;
export function initWeather(redraw:()=>void){
 callback=redraw;
 const toggle=document.getElementById('weather-toggle') as HTMLButtonElement;
 const controls=document.getElementById('weather-controls')!;
 const slider=document.getElementById('weather-hour') as HTMLInputElement;
 const status=document.getElementById('weather-status')!;
 const label=document.getElementById('weather-time')!;
 const legend=document.getElementById('weather-legend')!;
 const updateRadar=()=>{
  if(mode!=='radar')return;
  const fr=document.documentElement.lang==='fr',r=radarState(),slider=document.getElementById('radar-frame') as HTMLInputElement,play=document.getElementById('radar-play') as HTMLButtonElement;
  slider.max=String(Math.max(0,r.count-1));slider.value=String(r.selected);slider.disabled=r.count<2;
  play.disabled=r.count<2;play.textContent=r.playing?'Pause':(fr?'Lecture':'Play');play.setAttribute('aria-pressed',String(r.playing));
  document.getElementById('radar-time')!.textContent=r.time?new Date(r.time).toLocaleTimeString(fr?'fr-CA':'en-CA',{hour:'numeric',minute:'2-digit'}):'—';
  status.textContent=r.error||(!r.busy&&r.stale)?(fr?'Radar indisponible ou ancien':'Radar unavailable or stale'):r.busy?(fr?'Chargement du radar…':'Loading radar…'):(fr?'Radar observé · ':'Observed radar · ')+r.count+' '+(fr?'images':'frames');
 };
 initRadar(redraw,updateRadar);
 const update=()=>{
  const fr=document.documentElement.lang==='fr';
  document.getElementById('forecast-options')!.hidden=mode==='radar';document.getElementById('radar-options')!.hidden=mode!=='radar';legend.hidden=mode==='radar';
  document.querySelectorAll<HTMLElement>('.weather-foot').forEach(x=>{if(x.parentElement===controls)x.hidden=mode==='radar'});
  enableRadar(enabled&&mode==='radar');
  if(mode==='radar'){updateRadar();callback();return}
  label.textContent=hour===0?(fr?'Maintenant':'Now'):'+'+hour+' h · '+new Date(Date.now()+hour*3600000).toLocaleTimeString(fr?'fr-CA':'en-CA',{hour:'numeric',minute:'2-digit'});
  const colors=mode==='conditions'?[['#86b6d9',fr?'Neige':'Snow'],['#298a9e',fr?'Pluie':'Rain'],['#9468b6',fr?'Verglas':'Ice'],['#8b796c',fr?'Fumée':'Smoke'],['#b67a3c',fr?'Vent fort':'Strong wind'],['#4565b2',fr?'Froid extrême':'Extreme cold']]:mode==='temp'?[['#4e69af','≤ −25°'],['#729bc9','−24…−10°'],['#8aab9b','−9…0°'],['#cf9a5f','1…15°'],['#b95b40','> 15°']]:[['#829e9f','0–29'],['#c49a58','30–54'],['#b26947','55–69'],['#954d61','70+ km/h']];
  legend.replaceChildren(...colors.map(([c,n])=>{const a=document.createElement('span'),dot=document.createElement('i');dot.style.background=c;a.append(dot,document.createTextNode(n));return a}));
  status.textContent=available?(fr?'Prévisions locales · ':'City forecasts · ')+new Date(updated).toLocaleString(fr?'fr-CA':'en-CA'):(fr?'Données indisponibles':'Weather unavailable')+(updated?' · '+new Date(updated).toLocaleString(fr?'fr-CA':'en-CA'):'');
  callback();
 };
 function open(value:boolean){enabled=value;toggle.setAttribute('aria-pressed',String(enabled));controls.hidden=!enabled;const url=new URL(location.href);if(enabled)url.searchParams.set('weather','1');else url.searchParams.delete('weather');history.replaceState(null,'',url);update()}
 toggle.onclick=()=>open(!enabled||Boolean(controls.hidden));
 openWeather=open;
 document.getElementById('weather-close')!.onclick=()=>{open(false);toggle.focus()};
 document.getElementById('layers-weather')!.onclick=()=>open(true);
 document.querySelectorAll<HTMLButtonElement>('[data-weather-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.weatherMode as typeof mode;const u=new URL(location.href);if(mode==='conditions')u.searchParams.delete('weatherMode');else u.searchParams.set('weatherMode',mode);history.replaceState(null,'',u);document.querySelectorAll('[data-weather-mode]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));update()});
 new MutationObserver(update).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
 slider.oninput=()=>{hour=Number(slider.value);update()};
 async function load(){
  try{
   const data=await loadResilience();const layer=data.layers.weather;
   if(!layer?.ok||!Array.isArray(layer.rows)||!layer.rows.length){if(layer?.updated)updated=layer.updated;throw Error('weather unavailable')}
   updated=layer.updated;places=layer.rows;available=Date.now()-Date.parse(updated)<3*3600000;
  }catch{available=false}update();
 }
 load();setInterval(load,15*60000);
 const params=new URLSearchParams(location.search);const requested=params.get('weatherMode');if(requested&&['conditions','temp','wind','radar'].includes(requested)){mode=requested as typeof mode;document.querySelectorAll<HTMLButtonElement>('[data-weather-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.weatherMode===mode)))}
 if(params.get('weather')==='1')open(true);
}
function selected(p:Place):Frame|undefined{
 const target=Date.now()+hour*3600000;
 if(hour===0&&p.current?.temp!=null&&Math.abs(Date.now()-Date.parse(p.current.time||''))<3*3600000&&p.current.condition)return p.current;
 let best:Frame|undefined;let d=Infinity;
 for(const f of p.hours||[]){const dist=Math.abs(Date.parse(f.time||'')-target);if(dist<d){best=f;d=dist}}
 return d<=90*60000?best:undefined;
}
export function drawWeather(ctx:CanvasRenderingContext2D,tr:{scale:number;x:number;y:number},time:number,reduced:boolean){
 ctx.canvas.dataset.weatherLocations='0';
 ctx.canvas.dataset.radarTimestamp='';
 if(!enabled)return;
 if(mode==='radar'){drawRadar(ctx,tr);return}
 if(!available||Date.now()-Date.parse(updated)>3*3600000)return;
 const occupied=new Set<string>();
 ctx.save();
 for(let i=0;i<places.length;i++){
  const p=places[i],f=selected(p);if(!f)continue;
  const [a,b]=project(p.lon,p.lat),x=a*tr.scale+tr.x,y=b*tr.scale+tr.y;
  if(x<0||y<0||x>innerWidth||y>innerHeight)continue;
  const spacing=mode==='conditions'?47:58;const cell=Math.floor(x/spacing)+','+Math.floor(y/spacing);if(occupied.has(cell))continue;occupied.add(cell);
  const c=(f.condition||'').toLowerCase();
  const smoke=/smoke/.test(c),ice=/freezing rain|freezing drizzle|ice pellets/.test(c),snow=!ice&&/snow|flurr|blizzard/.test(c),rain=!ice&&!snow&&/rain|shower|drizzle/.test(c),wind=(f.gust??f.wind??0)>=55,cold=(f.temp??0)<=-25;
  if(mode!=='conditions'){
   const v=mode==='temp'?f.temp:(f.gust??f.wind);if(v==null)continue;
   const col=mode==='temp'?(v<=-25?'#4e69af':v<=-10?'#729bc9':v<=0?'#8aab9b':v<=15?'#cf9a5f':'#b95b40'):(v>=70?'#954d61':v>=55?'#b26947':v>=30?'#c49a58':'#829e9f');
   ctx.beginPath();ctx.arc(x,y,15,0,Math.PI*2);ctx.fillStyle=col;ctx.fill();ctx.strokeStyle='#f4f1e9';ctx.lineWidth=1.5;ctx.stroke();ctx.font='bold 11px system-ui';ctx.textAlign='center';ctx.fillStyle='#fff';ctx.fillText(Math.round(v)+(mode==='temp'?'°':''),x,y+4);continue;
  }
  if(ice||snow||rain||wind||cold||smoke){
   const color=smoke?'#8b796c':ice?'#8c65ad':snow?'#79a9cb':rain?'#298a9e':wind?'#b67a3c':'#4565b2';
   const g=ctx.createRadialGradient(x,y,1,x,y,32);g.addColorStop(0,color+'66');g.addColorStop(1,color+'00');ctx.fillStyle=g;ctx.fillRect(x-32,y-32,64,64);
   if(ice||snow||rain){ctx.fillStyle=ice?'#9260bf':snow?'#ffffff':'#277ca5';ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1.1;
   for(let j=0;j<8;j++){const px=x-19+(j*17+i*7)%38;const py=y-18+((j*13+(reduced?0:time*(snow?.009:.027)))%36);ctx.beginPath();if(snow||ice){ctx.arc(px,py,snow?1.65:1.4,0,Math.PI*2);ctx.fill()}else{ctx.moveTo(px,py);ctx.lineTo(px-2,py+6);ctx.stroke()}}}
  }
  if(f.temp!=null){ctx.font='11px system-ui';ctx.textAlign='center';ctx.lineWidth=2.5;ctx.strokeStyle='#f4f1e9';ctx.strokeText(Math.round(f.temp)+'°',x,y+3);ctx.fillStyle=ice?'#6a3d8e':'#354c64';ctx.fillText(Math.round(f.temp)+'°',x,y+3)}
 }
 ctx.canvas.dataset.weatherLocations=String(occupied.size);
 ctx.restore();
}
