const B=process.argv[2];
if(!B){console.error("usage: node scripts/prod-smoke.mjs https://herdr-chat.<your-subdomain>.workers.dev");process.exit(2);}
const st=async(p,o)=>(await fetch(B+p,o)).status;
const json={method:"POST",headers:{"content-type":"application/json"}};
const out=[];
out.push(["health 200", await st("/health")===200]);
out.push(["dev-login disabled (404)", await st("/auth/dev/login",{...json,body:'{"login":"x"}'})===404]);
out.push(["ticket w/o auth (401)", await st("/rooms/ticket",{...json,body:"{}"})===401]);
out.push(["ticket w/ forged bearer (401)", await st("/rooms/ticket",{...json,headers:{...json.headers,Authorization:"Bearer a.b.c"},body:"{}"})===401]);
out.push(["refresh w/ junk (401)", await st("/auth/refresh",{...json,body:'{"refresh":"nope"}'})===401]);
out.push(["webhook bad signature (401)", await st("/webhooks/github",{...json,body:"{}"})===401]);
out.push(["device start works (200)", await st("/auth/device/start",json)===200]);
const ws=await new Promise(r=>{const w=new WebSocket(B.replace("https","wss")+"/ws?ticket=a.b.c&v=1");w.onopen=()=>r("OPENED");w.onerror=()=>r("rejected");});
out.push(["websocket w/ forged ticket rejected", ws==="rejected"]);
for(const [n,ok] of out) console.log(ok?"  ok  ":"  FAIL",n);
process.exit(out.every(x=>x[1])?0:1);
