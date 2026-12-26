import { chipNode, layerHealth, noteTexts, reasonText, SOURCES, statusOf, timesText, type Health, type Status } from './freshness';
import { loadResilience } from './resilience-feed';
import { project } from './projection';

type Point = [number, number];
type Transform = { scale: number; x: number; y: number };
type Row = {
  id?:string; name?:string; nameFr?:string; lon?:number; lat?:number; province?:string; time?:string;
  level?:number|null; flow?:number|null; levelChange?:number; changeHours?:number; aqhi?:number; kind?:string; severity?:string; description?:string;
  status?:string; eta?:string|number; impact?:string|number; businesses?:string|number; sensor?:string; address?:string;
  region?:string; system?:string; issued?:string; details?:string;
  properties?:Record<string,unknown>; geometry?:{type:string;coordinates:unknown};
};
type Layer = { ok:boolean; retained?:boolean; updated:string; rows:Row[]; source?:string; health?:Health };
type Key = 'warnings'|'water'|'air'|'roads'|'roadsQc'|'fires'|'municipal'|'municipalCalgary'|'drinking'|'warming'|'telecom';
const defs:Record<Key,{en:string;fr:string;color:string;scope:string;scopeFr:string;url:string;map:boolean}>={
 warnings:{en:'Weather alerts',fr:'Alertes météo',color:'#b14b32',scope:'ECCC warning areas',scopeFr:'Zones d’alerte ECCC',url:'https://weather.gc.ca/warnings/index_e.html',map:true},
 water:{en:'Water levels',fr:'Niveaux d’eau',color:'#167a9f',scope:'National monitoring stations',scopeFr:'Stations nationales',url:'https://wateroffice.ec.gc.ca/',map:true},
 air:{en:'Air quality',fr:'Qualité de l’air',color:'#728236',scope:'AQHI reporting locations',scopeFr:'Stations CAS',url:'https://weather.gc.ca/airquality/pages/index_e.html',map:true},
 roads:{en:'Road disruptions',fr:'Perturbations routières',color:'#895793',scope:'British Columbia only',scopeFr:'Colombie-Britannique seulement',url:'https://www.drivebc.ca/',map:true},
 roadsQc:{en:'Québec roadwork',fr:'Travaux routiers du Québec',color:'#895793',scope:'MTMD-managed roads; work in progress only',scopeFr:'Routes du MTMD; travaux en cours seulement',url:'https://www.quebec511.gouv.qc.ca/',map:true},
 fires:{en:'Satellite hotspots',fr:'Points chauds satellites',color:'#d36b24',scope:'Latest dated CWFIS archive; not fire perimeters',scopeFr:'Archive CWFIS datée; pas des périmètres',url:'https://cwfis.cfs.nrcan.gc.ca/',map:true},
 municipal:{en:'Municipal water',fr:'Eau municipale',color:'#1763bc',scope:'Kitchener pilot only',scopeFr:'Projet pilote de Kitchener',url:'https://www.kitchenerutilities.ca/',map:true},
 municipalCalgary:{en:'Calgary water-main records',fr:'Conduites d’eau de Calgary',color:'#1763bc',scope:'City-published records; service outage not confirmed',scopeFr:'Relevés municipaux; interruption non confirmée',url:'https://www.calgary.ca/water/water-utility/water-outages.html',map:true},
 drinking:{en:'Drinking-water advisories',fr:'Avis sur l’eau potable',color:'#187f9b',scope:'ISC short-term records; no precise mapped location',scopeFr:'Avis à court terme de SAC; sans coordonnées précises',url:'https://isc.gc.ca/eng/1562856509704/1562856530304',map:false},
 warming:{en:'Warming centres',fr:'Centres de réchauffement',color:'#996431',scope:'Toronto directory; open status unconfirmed',scopeFr:'Répertoire de Toronto; ouverture non confirmée',url:'https://www.toronto.ca/community-people/housing-shelter/homeless-help/toronto-warming-centres/',map:false},
 telecom:{en:'Internet disruption signals',fr:'Perturbations Internet',color:'#7951a5',scope:'Canada-wide IODA signals; not tower status',scopeFr:'Signaux nationaux IODA; pas d’état des antennes',url:'https://ioda.inetintel.cc.gatech.edu/country/CA',map:false},
};
const keys=Object.keys(defs) as Key[];
const enabled=new Set<Key>();let layers:Partial<Record<Key,Layer>>={};
let loaded=false;let changed=()=>{};let focus:((lon:number,lat:number)=>void)|null=null;let hitRoads:{path:Path2D;row:Row;key:Key}[]=[];let hitPoints:{x:number;y:number;key:Key;row:Row}[]=[];
let hitAreas:{path:Path2D;row:Row}[]=[];
const hitCtx=document.createElement('canvas').getContext('2d')!;
let opened:{key:Key;row:Row}|null=null;
const fr=()=>document.documentElement.lang==='fr';
const t=(a:string,b:string)=>fr()?b:a;
const $=(id:string)=>document.getElementById(id)!;
const label=(k:Key)=>fr()?defs[k].fr:defs[k].en;
function node<K extends keyof HTMLElementTagNameMap>(tag:K,value?:string){const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n}
function date(v:unknown){const n=new Date(String(v??''));return Number.isFinite(+n)?n.toLocaleString(fr()?'fr-CA':'en-CA'):'—'}
const lang=()=>fr()?'fr':'en';
const healthOf=(k:Key)=>layerHealth(layers[k]);
const status=(k:Key):Status=>statusOf(SOURCES[k],healthOf(k));
/** Recent enough to draw as current. */
const fresh=(k:Key)=>['live','delayed'].includes(status(k));
/** Old data still shows, faint and still, as the last known picture. */
const shown=(k:Key)=>status(k)!=='unavailable';
const FAINT=.42;
function name(k:Key,r:Row){const p=r.properties;return k==='warnings'?String(p?.[fr()?'feature_name_fr':'feature_name_en']??label(k)):(fr()&&r.nameFr)||r.name||label(k)}
function value(v:unknown){return v==null||v===''?'—':String(v)}
function description(k:Key,r:Row):string[]{
 if(k==='warnings'){const p=r.properties??{};return [String(p[fr()?'alert_name_fr':'alert_name_en']??''),t('Issued: ','Émis : ')+date(p.publication_datetime),t('Expires: ','Expire : ')+date(p.expiration_datetime),String(p[fr()?'alert_text_fr':'alert_text_en']??'')]}
 if(k==='water')return [t('Water level: ','Niveau : ')+value(r.level)+' m',t('Discharge: ','Débit : ')+value(r.flow)+' m³/s',...(r.levelChange!=null?[t('Observed level change: ','Variation observée : ')+(r.levelChange>=0?'+':'')+r.levelChange+' m / '+r.changeHours+' h']:[]),t('Gauge readings are not a flood warning or drinking-water test.','Ces mesures ne sont pas une alerte ni un test de salubrité.')];
 if(k==='air')return ['AQHI / CAS: '+value(r.aqhi)];
 if(k==='roads'||k==='roadsQc')return [value(r.kind)+' · '+value(r.severity),r.description??''];
 if(k==='fires')return [value(r.sensor),t('Satellite detection, not a confirmed active fire perimeter.','Détection satellite, pas un périmètre confirmé.')];
 if(k==='municipal')return [value(r.status),t('Estimated repair: ','Réparation estimée : ')+value(r.eta),t('Units affected: ','Unités touchées : ')+value(r.impact)];
 if(k==='municipalCalgary')return [value(r.status),t('Reported households impacted: ','Ménages touchés signalés : ')+value(r.impact),t('Reported businesses impacted: ','Entreprises touchées signalées : ')+value(r.businesses),r.description??'',t('City records do not establish a confirmed interruption for every address.','Les relevés municipaux ne confirment pas une interruption à chaque adresse.')];
 if(k==='drinking')return [value(r.region),value(r.system),({BWA:t('Boil water','Faire bouillir l’eau'),DNC:t('Do not consume','Ne pas consommer'),DNU:t('Do not use','Ne pas utiliser')} as Record<string,string>)[r.kind??'']??value(r.kind),value(r.issued)];
 if(k==='warming')return [value(r.address),t('Opening status unconfirmed; check the city.','Ouverture non confirmée; vérifiez auprès de la ville.'),value(r.details)];
 return [t('National internet observation, not a local cellular outage.','Observation nationale, pas une panne cellulaire locale.')];
}
function detail(k:Key,r:Row){
 opened={key:k,row:r};const box=$('layer-detail');box.replaceChildren(node('strong',name(k,r)),node('p',label(k)+(r.province?' · '+r.province:'')));
 const mark=node('p');mark.className='layer-times';mark.append(chipNode(status(k),lang()),document.createTextNode(' '+timesText(healthOf(k),lang())));box.append(mark);
 if(r.time)box.append(node('p',(k==='roads'?t('Last updated: ','Mise à jour : '):t('Observed: ','Observé : '))+date(r.time)));
 if(!fresh(k))box.append(node('p',t('This is the last known record, not current conditions.','Dernier relevé connu, pas la situation actuelle.')));
 for(const d of description(k,r))if(d)box.append(node('p',d));
 if(Number.isFinite(r.lon)&&Number.isFinite(r.lat)){const b=node('button',t('Zoom to observation','Zoom sur le relevé'));b.type='button';b.className='layer-focus';b.onclick=()=>focus?.(r.lon!,r.lat!);box.append(b)}
 const a=node('a',t('Official source','Source officielle'));a.href=defs[k].url;a.target='_blank';a.rel='noopener';box.append(a);box.hidden=false;
}
function updateSearch(){
 const q=($('layer-search') as HTMLInputElement).value.trim().toLocaleLowerCase();
 const result=$('layer-search-results');result.replaceChildren();
 if(!q){result.append(node('p',t('Search names, regions or descriptions in the layers you turned on.','Recherchez des noms, régions ou descriptions dans les couches actives.')));return}
 const matches:[Key,Row][]=[];
 for(const k of enabled)if(shown(k))for(const r of layers[k]?.rows??[]){
  if([name(k,r),r.province,r.region,r.description,r.address,r.kind].join(' ').toLocaleLowerCase().includes(q))matches.push([k,r]);
 }
 result.append(node('p',matches.length+' '+t('matching observations','relevés correspondants')+(matches.length>60?t(' · first 60 shown',' · 60 premiers affichés'):'')));
 for(const [k,r] of matches.slice(0,60)){const b=node('button',name(k,r)+' · '+label(k));b.type='button';b.onclick=()=>{detail(k,r);if(Number.isFinite(r.lon)&&Number.isFinite(r.lat))focus?.(r.lon!,r.lat!);$('layer-detail').scrollIntoView({block:'nearest'})};result.append(b)}
}
function updateList(){
 const list=$('layer-options');list.replaceChildren();
 for(const k of keys){
  if(k==='warnings'||k==='water'||k==='roads'||k==='drinking'){const h=node('h3',k==='warnings'?t('Weather & hazards','Météo et risques'):k==='water'?t('Environment','Environnement'):k==='roads'?t('Essential infrastructure','Infrastructures essentielles'):t('Community resources','Ressources communautaires'));h.className='layer-section-label';list.append(h)}
  const d=defs[k],l=layers[k],row=node('div');row.className='layer-row';
  const line=node('label'),check=node('input');check.type='checkbox';check.checked=enabled.has(k);check.onchange=()=>{check.checked?enabled.add(k):enabled.delete(k);if(opened?.key===k&&!check.checked){opened=null;$('layer-detail').hidden=true}updateList();changed()};
  const sw=node('span');sw.className='layer-swatch';sw.style.background=d.color;
  const labelText=node('span',label(k));line.append(check,sw,labelText);row.append(line);
  const s=status(k),right=node('small');right.className=fresh(k)?'layer-ok':'layer-muted';
  right.append(loaded?chipNode(s,lang()):document.createTextNode(t('Loading…','Chargement…')));
  if(loaded&&s!=='unavailable')right.append(document.createTextNode(' '+l!.rows.length));
  row.append(right);
  if(enabled.has(k)){
   const h=healthOf(k),info=node('small',[fr()?d.scopeFr:d.scope,loaded?timesText(h,lang()):'',h?.error?reasonText(h.error,lang()):'',...noteTexts(h,lang())].filter(Boolean).join(' · '));info.className='layer-scope';row.append(info);
   if(!d.map&&l&&shown(k)){
    const result=node('div');result.className='layer-directory';
    if(!l.rows.length)result.append(node('p',fresh(k)?t('The source lists nothing right now. That doesn’t prove conditions are normal.','La source ne signale rien en ce moment. Cela ne prouve pas que tout est normal.'):t('Nothing in the last known data.','Rien dans les dernières données connues.')));
    for(const r of l.rows.slice(0,50)){const b=node('button',name(k,r));b.type='button';b.onclick=()=>detail(k,r);result.append(b)}
    row.append(result);
   }
  }
  list.append(row);
 }
 $('layer-count').textContent=String(enabled.size);
 const keysOn=[...enabled];$('active-layer-summary').textContent=keysOn.length?keysOn.map(label).join(' · '):t('Electricity base map','Carte électrique de base');
 $('active-layer-summary').hidden=!keysOn.length;
 document.querySelectorAll<HTMLButtonElement>('[data-layer-preset]').forEach(b=>{const names:Record<string,Key[]>={hazards:['warnings','fires','air'],water:['water','municipal','municipalCalgary','drinking'],travel:['roads','roadsQc','warnings'],community:['warming','telecom','drinking']};const v=names[b.dataset.layerPreset??'']??[];b.setAttribute('aria-pressed',String(v.length===enabled.size&&v.every(k=>enabled.has(k))))});
 const url=new URL(location.href);if(enabled.size)url.searchParams.set('layers',[...enabled].join(','));else url.searchParams.delete('layers');history.replaceState(null,'',url);
 $('layers-toggle').setAttribute('aria-label',t('Map layers','Couches de la carte')+' ('+enabled.size+')');
 if(opened)detail(opened.key,opened.row);
 updateSearch();
}
export function initLayers(redraw:()=>void,zoom:(lon:number,lat:number)=>void){
 changed=redraw;focus=zoom;$('layer-search').addEventListener('input',updateSearch);const toggle=$('layers-toggle'),controls=$('layer-controls');
 toggle.onclick=()=>{controls.hidden=!controls.hidden;toggle.setAttribute('aria-expanded',String(!controls.hidden));if(!controls.hidden){$('weather-controls').hidden=true;updateList()}};
 $('layers-close').onclick=()=>{controls.hidden=true;toggle.setAttribute('aria-expanded','false');toggle.focus()};
 $('layers-clear').onclick=()=>{enabled.clear();opened=null;$('layer-detail').hidden=true;updateList();changed()};
 $('layers-all').onclick=()=>{for(const k of keys)if(defs[k].map)enabled.add(k);updateList();changed()};
 const presets:Record<string,Key[]>={hazards:['warnings','fires','air'],water:['water','municipal','municipalCalgary','drinking'],travel:['roads','roadsQc','warnings'],community:['warming','telecom','drinking']};
 document.querySelectorAll<HTMLButtonElement>('[data-layer-preset]').forEach(b=>b.onclick=()=>{enabled.clear();for(const k of presets[b.dataset.layerPreset??'']??[])enabled.add(k);opened=null;$('layer-detail').hidden=true;updateList();changed()});

 $('layers-detail-link').setAttribute('href',fr()?'./resilience.html?lang=fr':'./resilience.html');
 const p=new URLSearchParams(location.search).get('layers');
 if(p){for(const k of keys)if(p==='all'&&defs[k].map||p.split(',').includes(k))enabled.add(k);toggle.click()}
 new MutationObserver(()=>{updateList();$('layers-detail-link').setAttribute('href',fr()?'./resilience.html?lang=fr':'./resilience.html')}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
 updateList();
 async function load(){
  try{
   const d=await loadResilience();
   layers=d.layers;
  }catch{/* keep what was loaded before: its age shows */}
  loaded=true;updateList();changed();
 }
 void load();setInterval(load,10*60000);setInterval(()=>{if(!$('layer-controls').hidden)updateList()},60000);
}
function xy(lon:number,lat:number,tr:Transform):Point {const [a,b]=project(lon,lat);return [a*tr.scale+tr.x,b*tr.scale+tr.y]}
function polygon(r:Row,tr:Transform):Path2D|null{
 const g=r.geometry;if(!g||!Array.isArray(g.coordinates))return null;
 const polys=g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[];
 const path=new Path2D();let any=false;
 for(const poly of polys){if(!Array.isArray(poly))continue;for(const ring of poly){if(!Array.isArray(ring))continue;let first=true;for(const coord of ring){if(!Array.isArray(coord)||!Number.isFinite(coord[0])||!Number.isFinite(coord[1]))continue;const [x,y]=xy(coord[0],coord[1],tr);if(first){path.moveTo(x,y);first=false;any=true}else path.lineTo(x,y)}if(!first)path.closePath()}}
 return any?path:null;
}
// Different data types have different visual grammars. Motion is illustrative,
// never a claim about a physical flow direction, traffic speed or fire spread.
function halo(ctx:CanvasRenderingContext2D,x:number,y:number,r:number,color:string,alpha:string){
 const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,color+alpha);g.addColorStop(.55,color+'22');g.addColorStop(1,color+'00');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2);
}
function linePath(r:Row,tr:Transform):Path2D|null{
 const g=r.geometry;if(!g||!Array.isArray(g.coordinates))return null;
 const lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];
 const p=new Path2D();let valid=false;
 for(const line of lines){if(!Array.isArray(line))continue;let n=0;
  for(const c of line){if(!Array.isArray(c)||!Number.isFinite(c[0])||!Number.isFinite(c[1]))continue;const [x,y]=xy(c[0],c[1],tr);if(n++)p.lineTo(x,y);else p.moveTo(x,y)}
  if(n>1)valid=true;
 }return valid?p:null;
}
export function layersMoving(){return (enabled.has('water')&&fresh('water'))||(enabled.has('fires')&&fresh('fires'))||(enabled.has('roads')&&fresh('roads'))||(enabled.has('roadsQc')&&fresh('roadsQc'))}
export function drawLayerFields(ctx:CanvasRenderingContext2D,tr:Transform){
 hitAreas=[];if(!enabled.size)return;
 ctx.save();
 if(enabled.has('air')&&shown('air')){
  ctx.globalAlpha=fresh('air')?1:FAINT;
  // Soft local footprints around reporting stations, not an interpolated national AQHI field.
  const seen=new Set<string>();
  for(const r of layers.air?.rows??[]){if(!Number.isFinite(r.lon)||!Number.isFinite(r.lat)||r.aqhi==null)continue;
   const [x,y]=xy(r.lon!,r.lat!,tr);if(x< -50||y< -50||x>innerWidth+50||y>innerHeight+50)continue;
   const cell=Math.floor(x/24)+','+Math.floor(y/24);if(seen.has(cell))continue;seen.add(cell);
   const color=r.aqhi>=10?'#9a2940':r.aqhi>=7?'#b13d37':r.aqhi>=4?'#bd8a2d':'#558745';
   halo(ctx,x,y,Math.max(14,Math.min(38,tr.scale*30/6371)),color,'58');
  }
 }
 ctx.globalAlpha=fresh('warnings')?1:FAINT;
 if(enabled.has('warnings')&&shown('warnings'))for(const r of layers.warnings?.rows??[]){
  if(/^(ended|cancell?ed)$/i.test(String(r.properties?.status_en??'')))continue;
  if(Date.parse(String(r.properties?.expiration_datetime??''))<=Date.now())continue;
  const p=polygon(r,tr);if(!p)continue;
  const color=String(r.properties?.risk_colour_en??'').toLowerCase();const stroke=color==='red'?'#b52b30':color==='orange'?'#d06b22':color==='yellow'?'#b89012':'#b15c35';
  ctx.fillStyle=stroke+'22';ctx.strokeStyle=stroke+'bb';ctx.lineWidth=1.15;ctx.fill(p,'evenodd');ctx.setLineDash([4,3]);ctx.stroke(p);ctx.setLineDash([]);hitAreas.push({path:p,row:r});
 }
 ctx.restore();
}
export function drawLayers(ctx:CanvasRenderingContext2D,tr:Transform,time:number,reduced:boolean){
 hitPoints=[];hitRoads=[];if(!enabled.size){ctx.canvas.dataset.layerMarkers='0';ctx.canvas.dataset.roadSegments='0';ctx.canvas.dataset.alertAreas='0';return;}
 ctx.save();ctx.lineCap='round';ctx.lineJoin='round';
 const seen=new Set<string>();
 for(const k of keys){if(k==='warnings'||!enabled.has(k)||!defs[k].map||!shown(k))continue;
  const now=fresh(k),still=reduced||!now,full=now?1:FAINT;ctx.globalAlpha=full;
  for(const r of layers[k]?.rows??[]){
   if(!Number.isFinite(r.lon)||!Number.isFinite(r.lat))continue;
   const [x,y]=xy(r.lon!,r.lat!,tr);
   if(k==='roads'||k==='roadsQc'){
    const p=linePath(r,tr);
    if(p){const major=/major|severe/i.test(r.severity??'');ctx.strokeStyle='#f4f1e9';ctx.lineWidth=5;ctx.stroke(p);ctx.strokeStyle=major?'#b25444':'#895793';ctx.lineWidth=2.4;ctx.setLineDash([5,4]);ctx.lineDashOffset=still?0:-(time/120)%9;ctx.stroke(p);ctx.setLineDash([]);ctx.lineDashOffset=0;hitRoads.push({path:p,row:r,key:k});continue}
   }
   if(x<0||y<0||x>innerWidth||y>innerHeight)continue;
   const spacing=k==='water'?20:k==='fires'?22:15;
   const cell=k+':'+Math.floor(x/spacing)+','+Math.floor(y/spacing);if(seen.has(cell))continue;seen.add(cell);
   const phase=still?.4:((time/2600+(r.lon!+180)*.137)%1);
   let color=defs[k].color;
   if(k==='water'){
    const radius=r.flow==null?3:Math.min(9,2.8+Math.log10(1+Math.max(0,r.flow))*1.4);
    const trend=r.levelChange??0;const meaningful=Math.abs(trend)>=.02;
    // Circle size represents logarithmic discharge, ring motion only recent change.
    ctx.strokeStyle=trend>0?'#397f98':'#6a94ac';ctx.lineWidth=1.1;
    if(meaningful){ctx.beginPath();ctx.arc(x,y,radius+2+phase*6,0,Math.PI*2);ctx.globalAlpha=.55*(1-phase)*full;ctx.stroke();ctx.globalAlpha=full}
    ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fillStyle='#167a9f24';ctx.fill();ctx.strokeStyle='#167a9f';ctx.stroke();
    if(meaningful){ctx.beginPath();ctx.moveTo(x-2,y+(trend>0?1:-1));ctx.lineTo(x,y+(trend>0?-2:2));ctx.lineTo(x+2,y+(trend>0?1:-1));ctx.stroke()}
   }else if(k==='fires'){
    const age=(Date.now()-Date.parse(r.time??''))/3600000;const recent=age>=0&&age<=24;
    halo(ctx,x,y,recent?14:10,'#d36b24',recent?'88':'44');ctx.fillStyle=recent?'#c95d28':'#ab8261';ctx.beginPath();ctx.arc(x,y,2.6,0,Math.PI*2);ctx.fill();
    if(recent){ctx.beginPath();ctx.arc(x,y,4+phase*8,0,Math.PI*2);ctx.strokeStyle='#d36b24';ctx.globalAlpha=.6*(1-phase)*full;ctx.lineWidth=1;ctx.stroke();ctx.globalAlpha=full}
   }else if(k==='air'){
    color=(r.aqhi??0)>=7?'#b13d37':(r.aqhi??0)>=4?'#bd8a2d':'#558745';ctx.fillStyle=color;ctx.strokeStyle='#f4f1e9';ctx.lineWidth=1.2;ctx.beginPath();ctx.arc(x,y,6,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.fillStyle='#fff';ctx.font='8px system-ui';ctx.textAlign='center';ctx.fillText(String(Math.round(r.aqhi??0)),x,y+3);
   }else{
    ctx.fillStyle=color;ctx.strokeStyle='#f4f1e9';ctx.lineWidth=1.2;ctx.beginPath();
    if(k==='roads'||k==='roadsQc'){ctx.moveTo(x,y-5);ctx.lineTo(x+5,y+4);ctx.lineTo(x-5,y+4);ctx.closePath()}
    else {ctx.rect(x-4,y-4,8,8)}ctx.fill();ctx.stroke();
   }
   hitPoints.push({x,y,key:k,row:r});
  }
 }
 ctx.restore();
 const canvas=ctx.canvas;
 canvas.dataset.layerMarkers=String(hitPoints.length);
 canvas.dataset.roadSegments=String(hitRoads.length);
 canvas.dataset.alertAreas=String(hitAreas.length);
}
/** Turn one layer on and show the layer panel, from a link elsewhere on the page. */
export function openLayer(key:string){
 if(!keys.includes(key as Key))return;
 enabled.add(key as Key);updateList();changed();
 $('layer-controls').hidden=false;$('weather-controls').hidden=true;$('layers-toggle').setAttribute('aria-expanded','true');
}
export function layerClick(x:number,y:number):boolean{
 let best:typeof hitPoints[number]|undefined,d=9;for(const p of hitPoints){const n=Math.hypot(x-p.x,y-p.y);if(n<d){best=p;d=n}}
 if(best){detail(best.key,best.row);$('layer-controls').hidden=false;$('weather-controls').hidden=true;$('layers-toggle').setAttribute('aria-expanded','true');return true}
 hitCtx.lineWidth=14;for(const p of hitRoads){if(hitCtx.isPointInStroke(p.path,x,y)){detail(p.key,p.row);$('layer-controls').hidden=false;$('weather-controls').hidden=true;$('layers-toggle').setAttribute('aria-expanded','true');return true}}
 for(const p of hitAreas){if(hitCtx.isPointInPath(p.path,x,y,'evenodd')){detail('warnings',p.row);$('layer-controls').hidden=false;$('weather-controls').hidden=true;$('layers-toggle').setAttribute('aria-expanded','true');return true}}
 return false;
}
