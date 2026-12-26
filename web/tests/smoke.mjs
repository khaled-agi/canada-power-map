import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const base=process.env.SMOKE_URL||'http://127.0.0.1:4173/';
const real=process.env.SMOKE_REAL==='1';
const browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
const now=new Date(), iso=(h=0)=>new Date(+now+h*3600000).toISOString(), minute=(h=0)=>iso(h).slice(0,16)+'Z';
const source={name:'QA utility',province:'ON',map:'https://www.hydroone.com/',licence:'test fixture',ok:true,outages:1,planned:1};
const live={updated:iso(),sources:[source],outages:[[-79.4,43.7,100,minute(-1),minute(2),'working','weather','ON','QA active outage',0]],planned:[[-104.6,50.45,50,minute(3),minute(5),'maintenance','ON','QA scheduled work',0]],areas:[]};
const layer=(rows)=>({ok:true,updated:iso(),rows,source:'test fixture'});
const water={id:'qa-water',name:'QA river',lon:-112.5,lat:52,province:'AB',time:iso(),level:1.2,flow:20,levelChange:.1,changeHours:1};
const road={id:'qa-road',name:'QA road',lon:-122.5,lat:49.5,province:'BC',time:iso(),kind:'INCIDENT',severity:'MAJOR',geometry:{type:'LineString',coordinates:[[-123,49.4],[-122,49.6]]}};
const frame={time:iso(),temp:-8,condition:'Snow',wind:22,gust:35};
const resilience={schema:1,updated:iso(),layers:{water:layer([water]),air:layer([{id:'a',name:'QA air',lon:-100,lat:52,time:iso(),aqhi:4}]),roads:layer([road]),fires:layer([{id:'f',name:'QA hotspot',lon:-110,lat:55,time:iso()}]),warnings:layer([{id:'w',properties:{feature_name_en:'QA alert',alert_name_en:'Winter warning',expiration_datetime:iso(4)},geometry:{type:'Polygon',coordinates:[[[-105,49],[-103,49],[-103,51],[-105,51],[-105,49]]]}}]),weather:layer([{id:'weather',name:'QA weather',nameFr:'QA météo',lon:-98,lat:53,province:'MB',current:frame,hours:Array.from({length:25},(_,i)=>({...frame,time:iso(i)}))}]),drinking:layer([{name:'QA community',kind:'BWA',region:'ON',issued:'2026/01/01',system:'QA system'}]),municipal:layer([]),warming:layer([{name:'QA warming centre',address:'QA address'}]),telecom:layer([]),disasters:layer([{name:'QA historical storm',kind:'Winter Storm',start:'1998-01-01',region:'ON'}])}};
const history={updated:iso(),series:[{time:iso(),count:1,customers:100,file:'qa.json'}],stats:{},anomaly:{}};
const errors=[];
async function context(width,height,mobile=false){
 const ctx=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
 if(!real){
  await ctx.route('**/raw.githubusercontent.com/**',route=>{
   const url=route.request().url();const data=url.includes('resilience-data/')?resilience:url.includes('outage-history/index.json')?history:url.includes('outage-history/snapshots/')?{time:iso(),rows:[{lon:-79.4,lat:43.7,source:'QA utility',province:'ON',customers:100,start:minute(-1),eta:minute(2)}]}:url.includes('live/live.json')?live:null;
   return data?route.fulfill({json:data,headers:{'access-control-allow-origin':'*'}}):route.continue();
  });
  await ctx.route('https://geo.weather.gc.ca/geomet?*',route=>{
   const q=new URL(route.request().url()).searchParams;
   if(q.get('request')==='GetCapabilities')return route.fulfill({contentType:'application/xml',headers:{'access-control-allow-origin':'*'},body:'<WMS_Capabilities><Capability><Layer><Layer><Name>Radar_1km_SfcPrecipType</Name><Dimension name="time">'+iso(-.2)+'/'+iso(0)+'/PT6M</Dimension></Layer></Layer></Capability></WMS_Capabilities>'});
   return route.fulfill({contentType:'image/png',headers:{'access-control-allow-origin':'*'},body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGPUnXbnBAMDAwMTAxQAACRnAmue3Nx3AAAAAElFTkSuQmCC','base64')});
  });
  await ctx.route('**/data/live.json*',r=>r.fulfill({json:live}));
 }
 const page=await ctx.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 return {ctx,page};
}
async function visible(page,s){await page.locator(s).waitFor({state:'visible',timeout:45000})}
async function go(page,path=''){await page.goto(new URL(path,base).href,{waitUntil:'domcontentloaded',timeout:60000})}
try{
 const {ctx,page}=await context(1440,900);
 await go(page);await visible(page,'#panel .headline');await visible(page,'#layers-toggle');await visible(page,'#feed-status');
 await page.locator('#views [data-view=plants]').click();await visible(page,'#sites');
 await page.waitForFunction(()=>document.querySelector('#map').dataset.northernPlants!==undefined);
 assert.ok(Number(await page.locator('#map').getAttribute('data-northern-plants'))>0,'Northern plant markers must not all be filtered out');
 console.log('Northern community records:',await page.locator('#map').getAttribute('data-northern-communities'));
 await page.locator('#views [data-view=outages]').click();
 if(!real){
  await page.locator('[data-sort=planned]').click();await visible(page,'button[data-event^="planned:"]');
  const before=Number(await page.locator('#map').getAttribute('data-camera-scale'));
  await page.locator('button[data-event^="planned:"]').first().click();
  await visible(page,'#back-event');assert.match(await page.locator('#panel').innerText(),/QA scheduled work/);
  await page.waitForFunction(b=>Number(document.querySelector('#map').dataset.cameraScale)>b,before);
  await page.locator('#back-event').click();
  await page.locator('[data-sort=largest]').click();await page.locator('button[data-event^="outage:"]').first().click();await visible(page,'#back-event');await page.locator('#back-event').click();
 }
 await page.locator('#views [data-view=power]').click();
 // Wait for the rendered camera to catch up with the synchronous view change.
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 if(!real){
  const pt=await page.locator('#map').evaluate(c=>{
   const R=Math.PI/180,T=p=>Math.tan(Math.PI/4+p/2),p1=49*R,p2=77*R,p0=63.390675*R,l0=-91.866667*R;
   const N=Math.log(Math.cos(p1)/Math.cos(p2))/Math.log(T(p2)/T(p1)),F=Math.cos(p1)*T(p1)**N/N,R0=F/T(p0)**N;
   const rho=F/T(50.45*R)**N,th=N*(-104.6*R-l0),s=Number(c.dataset.cameraScale);
   return {x:rho*Math.sin(th)*s+Number(c.dataset.cameraX),y:(rho*Math.cos(th)-R0)*s+Number(c.dataset.cameraY)};
  });
  assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.id,pt),'map','Scheduled marker must be unobstructed');
  await page.mouse.move(pt.x,pt.y);await page.locator('#tip').filter({hasText:'QA scheduled work'}).waitFor({state:'visible'});await page.mouse.click(pt.x,pt.y);await visible(page,'#back-event');assert.match(await page.locator('#panel').innerText(),/QA scheduled work/);
  await page.locator('#back-event').click();
 }
 await page.locator('#weather-toggle').click();await visible(page,'#weather-controls');
 await page.locator('[data-weather-mode=temp]').click();await page.locator('#weather-hour').evaluate(el=>{el.value='6';el.dispatchEvent(new Event('input',{bubbles:true}))});
 if(!real)await page.waitForFunction(()=>Number(document.querySelector('#map').dataset.weatherLocations)>0);
 else {const status=page.locator('#weather-status');await page.waitForFunction(()=>!document.querySelector('#weather-status').textContent.includes('Loading'));const s=await status.innerText();if(/unavailable|No weather data/i.test(s))console.warn('Production weather source unavailable: '+s);else await page.waitForFunction(()=>Number(document.querySelector('#map').dataset.weatherLocations)>0)}
 await page.locator('[data-weather-mode=radar]').click();await visible(page,'#radar-options');
 if(!real){await page.waitForFunction(()=>Number(document.querySelector('#map').dataset.radarFrames)>=2&&!!document.querySelector('#map').dataset.radarTimestamp).catch(async e=>{throw Error('Radar fixture did not render: '+await page.locator('#weather-status').innerText()+'; frames='+await page.locator('#map').getAttribute('data-radar-frames'),{cause:e})});await page.locator('#radar-frame').evaluate(el=>{el.value='0';el.dispatchEvent(new Event('input',{bubbles:true}))});await page.locator('#radar-play').click();assert.equal(await page.locator('#radar-play').getAttribute('aria-pressed'),'true')}
 await page.locator('#weather-close').click();assert.equal(await page.locator('#weather-controls').isVisible(),false);
 await page.locator('#layers-toggle').click();await visible(page,'#layer-controls');
 await page.locator('[data-layer-preset=water]').click();await page.locator('#layers-all').click();
 await page.locator('#layer-search-box summary').click();await page.locator('#layer-search').fill(real?'road':'QA river');
 if(!real){await page.locator('#layer-search-results button').filter({hasText:'QA river'}).click();await visible(page,'#layer-detail');assert.match(await page.locator('#layer-detail').innerText(),/QA river/)}
 if(!real)await page.waitForFunction(()=>Number(document.querySelector('#map').dataset.layerMarkers)>0&&Number(document.querySelector('#map').dataset.roadSegments)>0&&Number(document.querySelector('#map').dataset.alertAreas)>0);
 await page.locator('#layers-close').click();
 const scale=Number(await page.locator('#map').getAttribute('data-camera-scale'));await page.locator('#map-zoom-in').click();await page.waitForFunction(s=>Number(document.querySelector('#map').dataset.cameraScale)>s,scale);
 await page.locator('#map-reset').click();await page.locator('#lang').click();assert.equal(await page.locator('html').getAttribute('lang'),'fr');
 await go(page,'about.html?lang=fr');await visible(page,'#fr-content h1');
 await go(page,'resilience.html');await visible(page,'#maplinks');assert.match(await page.locator('#maplinks a').first().getAttribute('href'),/layers=warnings/);
 if(!real){await page.locator('#my-province').selectOption('NU');await page.locator('#my-summary').filter({hasText:'No outage source covers this region'}).waitFor();await page.locator('#my-province').selectOption('ON');await page.locator('#my-summary').filter({hasText:'active outages listed'}).waitFor()}
 if(!real){await page.locator('#history-status').filter({hasText:'archived observations'}).waitFor();await page.locator('#replay-go').click();await page.locator('#history-status').filter({hasText:'Historical snapshot'}).waitFor();await page.locator('#replay-live').click();await page.locator('#disaster-list').filter({hasText:'QA historical storm'}).waitFor()}
 await go(page,'status.html');await page.locator('#counts').waitFor({state:'visible',timeout:45000});assert.ok(await page.locator('details[data-source]').count()>=31,'Status page must list every source');
 assert.ok(await page.locator('#uncovered li').count()>=2,'Status page must list what is not covered');
 assert.equal(await page.locator('details.cover').count(),13,'Status page must give the outage coverage of every province and territory');
 assert.ok(await page.locator('details.cover li').count()>40,'Status page must list the electricity distributors');
 if(real){console.log('Source status:',(await page.locator('#counts').innerText()).replace(/\s+/g,' '))}
 await ctx.close();
 const mob=await context(390,844,true);await go(mob.page);await visible(mob.page,'#panel .headline');
 await mob.page.locator('#layers-toggle').click();await visible(mob.page,'#layer-controls');await mob.page.locator('#layers-close').click();
 await mob.page.locator('#weather-toggle').click();await visible(mob.page,'#weather-controls');await mob.page.locator('#weather-close').click();
 // Phone layout: header fits one row, the map keeps real space, menu/search/sheet controls work.
 await visible(mob.page,'#home-form');await visible(mob.page,'#sheet-handle');
 const headerH=await mob.page.locator('.top').evaluate(e=>e.getBoundingClientRect().height);assert.ok(headerH<80,'Mobile header should be one row, got '+headerH);
 const sheetTop=await mob.page.locator('#panel').evaluate(e=>e.getBoundingClientRect().top);assert.ok(sheetTop-headerH>300,'Map area above the sheet is too small');
 await mob.page.locator('#menu-toggle').click();await visible(mob.page,'#site-nav');await mob.page.locator('#menu-toggle').click();
 await mob.page.locator('#search-toggle').click();await visible(mob.page,'#place');await mob.page.locator('#search-toggle').click();
 await mob.page.locator('#sheet-handle').click();assert.equal(await mob.page.evaluate(()=>document.body.dataset.sheet),'max');
 await mob.page.locator('#sheet-handle').click();assert.equal(await mob.page.evaluate(()=>document.body.dataset.sheet),'min');
 await mob.page.locator('#sheet-handle').click();
 const overflow=await mob.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);assert.equal(overflow,false,'Mobile page overflows horizontally');
 await fs.mkdir('test-output',{recursive:true});await mob.page.screenshot({path:'test-output/mobile.png'});await mob.ctx.close();
 assert.deepEqual(errors,[],'Uncaught browser errors');console.log('Browser smoke checks passed: desktop, mobile, map controls, weather, layers, language, about and resilience'+(real?' (live site)':' (deterministic fixtures)'));
}finally{await browser.close()}
