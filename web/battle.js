/* =========================================================
   贪吃蛇学英语 - 双人对战 (房间制 + P2P)
   连接方式：WebRTC DataChannel 浏览器直连，
            Go 服务器仅通过 /ws 信令通道中转 SDP/ICE。
   规则：同一棋盘两条蛇竞速吃同一批单词字母，
        正确字母 +10，吃错字母 -5，单词收尾 +30，
        共 8 个单词，得分高者获胜。
   架构：房主(host)权威模拟，对手(guest)发送方向输入，
        房主每步广播状态快照，双方渲染同一棋盘。
   ========================================================= */
(function(){
  'use strict';

  // ---------- 常量 ----------
  var COLS = 16, ROWS = 16;
  var CELL = 24;
  var TICK = 150;             // 对战固定步长(ms)
  var TOTAL_WORDS = 8;        // 每局单词数
  var SCORE_LETTER = 10;      // 正确字母得分
  var SCORE_WRONG = 5;        // 吃错字母扣分
  var SCORE_WORD_BONUS = 30;  // 单词收尾奖励
  var COLOR_MINE = '#34d399';
  var COLOR_OPP = '#fb923c';

  // ---------- DOM ----------
  function $(id){ return document.getElementById(id); }
  var canvas = $('gameCanvas');
  var ctx = canvas ? canvas.getContext('2d') : null;
  var wordLettersEl=$('wordLetters'), wordPosEl=$('wordPos'), wordMeaningEl=$('wordMeaning');
  var progressFill=$('progressFill'), progressText=$('progressText');
  var scoreVal=$('scoreVal'), wordsVal=$('wordsVal'), livesVal=$('livesVal');
  var scoreLabel=$('scoreLabel'), wordsLabel=$('wordsLabel'), livesLabel=$('livesLabel');
  var pauseBtn=$('pauseBtn');

  var battleOverlay=$('battleOverlay'), countdownEl=$('countdown');
  var panels = {
    home: $('battleHome'),
    create: $('battleCreate'),
    join: $('battleJoin'),
    lobby: $('battleLobby'),
    result: $('battleResult')
  };
  var roomCodeEl=$('roomCode'), createStatus=$('createStatus');
  var joinCodeEl=$('joinCode'), joinStatus=$('joinStatus');
  var lobbyCodeEl=$('lobbyCode'), lobbyGradeEl=$('lobbyGrade'), lobbyGradeName=$('lobbyGradeName');
  var lobbyGradeRow=$('lobbyGradeRow'), lobbyReadyStatus=$('lobbyReadyStatus'), readyBtn=$('readyBtn');
  var resultEmoji=$('resultEmoji'), resultTitle=$('resultTitle'), resultStats=$('resultStats');
  var againBtn=$('againBtn');

  // ---------- 状态 ----------
  var S = {
    phase: 'idle', // idle|menu|waiting|joining|connecting|lobby|countdown|playing|over
    role: null,    // host|guest
    ws: null, pc: null, dc: null,
    code: '',
    gradeIdx: 0,
    tw: TOTAL_WORDS,
    myReady: false, oppReady: false,
    snap: null     // guest 侧最新快照
  };
  window.__BATTLE = { active: false };

  var sim = null;             // host 侧对局状态
  var lastW = '', lastE = -1; // 单词面板渲染去重
  var lastTs = 0, acc = 0;    // host 步进累加器
  var toastEl = null;

  // ---------- 词库 ----------
  var grades = [], wordsCache = {}, usedWords = {}, recentQueue = [];
  function apiGet(url){
    return fetch(url).then(function(r){
      if(!r.ok) throw new Error('API '+url+' -> '+r.status);
      return r.json();
    });
  }
  function loadGrades(){
    return apiGet('/api/grades').then(function(list){
      grades = list || [];
      return grades;
    });
  }
  function ensureGradeWords(key){
    if(wordsCache[key]) return Promise.resolve(wordsCache[key]);
    return apiGet('/api/words?grade='+encodeURIComponent(key)).then(function(list){
      wordsCache[key] = list || [];
      return wordsCache[key];
    });
  }
  function rand(n){ return Math.floor(Math.random()*n); }
  function curGradeKey(){
    var g = grades[S.gradeIdx];
    return g ? g.key : 'L0';
  }
  function pickWord(){
    var bank = wordsCache[curGradeKey()] || [];
    if(!bank.length) return {word:'snake', pos:'n.', meaning:'蛇'};
    var tries=0, cand;
    do{
      cand = bank[rand(bank.length)];
      tries++;
      if(tries>200) break;
    }while(usedWords[cand.word]);
    usedWords[cand.word]=1;
    recentQueue.push(cand.word);
    if(recentQueue.length>80){ delete usedWords[recentQueue.shift()]; }
    return cand;
  }

  // ---------- 发送工具 ----------
  function wsSend(o){
    if(!S.ws) return;
    if(S.ws.readyState===0){ // 连接建立中，排队等待发送
      var msg=JSON.stringify(o);
      S.ws.addEventListener('open', function(){
        if(S.ws && S.ws.readyState===1) S.ws.send(msg);
      }, {once:true});
      return;
    }
    if(S.ws.readyState===1) S.ws.send(JSON.stringify(o));
  }
  function sig(kind, data){ wsSend({t:'sig', d:{kind:kind, data:data}}); }
  function dcSend(o){ if(S.dc && S.dc.readyState==='open') S.dc.send(JSON.stringify(o)); }

  // ---------- 信令通道 ----------
  function connectWS(){
    if(S.ws && (S.ws.readyState===0 || S.ws.readyState===1)) return;
    var proto = location.protocol==='https:' ? 'wss' : 'ws';
    var ws = new WebSocket(proto+'://'+location.host+'/ws');
    S.ws = ws;
    ws.onmessage = function(e){
      var m; try{ m=JSON.parse(e.data); }catch(err){ return; }
      onSignaling(m);
    };
    ws.onclose = function(){
      if(S.ws!==ws) return;
      if(!S.dc && S.phase!=='idle'){ handleDisconnect('与服务器失去连接'); }
    };
  }

  function onSignaling(m){
    switch(m.t){
      case 'created':
        S.phase='waiting';
        roomCodeEl.textContent=m.code;
        createStatus.textContent='等待对手加入…';
        break;
      case 'joined':
        S.phase='connecting';
        joinStatus.textContent='已加入，正在建立 P2P 连接…';
        break;
      case 'peer-join': // 房主侧：对手加入，房主发起 Offer
        if(S.role==='host'){
          S.phase='connecting';
          createStatus.textContent='对手已加入，正在建立 P2P 连接…';
          hostStartPeer();
        }
        break;
      case 'peer-left':
        handleDisconnect('对手已离开');
        break;
      case 'sig':
        onRemoteSig(m.d||{});
        break;
      case 'err':
        if(S.phase==='joining'){ joinStatus.textContent=(m.msg||'加入失败'); }
        break;
    }
  }

  // ---------- WebRTC ----------
  function newPC(){
    var pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
    pc.onicecandidate = function(e){
      if(e.candidate) sig('candidate', e.candidate.toJSON ? e.candidate.toJSON() : e.candidate);
    };
    pc.onconnectionstatechange = function(){
      if(pc.connectionState==='failed'){
        if(S.role==='host'){ createStatus.textContent='P2P 连接失败，请检查网络后重试'; }
        else{ joinStatus.textContent='P2P 连接失败，请检查网络后重试'; }
      }
    };
    return pc;
  }

  function hostStartPeer(){
    var pc = newPC();
    S.pc = pc;
    var dc = pc.createDataChannel('game');
    S.dc = dc;
    bindDC(dc);
    pc.createOffer().then(function(offer){
      return pc.setLocalDescription(offer);
    }).then(function(){
      sig('offer', {type:S.pc.localDescription.type, sdp:S.pc.localDescription.sdp});
    }).catch(function(err){
      createStatus.textContent='创建连接失败: '+err.message;
    });
  }

  function guestAcceptOffer(d){
    var pc = newPC();
    S.pc = pc;
    pc.ondatachannel = function(e){
      S.dc = e.channel;
      bindDC(e.channel);
    };
    pc.setRemoteDescription(new RTCSessionDescription(d.data))
      .then(function(){ return pc.createAnswer(); })
      .then(function(answer){ return pc.setLocalDescription(answer); })
      .then(function(){
        sig('answer', {type:S.pc.localDescription.type, sdp:S.pc.localDescription.sdp});
      })
      .catch(function(err){ joinStatus.textContent='连接失败: '+err.message; });
  }

  function onRemoteSig(d){
    if(!d || !d.kind) return;
    if(d.kind==='offer' && S.role==='guest'){ guestAcceptOffer(d); return; }
    if(!S.pc) return;
    if(d.kind==='answer'){
      S.pc.setRemoteDescription(new RTCSessionDescription(d.data)).catch(function(){});
    }else if(d.kind==='candidate'){
      try{ S.pc.addIceCandidate(new RTCIceCandidate(d.data)); }catch(e){}
    }
  }

  function bindDC(dc){
    dc.onopen = onDCOpen;
    dc.onclose = function(){ handleDisconnect('连接已断开'); };
    dc.onmessage = function(e){
      var m; try{ m=JSON.parse(e.data); }catch(err){ return; }
      onDCData(m);
    };
  }

  // ---------- DataChannel 消息 ----------
  function onDCOpen(){
    S.phase='lobby';
    S.myReady=false; S.oppReady=false;
    showPanel('lobby');
    lobbyCodeEl.textContent=S.code;
    lobbyGradeRow.style.display = (S.role==='host') ? 'flex' : 'none';
    if(S.role==='host'){
      dcSend({t:'cfg', gi:S.gradeIdx, tw:S.tw});
      updateLobbyGrade();
    }else{
      lobbyGradeEl.textContent='···';
      lobbyGradeName.textContent='等待房主选择词库…';
    }
    updateLobbyStatus();
  }

  function onDCData(m){
    if(S.role==='host'){
      if(m.t==='i' && S.phase==='playing' && sim && m.d && m.d.length===2){
        applyDir('guest', m.d[0], m.d[1]);
      }else if(m.t==='r'){
        S.oppReady=!!m.on;
        updateLobbyStatus();
        tryStartCountdown();
      }
      return;
    }
    // guest
    switch(m.t){
      case 'cfg':
        S.gradeIdx=m.gi||0; S.tw=m.tw||TOTAL_WORDS;
        if(S.phase==='lobby'){
          S.myReady=false; S.oppReady=false;
          updateLobbyGrade(); updateLobbyStatus();
        }
        break;
      case 'cd':
        S.phase='countdown';
        battleOverlay.classList.add('hidden');
        showCountdown(m.n);
        break;
      case 'go':
        countdownEl.classList.add('hidden');
        startGuest();
        break;
      case 's':
        S.snap=m.v;
        if(S.phase==='playing'){
          maybeRenderWordPanel(false);
          updateHUD(S.snap);
        }
        break;
      case 'ev': onBattleEvent(m.v); break;
      case 'over':
        S.phase='over';
        showResult(m.sh, m.sg, m.wd);
        break;
      case 'r':
        S.oppReady=!!m.on;
        updateLobbyStatus();
        break;
    }
  }

  // ---------- 大厅 ----------
  function updateLobbyGrade(){
    var g = grades[S.gradeIdx];
    if(!g) return;
    lobbyGradeEl.textContent=g.key;
    lobbyGradeName.textContent=g.key+' '+g.name+' · '+g.count+' 词 · 每局 '+S.tw+' 个单词';
    ensureGradeWords(g.key); // 预加载
  }
  function updateLobbyStatus(){
    var txt;
    if(S.myReady && S.oppReady) txt='双方已准备，即将开始…';
    else if(S.myReady) txt='已准备，等待对手…';
    else if(S.oppReady) txt='对手已准备，点击「准备」开始';
    else txt='点击「准备」进入对局';
    lobbyReadyStatus.textContent=txt;
    readyBtn.textContent = S.myReady ? '取消准备' : '准备';
  }
  function setReady(on){
    S.myReady=on;
    dcSend({t:'r', on:on});
    updateLobbyStatus();
    tryStartCountdown();
  }
  function changeGrade(d){
    if(S.role!=='host' || !grades.length) return;
    S.gradeIdx=(S.gradeIdx+d+grades.length)%grades.length;
    S.myReady=false; S.oppReady=false;
    dcSend({t:'cfg', gi:S.gradeIdx, tw:S.tw});
    updateLobbyGrade();
    updateLobbyStatus();
  }
  function tryStartCountdown(){
    if(S.role!=='host' || S.phase!=='lobby') return;
    if(!S.myReady || !S.oppReady) return;
    S.phase='countdown';
    ensureGradeWords(curGradeKey()).then(function(){
      beginCountdown();
    }).catch(function(){
      S.phase='lobby';
      updateLobbyStatus();
    });
  }

  // ---------- 倒计时 ----------
  function beginCountdown(){
    battleOverlay.classList.add('hidden');
    var n=3;
    var tick=function(){
      if(S.phase!=='countdown'){ return; } // 期间断开连接则中止
      if(n===0){
        dcSend({t:'go'});
        showCountdown('GO');
        setTimeout(function(){ countdownEl.classList.add('hidden'); }, 600);
        startSim();
        return;
      }
      showCountdown(n);
      dcSend({t:'cd', n:n});
      n--;
      setTimeout(tick, 800);
    };
    tick();
  }
  function showCountdown(v){
    countdownEl.textContent=v;
    countdownEl.classList.remove('hidden');
  }

  // ---------- 对局模拟（房主权威） ----------
  function startSim(){
    S.phase='playing';
    setBattleLabels();
    lastW=''; lastE=-1;
    sim = {
      tick: 0, pauseTicks: 0,
      s: {
        host:  {body:[{x:4,y:8},{x:3,y:8},{x:2,y:8}],    dir:{x:1,y:0},  next:{x:1,y:0}},
        guest: {body:[{x:11,y:8},{x:12,y:8},{x:13,y:8}], dir:{x:-1,y:0}, next:{x:-1,y:0}}
      },
      foods: [],
      word: null, eaten: 0,
      sc: {host:0, guest:0},
      wd: 0
    };
    nextWord();
    lastTs=0; acc=0;
    maybeRenderWordPanel(true);
    updateHUD(hostView());
    requestAnimationFrame(hostLoop);
  }

  function hostLoop(ts){
    if(S.phase!=='playing' || !sim){ return; }
    if(!lastTs) lastTs=ts;
    acc += ts-lastTs;
    lastTs=ts;
    while(acc>=TICK){
      acc-=TICK;
      hostStep();
      if(S.phase!=='playing'){ return; }
    }
    drawView(hostView());
    maybeRenderWordPanel(false);
    requestAnimationFrame(hostLoop);
  }

  function hostStep(){
    sim.tick++;
    if(sim.pauseTicks>0){ // 单词完成后的短暂停顿
      sim.pauseTicks--;
      sendSnap();
      return;
    }
    // 交替先手，保证公平
    var order = (sim.tick%2===0) ? ['host','guest'] : ['guest','host'];
    for(var i=0;i<order.length;i++){
      moveSnake(order[i]);
      if(S.phase!=='playing'){ return; }
    }
    sendSnap();
    updateHUD(hostView());
  }

  function moveSnake(role){
    var s=sim.s[role];
    if(!(s.next.x===-s.dir.x && s.next.y===-s.dir.y)) s.dir=s.next;
    var head={x:s.body[0].x+s.dir.x, y:s.body[0].y+s.dir.y};
    if(head.x<0) head.x=COLS-1;
    if(head.x>=COLS) head.x=0;
    if(head.y<0) head.y=ROWS-1;
    if(head.y>=ROWS) head.y=0;
    // 撞自己：重置小蛇
    for(var i=0;i<s.body.length;i++){
      if(head.x===s.body[i].x && head.y===s.body[i].y){
        respawn(role);
        sendEvent({k:'crash', who:role});
        return;
      }
    }
    s.body.unshift(head);
    // 吃食物判定
    var fi=-1;
    for(var j=0;j<sim.foods.length;j++){
      if(head.x===sim.foods[j].x && head.y===sim.foods[j].y){ fi=j; break; }
    }
    var grew=false;
    if(fi>=0){
      var f=sim.foods[fi];
      if(f.letter===sim.word.word[sim.eaten]){
        sim.foods.splice(fi,1);
        sim.eaten++;
        sim.sc[role]+=SCORE_LETTER;
        grew=true;
        sendEvent({k:'ok', who:role, l:f.letter});
        if(sim.eaten>=sim.word.word.length){
          sim.sc[role]+=SCORE_WORD_BONUS;
          sim.wd++;
          sendEvent({k:'word', who:role, w:sim.word.word});
          if(sim.wd>=S.tw){
            endGame();
            return;
          }
          sim.pauseTicks=4;
          nextWord();
        }
      }else{
        sim.sc[role]=Math.max(0, sim.sc[role]-SCORE_WRONG);
        sendEvent({k:'bad', who:role, l:f.letter});
      }
    }
    if(!grew) s.body.pop();
  }

  function nextWord(){
    sim.word=pickWord();
    sim.eaten=0;
    placeFoods();
  }
  function placeFoods(){
    var occ={};
    ['host','guest'].forEach(function(r){
      sim.s[r].body.forEach(function(c){ occ[c.x+','+c.y]=1; });
    });
    sim.foods=[];
    var w=sim.word.word;
    for(var i=0;i<w.length;i++){
      var spots=[];
      for(var y=0;y<ROWS;y++)for(var x=0;x<COLS;x++){
        if(!occ[x+','+y]) spots.push({x:x,y:y});
      }
      if(!spots.length) break;
      var p=spots[rand(spots.length)];
      occ[p.x+','+p.y]=1;
      sim.foods.push({x:p.x, y:p.y, letter:w[i]});
    }
  }
  function respawn(role){
    var s=sim.s[role];
    var occ={};
    ['host','guest'].forEach(function(r){
      if(r===role) return;
      sim.s[r].body.forEach(function(c){ occ[c.x+','+c.y]=1; });
    });
    sim.foods.forEach(function(f){ occ[f.x+','+f.y]=1; });
    for(var t=0;t<500;t++){
      var x=rand(COLS), y=rand(ROWS);
      var cells=[{x:x,y:y},{x:(x+COLS-1)%COLS,y:y},{x:(x+COLS-2)%COLS,y:y}];
      var ok=true;
      for(var i=0;i<cells.length;i++){
        if(occ[cells[i].x+','+cells[i].y]){ ok=false; break; }
      }
      if(ok){
        s.body=cells;
        s.dir={x:1,y:0}; s.next={x:1,y:0};
        return;
      }
    }
    s.body=[{x:2,y:2},{x:1,y:2},{x:0,y:2}];
    s.dir={x:1,y:0}; s.next={x:1,y:0};
  }

  // ---------- 快照 / 事件 ----------
  function hostView(){
    return {
      ha: sim.s.host.body, hd: sim.s.host.dir,
      ga: sim.s.guest.body, gd: sim.s.guest.dir,
      f: sim.foods,
      w: sim.word.word, m: sim.word.meaning, p: sim.word.pos,
      e: sim.eaten,
      sh: sim.sc.host, sg: sim.sc.guest,
      wd: sim.wd
    };
  }
  function sendSnap(){ dcSend({t:'s', v:hostView()}); }
  function sendEvent(ev){ dcSend({t:'ev', v:ev}); }

  function endGame(){
    S.phase='over';
    var v=hostView();
    dcSend({t:'over', sh:v.sh, sg:v.sg, wd:v.wd});
    drawView(v);
    showResult(v.sh, v.sg, v.wd);
  }
  function showResult(sh, sg, wd){
    var mine = S.role==='host'?sh:sg;
    var opp  = S.role==='host'?sg:sh;
    var win = mine>opp, draw = mine===opp;
    resultEmoji.textContent = win?'🏆':(draw?'🤝':'💪');
    resultTitle.textContent = win?'你赢了！':(draw?'平局，旗鼓相当':'惜败，再来一局');
    resultStats.innerHTML='';
    [[mine,'我的得分'],[opp,'对手得分'],[wd,'完成单词']].forEach(function(st){
      var d=document.createElement('div'); d.className='s';
      d.innerHTML='<span class="n">'+st[0]+'</span><span class="l">'+st[1]+'</span>';
      resultStats.appendChild(d);
    });
    againBtn.classList.remove('hidden');
    S.myReady=false; S.oppReady=false;
    showPanel('result');
  }

  // ---------- guest 渲染 ----------
  function startGuest(){
    S.phase='playing';
    setBattleLabels();
    lastW=''; lastE=-1;
    guestLoop();
  }
  function guestLoop(){
    if(S.phase!=='playing'){ return; }
    if(S.snap){
      drawView(S.snap);
      maybeRenderWordPanel(false);
    }
    requestAnimationFrame(guestLoop);
  }

  // ---------- HUD / 单词面板 ----------
  function setBattleLabels(){
    scoreLabel.textContent='我的得分';
    wordsLabel.textContent='对手得分';
    livesLabel.textContent='剩余单词';
    pauseBtn.textContent='✕';
    pauseBtn.setAttribute('aria-label','退出对战');
  }
  function updateHUD(v){
    if(!v) return;
    var mine = S.role==='host'?v.sh:v.sg;
    var opp  = S.role==='host'?v.sg:v.sh;
    scoreVal.textContent=mine;
    wordsVal.textContent=opp;
    livesVal.textContent=Math.max(0, S.tw-(v.wd||0));
  }
  function maybeRenderWordPanel(force){
    var v = S.role==='host' ? (sim?hostView():null) : S.snap;
    if(!v || !v.w) return;
    if(!force && v.w===lastW && v.e===lastE) return;
    lastW=v.w; lastE=v.e;
    wordLettersEl.innerHTML='';
    var w=v.w;
    for(var i=0;i<w.length;i++){
      var el=document.createElement('span');
      el.className='letter';
      if(i<v.e){ el.classList.add('done'); el.textContent=w[i].toUpperCase(); }
      else if(i===v.e){ el.classList.add('current'); el.textContent=w[i].toUpperCase(); }
      else{ el.textContent=w[i].toUpperCase(); }
      wordLettersEl.appendChild(el);
    }
    wordPosEl.textContent=v.p||'';
    wordMeaningEl.textContent=v.m||'';
    progressFill.style.width=Math.round(v.e/w.length*100)+'%';
    progressText.textContent=v.e+' / '+w.length;
  }

  // ---------- 提示 ----------
  function showToast(msg, kind){
    if(!toastEl){
      toastEl=document.createElement('div');
      toastEl.className='toast';
      canvas.parentElement.appendChild(toastEl);
    }
    toastEl.textContent=msg;
    toastEl.className='toast show '+(kind||'');
    clearTimeout(toastEl._t);
    toastEl._t=setTimeout(function(){ toastEl.className='toast '+(kind||''); }, 900);
  }
  function onBattleEvent(ev){
    if(!ev) return;
    var mine = ev.who===S.role;
    if(ev.k==='ok'){
      showToast(mine ? ('+ '+ev.l.toUpperCase()+'  +'+SCORE_LETTER)
                     : ('对手吃了 '+ev.l.toUpperCase()+' +'+SCORE_LETTER), 'good');
    }else if(ev.k==='bad'){
      showToast(mine ? ('吃错字母！-'+SCORE_WRONG) : ('对手吃错字母 -'+SCORE_WRONG), 'bad');
    }else if(ev.k==='word'){
      showToast(mine ? ('完成 '+ev.w.toUpperCase()+'  +'+SCORE_WORD_BONUS)
                     : ('对手完成 '+ev.w.toUpperCase()+' +'+SCORE_WORD_BONUS), 'good');
    }else if(ev.k==='crash'){
      showToast(mine ? '撞到自己，重置！' : '对手撞到自己，重置！', 'bad');
    }
  }

  // ---------- 绘制 ----------
  function resizeCanvas(){
    var area=canvas.parentElement;
    var w=area.clientWidth, h=area.clientHeight;
    var cellW=Math.floor(w/COLS), cellH=Math.floor(h/ROWS);
    CELL=Math.max(14, Math.min(cellW, cellH));
    var dpr=window.devicePixelRatio||1;
    canvas.width=CELL*COLS*dpr;
    canvas.height=CELL*ROWS*dpr;
    canvas.style.width=(CELL*COLS)+'px';
    canvas.style.height=(CELL*ROWS)+'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
  }

  function drawView(v){
    if(!ctx) return;
    var W=CELL*COLS, H=CELL*ROWS;
    ctx.fillStyle='#16233d';
    ctx.fillRect(0,0,W,H);
    ctx.strokeStyle='rgba(148,163,184,0.06)';
    ctx.lineWidth=1;
    for(var x=0;x<=COLS;x++){
      ctx.beginPath(); ctx.moveTo(x*CELL,0); ctx.lineTo(x*CELL,H); ctx.stroke();
    }
    for(var y=0;y<=ROWS;y++){
      ctx.beginPath(); ctx.moveTo(0,y*CELL); ctx.lineTo(W,y*CELL); ctx.stroke();
    }
    if(v.f){ for(var k=0;k<v.f.length;k++) drawOneFood(v.f[k]); }
    var mineIsHost = (S.role==='host');
    drawSnakeBody(v.ha, v.hd, mineIsHost);
    drawSnakeBody(v.ga, v.gd, !mineIsHost);
  }

  function drawOneFood(f){
    var fx=f.x*CELL, fy=f.y*CELL, c=CELL;
    var glow=ctx.createRadialGradient(fx+c/2,fy+c/2,2, fx+c/2,fy+c/2,c*0.9);
    glow.addColorStop(0,'rgba(34,211,238,0.55)');
    glow.addColorStop(1,'rgba(34,211,238,0)');
    ctx.fillStyle=glow;
    ctx.fillRect(fx-c*0.3, fy-c*0.3, c*1.6, c*1.6);
    roundRect(fx+3, fy+3, c-6, c-6, 6);
    var grd=ctx.createLinearGradient(fx,fy,fx+c,fy+c);
    grd.addColorStop(0,'#22d3ee'); grd.addColorStop(1,'#a78bfa');
    ctx.fillStyle=grd;
    ctx.fill();
    ctx.fillStyle='#0f172a';
    ctx.font='bold '+Math.floor(c*0.62)+'px "Courier New",monospace';
    ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText(f.letter.toUpperCase(), fx+c/2, fy+c/2+1);
  }

  function drawSnakeBody(body, dir, isMine){
    if(!body || !body.length) return;
    var n=body.length;
    var base = isMine ? [52,211,153] : [251,146,60];
    for(var i=n-1;i>=0;i--){
      var s=body[i];
      var sx=s.x*CELL, sy=s.y*CELL;
      var t=i/Math.max(1,n-1);
      if(i===0){
        ctx.fillStyle=isMine?COLOR_MINE:COLOR_OPP;
      }else{
        ctx.fillStyle='rgb('+Math.round(base[0]+t*20)+','+
          Math.round(base[1]-t*100)+','+Math.round(base[2]-t*60)+')';
      }
      roundRect(sx+1.5, sy+1.5, CELL-3, CELL-3, 5);
      ctx.fill();
      if(i===0 && dir){
        ctx.fillStyle='#0f172a';
        var ex=dir.x, ey=dir.y;
        var cxp=sx+CELL/2, cyp=sy+CELL/2;
        var off=CELL*0.18, eo=CELL*0.13;
        var px=ey!==0?off:0, py=ex!==0?off:0;
        var dx2=ex*eo, dy2=ey*eo;
        ctx.beginPath(); ctx.arc(cxp-px+dx2, cyp-py+dy2, 1.7, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.arc(cxp+px+dx2, cyp+py+dy2, 1.7, 0, 7); ctx.fill();
      }
    }
  }
  function roundRect(x,y,w,h,r){
    r=Math.min(r, w/2, h/2);
    ctx.beginPath();
    ctx.moveTo(x+r,y);
    ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r);
    ctx.arcTo(x,y+h,x,y,r);
    ctx.arcTo(x,y,x+w,y,r);
    ctx.closePath();
  }

  // ---------- 输入 ----------
  function setDir(x,y){
    if(S.phase!=='playing') return;
    if(S.role==='host'){
      applyDir('host', x, y);
    }else{
      dcSend({t:'i', d:[x,y]});
    }
  }
  function applyDir(role,x,y){
    if(!sim) return;
    var s=sim.s[role];
    if(x===-s.dir.x && y===-s.dir.y) return;
    s.next={x:x,y:y};
  }
  document.addEventListener('keydown', function(e){
    if(!window.__BATTLE.active) return;
    switch(e.key){
      case 'ArrowUp': case 'w': case 'W': setDir(0,-1); break;
      case 'ArrowDown': case 's': case 'S': setDir(0,1); break;
      case 'ArrowLeft': case 'a': case 'A': setDir(-1,0); break;
      case 'ArrowRight': case 'd': case 'D': setDir(1,0); break;
    }
  });
  var tstart=null;
  canvas.addEventListener('touchstart', function(e){
    if(e.touches.length) tstart={x:e.touches[0].clientX, y:e.touches[0].clientY};
  }, {passive:true});
  canvas.addEventListener('touchmove', function(e){
    if(!tstart || !window.__BATTLE.active || S.phase!=='playing') return;
    var dx=e.touches[0].clientX-tstart.x;
    var dy=e.touches[0].clientY-tstart.y;
    if(Math.abs(dx)<18 && Math.abs(dy)<18) return;
    if(Math.abs(dx)>Math.abs(dy)) setDir(dx>0?1:-1, 0);
    else setDir(0, dy>0?1:-1);
    tstart={x:e.touches[0].clientX, y:e.touches[0].clientY};
  }, {passive:true});
  canvas.addEventListener('touchend', function(){ tstart=null; }, {passive:true});

  // ---------- 按钮 ----------
  function showPanel(name){
    Object.keys(panels).forEach(function(k){
      panels[k].classList.toggle('hidden', k!==name);
    });
    battleOverlay.classList.remove('hidden');
  }

  function enterBattle(){
    window.__BATTLE.active=true;
    S.phase='menu';
    if(window.__SG && window.__SG.hideMenu) window.__SG.hideMenu();
    showPanel('home');
    connectWS();
    if(!grades.length) loadGrades().catch(function(){});
  }

  function exitBattle(){
    S.phase='idle';
    S.role=null; S.snap=null; sim=null;
    window.__BATTLE.active=false;
    try{ if(S.dc) S.dc.close(); }catch(e){}
    try{ if(S.pc) S.pc.close(); }catch(e){}
    try{ if(S.ws) S.ws.close(); }catch(e){}
    S.dc=null; S.pc=null; S.ws=null;
    battleOverlay.classList.add('hidden');
    countdownEl.classList.add('hidden');
    if(toastEl) toastEl.className='toast';
    // 恢复单机 UI
    scoreLabel.textContent='得分';
    wordsLabel.textContent='已学单词';
    livesLabel.textContent='生命';
    pauseBtn.textContent='⏸';
    pauseBtn.setAttribute('aria-label','暂停');
    if(window.__SG && window.__SG.home) window.__SG.home();
  }

  function handleDisconnect(msg){
    if(S.phase==='idle') return;
    S.phase='over';
    showToast(msg, 'bad');
    resultEmoji.textContent='👋';
    resultTitle.textContent=msg;
    resultStats.innerHTML='';
    againBtn.classList.add('hidden');
    showPanel('result');
  }

  function doJoin(){
    var code=(joinCodeEl.value||'').trim();
    if(!/^\d{4}$/.test(code)){ joinStatus.textContent='请输入 4 位数字房间号'; return; }
    S.role='guest';
    S.phase='joining';
    joinStatus.textContent='正在加入…';
    wsSend({t:'join', code:code});
  }

  $('battleBtn').addEventListener('click', enterBattle);
  $('backMenuBtn').addEventListener('click', exitBattle);
  $('createRoomBtn').addEventListener('click', function(){
    S.role='host';
    S.phase='joining';
    showPanel('create');
    roomCodeEl.textContent='····';
    createStatus.textContent='正在创建房间…';
    wsSend({t:'create'});
  });
  $('createBackBtn').addEventListener('click', function(){
    S.role=null; S.phase='menu';
    showPanel('home');
  });
  $('gotoJoinBtn').addEventListener('click', function(){
    S.role='guest';
    S.phase='menu';
    joinCodeEl.value='';
    joinStatus.textContent='';
    showPanel('join');
    setTimeout(function(){ joinCodeEl.focus(); }, 50);
  });
  $('joinBackBtn').addEventListener('click', function(){
    S.role=null; S.phase='menu';
    showPanel('home');
  });
  $('joinBtn').addEventListener('click', doJoin);
  joinCodeEl.addEventListener('keydown', function(e){ if(e.key==='Enter') doJoin(); });
  joinCodeEl.addEventListener('input', function(){
    joinCodeEl.value=joinCodeEl.value.replace(/\D/g,'').slice(0,4);
  });
  readyBtn.addEventListener('click', function(){ setReady(!S.myReady); });
  $('gradePrev').addEventListener('click', function(){ changeGrade(-1); });
  $('gradeNext').addEventListener('click', function(){ changeGrade(1); });
  $('againBtn').addEventListener('click', function(){
    S.phase='lobby';
    S.myReady=false; S.oppReady=false;
    showPanel('lobby');
    updateLobbyStatus();
  });
  $('lobbyExitBtn').addEventListener('click', exitBattle);
  $('resultExitBtn').addEventListener('click', exitBattle);
  pauseBtn.addEventListener('click', function(){
    if(!window.__BATTLE.active) return;
    exitBattle();
  });

  window.addEventListener('resize', function(){
    if(window.__BATTLE.active){
      resizeCanvas();
      if(S.role==='host' && sim){ drawView(hostView()); }
      else if(S.snap){ drawView(S.snap); }
    }
  });
})();
