import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

// The standalone preview ships its graph editor and solver inside the bundle.
// Load those same functions without starting the React application.
const html = readFileSync(new URL('../循图问电-动态助手.html', import.meta.url), 'utf8')
const bundle = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).find(s => s.includes('const xiaoluRoutes'))
const imports = bundle.indexOf('var w=i(323)')
const bootstrap = bundle.lastIndexOf('(()=>{"use strict";', imports)
const scope = vm.createContext({ window: { xiaoluSettings: { enabled: true, playful: false } } })
vm.runInContext(bundle.slice(0, bootstrap) + 'globalThis.moduleForTest=i})();', scope)
const w = scope.moduleForTest(323)
Object.assign(scope, { w, _: scope.moduleForTest(1809), s: scope.moduleForTest(3879) })
vm.runInContext(bundle.slice(bundle.indexOf('function C(e){', imports), bundle.indexOf('var P=i(7668)', imports)), scope)
vm.runInContext(bundle.slice(bundle.indexOf('function handledTerminals('), bundle.indexOf('  function checkSafety(')), scope)

const set = (id, closed) => ({ op: 'set', id, closed })
const wire = (from, to) => ({ op: 'connect', from, to })
const removeWire = (from, to) => ({ op: 'disconnect', from, to })
const graph = (parts, wires) => w.ct(w.K1(), [
  ...Object.entries(parts).map(([id, kind], i) => ({ op: 'add', id, kind, x: 100 + i * 80, y: 100 })),
  ...wires.map(([a, b]) => wire(a, b)),
])
const decision = (g, edits, text) => JSON.parse(JSON.stringify(scope.planEdits(g, edits, text)))
const plan = (g, edits) => decision(g, edits).edits
const hit = (g, edit) => scope.currentContact(g, edit, scope.handledTerminals(g, edit))
const basic = (supply = 'cell') => graph({ E: supply, S: 'switch', L: 'lamp' }, [['E.a','S.a'],['S.b','L.a'],['L.b','E.b']])

test('关闭趣味时先断开总开关，无总开关时切断电源并保留导线，之后可复电', () => {
  const on = w.ct(basic(), [set('S', true)]), work = set('L', false)
  assert.deepEqual(plan(on, [work]), [set('S', false), work])
  assert.deepEqual(plan(basic(), [work]), [work])
  const unswitched = graph({ E: 'cell', L: 'lamp' }, [['E.a','L.a'], ['L.b','E.b']])
  const move = { op: 'move', id: 'L', x: 280, y: 110 }
  const edits = plan(unswitched, [move])
  assert.deepEqual(edits, [set('E', false), move])
  const off = w.ct(unswitched, edits)
  assert.deepEqual(off.wires, unswitched.wires)
  assert.equal(scope.N(off).live.size, 0)
  assert(scope.N(w.ct(off, [set('E', true)])).live.has('L'))
  const old = { ...unswitched, parts: unswitched.parts.map(p => p.id === 'E' ? { ...p, closed: undefined } : p) }
  assert(scope.N(old).live.has('L'))
  assert.deepEqual(plan(old, [move]), edits)
})

test('电池串联开关装在回线侧时也先分断，已分断则直接操作', () => {
  const off = graph({E:'cell',L:'lamp',S:'switch'}, [['E.a','L.a'],['L.b','S.a'],['S.b','E.b']])
  const work = set('L',false), on = w.ct(off,[set('S',true)])
  for (const edit of [work,removeWire('E.a','L.a'),{op:'move',id:'L',x:300,y:150}]) {
    assert.deepEqual(plan(off,[edit]), [edit])
    assert.deepEqual(plan(on,[edit]), [set('S',false),edit])
  }
  const bypass = wire('L.b','E.b')
  const stopped = decision(off,[bypass])
  assert.deepEqual(stopped.edits,[])
  assert.match(stopped.pause,/连接 L\.b 和 E\.b.*开关 S 仍断开.*重新通电.*电源 E 保持原状态/)
})

test('拆线后继续移动或重接灯泡，分两次下指令也保留电源状态', () => {
  const off=graph({E:'cell',L:'lamp',S:'switch'}, [['E.a','L.a'],['L.b','S.a'],['S.b','E.b']])
  const detach=removeWire('L.b','S.a'), move={op:'move',id:'L',x:360,y:170}, reconnect=wire('L.b','S.a')
  for(const on of [false,true]) {
    const start=w.ct(off,[set('S',on)])
    const prefix=on?[set('S',false),detach]:[detach]
    assert.deepEqual(decision(start,[detach,move,reconnect]),{edits:[...prefix,move,reconnect]})
    const reopened=JSON.parse(JSON.stringify(w.ct(start,plan(start,[detach]))))
    assert.deepEqual(decision(reopened,[move,reconnect]),{edits:[move,reconnect]})
    const end=w.ct(reopened,[move,reconnect])
    assert.notEqual(end.parts.find(p=>p.id==='E').closed,false)
    assert.equal(scope.N(end).live.size,0)
  }
})

