'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const stamp = () => new Date().toLocaleTimeString('zh-CN', {hour12:false});
  const active = new Set(['preparing','running','checking','stopping','unknown','stoppedPending']);
  const makeTask = (id, title, status='review') => ({id,title,status,plan:1,attempt:1,batch:1,manual:[false,false],scope:'src/preview/**',goal:title,tab:'changes',file:0,outside:false,failRecheck:false,disk:false,events:[],history:[],formDirty:false});
  const tasks = [makeTask('T-014','修复预览切换文件后的选区丢失'),makeTask('T-015','多账户登录后保留授权码输入','plan'),makeTask('T-016','补全第三方通知的时间信息','failed')];
  tasks[2].events.push(['目录准备未完成','配置已变化，尚未启动任何进程；占位已释放。','14:19:08']);
  const query = new URLSearchParams(location.search);
  const pref = (key, fallback) => {try{return localStorage.getItem('termexo-prototype-v23:'+key) || fallback;}catch{return fallback;}};
  const store = (key,val) => {try{localStorage.setItem('termexo-prototype-v23:'+key,val);}catch{/* File previews may disable storage. */}};
  const requestedMode=query.get('mode')??pref('mode','classic');
  const state = {mode:['classic','tasks'].includes(requestedMode)?requestedMode:'classic',view:'workspace',selected:0,scene:'review',generation:0,backup:null,restored:false,backupBusy:false,terminalTab:'cli',preview2:false};
  const requestedTheme=pref('theme','dark');
  document.documentElement.dataset.theme=['dark','light'].includes(requestedTheme)?requestedTheme:'dark';
  const current=()=>tasks[state.selected];
  const taskLabel=t=>({review:['待人工验收',''],accepted:['已接受交付',''],plan:['待确认计划','neutral'],failed:['准备失败','error'],checkFailed:['检查未通过','error'],preparing:['准备目录中',''],running:['正在实施',''],checking:['正在检查',''],stopping:['正在停止','warn'],unknown:['运行状态待核对','warn'],stopped:['已停止','neutral'],stoppedPending:['退出结果待保存','warn']}[t.status]||['待处理','neutral']);
  const pill=(text,kind='')=>`<span class="pill ${kind}">${esc(text)}</span>`;
  const sampleFiles = [
    {name:'session.ts',path:'src/preview/session.ts',lines:[['','export class PreviewSession {'],['','  private positions = new Map();'],['',''],['+','  savePosition(file: string, selection: Range) {'],['+','    this.positions.set(file, selection);'],['+','  }'],['',''],['','  open(file: string) {'],['+','    const saved = this.positions.get(file);'],['+','    this.restoreSelection(saved);'],['','  }'],['','}']]},
    {name:'session.spec.ts',path:'src/preview/session.spec.ts',lines:[['',"describe('preview session', () => {"],['+',"  it('restores selection after switching files', () => {"],['+','    session.open(firstFile);'],['+','    session.savePosition(firstFile, selection);'],['+','    session.open(secondFile);'],['+','    session.open(firstFile);'],['+','    expect(session.selection).toEqual(selection);'],['+','  });'],['','});']]},
    {name:'panel.ts',path:'src/preview/panel.ts',lines:[['','export class PreviewPanel {'],['','  changeFile(file: string) {'],['+','    this.session.saveCurrentPosition();'],['','    this.session.open(file);'],['+','    this.focusCurrentPreview();'],['','  }'],['','}']]},
    {name:'package.json',path:'package.json',lines:[['','{'],['','  "name": "termexo",'],['+','  "previewExperimental": true'],['','}']]}
  ];
  const files=t=>sampleFiles.slice(0,t.outside?4:3);
  const scopeAllows=(t,path)=>t.scope.split(/[\n,]+/).map(x=>x.trim()).filter(Boolean).some(rule=>rule.endsWith('/**')?path.startsWith(rule.slice(0,-2)):path===rule);
  const outsideFiles=t=>files(t).filter(f=>!scopeAllows(t,f.path));
  const canAccept=t=>t.status==='review'&&!t.disk&&!outsideFiles(t).length&&t.manual.every(Boolean);
  const announce=(text)=>{const el=$('#toast');el.textContent=text;el.classList.add('visible');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.classList.remove('visible'),3500);};
  function modal(title,subtitle,body,footer=''){
    if($('#modal').open) $('#modal').close();
    $('#modal-content').innerHTML=`<div class="modal-head"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div><button class="icon-button" data-action="close-modal" aria-label="关闭对话框">×</button></div><div class="modal-body">${body}</div>${footer?`<div class="modal-footer">${footer}</div>`:''}`;
    $('#modal').showModal();
  }
  function setMode(mode){state.mode=mode;store('mode',mode);state.view='workspace';renderShell();}
  function setView(view){state.view=view;renderShell();if(view==='backups')renderBackups();}
  function renderShell(){
    document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===state.mode)));
    document.querySelectorAll('.sidebar [data-view],.mobile-nav [data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===state.view));
    ['workspace','terminal','backups'].forEach(v=>$('#'+v+'-view').hidden=v!==state.view);
    $('#classic-workspace').hidden=state.mode!=='classic';$('#task-workspace').hidden=state.mode!=='tasks';
    $('#page-title').textContent=state.view==='terminal'?'终端与预览':state.view==='backups'?'成果与备份':state.mode==='tasks'?'开发任务':'工作区';
    renderList();
  }
  function renderList(){
    $('#task-count').textContent=tasks.length;
    $('#task-list').innerHTML=tasks.map((t,i)=>{const [label,kind]=taskLabel(t);return `<button class="task-card" data-task="${i}" aria-pressed="${i===state.selected}"><div class="task-card-id"><span>${t.id}</span><span>···</span></div><h3>${esc(t.title)}</h3><div class="task-card-bottom">${pill(label,kind)}<span>${t.status==='plan'?'人工计划':`交付 r1`}</span></div></button>`;}).join('');
  }
  function header(t){
    const [label,kind]=taskLabel(t);let phase=['plan','failed'].includes(t.status)?0:['preparing','running','stopping','unknown','stopped','stoppedPending'].includes(t.status)?1:t.status==='checking'?2:3;
    return `<div class="detail-head"><div class="detail-meta"><span>${t.id}</span><span> / </span><span>第 1 轮交付</span><span>·</span><span>尝试 ${String(t.attempt).padStart(2,'0')}</span><span>·</span><span>Codex CLI</span></div><div class="detail-title-row"><h2>${esc(t.title)}</h2>${pill(label,kind)}</div><p class="detail-description">Termexo <span> / </span> 本地 Git 项目 <span> · </span> ${t.status==='plan'?`人工编辑的计划 v${t.plan}`:'所有内容均来自本次演示制品'}</p><div class="stepper" aria-label="任务阶段">${['确认计划','实施变更','自动检查','人工验收'].map((text,i)=>`${i?'<span class="step-line"></span>':''}<span class="step ${i<phase?'done':i===phase?'current':''}"><span class="step-number">${i<phase?'✓':i+1}</span>${text}</span>`).join('')}</div></div>`;
  }
  function syntax(text){return text.split(/('[^']*'|"[^"]*"|\b(?:export|class|private|const|string|true|return|new)\b)/g).map(s=>/^['"]/.test(s)?`<span class="syntax-string">${esc(s)}</span>`:/^(export|class|private|const|string|true|return|new)$/.test(s)?`<span class="syntax-key">${esc(s)}</span>`:esc(s)).join('');}
  function diff(t){
    const fs=files(t),f=fs[Math.min(t.file,fs.length-1)];
    return `<div class="summary-line"><span class="summary-icon">✓</span><div><strong>文件切换后，恢复各自的选区与阅读位置</strong><p>补充独立预览会话与切换回归检查。</p></div><div class="diff-stats"><span>+${fs.reduce((n,f)=>n+f.lines.filter(l=>l[0]==='+').length,0)}</span><span>${fs.length} files</span></div></div><div class="diff-box"><div class="file-list"><div class="file-list-title">变更文件 · ${fs.length}</div>${fs.map((f,i)=>`<button class="file-button ${!scopeAllows(t,f.path)?'outside':''}" data-file="${i}" aria-pressed="${t.file===i}"><span class="file-icon">${f.name.endsWith('.ts')?'TS':'JS'}</span>${f.name}<span>${!scopeAllows(t,f.path)?'!':'M'}</span></button>`).join('')}</div><div class="code-pane"><div class="code-heading"><span>${esc(f.path)}</span><span>已保存 · r1</span></div><div class="code-lines" aria-label="${esc(f.path)} 的演示差异">${f.lines.map((l,i)=>`<div class="code-line ${l[0]==='+'?'added':''}"><span class="line-number">${i+1}</span><span class="line-sign">${l[0]||' '}</span><span>${syntax(l[1])}</span></div>`).join('')}</div></div></div><p class="code-note"><span>◇</span> 当前显示已保存制品。工作目录后续的变化不会获得本次批准。</p>`;
  }
  function reviewAlert(t){
    if(t.status==='accepted')return `<div class="alert success"><span>✓</span><div><strong>已接受交付 r1</strong><p>已记录人工决定和检查批次 #${t.batch}。没有提交代码、合并或发布；后续修改使用新轮次。</p></div></div>`;
    if(outsideFiles(t).length)return `<div class="alert"><span>!</span><div><strong>发现 ${outsideFiles(t).length} 项范围外变更，暂不能接受</strong><p>${outsideFiles(t).map(f=>esc(f.path)).join('、')} 不在确认的修改范围内。请先复核范围并形成新计划。</p></div></div>`;
    if(t.status==='checkFailed')return `<div class="alert error"><span>×</span><div><strong>最新检查批次 #${t.batch} 未通过</strong><p>旧批次的成功仅供追溯，不可用于这次接受。可以重跑整批检查，或生成修复计划。</p></div></div>`;
    return '';
  }
  function checks(t){
    const failed=t.status==='checkFailed',pending=t.status==='checking';
    const names=[['类型检查','npx tsc --noEmit','1.2s'],['预览单元检查','npm test -- preview/session.spec.ts','2.4s'],['项目构建','npm run build -- --output-path ../check-output','3.1s']];
    return `<div class="section-heading"><div><h3>当前检查批次 #${t.batch}</h3><p>制品 r1 · 计划 v${t.plan} · 检查集合 v1</p></div><button class="button" data-action="recheck" ${active.has(t.status)||t.status==='accepted'?'disabled':''}>↻ 重新检查整批</button></div><div class="check-summary"><span>${pending?'…':failed?'×':'✓'}</span><div><strong>${pending?'正在检查固定的制品输入':failed?'2 项通过，1 项失败':'3 项必需检查全部通过'}</strong><p>${pending?'结束前不能接受交付。':`输入只读 · 输出独立保存 · ${failed?'存在失败结果':'进程均已退出'}`}</p></div>${pill(pending?'进行中':failed?'未通过':'已通过',failed?'error':'')}</div>${names.map(([name,cmd,time],i)=>`<div class="check-row"><span class="check-symbol ${failed&&i===1?'failed':''}">${pending?'◌':failed&&i===1?'×':'✓'}</span><div><strong>${name}</strong><code>${esc(cmd)}</code>${failed&&i===1?'<p class="small" style="color:var(--red);margin-top:7px">预期选区保持不变，实际结果为空。退出码 1（演示）。</p>':''}</div><small>${pending?'运行中':time}</small></div>`).join('')}<div class="callout"><strong>实际检查目录</strong><br><code>…/managed/T-014/verify/batch-${t.batch}</code><br>检查使用同一份保存内容，不在你的原工作区执行。</div>${t.history.length?`<div class="batch-history"><h3>历史批次</h3>${t.history.map(b=>`<div class="history-row"><div><strong>批次 #${b.number}</strong><span> · 同一制品 r1</span></div>${pill(b.passed?'通过 · 仅供追溯':'未通过 · 仅供追溯','neutral')}</div>`).join('')}<p class="small muted">新批次建立后，旧结果不再作为当前验收依据。</p></div>`:''}`;
  }
  function events(t){
    const completed=['review','accepted','checkFailed'].includes(t.status);
    const list=[...t.events,...(completed?[['形成不可变交付 r1',`保存 ${files(t).length} 个变更文件，检查和预览引用同一内容。`,'14:32:18'],['必需检查完成',`检查批次 #${t.batch}，${t.status==='checkFailed'?'存在失败项':'全部必需项通过'}，各项命令、目录和输出独立留存。`,'14:32:11'],['实施进程退出','Codex CLI 与本次受管子进程已退出（演示）。','14:31:49']]:[]),['用户确认计划',`人工确认计划 v${t.plan}；执行目录为独立任务工作树。`,'14:28:06']];
    return list.map(([title,desc,time])=>`<div class="event"><span class="event-dot"></span><div><h3>${esc(title)}</h3><p>${esc(desc)}</p></div><time>${esc(time)}</time></div>`).join('');
  }
  function plan(t){return `<div class="section-heading"><div><h3>确认计划 v${t.plan}</h3><p>人工编辑 · 修改不会立即执行</p></div>${pill('等待你的确认','neutral')}</div><label class="form-field">任务目标<textarea data-plan-field="goal">${esc(t.goal)}</textarea></label><label class="form-field">允许修改范围<textarea data-plan-field="scope">${esc(t.scope)}</textarea><small>每行一个项目相对路径，例如 src/preview/**。扩大范围后必须重新确认。</small></label><div class="two-column"><div><h3>实施步骤</h3><ol class="plan-steps"><li>定位文件切换时的会话状态。</li><li>保存并恢复每个文件的选区。</li><li>补充检查并形成交付。</li></ol></div><div><h3>执行方式</h3><dl class="facts"><dt>执行者</dt><dd>Codex CLI（演示组合）</dd><dt>目录</dt><dd>独立任务 worktree</dd><dt>检查</dt><dd>类型检查、预览检查、构建</dd></dl></div></div><div class="readiness">${pill('✓ 已安装')}${pill('✓ 账户可用')}${pill('✓ 演示能力已就绪')}</div><div class="callout">确认的是这份计划及修改范围。此原型只模拟执行过程，不调用真实 CLI 或文件系统。</div>`;}
  function stateContent(t){
    const data={failed:['!','准备阶段未完成','执行配置在准备时发生变化，本次没有启动进程。占位已释放，你可以修改计划后重新确认。','已释放 · 可以开始新尝试'],unknown:['?','运行结果需要核对','上次宿主中断，暂不能证明受管进程是否全部退出。新的执行保持等待，原提示不会再次发送。','保留占位 · 新执行暂不可用'],running:['›_','Agent 正在实施','你可以查看执行终端，也可以切到经典模式继续自己的工作。后台进度不会抢走当前标签。','已占用 · 1 / 1'],preparing:['◌','正在准备独立任务目录','先核对基线、执行配置和目录归属，再启动实施进程。','已占用 · 1 / 1'],checking:['✓','正在检查固定制品','受检输入只读，构建输出保存到独立位置。所有受管检查结束前不会开放接受。','已占用 · 1 / 1'],stopping:['◌','正在停止受管进程','正在等待实施器、检查器及其子进程的退出依据。不会删除任务目录。','保持占位 · 等待完整退出'],stopped:['□','本次尝试已停止','已核对本次受管进程全部退出。目录和记录仍然保留，恢复需要确认新的计划。','已释放 · 可以形成恢复计划'],stoppedPending:['✓','进程已退出，结果待保存','磁盘写入失败，停止结果尚未入库。先恢复存储，再核对并补记；当前不能开始新任务。','保留占位 · 停止结果待保存']}[t.status];
    return `${t.disk?'<div class="alert error"><span>!</span><div><strong>磁盘空间不足，新增执行和接受已暂停</strong><p>停止入口仍然可用。无法保存的停止结果会单独标明。</p></div></div>':''}<div class="state-card"><div class="status-illustration">${data[0]}</div><h3>${data[1]}</h3><p>${data[2]}</p>${['running','preparing','checking','stopping'].includes(t.status)?'<div class="progress-track"><span></span></div>':''}<dl class="facts"><dt>本次尝试</dt><dd>${t.id} / attempt-${String(t.attempt).padStart(2,'0')}</dd><dt>执行目录</dt><dd>…/managed/${t.id}/worktree</dd><dt>执行占位</dt><dd>${data[3]}</dd></dl>${t.status==='unknown'?'<p class="small muted">原型将模拟一次宿主核对，返回“进程组已全部退出”。不是由用户勾选退出结果。</p>':''}</div>`;
  }
  function renderDetail(){
    const t=current(),isPlan=t.status==='plan',isResult=['review','accepted','checkFailed'].includes(t.status);
    const tabs=isPlan?`<div class="detail-tabs"><button aria-selected="true">计划与执行范围</button></div>`:`<div class="detail-tabs" role="tablist" aria-label="交付内容"><button role="tab" data-detail-tab="changes" aria-selected="${t.tab==='changes'}">变更 <span>${files(t).length}</span></button><button role="tab" data-detail-tab="checks" aria-selected="${t.tab==='checks'}">检查 <span>${t.status==='checkFailed'?'2/3':'3'}</span></button><button role="tab" data-detail-tab="activity" aria-selected="${t.tab==='activity'}">活动记录</button><button class="artifact-label" data-action="artifact">◇ r1 · 8d2f19a</button></div>`;
    let content=isPlan?plan(t):isResult?reviewAlert(t)+(t.tab==='checks'?checks(t):t.tab==='activity'?events(t):diff(t)):stateContent(t);
    $('#task-detail').innerHTML=header(t)+(isPlan||isResult?tabs:'')+`<div class="detail-scroll">${content}</div><div class="bottom-area" id="task-footer"></div>`;
    renderFooter();renderList();
  }
  function renderFooter(){
    const t=current(),manual=t.status==='review';let text='',buttons='';
    if(t.status==='review'){text=outsideFiles(t).length?'范围外变更尚未复核':t.manual.every(Boolean)?'检查与人工核对已完成':`请完成 ${t.manual.filter(x=>!x).length} 项人工核对`;buttons=`<button class="button" data-action="${outsideFiles(t).length?'edit-plan':'export'}">${outsideFiles(t).length?'复核范围与计划':'导出制品'}</button><button class="button primary" data-action="accept" ${canAccept(t)?'':'disabled'}>接受交付 r1 <span>✓</span></button>`;}
    else if(t.status==='accepted'){text='人的决定已保存 · 未提交或发布';buttons='<button class="button" data-action="export">导出已接受制品</button><button class="button primary" data-action="new-task">新建后续任务 ↗</button>';}
    else if(t.status==='plan'){text='确认后才开始 · 原工作区不被覆盖';buttons='<button class="button" data-action="save-plan">保存计划</button><button class="button primary" data-action="start">确认计划并开始 →</button>';}
    else if(t.status==='checkFailed'){text=`批次 #${t.batch} 未通过，不能接受`;buttons='<button class="button" data-action="edit-plan">生成修复计划</button><button class="button primary" data-action="recheck">重新检查整批 ↻</button>';}
    else if(t.status==='unknown'){text='执行结果未知 · 禁止重复启动';buttons='<button class="button" data-action="open-terminal">查看执行记录</button><button class="button primary" data-action="reconcile">核对运行 →</button>';}
    else if(t.status==='stoppedPending'){text='停止结果未持久化 · 占位仍保留';buttons='<button class="button primary" data-action="restore-storage">恢复存储并核对（演示）</button>';}
    else if(['failed','stopped'].includes(t.status)){text='无遗留受管进程 · 记录和目录保留';buttons='<button class="button" data-action="show-records">查看记录</button><button class="button primary" data-action="edit-plan">'+(t.status==='failed'?'修改并形成新计划':'查看恢复计划')+' →</button>';}
    else if(t.status==='stopping'){text='等待全部受管进程退出';buttons='<button class="button" disabled>正在停止…</button>';}
    else{text=t.disk?'磁盘写入失败 · 停止仍可用':'切换模式不会停止任务';buttons='<button class="button danger" data-action="stop">停止任务</button><button class="button primary" data-action="open-terminal">打开执行终端 ↗</button>';}
    $('#task-footer').innerHTML=`${manual?`<div class="manual-checks">${['切换文件后，选区与滚动位置保持','打开第二个预览，原标签不被覆盖'].map((label,i)=>`<label class="manual-check"><input type="checkbox" data-manual="${i}" ${t.manual[i]?'checked':''} ${outsideFiles(t).length?'disabled':''}><span>${label}</span></label>`).join('')}</div>`:''}<div class="footer-actions"><div class="footer-state"><span>${t.status==='review'&&!canAccept(t)?'○':'◇'}</span><span>${text}</span></div><div class="footer-buttons">${buttons}</div></div>`;
  }
  function updateTask(t){renderList();if(t===current())renderDetail();if(state.view==='backups')renderBackups();}
  function run(t,type){
    if(state.backupBusy||state.restoring){announce('演示备份或恢复验证尚未结束，请稍后开始。');return;}
    if(tasks.some(other=>active.has(other.status))){announce('已有操作占用执行槽，请先停止或核对。');return;}
    const generation=++state.generation;t.manual=[false,false];t.formDirty=false;
    if(type==='recheck'){t.history.unshift({number:t.batch,passed:t.status==='review'});t.batch++;t.status='checking';t.tab='checks';}
    else{t.attempt++;t.batch++;t.status='preparing';t.tab='changes';}
    updateTask(t);
    const advance=(delay,status)=>setTimeout(()=>{if(state.generation!==generation)return;t.status=status;updateTask(t);},delay);
    if(type!=='recheck'){advance(700,'running');advance(1800,'checking');}
    setTimeout(()=>{if(state.generation!==generation)return;t.status=type==='recheck'&&t.failRecheck?'checkFailed':'review';t.events.unshift([type==='recheck'?'重新检查整批结束':'新的实施尝试已结束',`批次 #${t.batch}：${t.status==='checkFailed'?'存在失败项，不允许引用旧通过':'全部必需检查通过（演示）'}。`,stamp()]);updateTask(t);announce(t.status==='checkFailed'?'最新批次未通过，旧成功不会恢复验收资格。':'演示检查结束，请核对后接受交付。');},type==='recheck'?1600:3000);
  }
  function scenario(id){
    state.generation++;tasks.forEach(t=>{if(active.has(t.status))t.status='stopped';});state.selected=0;state.scene=id;Object.assign(tasks[0],makeTask('T-014','修复预览切换文件后的选区丢失'));
    const t=current();
    if(id==='recheck'){t.failRecheck=true;t.tab='checks';}
    if(id==='scope')t.outside=true;
    if(id==='failed')t.status='failed';
    if(id==='unknown')t.status='unknown';
    if(id==='disk'){t.status='running';t.disk=true;}
    setMode('tasks');renderDetail();if($('#modal').open)$('#modal').close();
  }
  function scenarios(){modal('选择一个演示场景','随时切换，体验不同状态下可以做什么。',[['review','待验收交付','查看文件、勾选人工核对并接受'],['recheck','重检失败','点击重新检查，体验旧通过不能复用'],['scope','范围外变更','发现 package.json 不在确认范围'],['failed','准备阶段失败','失败有原因，占位释放后可重新计划'],['unknown','崩溃后待核对','不自动重发，由宿主核对后释放'],['disk','磁盘空间已满','停止仍可用，结果保存状态单独显示']].map(([id,title,desc])=>`<button class="scenario-button" data-scenario="${id}"><div>${title}<small>${desc}</small></div><span>→</span></button>`).join(''));}
  function renderBackups(){
    const blocked=tasks.some(t=>active.has(t.status));
    $('#backups-view').innerHTML=`<div class="backup-hero"><div><h2>把交付连同证据，一起带走</h2><p>不仅保留记录，也保留当时接受的代码与检查输出。</p></div><button class="button primary" data-action="backup" ${blocked||state.backupBusy?'disabled':''}>${state.backupBusy?'正在校验演示备份…':'＋ 创建完整备份'}</button></div>${blocked?'<div class="alert"><span>!</span><div><strong>有受管操作尚未结束，暂不能备份</strong><p>请先完成、停止或核对活动操作，再创建一致性备份。</p></div></div>':''}<div class="backup-grid"><article class="surface"><div class="panel-heading"><h3>完整备份包含</h3>${pill('本地保存','neutral')}</div><div class="backup-items">${[['▤','任务与人工决定','计划、轮次、检查关系和接受记录','数据库快照'],['◇','制品的实际文件','新增文件、二进制、文件模式和清单','内容实体'],['≡','检查输出与校验信息','命令、结果、输出和内容摘要','证据文件']].map(([icon,title,desc,badge])=>`<div class="backup-item"><span>${icon}</span><div><strong>${title}</strong><small>${desc}</small></div><em>${badge}</em></div>`).join('')}</div><p class="small muted">密钥只保留引用，不写入普通备份。恢复后，新执行需重新验证目录、凭据和能力。</p></article><article class="surface"><div class="panel-heading"><h3>备份与恢复验证</h3>${state.backup?pill('完整性已校验'):pill('尚无备份','neutral')}</div>${state.backup?`<div class="backup-status"><strong>Termexo · backup-001</strong><br>创建于 ${state.backup}<br>制品与检查输出均包含实际内容<br>清单与内容摘要一致（演示）</div><button class="button" data-action="restore-backup" ${blocked||state.restoring?'disabled':''}>${state.restoring?'正在验证…':'验证空环境恢复 →'}</button>${state.restored?'<div class="restore-result">✓ 未使用原工作目录或缓存<br>✓ 历史制品与检查输出可读取<br>✓ 人工接受关系与内容摘要一致<br><span class="muted">以上为模拟验证，未恢复真实数据。</span></div>':'<p class="small muted" style="margin-top:17px">只有能在没有原目录和缓存的环境中还原，才算完整备份。</p>'}`:'<div class="empty-state"><div class="status-illustration" style="margin:10px auto 15px">▤</div>创建第一份演示备份<br><small>不读取、复制或覆盖真实文件。</small></div>'}</article></div>`;
  }
  function preview(){
    const which=state.terminalTab==='preview2'?1:0;const f=sampleFiles[which];
    $('#preview-pane').innerHTML=`<div class="section-heading"><div><h3>${esc(f.name)}</h3><p>${esc(f.path)} · 独立预览 ${which+1}</p></div>${pill('只读预览','neutral')}</div><div class="code-pane"><div class="code-lines">${f.lines.map((l,i)=>`<div class="code-line"><span class="line-number">${i+1}</span><span>${syntax(l[1])}</span></div>`).join('')}</div></div><p class="code-note">仅添加语法配色，保留原始行、空格和缩进。此处显示演示文件。</p>`;
  }
  const actions={
    scenarios, 'close-modal':()=>$('#modal').close(), theme:()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;store('theme',theme);},
    'enter-tasks':()=>{setMode('tasks');renderDetail();},
    help:()=>modal('从一份交付开始体验','所有数据均为虚构示例，不会调用真实服务。','<div class="callout">1. 切到开发任务，查看变更与检查。<br>2. 完成两项人工核对，接受当前交付。<br>3. 用“演示场景”体验重检失败、越界与恢复。<br>4. 切到“成果与备份”，创建备份并演示空环境恢复。<br><br>经典模式与会话草稿保留；新模式由你主动选择。</div>'),
    artifact:()=>modal('本次交付制品','展示、检查与人工决定指向同一份保存内容。',`<dl class="facts"><dt>版本</dt><dd>交付 r1 · 演示制品</dd><dt>来源</dt><dd>${current().id} / 尝试 ${current().attempt}</dd><dt>计划</dt><dd>v${current().plan}</dd><dt>检查批次</dt><dd>#${current().batch}</dd><dt>变更文件</dt><dd>${files(current()).length} 个，包含新增与二进制的完整导出规则</dd><dt>状态</dt><dd>只读保存，不随当前工作目录变动</dd></dl>`),
    accept:()=>{const t=current();if(!canAccept(t)){announce('当前交付尚不满足接受条件。');return;}modal('接受这份交付？','只记录人工验收，不提交、合并或发布。',`<dl class="facts"><dt>交付</dt><dd>${esc(t.title)} · r1</dd><dt>检查依据</dt><dd>最新批次 #${t.batch} · 3 项通过</dd><dt>人工核对</dt><dd>2 项已完成</dd><dt>修改范围</dt><dd>与确认计划 v${t.plan} 一致</dd></dl>`,'<button class="button" data-action="close-modal">继续查看</button><button class="button primary" data-action="confirm-accept">确认接受这份交付</button>');},
    'confirm-accept':()=>{const t=current();if(!canAccept(t))return;t.status='accepted';t.events.unshift(['用户接受交付 r1',`决定固定制品 r1 和检查批次 #${t.batch}。未执行提交、合并或发布。`,stamp()]);$('#modal').close();updateTask(t);announce('交付 r1 已接受（演示）。历史证据已固定。');},
    recheck:()=>{const t=current();if(!['review','checkFailed'].includes(t.status)||outsideFiles(t).length){announce('请先处理计划或范围问题。');return;}run(t,'recheck');},
    'edit-plan':()=>{const t=current();if(active.has(t.status)||t.status==='accepted'){announce('活动操作需要先停止或核对；已接受交付需新轮次。');return;}t.status='plan';t.plan++;t.manual=[false,false];t.formDirty=false;renderDetail();},
    'save-plan':()=>{const t=current();if(!t.goal.trim()||!t.scope.trim()){announce('请填写任务目标与允许修改范围。');return;}t.formDirty=false;announce(`计划 v${t.plan} 已保存（演示），尚未开始执行。`);},
    start:()=>{const t=current();if(t.status!=='plan')return;if(!t.goal.trim()||!t.scope.trim()){announce('请填写任务目标与允许修改范围。');return;}if(t.scope.split(/\n/).some(x=>/(^|[\\/])\.\.([\\/]|$)|^[\\/]|^[a-z]:/i.test(x.trim()))){announce('范围须是项目内相对路径，不能越界。');return;}t.title=t.goal;t.formDirty=false;run(t,'start');},
    stop:()=>{const t=current();if(!active.has(t.status)||['unknown','stoppedPending'].includes(t.status))return;modal('停止本次操作？','仅停止本任务拥有的实施器、检查器及子进程。','<div class="callout">保留任务目录、代码和记录。等待完整退出依据后，才显示停止结果；不会清空或回滚工作树。</div>','<button class="button" data-action="close-modal">继续运行</button><button class="button danger" data-action="confirm-stop">停止本次操作</button>');},
    'confirm-stop':()=>{const t=current();const generation=++state.generation;$('#modal').close();t.status='stopping';updateTask(t);setTimeout(()=>{if(generation!==state.generation)return;t.status=t.disk?'stoppedPending':'stopped';t.events.unshift(['受管进程已全部退出',t.disk?'停止结果尚未保存，存储恢复后需核对并补记。':'已保存退出依据并释放占位（演示）。',stamp()]);updateTask(t);},800);},
    reconcile:()=>{const t=current();if(t.status!=='unknown')return;announce('正在核对宿主记录与进程归属（演示）…');const generation=state.generation;setTimeout(()=>{if(generation!==state.generation)return;t.status='stopped';t.events.unshift(['宿主核对完成','进程组已全部退出；按中断收尾，未推断实施成功，未重发提示。',stamp()]);updateTask(t);announce('核对完成：已退出，执行占位已释放（演示）。');},850);},
    'restore-storage':()=>{const t=current();t.disk=false;t.status='stopped';t.events.unshift(['存储恢复后完成核对与补记','停止结果已保存，随后释放执行占位。',stamp()]);updateTask(t);announce('停止结果已补记，可以形成恢复计划。');},
    'open-terminal':()=>{setView('terminal');},
    'show-records':()=>modal('本次尝试的记录','失败、停止与恢复均保留原始尝试。',events(current())),
    export:()=>modal('导出这份交付','不会覆盖原工作区，也不会自动提交代码。',`<div class="backup-items"><div class="backup-item"><span>◇</span><div><strong>制品 r1 的文件与清单</strong><small>覆盖新增、未跟踪、二进制与文件模式</small></div></div><div class="backup-item"><span>≡</span><div><strong>计划、检查与人工决定引用</strong><small>便于核对这份交付的来源</small></div></div></div><p class="small muted">此原型只下载一个演示说明文件，不导出真实项目。</p>`,'<button class="button" data-action="close-modal">取消</button><button class="button primary" data-action="download-demo">下载演示清单</button>'),
    'download-demo':()=>{const t=current(),blob=new Blob([JSON.stringify({prototype:true,task:t.id,artifact:'r1',batch:t.batch,files:files(t).map(f=>f.path),notice:'Demo manifest only. No real project files included.'},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='termexo-demo-manifest.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('#modal').close();announce('已下载演示清单，不包含真实项目内容。');},
    backup:()=>{if(tasks.some(t=>active.has(t.status))||state.backupBusy)return;state.backupBusy=true;renderBackups();setTimeout(()=>{state.backup=stamp();state.restored=false;state.backupBusy=false;renderBackups();announce('完整备份校验通过（演示）。没有复制真实文件。');},900);},
    'restore-backup':()=>{if(!state.backup||tasks.some(t=>active.has(t.status)))return;state.restoring=true;renderBackups();setTimeout(()=>{state.restored=true;state.restoring=false;renderBackups();announce('空环境恢复验证完成（演示）。未覆盖任何真实数据。');},1000);},
    'new-preview':()=>{state.preview2=true;state.terminalTab='preview2';$('[data-terminal-tab="preview2"]').hidden=false;setView('terminal');renderTerminalTab();announce('已打开内容预览 2，原预览仍保留。');},
    'new-task':()=>modal('新建开发任务','先描述目标和范围，再确认计划。',`<form id="new-task-form"><label class="form-field">任务目标<input name="goal" required maxlength="120" placeholder="例如：保留文件切换前的选区"></label><label class="form-field">允许修改范围<textarea name="scope" required>src/preview/**</textarea></label><p class="small muted">所有内容仅保留在当前演示页面。</p><div class="modal-footer" style="padding:17px 0 0;margin-top:17px"><button class="button" type="button" data-action="close-modal">取消</button><button class="button primary" type="submit">生成待确认计划 →</button></div></form>`)
  };
  function renderTerminalTab(){
    document.querySelectorAll('[data-terminal-tab]').forEach(b=>b.classList.toggle('selected',b.dataset.terminalTab===state.terminalTab));
    $('#terminal-pane').hidden=state.terminalTab!=='cli';$('#preview-pane').hidden=state.terminalTab==='cli';if(state.terminalTab!=='cli')preview();
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b||b.disabled)return;
    if(b.dataset.mode){setMode(b.dataset.mode);return;}
    if(b.dataset.openSession){state.terminalTab=b.dataset.openSession;setView('terminal');renderTerminalTab();return;}
    if(b.dataset.view){setView(b.dataset.view);return;}
    if(b.dataset.task!==undefined){state.selected=Number(b.dataset.task);renderDetail();return;}
    if(b.dataset.detailTab){current().tab=b.dataset.detailTab;renderDetail();return;}
    if(b.dataset.file!==undefined){current().file=Number(b.dataset.file);renderDetail();return;}
    if(b.dataset.scenario){scenario(b.dataset.scenario);return;}
    if(b.dataset.terminalTab){state.terminalTab=b.dataset.terminalTab;renderTerminalTab();return;}
    if(b.dataset.command){$('#classic-input').value=b.dataset.command;$('#classic-input').focus();announce('命令已填入演示草稿，不会执行。');return;}
    if(b.dataset.action&&actions[b.dataset.action])actions[b.dataset.action]();
  });
  document.addEventListener('change',e=>{if(e.target.dataset.manual!==undefined){const t=current();t.manual[Number(e.target.dataset.manual)]=e.target.checked;const checkboxIndex=e.target.dataset.manual;renderFooter();$(`[data-manual="${checkboxIndex}"]`)?.focus();}});
  document.addEventListener('input',e=>{if(e.target.dataset.planField){current()[e.target.dataset.planField]=e.target.value;current().formDirty=true;}});
  document.addEventListener('keydown',e=>{const tab=e.target.closest('[data-detail-tab]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const names=['changes','checks','activity'],i=names.indexOf(tab.dataset.detailTab),next=e.key==='Home'?0:e.key==='End'?2:(i+(e.key==='ArrowRight'?1:2))%3;current().tab=names[next];renderDetail();$(`[data-detail-tab="${names[next]}"]`).focus();});
  document.addEventListener('submit',e=>{if(e.target.id!=='new-task-form')return;e.preventDefault();const form=new FormData(e.target),goal=String(form.get('goal')).trim(),scope=String(form.get('scope')).trim();if(!goal||!scope)return;const t=makeTask('T-'+String(14+tasks.length).padStart(3,'0'),goal,'plan');t.scope=scope;tasks.push(t);state.selected=tasks.length-1;$('#modal').close();setMode('tasks');renderDetail();});
  $('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){const r=$('#modal').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)$('#modal').close();}});
  renderShell();renderDetail();renderTerminalTab();
  if(query.has('scene')&&['review','recheck','scope','failed','unknown','disk'].includes(query.get('scene')))scenario(query.get('scene'));
})();
