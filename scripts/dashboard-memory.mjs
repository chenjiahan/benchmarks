import {mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync,readdirSync,statSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const cwd=resolve('apps/react-dashboard');
const cli=resolve('builds/runtime-T/packages/rspack-cli');
const nm=resolve(cwd,'node_modules');
const instrumented=process.env.MODE==='live';
for(const dir of ['.bin','@rspack']) mkdirSync(resolve(nm,dir),{recursive:true});
for(const [name,path] of [['@rspack/cli',cli],['.bin/rspack',cli+'/bin/rspack.js']]){
  rmSync(resolve(nm,name),{force:true});
  symlinkSync(path,resolve(nm,name));
}
const rolldown=createRequire(realpathSync('node_modules/rolldown/package.json'));
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const native={T:hash('builds/runtime-T/crates/node_binding/rspack.linux-x64-gnu.node'),R:hash(rolldown.resolve('@rolldown/binding-linux-x64-gnu'))};
assert.equal(native.T,'925f3f6511840d11c680564c30dae0330f36dcca1f833c22e16a508eadb85fa3');
assert.equal(native.R,'d940258dc9de739dad776836fdc713ceeb84ef07c9a1acf78b33ea699861f061');
const data={native, instrumented, samples:[]};
if(instrumented) data.meters={R:hash('meters/R.node'),T:hash('meters/T.node')};
function run(label,round){
  const [id,variant]=label.split('-');
  const tool=id==='T'?'rspack':'rolldown';
  const dist=resolve(cwd,'dist-'+tool);
  rmSync(dist,{force:true,recursive:true});
  const env={...process.env,BENCH_MINIFY:variant==='plain'?'0':'1',BENCH_MAP:variant==='nomap'?'0':'1'};
  if(instrumented)env[id==='T'?'RSPACK_BINDING':'NAPI_RS_NATIVE_LIBRARY_PATH']=resolve('meters/'+id+'.node');
  if(variant==='collect')env.BENCH_COLLECT='1';
  if(variant==='purge')env.MIMALLOC_PURGE_DELAY='0';
  const res=spawnSync('/usr/bin/time',['-o','/tmp/rss','-f','%M',process.execPath,'--run','build:'+tool],
    {cwd,env,stdio:['ignore','ignore','pipe'],encoding:'utf8',maxBuffer:16000000});
  if(res.status!==0) throw Error(res.error?.message||res.stderr.slice(-3000));
  const peakKiB=Number(readFileSync('/tmp/rss','utf8'));
  const output={js:0,css:0,map:0};
  for(const path of readdirSync(dist,{recursive:true})){
    const k=path.split('.').at(-1);
    if(Object.hasOwn(output,k)) output[k]+=statSync(resolve(dist,path)).size;
  }
  assert(output.js && output.css && (Boolean(output.map)===(variant!=='nomap')));
  const records=key=>res.stderr.split('\n').filter(x=>x.startsWith(key+' ')).map(x=>x.split(' ').slice(1).map(Number));
  const mem=records('MEM'),buckets=records('BUCKET'),arenas=records('ARENAS');
  if(instrumented){
    assert.equal(buckets.length,5,res.stderr.slice(-800));
    assert(mem.length>100);
    if(id==='R')assert.equal(arenas.length,1);
  }
  const row={round,label,peakKiB,output,mem,buckets,arenas};
  console.log(label,round,peakKiB,output,mem.filter(m=>m[1]),buckets,arenas);
  data.samples.push(row);
  writeFileSync('memory.json',JSON.stringify(data));
}
const order=instrumented?['T-base','R-base','R-collect','R-plain','T-plain']:['T-base','R-base','R-plain','R-nomap','R-purge','T-plain','T-nomap'];
if(process.env.REP==='2')order.reverse();
for(const i of [1,2]){
  for(const label of order)run(label,i);
  order.reverse();
}
