/* =========================================================
   贪吃蛇学英语 - 单机离线版（词库内嵌 window.WORD_GRADES）
   基础模式：按单词字母顺序逐个吃掉字母
   进阶模式：单词所有字母一次性散落，必须按顺序吃，
            顺序错误立即失败，新单词显示5秒后字母隐藏
   大师模式：只显示中文释义，不显示英文，其余与进阶模式相同
   ========================================================= */
(function(){
  'use strict';

  // ---------- 配置 ----------
  var COLS = 16;
  var ROWS = 16;
  var BASE_SPEED = 170;
  var MIN_SPEED  = 85;
  var LIVES = 3;
  var CELL = 24;
  var ADV_HIDE_MS = 5000; // 进阶模式字母隐藏延迟(ms)

  // ---------- DOM ----------
  var canvas = document.getElementById('gameCanvas');
  var ctx = canvas.getContext('2d');
  var wordLettersEl = document.getElementById('wordLetters');
  var wordPosEl = document.getElementById('wordPos');
  var wordMeaningEl = document.getElementById('wordMeaning');
  var progressFill = document.getElementById('progressFill');
  var progressText = document.getElementById('progressText');
  var scoreVal = document.getElementById('scoreVal');
  var wordsVal = document.getElementById('wordsVal');
  var livesVal = document.getElementById('livesVal');
  var overlay = document.getElementById('overlay');
  var overlayTitle = document.getElementById('overlayTitle');
  var overlaySubtitle = document.getElementById('overlaySubtitle');
  var overlayStats = document.getElementById('overlayStats');
  var startBtn = document.getElementById('startBtn');
  var pauseBtn = document.getElementById('pauseBtn');
  var modeBasicBtn = document.getElementById('modeBasic');
  var modeAdvancedBtn = document.getElementById('modeAdvanced');
  var modeMasterBtn = document.getElementById('modeMaster');
  var modeHint = document.getElementById('modeHint');
  var gradeScroll = document.getElementById('gradeScroll');
  var appEl = document.getElementById('app');

  // ---------- 状态 ----------
  var snake, dir, nextDir, foods, word, wordIdx, eatenCount;
  var score, wordsDone, lives, speed, timer, lastTick, acc;
  var state = 'idle';   // idle | playing | paused | over
  var mode = 'basic';   // basic | advanced | master
  var currentGrade = 'L0'; // 当前选中的词库级别
  var usedWords = {};
  var recentQueue = [];
  var hideLettersTimer = null;

  // ---------- 词库（内嵌 window.WORD_GRADES，离线可用） ----------
  var grades = [];          // [{key,name,desc,count}]
  var wordsCache = {};      // { L0: [word,...], L1: [...] }
  var totalWordCount = 0;
  function loadGrades(){
    // 词库分片加载：同一分级可能拆成多个条目，按 key 合并
    var raw = window.WORD_GRADES||[];
    var byKey = {};
    raw.forEach(function(g){
      if(!byKey[g.key]){
        byKey[g.key] = {key:g.key, name:g.name, desc:g.desc, count:0, words:[]};
        grades.push(byKey[g.key]);
      }
      var ws = (g.words||[]).map(function(w){
        if(Array.isArray(w)) return {word:w[0], pos:w[1], meaning:w[2]};
        return w;
      });
      byKey[g.key].words = byKey[g.key].words.concat(ws);
      byKey[g.key].count += (g.count||ws.length);
    });
    grades.forEach(function(g){
      wordsCache[g.key] = g.words;
      totalWordCount += g.count;
    });
    if(!raw.length){
      return Promise.reject(new Error('window.WORD_GRADES 未定义，词库文件加载失败'));
    }
    renderGradeCards();
    if(grades.length) return Promise.resolve(wordsCache[grades[0].key]);
    return Promise.resolve(null);
  }
  function ensureGradeWords(key){
    return Promise.resolve(wordsCache[key] || []);
  }

  // ---------- 工具 ----------
  function rand(n){ return Math.floor(Math.random()*n); }
  function pickWord(){
    var bank = wordsCache[currentGrade] || [];
    if(!bank.length){
      return {word:'snake',pos:'n.',meaning:'蛇'};
    }
    var tries = 0, cand;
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

  // ---------- 画布尺寸 ----------
  function resizeCanvas(){
    var area = canvas.parentElement;
    var w = area.clientWidth, h = area.clientHeight;
    var cellW = Math.floor(w / COLS);
    var cellH = Math.floor(h / ROWS);
    CELL = Math.max(14, Math.min(cellW, cellH));
    var dpr = window.devicePixelRatio || 1;
    canvas.width = CELL * COLS * dpr;
    canvas.height = CELL * ROWS * dpr;
    canvas.style.width = (CELL*COLS) + 'px';
    canvas.style.height = (CELL*ROWS) + 'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    draw();
  }

  // ---------- 初始化一局 ----------
  function resetGame(){
    score = 0; wordsDone = 0; lives = LIVES; speed = BASE_SPEED;
    clearHideTimer();
    updateStats();
    newSnake();
    nextWord();
  }
  function newSnake(avoid){
    var occupied = {};
    if(avoid) avoid.forEach(function(a){ occupied[a.x+','+a.y]=1; });
    var cx, cy, tries=0;
    do{
      cx = Math.floor(COLS/2) + rand(5)-2;
      cy = Math.floor(ROWS/2) + rand(5)-2;
      tries++;
    }while(occupied[cx+','+cy] && tries<300);
    snake = [{x:cx,y:cy},{x:cx-1,y:cy},{x:cx-2,y:cy}];
    dir = {x:1,y:0}; nextDir = {x:1,y:0};
  }
  function nextWord(){
    word = pickWord();
    wordIdx = 0; eatenCount = 0;
    clearHideTimer();
    renderWord();
    placeFoods();
    if(mode==='advanced'){
      hideLettersTimer = setTimeout(function(){
        wordLettersEl.classList.add('hidden-smooth');
      }, ADV_HIDE_MS);
    }
  }
  function clearHideTimer(){
    if(hideLettersTimer){ clearTimeout(hideLettersTimer); hideLettersTimer=null; }
    wordLettersEl.classList.remove('hidden-smooth');
  }

  // ---------- 渲染单词区 ----------
  function renderWord(){
    wordLettersEl.innerHTML = '';
    var w = word.word;
    for(var i=0;i<w.length;i++){
      var el = document.createElement('span');
      el.className = 'letter';
      if(i < eatenCount){
        el.classList.add('done');
        el.textContent = w[i].toUpperCase();
      }else if(i === eatenCount){
        el.classList.add('current');
        el.textContent = mode==='master' ? '?' : w[i].toUpperCase();
      }else{
        el.textContent = mode==='master' ? '?' : w[i].toUpperCase();
      }
      wordLettersEl.appendChild(el);
    }
    wordPosEl.textContent = word.pos;
    wordMeaningEl.textContent = word.meaning;
    var p = Math.round(eatenCount / w.length * 100);
    progressFill.style.width = p + '%';
    progressText.textContent = eatenCount + ' / ' + w.length;
  }

  // ---------- 食物生成 ----------
  function placeFoods(){
    if(mode==='advanced' || mode==='master'){
      placeAdvancedFoods();
    }else{
      placeBasicFood();
    }
  }
  function placeBasicFood(){
    var occupied = {};
    snake.forEach(function(s){ occupied[s.x+','+s.y]=1; });
    var spots = [];
    for(var y=0;y<ROWS;y++) for(var x=0;x<COLS;x++){
      if(!occupied[x+','+y]) spots.push({x:x,y:y});
    }
    if(!spots.length){ foods=[]; return; }
    var pos = spots[rand(spots.length)];
    foods = [{x:pos.x, y:pos.y, letter: word.word[wordIdx]}];
  }
  function placeAdvancedFoods(){
    var occupied = {};
    snake.forEach(function(s){ occupied[s.x+','+s.y]=1; });
    var w = word.word;
    foods = [];
    for(var i=0;i<w.length;i++){
      var spots = [];
      for(var y=0;y<ROWS;y++) for(var x=0;x<COLS;x++){
        if(!occupied[x+','+y]) spots.push({x:x,y:y});
      }
      if(!spots.length) break;
      var pos = spots[rand(spots.length)];
      occupied[pos.x+','+pos.y] = 1;
      foods.push({x:pos.x, y:pos.y, letter: w[i]});
    }
  }

  // ---------- 移动一步 ----------
  function step(){
    dir = nextDir;
    var head = {x:snake[0].x+dir.x, y:snake[0].y+dir.y};
    // 穿墙
    if(head.x<0) head.x = COLS-1;
    if(head.x>=COLS) head.x = 0;
    if(head.y<0) head.y = ROWS-1;
    if(head.y>=ROWS) head.y = 0;
    // 自撞
    for(var i=0;i<snake.length;i++){
      if(head.x===snake[i].x && head.y===snake[i].y){ return die(); }
    }
    snake.unshift(head);

    // 检查吃到哪个食物
    var eatenIdx = -1;
    for(var j=0;j<foods.length;j++){
      if(head.x===foods[j].x && head.y===foods[j].y){
        eatenIdx = j; break;
      }
    }

    if(eatenIdx>=0){
      var f = foods[eatenIdx];
      var expect = word.word[wordIdx];
      if(f.letter === expect){
        // 正确字母
        eatenCount++; wordIdx++;
        score += 10;
        showToast('+ ' + expect.toUpperCase() + '  +10', 'good');
        foods.splice(eatenIdx, 1);
        renderWord();
        if(wordIdx >= word.word.length){
          // 完成单词
          wordsDone++; score += 50;
          showToast('完成 ' + word.word.toUpperCase() + '  +50', 'good');
          updateStats();
          flashScreen();
          foods = [];
          setTimeout(function(){ nextWord(); }, 600);
          speed = Math.max(MIN_SPEED, BASE_SPEED - wordsDone*4);
          return;
        }
        if(mode!=='advanced' && mode!=='master'){
          placeBasicFood();
          speed = Math.max(MIN_SPEED, speed - 1);
        }
      }else{
        // 吃到错误字母
        if(mode==='advanced' || mode==='master'){
          showToast('顺序错误！吃到 ' + f.letter.toUpperCase(), 'bad');
          gameOver();
          return;
        }
        // 基础模式不应发生(防御)
        snake.pop();
      }
    }else{
      snake.pop();
    }
    updateStats();
  }

  function die(){
    lives--;
    showToast('撞到自己！', 'bad');
    if(lives<=0){
      gameOver();
    }else{
      if(mode==='advanced' || mode==='master'){
        newSnake(foods);
      }else{
        newSnake();
        placeFoods();
      }
      updateStats();
    }
  }

  function gameOver(){
    state='over';
    clearInterval(timer);
    clearHideTimer();
    var msg;
    var stats = [{l:'本局得分',n:score},{l:'已学单词',n:wordsDone}];
    if(mode==='master'){
      msg = '大师模式挑战失败，再接再厉！';
      stats.push({l:'当前单词',n:(word?word.word.toUpperCase():'')});
      // 大师模式失败时，英文区显示真实字母
      revealWordLetters();
    }else if(mode==='advanced'){
      msg = '进阶模式挑战失败，再接再厉！';
    }else{
      msg = '生命用完啦，再接再厉！';
    }
    showOverlay('游戏结束', msg, stats, '再来一局');
  }

  // 大师模式失败时，显示真实字母
  function revealWordLetters(){
    if(!word) return;
    wordLettersEl.classList.remove('hidden-smooth');
    var letters = wordLettersEl.querySelectorAll('.letter');
    for(var i=0;i<letters.length && i<word.word.length;i++){
      letters[i].textContent = word.word[i].toUpperCase();
      letters[i].classList.remove('current');
      if(i < eatenCount){
        letters[i].classList.add('done');
      }
    }
  }

  // ---------- 主循环 ----------
  function loop(ts){
    if(state!=='playing'){ return; }
    if(!lastTick) lastTick = ts;
    var dt = ts - lastTick;
    acc += dt;
    while(acc >= speed){
      step();
      acc -= speed;
      if(state!=='playing') break;
    }
    lastTick = ts;
    draw();
    requestAnimationFrame(loop);
  }

  // ---------- 双人对战接管守卫 ----------
  // battle.js 激活期间，单机模式让出画布与按键
  function battleActive(){
    return !!(window.__BATTLE && window.__BATTLE.active);
  }

  // ---------- 绘制 ----------
  function draw(){
    if(!ctx || battleActive()) return;
    var W = CELL*COLS, H = CELL*ROWS;
    ctx.fillStyle = '#16233d';
    ctx.fillRect(0,0,W,H);
    ctx.strokeStyle = 'rgba(148,163,184,0.06)';
    ctx.lineWidth = 1;
    for(var x=0;x<=COLS;x++){
      ctx.beginPath(); ctx.moveTo(x*CELL,0); ctx.lineTo(x*CELL,H); ctx.stroke();
    }
    for(var y=0;y<=ROWS;y++){
      ctx.beginPath(); ctx.moveTo(0,y*CELL); ctx.lineTo(W,y*CELL); ctx.stroke();
    }
    if(foods && foods.length){
      for(var k=0;k<foods.length;k++) drawOneFood(foods[k]);
    }
    if(snake && snake.length) drawSnake();
  }

  function drawOneFood(f){
    var fx = f.x*CELL, fy = f.y*CELL, c = CELL;
    var glow = ctx.createRadialGradient(fx+c/2,fy+c/2,2, fx+c/2,fy+c/2,c*0.9);
    glow.addColorStop(0,'rgba(34,211,238,0.55)');
    glow.addColorStop(1,'rgba(34,211,238,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(fx-c*0.3, fy-c*0.3, c*1.6, c*1.6);
    roundRect(fx+3, fy+3, c-6, c-6, 6);
    var grd = ctx.createLinearGradient(fx,fy,fx+c,fy+c);
    grd.addColorStop(0,'#22d3ee'); grd.addColorStop(1,'#a78bfa');
    ctx.fillStyle = grd;
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold ' + Math.floor(c*0.62) + 'px "Courier New",monospace';
    ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText(f.letter.toUpperCase(), fx+c/2, fy+c/2+1);
  }

  function drawSnake(){
    var n = snake.length;
    for(var i=n-1;i>=0;i--){
      var s = snake[i];
      var sx = s.x*CELL, sy = s.y*CELL;
      var isHead = (i===0);
      var t = i/Math.max(1,n-1);
      if(isHead){
        ctx.fillStyle = '#34d399';
      }else{
        var g = Math.floor(211 - t*120);
        var b = Math.floor(153 - t*70);
        ctx.fillStyle = 'rgb(' + Math.floor(52+t*30) + ',' + g + ',' + b + ')';
      }
      roundRect(sx+1.5, sy+1.5, CELL-3, CELL-3, 5);
      ctx.fill();
      if(isHead){
        ctx.fillStyle='#0f172a';
        var ex = dir.x, ey = dir.y;
        var cxp = sx+CELL/2, cyp = sy+CELL/2;
        var off = CELL*0.18, eo = CELL*0.13;
        var px = ey!==0 ? off : 0;
        var py = ex!==0 ? off : 0;
        var dx2 = ex*eo, dy2 = ey*eo;
        ctx.beginPath(); ctx.arc(cxp-px+dx2, cyp-py+dy2, 1.7, 0, 7); ctx.fill();
        ctx.beginPath(); ctx.arc(cxp+px+dx2, cyp+py+dy2, 1.7, 0, 7); ctx.fill();
      }
    }
  }
  function roundRect(x,y,w,h,r){
    r = Math.min(r, w/2, h/2);
    ctx.beginPath();
    ctx.moveTo(x+r,y);
    ctx.arcTo(x+w,y,x+w,y+h,r);
    ctx.arcTo(x+w,y+h,x,y+h,r);
    ctx.arcTo(x,y+h,x,y,r);
    ctx.arcTo(x,y,x+w,y,r);
    ctx.closePath();
  }

  // ---------- UI ----------
  function updateStats(){
    scoreVal.textContent = score;
    wordsVal.textContent = wordsDone;
    livesVal.textContent = lives;
  }
  function showOverlay(title, sub, stats, btn){
    overlayTitle.textContent = title;
    overlaySubtitle.textContent = sub;
    overlayStats.innerHTML = '';
    if(stats){
      stats.forEach(function(s){
        var d=document.createElement('div'); d.className='s';
        d.innerHTML='<span class="n">'+s.n+'</span><span class="l">'+s.l+'</span>';
        overlayStats.appendChild(d);
      });
    }
    startBtn.textContent = btn;
    overlay.classList.remove('hidden');
  }
  function hideOverlay(){ overlay.classList.add('hidden'); }

  var toastEl;
  function showToast(msg, kind){
    if(!toastEl){
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      canvas.parentElement.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.className = 'toast show ' + (kind||'');
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(function(){ toastEl.className='toast ' + (kind||''); }, 900);
  }
  function flashScreen(){
    canvas.style.transition='filter .1s';
    canvas.style.filter='brightness(1.6)';
    setTimeout(function(){ canvas.style.filter='brightness(1)'; },120);
  }

  // ---------- 模式切换 ----------
  function setMode(m){
    mode = m;
    modeBasicBtn.classList.remove('active');
    modeAdvancedBtn.classList.remove('active');
    modeMasterBtn.classList.remove('active');
    if(m==='advanced'){
      modeAdvancedBtn.classList.add('active');
      modeHint.textContent = '进阶：所有字母同时出现，5秒后隐藏，顺序错即失败';
    }else if(m==='master'){
      modeMasterBtn.classList.add('active');
      modeHint.textContent = '大师：英文区显示?，凭记忆按顺序吃字母，错即失败';
      // 大师模式在等待开始阶段也要显示 ? ? ? ? ?
      renderWord();
    }else{
      modeBasicBtn.classList.add('active');
      modeHint.textContent = '基础：按顺序逐个吃掉字母，拼出完整单词';
    }
  }
  modeBasicBtn.addEventListener('click', function(){ setMode('basic'); });
  modeAdvancedBtn.addEventListener('click', function(){ setMode('advanced'); });
  modeMasterBtn.addEventListener('click', function(){ setMode('master'); });

  // ---------- 词库选择 ----------
  function renderGradeCards(){
    gradeScroll.innerHTML = '';
    grades.forEach(function(g){
      var card = document.createElement('div');
      card.className = 'grade-card' + (g.key === currentGrade ? ' active' : '');
      card.innerHTML =
        '<div class="grade-key">' + g.key + '</div>' +
        '<div class="grade-name">' + g.name + '</div>' +
        '<div class="grade-count">' + g.count + ' 词</div>' +
        '<div class="grade-desc">' + g.desc + '</div>';
      card.addEventListener('click', function(){
        setGrade(g.key);
      });
      gradeScroll.appendChild(card);
    });
  }
  function setGrade(g){
    currentGrade = g;
    var cards = gradeScroll.querySelectorAll('.grade-card');
    cards.forEach(function(c){ c.classList.remove('active'); });
    var active = gradeScroll.querySelector('.grade-card:nth-child(' + (parseInt(g.replace('L',''))+1) + ')');
    if(active) active.classList.add('active');
    usedWords = {};
    recentQueue = [];
    // 异步预加载该词库单词
    ensureGradeWords(g).then(function(){
      if(state==='idle') renderWord();
    });
  }

  // ---------- 控制 ----------
  function setDir(nx,ny){
    if(nx===-dir.x && ny===-dir.y) return;
    nextDir = {x:nx,y:ny};
  }
  document.addEventListener('keydown', function(e){
    if(battleActive()) return;
    if(state!=='playing') {
      if((e.key===' '||e.key==='Enter') && (state==='idle'||state==='over')){
        startBtn.click();
      }
      return;
    }
    switch(e.key){
      case 'ArrowUp': case 'w': case 'W': setDir(0,-1); break;
      case 'ArrowDown': case 's': case 'S': setDir(0,1); break;
      case 'ArrowLeft': case 'a': case 'A': setDir(-1,0); break;
      case 'ArrowRight': case 'd': case 'D': setDir(1,0); break;
      case ' ': case 'p': case 'P': togglePause(); break;
    }
  });
  // 触屏滑动
  var ts=null;
  canvas.addEventListener('touchstart', function(e){
    if(e.touches.length){ ts={x:e.touches[0].clientX,y:e.touches[0].clientY}; }
  }, {passive:true});
  canvas.addEventListener('touchmove', function(e){
    if(!ts || state!=='playing') return;
    var dx = e.touches[0].clientX - ts.x;
    var dy = e.touches[0].clientY - ts.y;
    if(Math.abs(dx)<18 && Math.abs(dy)<18) return;
    if(Math.abs(dx) > Math.abs(dy)){
      setDir(dx>0?1:-1, 0);
    }else{
      setDir(0, dy>0?1:-1);
    }
    ts = {x:e.touches[0].clientX, y:e.touches[0].clientY};
  }, {passive:true});
  canvas.addEventListener('touchend', function(){ ts=null; }, {passive:true});

  startBtn.addEventListener('click', function(){
    if(battleActive()) return;
    if(state==='playing') return;
    // 确保当前词库已加载
    ensureGradeWords(currentGrade).then(function(){
      resetGame();
      state='playing';
      hideOverlay();
      lastTick=0; acc=0;
      requestAnimationFrame(loop);
    });
  });
  pauseBtn.addEventListener('click', togglePause);
  function togglePause(){
    if(battleActive()) return; // 对战中此按钮由 battle.js 处理
    if(state==='playing'){ state='paused'; showOverlay('已暂停','休息一下，准备好了继续～', null, '继续'); }
    else if(state==='paused'){ state='playing'; hideOverlay(); lastTick=0; requestAnimationFrame(loop); }
  }

  // ---------- 启动 ----------
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('orientationchange', function(){ setTimeout(resizeCanvas,300); });
  word = {word:'snake',pos:'n.',meaning:'蛇'};
  wordIdx = 0; eatenCount = 0;
  renderWord();
  resizeCanvas();
  showOverlay('贪吃蛇学英语',
    '按单词字母顺序吃掉字母，拼出完整单词！',
    null, '开始游戏');

  // 从后端 API 加载词库
  loadGrades().then(function(){
    showOverlay('贪吃蛇学英语',
      '按单词字母顺序吃掉字母，拼出完整单词！内置 ' + totalWordCount + ' 单词。',
      null, '开始游戏');
  }).catch(function(err){
    showOverlay('加载失败',
      '无法连接服务器: ' + (err&&err.message?err.message:err),
      null, '重试');
    startBtn.addEventListener('click', function(){
      location.reload();
    }, {once:true});
  });

  // 调试/测试接口
  window.__SG = {
    step: step,
    setDir: setDir,
    // 对战结束返回单机主菜单
    home: function(){
      clearInterval(timer);
      clearHideTimer();
      state='idle';
      showOverlay('贪吃蛇学英语',
        '按单词字母顺序吃掉字母，拼出完整单词！内置 ' + totalWordCount + ' 单词。',
        null, '开始游戏');
    },
    // 进入对战时隐藏单机菜单
    hideMenu: function(){ overlay.classList.add('hidden'); },
    getSnake: function(){ return snake; },
    setSnake: function(s){ snake = s.slice(); },
    getFoods: function(){ return foods; },
    setFoods: function(f){ foods = f.slice(); },
    getState: function(){
      return {
        score: score, wordsDone: wordsDone, lives: lives,
        eatenCount: eatenCount, wordIdx: wordIdx, word: word?word.word:null,
        wordLen: word?word.word.length:0, state: state, mode: mode
      };
    },
    forceWord: function(w){
      word = {word:w, pos:'n.', meaning:'测试'};
      wordIdx = 0; eatenCount = 0;
      clearHideTimer();
      renderWord(); placeFoods();
      if(mode==='advanced'){
        hideLettersTimer = setTimeout(function(){
          wordLettersEl.classList.add('hidden-smooth');
        }, ADV_HIDE_MS);
      }
    },
    setMode: setMode
  };

})();

  