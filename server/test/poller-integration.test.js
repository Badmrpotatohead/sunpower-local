const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const serverRoot = path.resolve(__dirname, '..');

async function exercise(mode, responseMode, diagnose = false) {
  const base = path.resolve(process.env.SUNPATH_TEST_ROOT || os.tmpdir());
  const data = fs.mkdtempSync(path.join(base, 'sunpath-poller-test-'));
  const requests=[];
  const devices=[
    { DEVICE_TYPE:'Power Meter', TYPE:'PVS5-METER-P', STATE:'working', p_3phsum_kw:'4.5',net_ltea_3phsum_kwh:'500'},
    { DEVICE_TYPE:'Power Meter', TYPE:'PVS5-METER-C', STATE:'working',subtype:'NET_CONSUMPTION_LOADSIDE',p_3phsum_kw:'-3'},
    { DEVICE_TYPE:'Inverter', STATE:'working',SERIAL:'SYNTHETIC-A',p_mppt1_kw:'0.3',ltea_3phsum_kwh:'20'}
  ];
  const gateway=http.createServer((req,res)=> {
    requests.push({url:req.url,authorization:req.headers.authorization});
    res.setHeader('Content-Type','application/json');
    if (responseMode==='legacy-denied') {res.statusCode=401; return res.end('{}');}
    if (req.url==='/auth?login') {
      if (responseMode!=='modern') {res.statusCode=401;return res.end('{}');}
      assert.equal(req.headers.authorization, 'basic '+Buffer.from('ssm_owner:TEST1').toString('base64'));
      res.setHeader('Set-Cookie','session=test'); return res.end('{}');
    }
    if(req.url==='/vars?match=livedata&fmt=obj') {
      assert.equal(req.headers.cookie,'session=test');
      return res.end(JSON.stringify({pv_p:'4.5',site_load_p:'1.5',net_p:'-3',pv_en:'500'}));
    }
    if(req.url==='/vars?match=inverter&fmt=obj') return res.end('{}');
    if(req.url==='/cgi-bin/dl_cgi?Command=DeviceList') return res.end(JSON.stringify({result:'succeed',devices}));
    res.statusCode=404;res.end('{}');
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  try {
    const child=spawn(process.execPath,diagnose ? ['tools/diagnose-legacy.js'] : ['poller.js','--once'], {
      cwd:serverRoot, windowsHide:true,
      env:{...process.env, PVS_URL:`http://127.0.0.1:${gateway.address().port}`,PVS_API:mode,PVS_PASSWORD:mode==='legacy'?'':'TEST1',PVS_USER:'ssm_owner',PVS_LEGACY_METER_MODE:'auto',DATA_DIR:data}
    });
    let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
    const code=await new Promise((resolve,reject)=> {child.on('error',reject);child.on('close',resolve);});
    let rows=[],inverters=[];
    if (fs.existsSync(path.join(data,'solar.db'))) {
      const db=new Database(path.join(data,'solar.db'),{readonly:true});
      try {rows=db.prepare('SELECT pv_p,site_load_p,net_p,pv_en FROM readings').all();inverters=db.prepare('SELECT sn FROM inverter_readings').all();}
      finally{db.close();}
    }
    return {code,requests,rows,inverters,output};
  } finally {
    await new Promise(resolve=>gateway.close(resolve));
    if(!path.resolve(data).startsWith(base+path.sep)) throw new Error('Refusing out-of-bound test cleanup');
    fs.rmSync(data,{recursive:true,force:true});
  }
}

test('legacy poller writes a real SQLite reading and inverter without any authentication request', async()=> {
  const r=await exercise('legacy','legacy');
  assert.equal(r.code,0,'Legacy poller failed');
  assert.deepEqual(r.rows,[{pv_p:4.5,site_load_p:1.5,net_p:-3,pv_en:500}]);
  assert.deepEqual(r.inverters,[{sn:'SYNTHETIC-A'}]);
  assert.deepEqual(r.requests,[{url:'/cgi-bin/dl_cgi?Command=DeviceList',authorization:undefined}]);
});
test('modern mode still authenticates and uses varserver',async()=> {
  const r=await exercise('varserver','modern');
  assert.equal(r.code,0,'Modern poller failed');
  assert.equal(r.rows.length,1);
  assert.equal(r.requests[0].url,'/auth?login');
  assert.ok(!r.requests.some(x=>x.url.includes('dl_cgi')));
});
test('modern 401 never silently downgrades to legacy',async()=> {
  const r=await exercise('varserver','legacy');
  assert.equal(r.code,1);
  assert.equal(r.rows.length,0);
  assert.deepEqual(r.requests.map(x=>x.url),['/auth?login']);
});
test('legacy access denial stores nothing and never attempts passwords',async()=> {
  const r=await exercise('legacy','legacy-denied');
  assert.equal(r.code,1);
  assert.equal(r.rows.length,0);
  assert.equal(r.requests.length,1);
  assert.equal(r.requests[0].authorization,undefined);
});
test('diagnostic is read-only and prints no serial, password or gateway URL',async()=> {
  const r=await exercise('legacy','legacy',true);
  assert.equal(r.code,0);
  assert.equal(JSON.parse(r.output).compatible,true);
  assert.ok(!r.output.includes('SYNTHETIC-A'));
  assert.ok(!r.output.includes('TEST1'));
  assert.ok(!r.output.includes('127.0.0.1'));
  assert.equal(r.rows.length,0);
  assert.deepEqual(r.requests.map(x=>x.url),['/cgi-bin/dl_cgi?Command=DeviceList']);
});
