// 近期功能与本体审计：用实际游戏模块验证修复过的边界行为。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {root,appContext,clone}=require('./balance_20261020/support.cjs');

function context(storage){
  const app=appContext(storage);
  app.run(fs.readFileSync(path.join(root,'app_save.js'),'utf8'));
  return app;
}
function check(label,script,expected){
  const result=clone(context().run(script));
  assert.deepEqual(result,expected,label);
  console.log('PASS '+label);
}

check('损坏和跨赛季的存档校验失败，不覆盖现有进度',`
  newSeason(2026); save();
  const good=snapshot(), previous=currentSaveKeys();
  const partial={v:1,keys:{[WORLD_KEY]:good.keys[WORLD_KEY]}};
  const wrongYear={...good,keys:{...good.keys,[SEASON_KEY]:JSON.stringify({...G.season,year:2027})}};
  let rejected=0;
  for(const bad of [partial,wrongYear]){
    try{restore(bad);}catch(error){rejected++;}
  }
  ({valid:validSaveSnapshot(good),rejected,unchanged:SAVE_KEYS.every(k=>localStorage.getItem(k)===previous[k])})
`,{valid:true,rejected:2,unchanged:true});

check('休赛期清空本队阵容后仍可存档和读档',`
  newSeason(2026);
  W.off={step:5,year:2027};
  myTeam().players=[];
  reindex();
  const s=snapshot(), valid=validSaveSnapshot(s);
  restore(s); load();
  ({valid,players:myTeam().players.length,off:W.off.step})
`,{valid:true,players:0,off:5});

check('自动存档写入失败时三个键全部保留，仍能导出内存进度',`
  newSeason(2026); save();
  const previous=currentSaveKeys(), write=localStorage.setItem;
  let writes=0;
  localStorage.setItem=(k,v)=>{
    if(k===WORLD_KEY) throw new Error('QuotaExceeded');
    writes++;
    write(k,v);
  };
  G.season.board.conf=99;
  G.autoMine=true;
  W.news=[{txt:'扩大的联盟数据'.repeat(200)}];
  ({saved:save(), unchanged:SAVE_KEYS.every(k=>localStorage.getItem(k)===previous[k]),
    rollback:writes>=2, exportedConf:JSON.parse(snapshot().keys[SEASON_KEY]).board.conf})
`,{saved:false,unchanged:true,rollback:true,exportedConf:99});

check('赛前战术随档保存，直播和快速比赛结果一致且只作用于指定比赛',`
  newSeason(2026);
  const next=nextUserGame(), op=TEAMS[next.opp].players[0].id, own=G.rot.starters[0];
  G.prep={key:prepKey(next.key),mu:{[own]:op},dbl:op}; save();
  delete G.prep; load();
  const side=userSide(next.key);
  const live=createSeasonMatch(0,next.opp,next,true), quick=createSeasonMatch(0,next.opp,next);
  E.run(live); E.run(quick);
  ({matches:side.tactics.matchups[own]===op,double:side.tactics.double===op,
    nextCleared:userSide('r9999').tactics.double===null,
    score:live.score.join()===quick.score.join(), boxes:JSON.stringify(E.boxScore(live))===JSON.stringify(E.boxScore(quick))})
`,{matches:true,double:true,nextCleared:true,score:true,boxes:true});

check('临场换人和调位自动接管，跨半场保留，罚下只补空位',`
  newSeason(2026);
  const M=createSeasonMatch(0,1,{n:1},true), T=M.teams[0];
  M.userSide=0;
  const [first,second,third]=T.on, incoming=T.men.find(m=>!T.on.includes(m));
  const moved=E.manualSwap(M,0,first.id,second.id);
  const subbed=E.manualSub(M,0,third.id,incoming.id);
  const ids=()=>T.on.map(m=>m.id).join();
  const manual=ids(), autoOff=M.autoSubs===false;
  M.teams.forEach(t=>{ t.injMul=0; });
  M.q=2; M.clock=.01;
  E.step(M);
  const halftime=M.q===3 && ids()===manual;
  const prior=T.on.slice();
  M.q=4; M.clock=100;
  prior.forEach(m=>{ m.energy=.2; });
  incoming.out=true; incoming.fouledOut=true;
  E.doSubs(M,0);
  const onlyVacancy=T.on.every((m,i)=>i===2?m!==incoming && !m.out:m===prior[i]);
  ({moved,subbed,autoOff,halftime,onlyVacancy,slots:T.on.map(m=>m.slot)})
`,{moved:true,subbed:true,autoOff:true,halftime:true,onlyVacancy:true,slots:['PG','SG','SF','PF','C']});