test('绕过已断开的开关时只执行安全前缀，AI 也不能擅自切断电源继续接线', () => {
  const off=basic(), start=w.ct(off,[set('S',true)]), move={op:'move',id:'L',x:310,y:150}
  const bypass=wire('E.a','L.a'), suffix=removeWire('L.b','E.b')
  const batch=[set('S',false),set('E',false),move,bypass,suffix]
  for(const prompt of ['先断开开关，移一下灯泡再接线','不要关电源，按图接线','保持开关断开，不断电']) {
    const result=decision(start,batch,prompt)
    assert.deepEqual(result.edits,[set('S',false),move])
    assert.match(result.pause,/已暂停连接 E\.a 和 L\.a/)
    const applied=w.ct(start,result.edits)
    assert.deepEqual(applied.wires,start.wires)
    assert.notEqual(applied.parts.find(p=>p.id==='E').closed,false)
  }
  assert.deepEqual(decision(start,batch,'先断开开关，然后关闭电源，再改线'),{edits:batch})
  assert.deepEqual(decision(off,[set('E',false)]),{edits:[set('E',false)]})
  assert.match(decision(off,[wire('S.a','S.b')]).pause,/开关 S 仍断开/)
})

test('改接导线的动画与已经检查过的拆线、接线顺序一致', () => {
  vm.runInContext(bundle.slice(bundle.indexOf('  function groups(edits)'),bundle.indexOf('  function view(index)')),scope)
  const cut1=removeWire('L.a','S.a'),cut2=removeWire('R.b','E.b')
  const join1=wire('L.a','E.a'),join2=wire('R.b','S.b')
  const actions=edits=>JSON.parse(JSON.stringify(scope.groups(edits)))
  assert.deepEqual(actions([cut1,cut2,join1,join2]),[[cut1],[cut2],[join1],[join2]])
  assert.deepEqual(actions([cut1,join1,cut2,join2]),[[cut1,join1],[cut2,join2]])
})

test('改并联灯只断开控制该支路的开关', () => {
  const g = graph({E:'cell',S:'switch',L1:'lamp',B:'switch',L2:'lamp'}, [
    ['E.a','S.a'],['S.b','L1.a'],['L1.b','B.a'],['B.b','E.b'],['S.b','L2.a'],['L2.b','E.b'],
  ])
  const work=set('L1',false), openBranch=w.ct(g,[set('S',true)])
  assert.deepEqual(plan(openBranch,[work]),[work])
  const on=w.ct(openBranch,[set('B',true)])
  assert.deepEqual(plan(on,[work]),[set('B',false),work])
  assert(scope.N(w.ct(on,plan(on,[work]))).live.has('L2'))
  const dualReturn=graph({E:'cell',L1:'lamp',S1:'switch',S2:'switch'}, [
    ['E.a','L1.a'],['L1.b','S1.a'],['S1.b','E.b'],['L1.b','S2.a'],['S2.b','E.b'],
  ])
  assert.deepEqual(plan(w.ct(dualReturn,[set('S1',true),set('S2',true)]),[work]),
    [set('S1',false),set('S2',false),work])
})

test('接通另一条有自己开关的支路时，先断该支路开关；绕过原支路开关时暂停', () => {
  const g=graph({E:'cell',A:'switch',L1:'lamp',B:'switch',L2:'lamp'},[
    ['E.a','A.a'],['A.b','L1.a'],['L1.b','E.b'],['E.a','B.a'],['B.b','L2.a'],
  ])
  const before=w.ct(g,[set('B',true)])
  const finish=wire('L2.b','E.b')
  assert.deepEqual(decision(before,[finish]),{edits:[set('B',false),finish]})
  const on=w.ct(before,[finish])
  const blocked=decision(on,[wire('A.b','E.a')])
  assert.deepEqual(blocked.edits,[])
  assert.match(blocked.pause,/开关 A 仍断开/)
  assert(scope.N(on).live.has('L2'))
  const shared=graph({E:'cell',M:'switch',B:'switch',L1:'lamp',L2:'lamp'},[
    ['E.a','M.a'],['M.b','B.a'],['B.b','L1.a'],['L1.b','E.b'],['M.b','L2.a'],['L2.b','E.b'],
  ])
  const skipped=decision(w.ct(shared,[set('M',true)]),[wire('M.b','L1.a')])
  assert.deepEqual(skipped.edits,[])
  assert.match(skipped.pause,/开关 B 仍断开/)
})

