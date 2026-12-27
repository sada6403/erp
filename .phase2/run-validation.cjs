const fs = require('fs'), cp = require('child_process');
const commands = fs.readFileSync('PHASE_1_AUDIT_REPORT.md','utf8').split(/\r?\n/)
  .filter(line => line.startsWith('npm.cmd run test:'));
commands.push(
  'npm.cmd run test:unit -- src/lib/posQuantity.test.ts electron/services/uploadStorage.test.ts src/pages/admin/ProductsPage.pagination.test.tsx src/components/pos/ProductGrid.pagination.test.tsx',
  'npm.cmd run test:integration -- electron/services/saleReturns.integration.test.ts electron/services/productReconcile.integration.test.ts electron/services/catalogueLayers.integration.test.ts electron/services/saleSubmission.integration.test.ts electron/branchHub/stockAuthority.integration.test.ts',
  'node node_modules/typescript/bin/tsc --noEmit --incremental false',
  'node node_modules/typescript/bin/tsc -p tsconfig.electron.json --outDir .phase2/build-electron',
  'npm.cmd run build:web',
  'node node_modules/typescript/bin/tsc -p backend/tsconfig.json --noEmit --incremental false'
);
fs.mkdirSync('.phase2/logs',{recursive:true});
const results=[];
for(let index=0;index<commands.length;index++) {
  const command=commands[index],started=Date.now();
  const result=cp.spawnSync(command,{shell:true,encoding:'utf8',maxBuffer:30*1024*1024});
  const output=(result.stdout||'')+'\n'+(result.stderr||'');
  fs.writeFileSync(`.phase2/logs/validation-${index}.log`,output);
  const summary=output.replace(/\u001b\[[0-9;]*m/g,'').split(/\r?\n/).filter(line=>/Test Files|Tests |Duration|error TS|built in/.test(line));
  const record={index,command,exit:result.status,error:result.error?.message,elapsedMs:Date.now()-started,summary};
  results.push(record);
  fs.writeFileSync('.phase2/validation-summary.json',JSON.stringify(results,null,2));
  console.log(JSON.stringify(record));
}
if(results.some(result=>result.exit!==0)) process.exitCode=1;
