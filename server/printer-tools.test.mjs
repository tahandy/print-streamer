import test from 'node:test';
import assert from 'node:assert/strict';
import {createPrinterStatus, normalizePrinter} from './printer.mjs';

test('four tool slots follow unique AFC mappings and validate their own filament data', () => {
  const objects = {
    'AFC_lane extruder0': {current_map:'T2',map:['T0','T2'],color:'#3f51b5',material:' TPU '},
    'AFC_lane extruder1': {map:['T0'], color:'212121',material:'PETG'},
    'AFC_lane extruder2': {map:['T3','T1'], color:'#FFFFFF',material:'PLA'},
    'AFC_lane extruder3': {current_map:'T3',color:'red',material:'PLA'},
  };
  const slots = () => normalizePrinter(objects,null,'ready',null).printer.tools;
  assert.deepEqual(slots(), [
    {id:'T0',color:'#212121',material:'PETG'}, {id:'T1',color:null,material:null},
    {id:'T2',color:'#3F51B5',material:'TPU'}, {id:'T3',color:null,material:'PLA'},
  ]);
  objects['AFC_lane extruder2'].current_map = 'T0';
  assert.deepEqual(slots()[0], {id:'T0',color:null,material:null});
});

function printer() {
  const test = { stats:{filename:'nested/a.gcode',state:'printing',total_duration:20}, row:null,
    time:1796000000, calls:[], historyAvailable:true };
  const fetcher = async (url,options) => {
    assert.equal(options.method,'GET');
    test.calls.push(url.pathname + url.search);
    const results = {
      '/printer/info':{state:'ready'}, '/printer/objects/list':{objects:['print_stats','AFC_lane loaded']},
      '/printer/objects/query':{status:{print_stats:{...test.stats}}},
      '/server/history/list':{jobs:test.row ? [test.row] : []},
    };
    if (url.pathname === '/server/history/list' && !test.historyAvailable || !results[url.pathname]) return new Response('',{status:404});
    return Response.json({result:results[url.pathname]}, {headers:{date:new Date(test.time*1000).toUTCString()}});
  };
  test.startAdapter = () => createPrinterStatus({fetcher, interval:0});
  test.poll = test.startAdapter();
  test.open = (id,filename=test.stats.filename) => ({ job_id:id, filename, status:'in_progress',
    start_time:test.time-test.stats.total_duration, end_time:null });
  return test;
}

test('session identity compares full paths, active status and printer time; paused polls and adapter restarts retain it',async () => {
  const p=printer();
  p.row={...p.open('000002'),status:'completed',end_time:p.time-5};
  assert.equal((await p.poll()).job.sessionId,null);
  p.row=p.open('000003','other/a.gcode');
  assert.equal((await p.poll()).job.sessionId,null);
  p.row={...p.open('000004'),start_time:p.time-20000};
  assert.equal((await p.poll()).job.sessionId,null);
  p.row=p.open('000005');
  p.calls=[];
  const readings=await Promise.all([p.poll(),p.poll(),p.poll()]);
  const expected='history:000005:'+p.row.start_time;
  assert.ok(readings.every(s=>s.job.filePath==='nested/a.gcode' && s.job.sessionId===expected));
  assert.equal(p.calls.filter(path=>path.startsWith('/server/history/list?')).length,1);
  assert.equal(new URL('http://local'+p.calls.find(path=>path.startsWith('/printer/objects/query'))).searchParams.get('AFC_lane loaded'),
    'current_map,map,color,material');
  p.stats.state='paused';
  assert.equal((await p.startAdapter()()).job.sessionId,expected);
  p.historyAvailable=false;
  const missing=await p.poll();
  assert.equal(missing.connected,true);
  assert.equal(missing.job.sessionId,null);
});

test('new run of the same path never inherits a recently finished or rewound history id', async () => {
  const p=printer();
  p.row=p.open('000001');
  const original=(await p.poll()).job.sessionId;
  p.stats.state='complete';
  p.row={...p.row,status:'completed',end_time:p.time,total_duration:20};
  assert.equal((await p.poll()).job.sessionId,original);
  assert.equal((await p.startAdapter()()).job.sessionId,original);
  p.stats={...p.stats,state:'printing',total_duration:0};
  assert.equal((await p.poll()).job.sessionId,null);
  p.row={...p.row,status:'in_progress',end_time:null};
  assert.equal((await p.poll()).job.sessionId,null);
  p.row=p.open('000002');
  const second=(await p.poll()).job.sessionId;
  assert.notEqual(second,original);
  assert.ok(second);
  p.stats.total_duration=4; p.time+=4;
  assert.equal((await p.poll()).job.sessionId,second);
  p.stats.total_duration=0;
  assert.equal((await p.poll()).job.sessionId,null);
  p.stats.state='standby'; p.stats.filename='';
  p.calls=[];
  const idle=await p.poll();
  assert.equal(idle.job.sessionId,null);
  assert.equal(idle.job.filePath,null);
  assert.ok(!p.calls.some(path=>path.startsWith('/server/history/')));
});
