type Feed = {schema:number;updated:string;layers:Record<string,any>};
let cache:Feed|null=null, fetched=0, pending:Promise<Feed>|null=null;
export async function loadResilience():Promise<Feed>{
 if(cache&&Date.now()-fetched<60_000)return cache;
 if(pending)return pending;
 pending=(async()=>{
  const url='https://raw.githubusercontent.com/khaled-agi/canada-power-map/resilience-data/resilience.json?t='+Math.floor(Date.now()/60000);
  const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(20000)});
  if(!r.ok)throw Error('HTTP '+r.status);
  const d=await r.json() as Feed;
  if(d.schema!==1||!d.layers||!d.updated)throw Error('Invalid resilience schema');
  cache=d;fetched=Date.now();return d;
 })();
 try{return await pending}finally{pending=null}
}