test('已断开开关时，连接平衡电桥的等电势中点可以继续', () => {
  const g=graph({E:'cell',S:'switch',L:'lamp',R1:'resistor',R2:'resistor',R3:'resistor',R4:'resistor'},[
    ['E.a','S.a'],['S.b','L.a'],['L.b','E.b'],['E.a','R1.a'],['R1.b','R2.a'],['R2.b','E.b'],
    ['E.a','R3.a'],['R3.b','R4.a'],['R4.b','E.b'],
  ])
  const bridge=wire('R1.b','R3.b')
  assert.equal(hit(w.ct(g,[bridge]),removeWire(bridge.from,bridge.to)),undefined)
  assert.deepEqual(decision(g,[bridge]),{edits:[bridge]})
})

test('从空画布搭建时由开关控制送电，接线期间电源始终保持开启', () => {
  vm.runInContext(bundle.slice(bundle.indexOf('  function buildSteps('),bundle.indexOf('  async function route(')),scope)
  for(const s of [false,true]) {
    const target=w.ct(basic(),[set('S',s)])
    let stage={...target,wires:[],parts:[]}
    const steps=scope.buildSteps(target)
    for(const ops of steps) {
      stage=scope.buildGraph(stage,target,ops)
      const source=stage.parts.find(p=>p.id==='E')
      if(source) assert.notEqual(source.closed,false)
      if(ops[0].op!=='set') assert.equal(scope.N(stage).live.size,0)
    }
    assert.equal(stage.parts.find(p=>p.id==='S').closed,s)
    assert.equal(scope.N(stage).live.has('L'),s)
  }
})

test('已断开的仿真开关可以隔离交直流回路，趣味演示也不会触发', () => {
  const unwired = graph({ E:'cell', L:'lamp' }, [])
  const firstLead = wire('E.a','L.a')
  assert.deepEqual(plan(unwired, [firstLead]), [set('E', false), firstLead])
  assert.equal(hit(unwired, firstLead), undefined)
  const off = basic(), upstream = removeWire('E.a','S.a')
  assert.equal(hit(off, upstream), undefined)
  assert.deepEqual(plan(off, [upstream]), [upstream])
  assert.deepEqual(plan(basic('ac'), [upstream]), [upstream])
  const highDC={...off,parts:off.parts.map(p=>p.id==='E'?{...p,params:{voltage:220}}:p)}
  assert.deepEqual(plan(highDC,[upstream]),[upstream])
  assert.deepEqual(plan(off, [set('S', true)]), [set('S', true)])
  assert(hit(w.ct(off,[set('S',true)]), upstream))
})

test('共享节点上无电流的导线不会触发，正常电流和交直流短路均可触发', () => {
  const fork = graph({ E:'cell', L:'lamp', R:'resistor' }, [['E.a','L.a'],['E.b','L.b'],['E.a','R.a']])
  assert.equal(hit(fork, removeWire('R.a','E.a')), undefined)
  assert(hit(fork, removeWire('E.a','L.a')))
  for(const kind of ['cell','ac']) {
    const fault = graph({ E:kind, R:'resistor' }, [['E.a','E.b'],['E.a','R.a']])
    assert(hit(fault, removeWire('E.a','E.b')))
    assert.equal(hit(fault, removeWire('E.a','R.a')), undefined)
  }
})

test('只隔离工作涉及的供电回路；多电源接到同一工作点时均会隔离', () => {
  const g = graph({ E:'cell', F:'cell', L:'lamp', R:'resistor' },
    [['E.a','L.a'],['L.b','E.b'],['F.a','R.a'],['R.b','F.b']])
  const work = removeWire('E.a','L.a')
  assert(hit(g, work))
  assert.deepEqual(plan(g, [work]), [set('E', false), work])
  const joined = w.ct(g, [wire('L.a','R.a')])
  assert.deepEqual(plan(joined, [work]), [set('E', false), set('F', false), work])
  assert.throws(() => hit(joined, work), /多个互连电源/)
  const floating = graph({ E:'cell', F:'cell', R:'resistor' }, [['E.a','F.a'], ['F.a','R.a']])
  assert.equal(hit(floating, removeWire('E.a','F.a')), undefined)
})

