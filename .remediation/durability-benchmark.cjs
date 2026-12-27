const fs=require('fs'),os=require('os'),path=require('path'),{performance}=require('perf_hooks');
const Database=require('better-sqlite3');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pos-remediation-durability-'));
const results=[];
try{
  for(const mode of ['NORMAL','FULL']){
    const file=path.join(dir,mode+'.db'),db=new Database(file);
    try{
      db.pragma('journal_mode=WAL');db.pragma('synchronous='+mode);
      db.exec('CREATE TABLE events(id INTEGER PRIMARY KEY,amount REAL)');
      const insert=db.prepare('INSERT INTO events(amount) VALUES(100)');
      const commit=db.transaction(()=>insert.run()),times=[];
      for(let i=0;i<1000;i++){const start=performance.now();commit();times.push(performance.now()-start)}
      const sorted=[...times].sort((a,b)=>a-b);
      results.push({mode,transactions:1000,totalMs:times.reduce((a,b)=>a+b,0),p50Ms:sorted[499],p95Ms:sorted[949],maxMs:sorted[999],rowCount:db.prepare('SELECT COUNT(*) n FROM events').get().n,fixtureOnly:true,powerLossTest:false});
    }finally{db.close()}
  }
  fs.writeFileSync('.remediation/logs/durability.json',JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
}finally{
  for(const mode of ['NORMAL','FULL'])for(const suffix of ['', '-wal','-shm']){
    const file=path.join(dir,mode+'.db'+suffix);if(fs.existsSync(file))fs.unlinkSync(file);
  }
  fs.rmdirSync(dir);
}
