import { project } from './projection';
type Frame = { time?:string; temp?:number|null; condition?:string; conditionFr?:string; wind?:number|null; gust?:number|null; pop?:number|null };
type Place = { lon:number; lat:number; name:string; nameFr:string; time:string; current:Frame; hours:Frame[] };
let places:Place[]=[]; let updated=''; let available=false;
let enabled=false; let hour=0;
let callback=()=>{};
export function weatherMoving(){return enabled&&available&&places.length>0}
export function initWeather(redraw:()=>void){
 callback=redraw;
 const toggle=document.getElementById('weather-toggle') as HTMLButtonElement;
 const controls=document.getElementById('weather-controls')!;
 const slider=document.getElementById('weather-hour') as HTMLInputElement;
 const status=document.getElementById('weather-status')!;
 const label=document.getElementById('weather-time')!;
 const update=()=>{
  const fr=document.documentElement.lang==='fr';
  label.textContent=hour===0?(fr?'Maintenant':'Now'):'+'+hour+' h';
  status.textContent=available?(fr?'Prévisions locales · ':'City forecasts · ')+new Date(updated).toLocaleString(fr?'fr-CA':'en-CA'):(fr?'Données indisponibles':'Weather unavailable');
  callback();
 };
 toggle.onclick=()=>{enabled=!enabled;toggle.setAttribute('aria-pressed',String(enabled));controls.hidden=!enabled;update()};
 slider.oninput=()=>{hour=Number(slider.value);update()};
 async function load(){
  try{
   const res=await fetch('https://raw.githubusercontent.com/khaled-agi/canada-power-map/resilience-data/resilience.json?m='+Math.floor(Date.now()/60000),{cache:'no-store'});
   if(!res.ok)throw Error('weather fetch');const data=await res.json();const layer=data.layers?.weather;
   if(!layer?.ok||!Array.isArray(layer.rows)||!layer.rows.length)throw Error('weather unavailable');
   updated=layer.updated;places=layer.rows;available=Date.now()-Date.parse(updated)<3*3600000;
  }catch{available=false}update();
 }
 load();setInterval(load,15*60000);
 if(new URLSearchParams(location.search).get('weather')==='1')toggle.click();
}
function selected(p:Place):Frame|undefined{
 const target=Date.now()+hour*3600000;
 if(hour===0&&p.current?.temp!=null&&Date.now()-Date.parse(p.current.time||'')<3*3600000&&p.current.condition)return p.current;
 let best:Frame|undefined;let d=Infinity;
 for(const f of p.hours||[]){const dist=Math.abs(Date.parse(f.time||'')-target);if(dist<d){best=f;d=dist}}
 return d<=90*60000?best:undefined;
}
export function drawWeather(ctx:CanvasRenderingContext2D,tr:{scale:number;x:number;y:number},time:number,reduced:boolean){
 if(!enabled||!available)return;
 const occupied=new Set<string>();
 ctx.save();
 for(let i=0;i<places.length;i++){
  const p=places[i],f=selected(p);if(!f)continue;
  const [a,b]=project(p.lon,p.lat),x=a*tr.scale+tr.x,y=b*tr.scale+tr.y;
  if(x<0||y<0||x>innerWidth||y>innerHeight)continue;
  const cell=Math.floor(x/47)+','+Math.floor(y/47);if(occupied.has(cell))continue;occupied.add(cell);
  const c=(f.condition||'').toLowerCase();
  const smoke=/smoke/.test(c),ice=/freezing rain|freezing drizzle|ice pellets/.test(c),snow=!ice&&/snow|flurr|blizzard/.test(c),rain=!ice&&!snow&&/rain|shower|drizzle/.test(c),wind=(f.gust??f.wind??0)>=55,cold=(f.temp??0)<=-25;
  if(ice||snow||rain||wind||cold||smoke){
   const color=smoke?'#8b796c':ice?'#8c65ad':snow?'#79a9cb':rain?'#298a9e':wind?'#b67a3c':'#4565b2';
   const g=ctx.createRadialGradient(x,y,1,x,y,32);g.addColorStop(0,color+'66');g.addColorStop(1,color+'00');ctx.fillStyle=g;ctx.fillRect(x-32,y-32,64,64);
   if(ice||snow||rain){ctx.fillStyle=ice?'#9260bf':snow?'#ffffff':'#277ca5';ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1.1;
   for(let j=0;j<8;j++){const px=x-19+(j*17+i*7)%38;const py=y-18+((j*13+(reduced?0:time*(snow?.009:.027)))%36);ctx.beginPath();if(snow||ice){ctx.arc(px,py,snow?1.65:1.4,0,Math.PI*2);ctx.fill()}else{ctx.moveTo(px,py);ctx.lineTo(px-2,py+6);ctx.stroke()}}}
  }
  if(f.temp!=null){ctx.font='11px system-ui';ctx.textAlign='center';ctx.lineWidth=2.5;ctx.strokeStyle='#f4f1e9';ctx.strokeText(Math.round(f.temp)+'°',x,y+3);ctx.fillStyle=ice?'#6a3d8e':'#354c64';ctx.fillText(Math.round(f.temp)+'°',x,y+3)}
 }
 ctx.restore();
}
