const fs=require('fs'),cp=require('child_process');
const commands=[
  'npm.cmd run test:integration -- electron/__qa__/security-fixes.integration.test.ts',
  'node node_modules/typescript/bin/tsc --noEmit --incremental false',
  'node node_modules/typescript/bin/tsc -p tsconfig.electron.json --outDir .remediation/build-electron'
];
const results=[];
for(let i=0;i<commands.length;i++){
  const started=Date.now(),result=cp.spawnSync(commands[i],{shell:true,encoding:'utf8',maxBuffer:20*1024*1024});
  const output=(result.stdout||'')+'\n'+(result.stderr||'');
  fs.writeFileSync('.remediation/logs/final-financial-'+i+'.log',output);
  const row={command:commands[i],exit:result.status,elapsedMs:Date.now()-started,summary:output.replace(/\u001b\[[0-9;]*m/g,'').split(/\r?\n/).filter(line=>/^\s*(Test Files|Tests|Duration)|error TS/.test(line))};
  results.push(row);fs.writeFileSync('.remediation/final-financial-checks.json',JSON.stringify(results,null,2));console.log(JSON.stringify(row));
}
if(results.some(row=>row.exit!==0))process.exitCode=1;