check('自动换人优先匹配位置，刚换人的位置保持稳定，关门阵容按指定位置落位',`
  newSeason(2026);
  const M=createSeasonMatch(0,1,{n:1},true), T=M.teams[0];
  const [guard]=T.on, [good,bad]=T.men.filter(m=>!T.on.includes(m));
  good.p={...good.p,pos:'SG',pos2:['PG']};
  bad.p={...bad.p,pos:'C',pos2:[]};
  T.men.forEach(m=>{ m.target=T.on.includes(m)?1800:0; m.secs=m.target/8; });
  good.target=120; bad.target=1600; good.energy=bad.energy=1;
  guard.pf=2; M.clock=360;
  E.doSubs(M,0);
  const fit=T.on[0]===good;
  good.pf=2; guard.pf=0; M.clock-=12;
  E.doSubs(M,0);
  const settled=T.on[0]===good && !T.on.includes(guard);
  const closers=T.on.slice(); [closers[0],closers[1]]=[closers[1],closers[0]];
  T.rot.closers=closers.map(m=>m.id);
  M.q=4; M.clock=170;
  E.doSubs(M,0);
  ({fit,settled,closers:T.on.every((m,i)=>m===closers[i] && m.slot===POS[i])})
`,{fit:true,settled:true,closers:true});

check('球衣号码兼容旧档和 0 / 00，签约冲号时保留原队球员号码',`
  newSeason(2026);
  const unique=t=>new Set(t.players.map(p=>p.jersey)).size===t.players.length;
  const fresh=TEAMS.every(unique);
  const t=myTeam(), [p,q,r]=t.players;
  t.players.forEach((pl,i)=>{ pl.jersey=String(i+30); });
  p.jersey=0; q.jersey='00'; r.jersey='00';
  save(); load();
  const updated=myTeam(), [first,second,third]=updated.players;
  const migrated=unique(updated) && first.jersey==='0' && second.jersey==='00' && third.jersey!=='00';
  updated.players.splice(10);
  const fa=FREE[0]; fa.jersey='00';
  const signed=signFA(fa,G.team,CFG().minSal,1,W.year).ok;
  save(); load();
  ({fresh,migrated,signed,unique:unique(myTeam()),retained:PBYID[second.id].jersey==='00',
    newNumber:PBYID[fa.id].jersey===fa.jersey && fa.jersey!=='00'})
`,{fresh:true,migrated:true,signed:true,unique:true,retained:true,newNumber:true});

check('常规赛无候选奖项和全明星缺员时不会卡住日程',`
  newSeason(2026);
  runAllStar(); const contested=G.season.allStar.game.forfeit==null;
  endRegular();
  ({contested,phase:G.season.phase,mvp:G.season.awards.mvp??null,inbox:G.season.inbox.at(-1).b.includes('无符合条件')})
`,{contested:false,phase:'playin',mvp:null,inbox:true});

check('三队循环互赢按分区战绩排序，排名独立于遍历顺序',`
  const make=(i,win,lose,cw)=>({i,pct:.5,w:41,l:41,cw,cl:52-cw,pf:9000,pa:9000,
    headGames:{[win]:1,[lose]:1},h2h:{[win]:1,[lose]:-1}});
  const a=make(0,1,2,25), b=make(1,2,0,26), c=make(2,0,1,27);
  [[a,b,c],[b,c,a],[c,b,a]].map(rs=>confRank(rs,'东').map(r=>r.i))
`,[[2,1,0],[2,1,0],[2,1,0]]);