test('连续语音改灯通过真实改图入口，在触碰灯泡前只演示一次断电动作', async () => {
  const f = html.replaceAll('\r\n', '\n')
  const slice = (a,b) => f.slice(f.indexOf(a),f.indexOf(b,f.indexOf(a)))
  let workspace = {active:0,version:1,graphs:[w.ct(basic(),[set('S',true)])]}
  const actions = [], entries = [], events = []
  const canvas = {dataset:{},getScreenCTM:()=>({a:1}),ownerSVGElement:{getBoundingClientRect:()=>({width:100,right:100,left:0,bottom:100,top:0})}}
  const app = vm.createContext({
    w, _:scope._, N:scope.N, A:scope.A, C:scope.C, I:scope.I, R:scope.R, innerWidth:200, innerHeight:200,
    document:{querySelectorAll:()=>[canvas], getElementById:()=>({hidden:false})},
    CustomEvent, matchMedia:()=>({matches:false}), requestAnimationFrame:cb=>queueMicrotask(cb),
    iL:()=>({activeId:'lesson',ready:true}), i7:()=>({workspace}), iD:()=>false,
    i8:(_id,next,expected)=>{assert.equal(expected,workspace);workspace=next},
    recording:false,voiceTurn:4,changingSession:false,thought:()=>{},observation:(_g,s)=>s,
    xiaoluTerminalLayout:{settle:g=>g},
    window:{
      xiaoluSettings:{enabled:true,playful:false,movement:true},
      dispatchEvent:e=>events.push(e.type),
      xiaoluMotion:{
        actuate:(id,on,commit)=>{actions.push([id,'switch',on]);commit()},
        edit:(step,commit)=>{actions.push([step.id,step.type,step.closed]);commit()},
      },
    },
  })
  const routes = vm.runInContext(slice('const xiaoluRoutes =','window.circuitMascotPreview =')+';xiaoluRoutes',app)
  app.bridge = { sameSnapshot:s=>workspace.graphs[0]===s.graph, editWithMascot:(edits,options)=>{
    entries.push(app.changingSession)
    return routes.local(edits,options)
  }}
  vm.runInContext(slice('function operation(text, graph)','  function observation(') +
    slice('  async function applySpokenOperation(','  let lesson;') +
    slice('  function nativeCall(action)','  function openingQuestion('),app)
  const speak = text => app.applySpokenOperation(app.operation(text,workspace.graphs[0]),{graph:workspace.graphs[0]},4)
  const response = await speak('小路，断开灯泡 L 的接点')
  assert.match(response,/先断开 S/)
  assert.deepEqual(actions,[['S','switch',false],['L','touch',false]])
  assert.equal(workspace.graphs[0].parts.find(p=>p.id==='S').closed,false)
  await speak('接通电源')
  assert.deepEqual(entries,[true])
  await speak('关闭电源')
  await speak('接通电源')
  assert.deepEqual(entries,[true,true,true])
  assert.deepEqual(actions.slice(2),[['E','touch',false],['E','touch',true]])
  app.window.xiaoluSettings.playful=true
  await speak('接通灯泡 L')
  await speak('闭合开关 S')
  const before=workspace, count=actions.length
  await assert.rejects(speak('断开灯泡 L 的接点'),/安全演示/)
  assert.equal(workspace,before)
  assert.equal(actions.length,count)
  assert.equal(events.filter(e=>e==='xiaolu-safety').length,1)
  app.window.xiaoluSettings.playful=false
  const paused=[set('S',false),wire('E.a','L.a'),set('E',false)]
  await assert.rejects(routes.local(paused),/开关 S 仍断开.*保持原状态/)
  assert.equal(workspace.graphs[0].parts.find(p=>p.id==='S').closed,false)
  assert.notEqual(workspace.graphs[0].parts.find(p=>p.id==='E').closed,false)
  assert.deepEqual(workspace.graphs[0].wires,before.graphs[0].wires)
  assert.deepEqual(actions.slice(count),[['S','switch',false]])
  const pausedState=workspace
  await assert.rejects(routes.local(paused.slice(1)),/重新通电/)
  assert.equal(workspace,pausedState)
  assert.equal(events.filter(e=>e==='xiaolu-safety').length,1)
})

test('模型建议关闭两只电源时，只执行学生点名的电源', () => {
  const g=graph({E1:'cell',E10:'cell'},[])
  const both=[set('E1',false),set('E10',false)]
  assert.deepEqual(decision(g,both,'只关闭电源 E1，保持 E10 原样').edits,[both[0]])
  assert.deepEqual(decision(g,both,'关闭电池 E10').edits,[both[1]])
  assert.deepEqual(decision(g,both,'关闭电源 E1 和 E10').edits,both)
})

test('询问能否断电时保留电源，明确请求关闭时才执行', () => {
  const g=graph({E:'cell'},[]), off=[set('E',false)]
  for(const question of ['我能关闭电源吗？','请问能否关闭电源','关闭电源，灯会怎样？']) {
    assert.deepEqual(decision(g,off,question).edits,[])
  }
  for(const request of ['请关闭电源','能帮我关闭电源吗？','我能关掉电源吗？请关掉电源。','先关闭电源，然后告诉我怎么改图']) {
    assert.deepEqual(decision(g,off,request).edits,off)
  }
})
