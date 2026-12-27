const fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..');
const scales=process.argv.slice(2).map(Number);
if(!scales.length||scales.some(n=>![10000,50000,100000].includes(n)))throw new Error('Provide explicit synthetic scales');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const results=[];
(async()=>{
 for(const count of scales){
  const started=Date.now();
  const stdout=fs.createWriteStream(path.join(root,`.phase2/logs/gui-${count}.stdout.log`));
  const stderr=fs.createWriteStream(path.join(root,`.phase2/logs/gui-${count}.stderr.log`));
  const child=cp.spawn(path.join(root,'node_modules/electron/dist/electron.exe'),['.phase2/perf-electron.cjs',String(count)],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout.pipe(stdout);child.stderr.pipe(stderr);
  const exit=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Fixture exceeded 110s'))},110000);
   child.once('error',error=>{clearTimeout(timer);reject(error)});
   child.once('exit',code=>{clearTimeout(timer);resolve(code)});
  });
  const result={count,exit,elapsed_ms:Date.now()-started};results.push(result);
  fs.writeFileSync(path.join(root,'.phase2/ui-validation-summary.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(result));
  if(exit!==0)throw new Error('Synthetic UI fixture failed at '+count);
 }
})().catch(error=>{console.error(error.message);process.exitCode=1});