check('自由市场只按显示要价降一次，续约要价不低于底薪',`
  newSeason(2026);
  W.off={year:2027,faRound:3,sheets:[],userOffers:{}};
  G.season.final=TEAMS.map(t=>({i:t.i,w:82,l:0}));
  const p=FREE[0]; p.ovr=25; p.fa={ask:200,yrs:1};
  FREE.splice(1);
  myTeam().players=[];
  TEAMS.slice(1).forEach(t=>t.players.forEach(p=>{ p.contract=[200,2030,'std']; }));
  W.off.userOffers[p.id]={amt:180,yrs:1};
  const r=faRound();
  const q=TEAMS[1].players[0]; q.ovr=25; setMor(q,95);
  ({signed:r.signed.length,rejected:r.rejected.length,ask:p.fa.ask,atLeastMin:makeAsk(q,1).amt>=CFG(2027).minSal})
`,{signed:0,rejected:1,ask:186,atLeastMin:true});

check('休赛期伤病和体能恢复后，刷新不再复活旧伤',`
  newSeason(2026);
  const id=myTeam().players[0].id;
  G.season.inj[id]={days:400,name:'旧伤'}; G.season.cond[id]=24;
  startOffseason(); load();
  ({injury:PBYID[id]?.injury,energy:PBYID[id]?.energy,
    injuryRecord:!!G.season.inj[id],conditionRecord:!!G.season.cond[id]})
`,{injury:0,energy:1,injuryRecord:false,conditionRecord:false});

check('新秀总评练满后保留未兑现进度，跨过门槛才结算一分',`
  newSeason(2026);
  const S=G.season, p=TEAMS.flatMap(t=>t.players).find(p=>p.cn==='金斯顿·弗莱明斯');
  const start=p.ovr, defense=p.a.perD, originalPick=pickOne;
  p.gx=1; p.tf='bal';
  delete S.ovr0[p.id];
  pickOne=keys=>keys.includes('perD')?'perD':originalPick(keys);
  growthTick();
  const carried=p.ovr===start && p.gx>=1 && p.a.perD===defense+8;
  pickOne=keys=>keys.includes('handle')?'handle':originalPick(keys);
  growthTick();
  const crossed=p.ovr===start+1 && p.gx>=0 && p.gx<1;
  p.gx=1; p.pot=p.ovr;
  const atCap=JSON.stringify(p.a);
  growthTick();
  ({carried,crossed,baseline:S.ovr0[p.id]===start,potentialCap:p.ovr===p.pot && JSON.stringify(p.a)===atCap})
`,{carried:true,crossed:true,baseline:true,potentialCap:true});

check('系列赛比分跟随两队，主客场互换时领先方一致',`
  G.team=13;
  const text=sr=>seriesLine(sr).replace(/<[^>]+>/g,'');
  const sr={h:7,a:13,hw:1,aw:3,w:null};
  [text(sr),text({...sr,hw:3,aw:1}),text({...sr,hw:2,aw:2}),
   text({h:13,a:7,hw:3,aw:1,w:null}),seriesStatus({...sr,round:4,w:13})]
`,['系列赛 湖人 3–1 掘金 · 湖人领先','系列赛 湖人 1–3 掘金 · 掘金领先',
    '系列赛 湖人 2–2 掘金 · 战平','系列赛 湖人 3–1 掘金 · 湖人领先','湖人夺冠']);

check('季后赛旧档接着打，赛后休一天并恢复体能，刷新保留下场日期',`
  newSeason(2026);
  const S=G.season, opponent=1, id=G.rot.starters[0];
  const sr={h:G.team,a:opponent,hw:1,aw:1,games:[{},{}],cf:'东',round:1,slot:0,w:null};
  S.phase='po'; S.day=180; S.poDay=178; S.po={round:1,series:[sr]};
  S.final=TEAMS.map(t=>({i:t.i,w:t.i===G.team?50:40,l:t.i===G.team?32:42}));
  S.cond[id]=55; save(); load();
  const start=G.season.day, canResume=!!userGameToday(), first=userGameToday().key;
  playDay();
  const afterGame=G.season.cond[id], next=nextUserGame();
  const restDay=!userGameToday() && next.day===start+2 && next.series.games.length===3;
  save(); load();
  const restAfterReload=!userGameToday() && nextUserGame().key===next.key;
  playDay();
  const recovered=afterGame<100 && G.season.cond[id]===Math.min(100,afterGame+dailyRecover(G.team));
  const nextGame=G.season.day===start+2 && userGameToday().key===next.key;
  ({canResume,restDay,restAfterReload,recovered,nextGame,oneGameSettled:Object.keys(G.season.boxes).join()===first})
`,{canResume:true,restDay:true,restAfterReload:true,recovered:true,nextGame:true,oneGameSettled:true});

check('交锋记录覆盖杯赛、附加赛和季后赛，换队跨季后赛果归属原球队',`
  newSeason(2026);
  const S=G.season, team=G.team, opp=1;
  S.games[0]=[3,team,opp,111,108,1,'cup'];
  S.games[1]=[10,opp,team,null,null,0];
  S.cup.ko=[{id:'f',rd:'f',day:57,h:opp,a:team,score:[99,103]}];
  S.playin=[{day:177,h:team,a:opp,score:[104,102]}];
  S.po={series:[{round:1,cf:'东',slot:0,games:[{h:opp,a:team,hs:108,as:100},{day:182,h:team,a:opp,hs:113,as:105}]}]};
  S.boxes['po1东0g0']={ot:1};
  const before=seasonResults(S,new Set([team])).filter(g=>g.h===opp||g.a===opp);
  G.career=[{year:S.year,team}]; G.team=2;
  W.off={step:5,year:2027};
  startNewSeason(); load();
  const after=W.gameHistory[2026].filter(g=>g.h===opp||g.a===opp);
  ({labels:before.map(g=>g.label),dates:after.map(g=>g.day??null),
    overtime:after.map(g=>g.ot),sameScores:JSON.stringify(after.map(g=>[g.h,g.a,g.hs,g.as]))===JSON.stringify(before.map(g=>[g.h,g.a,g.hs,g.as])),
    noBoxKeys:after.every(g=>!('key' in g)),nextYear:G.season.year,team:G.team})
`,{labels:['NBA 杯小组赛','NBA 杯决赛','附加赛','首轮 第 1 场','首轮 第 2 场'],dates:[3,57,177,null,182],overtime:[1,0,0,1,0],sameScores:true,noBoxKeys:true,nextYear:2027,team:2});

check('赛季内执教多队时归档所有相关交锋，两支执教球队的对阵只记一次',`
  newSeason(2026);
  const S=G.season;
  S.games.splice(0,4,[1,0,2,101,91],[2,1,3,102,92],[3,0,1,103,93],[4,2,3,104,94]);
  render=()=>{}; pickExtras=()=>{};
  for(const i of [1,0,1]){
    G.team=null; S.fired=true;
    const choice={dataset:{i:String(i)}};
    vPick({querySelectorAll:()=>[choice]}); choice.onclick();
  }
  load();
  const managed=G.season.managedTeams;
  W.off={step:5,year:2027}; offNext(); load();
  ({managed,archived:W.gameHistory[2026].map(g=>g.hs),newManaged:G.season.managedTeams})
`,{managed:[0,1],archived:[101,102,103],newManaged:[1]});

check('旧档换季保留已经换离的球队赛果',`
  newSeason(2026);
  delete G.season.managedTeams;
  G.season.games[0]=[1,2,3,104,94];
  W.off={step:5,year:2027}; save(); load(); offNext(); load();
  ({archived:W.gameHistory[2026].map(g=>[g.h,g.a,g.hs,g.as]),newManaged:G.season.managedTeams})
`,{archived:[[2,3,104,94]],newManaged:[0]});

check('附加赛休息日能识别已确定的下一场对手',`
  newSeason(2026);
  const S=G.season;
  S.phase='playin'; S.day=177;
  S.playin=[{day:178,h:1,a:G.team,w:null,cf:'东',tag:'last'}];
  const next=nextUserGame();
  ({today:!!userGameToday(),day:next.day,opponent:next.opp,home:next.home})
`,{today:false,day:178,opponent:1,home:false});

check('赛前报告按比赛日预计伤愈，比赛当天的首发与引擎一致',`
  newSeason(2026);
  const S=G.season, game=nextUserGame(), team=TEAMS[game.opp];
  const initial=pregameReport(game).rotation.starters;
  const [first,second]=initial.map(id=>PBYID[id]);
  S.day=game.day-2;
  S.inj[first.id]={days:2,name:'脚踝扭伤'};
  S.inj[second.id]={days:3,name:'膝盖挫伤'};
  applyPlayerState();
  const report=pregameReport(game), projected=report.rotation.starters;
  const didNotRecoverEarly=first.injury===2 && second.injury===3;
  S.day=game.day;
  delete S.inj[first.id]; S.inj[second.id].days=1;
  applyPlayerState();
  const match=E.createMatch(aiSide(team),aiSide(myTeam()),{seed:42});
  const compare=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  team.players.forEach(p=>{ p.injury=projected.slice(0,4).includes(p.id)?0:1; });
  const short=pregameReport(game);
  ({includesRecovered:projected.includes(first.id),unavailable:report.unavailable[0]?.id===second.id,
    didNotRecoverEarly,sameStarters:compare(projected,match.teams[0].rot.starters),
    sameMinutes:compare(report.rotation.minutes,match.teams[0].rot.minutes),
    shortLineup:short.rotation.starters.length,shortMessage:pregameLineup(short).includes('仅 4 人可出场')})
`,{includesRecovered:true,unavailable:true,didNotRecoverEarly:true,sameStarters:true,sameMinutes:true,shortLineup:4,shortMessage:true});

check('奢侈税分红总额等于税池，分红差最多一万',`
  newSeason(2026); settleTax();
  const fees=Object.values(G.season.fin), shares=fees.filter(x=>!x.tax).map(x=>x.share);
  const pool=fees.reduce((a,f)=>a+f.tax,0);
  ({distributed:shares.reduce((sum,x)=>sum+x,0)===pool, positive:pool>0, fair:Math.max(...shares)-Math.min(...shares)<=1})
`,{distributed:true,positive:true,fair:true});

const old=new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(root,'fix_20261004','legacy-save.json'),'utf8'))));
const legacy=context(old), original=[...old];
legacy.run('load();');
assert.deepEqual([...old],original);
assert.equal(legacy.run('validSaveSnapshot({v:1,keys:Object.fromEntries(SAVE_KEYS.map(k=>[k,localStorage.getItem(k)]))})'),true);
console.log('PASS 三键老存档保持原字节并可正常导入');

async function cacheScope(){
  const events={}, deleted=[], claimed=[];
  vm.runInNewContext(fs.readFileSync(path.join(root,'../sw.js'),'utf8'),{
    self:{addEventListener:(name,fn)=>{ events[name]=fn; },clients:{claim:()=>claimed.push(true)}},
    caches:{keys:async()=>['bbm-v11-audit','bbm-v12-legend-drafts','bbm-v13-2003-draft','bbm-v14-theme','bbm-v15-2003-draft','bbm-v16-list-layout','bbm-v17-roster-ratings','bbm-v18-trade-finder','bbm-v19-live-lineup','bbm-v20-playoff-rest','bbm-v21-opponent-history','bbm-v22-opponent-history','bbm-v23-opponent-lineup','other-game-v3'],
      delete:async key=>deleted.push(key)}
  });
  let complete;
  events.activate({waitUntil:p=>{ complete=p; }});
  await complete;
  assert.deepEqual(deleted,['bbm-v11-audit','bbm-v12-legend-drafts','bbm-v13-2003-draft','bbm-v14-theme','bbm-v15-2003-draft','bbm-v16-list-layout','bbm-v17-roster-ratings','bbm-v18-trade-finder','bbm-v19-live-lineup','bbm-v20-playoff-rest','bbm-v21-opponent-history','bbm-v22-opponent-history']);
  assert.equal(claimed.length,1);
  console.log('PASS 篮球经理更新只清理自己的旧缓存');
}
cacheScope().catch(error=>{ console.error(error); process.exitCode=1; });
