/* Interfaz de autor. En GitHub Pages las rondas se guardan en este navegador. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const paths = {plus:'M12 5v14M5 12h14',arrow:'M4 12h15m-6-6 6 6-6 6',back:'m14 6-6 6 6 6',folder:'M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',sliders:'M4 7h8m4 0h4M4 17h3m4 0h9M12 4v6M7 14v6',import:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',lab:'M9 3h6m-5 0v7l-6 9a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2l-6-9V3M8 15h8',drop:'M12 2c-2 4-7 8-7 13a7 7 0 0 0 14 0c0-5-5-9-7-13z',place:'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0zM12 8a2 2 0 1 0 .1 0z',tag:'M3 3h8l10 10-8 8L3 11zM7 7h.1',date:'M4 6h16v14H4zM8 3v5m8-5v5M4 11h16',split:'M5 4v5c0 2 1 3 3 3h8c2 0 3 1 3 3v5m-4-3 4 4 4-4M5 13v7m-4-3 4 4 4-4',list:'M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1'};
  const icon = key => '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(paths[key] || '')+'"/></svg>';
  const content = $('content');
  const join = new URLSearchParams(location.search).get('join');
  const fragment = new URLSearchParams(location.hash.slice(1));
  const adminKey = 'neuro-n.connection.v1';
  function sessionGet(){try{return JSON.parse(sessionStorage.getItem(adminKey)||'{}');}catch{return {};}}
  function storeConnection(c){try{sessionStorage.setItem(adminKey,JSON.stringify(c));}catch{/* session only */}}
  function validBase(value) {
    if(!value) return '';
    const u=new URL(value);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||u.protocol==='http:'&&(u.origin===location.origin||['127.0.0.1','localhost','[::1]'].includes(u.hostname))))throw Error('Use la dirección HTTPS del servicio privado.');
    return u.href.replace(/\/$/,'');
  }
  let connection = join ? {} : sessionGet();
  let participantBase='';
  if(join && fragment.get('servicio')){try{participantBase=validBase(fragment.get('servicio'));}catch{participantBase='invalid';}}
  const paired = !join && fragment.has('vinculo');
  const validPort = value => /^\d{1,5}$/.test(value) && Number(value)>0 && Number(value)<=65535;
  if (paired || (!join && fragment.has('autor'))) {
    history.replaceState(null,'',location.pathname+location.search);
    if (paired) {
      const port=fragment.get('motor'), token=fragment.get('vinculo');
      if(validPort(port) && token) connection={mode:'mac',url:'http://127.0.0.1:'+port,token};
    } else {
      const port=fragment.get('puerto');
      connection={url:validPort(port)?'http://127.0.0.1:'+port:location.origin,token:fragment.get('autor')};
    }
    storeConnection(connection);
  }
  const localWorkshop=()=>!connection.url || connection.mode==='mac';
  const desktopMac=()=>/mac/i.test(navigator.userAgentData?.platform || navigator.platform || '') && navigator.maxTouchPoints<2;
  let view='home',currentDraft=null,toastTimer,focusLibrary=false,macFileSuggested=false;
  const macBase=()=>connection.mode==='mac'?connection.url:'http://127.0.0.1:8791';
  const Lab=window.Lab={state:{rounds:[],motor:{enabled:false,message:'Servicio TRIBE v2 sin conectar'}},selected:null,escape:esc,icon,go,refresh,renderPrepare,api,toast,connectMac,
    canConnectMac:()=>desktopMac() && localWorkshop() && !Lab.state.motor?.connected,
    macFileURL:()=>macBase()+'/conectar/archivo',macFileSuggested:()=>macFileSuggested,
    openSettings:()=>Settings.open(),renderCase,openBuiltInResults,
    mediaBase:()=>join?(participantBase||location.origin):(localWorkshop()?location.origin:connection.url),
    getConnection:()=>({url:connection.url||'',server:!!connection.url,bridge:connection.mode==='mac',remote:!!connection.url&&connection.url!==location.origin}),
    joinURL(code){const u=new URL(location.pathname,location.href);u.searchParams.set('join',code);if(!localWorkshop())u.hash='servicio='+encodeURIComponent(connection.url);return u.href;},
    async setConnection(url,token){const next={url:validBase(url),token:token||''};if(next.url && !next.token)throw Error('Introduzca la clave de autor del servicio.');
      const s=next.url?await http(next.url,'/api/state',undefined,next.token):await LocalAPI.request('/api/state');
      if(!s||!Array.isArray(s.rounds)||!s.motor)throw Error('El servicio no ha devuelto un taller compatible.');
      const sameWorkshop=localWorkshop()&&!next.url;
      connection=next;storeConnection(next);Lab.state=s;
      if(!sameWorkshop || view==='home')go('home');
      else if($('saveInfo'))$('saveInfo').textContent=prepareEngineMessage();
      else if(Lab.selected && !$('caseForm')){const r=s.rounds.find(x=>x.id===Lab.selected);if(r){if(view==='prepare')showFrozen(r);else go(view,r);}}
      await window.Settings?.reloadCapabilities?.();}
  };

  const returnKey='neuro-n.retorno-motor.v1';
  const returnCache='neuro-n.retorno-motor';
  function returnURL(id){return new URL('?__retorno_neuro='+encodeURIComponent(id),location.href).href;}
  async function rememberView(analyze){
    const form=$('authorForm')||$('caseForm');
    if(Number(form?.dataset.uploads||0) || form?.dataset.busy)throw Error('Espere a que termine de guardarse la pieza y vuelva a conectar.');
    const fields=form?Object.fromEntries([...form.querySelectorAll('[id^="f_"]')].map(el=>[el.id,el.value])):{};
    const context={view,selected:Lab.selected,caseForm:!!$('caseForm'),draft:$('authorForm')?currentDraft:null,fields,analyze};
    if(view==='home'&&!context.draft&&!context.caseForm)return;
    try{
      const cache=await caches.open(returnCache);
      const id=sessionStorage.getItem(returnKey)||crypto.randomUUID();
      await cache.put(returnURL(id),new Response(JSON.stringify(context)));
      sessionStorage.setItem(returnKey,id);
    }catch{throw Error('No se pudo guardar la vista antes de vincular el Mac. Guarde la prueba y vuelva a conectar.');}
  }
  async function takeView(){
    let id;try{id=sessionStorage.getItem(returnKey);}catch{return null;}
    if(!id)return null;
    const cache=await caches.open(returnCache),url=returnURL(id),res=await cache.match(url);
    const saved=res?await res.json():null;
    await cache.delete(url);sessionStorage.removeItem(returnKey);return saved;
  }
  async function connectMac({analyze=false}={}){
    const base=macBase();
    try{
      const r=await fetch(base+'/api/health',{credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)});
      const info=await r.json();if(!r.ok||info.app!=='neuro-n'||info.pairing!==true)throw Error();
    }catch{
      macFileSuggested=true;
      const webKit=/AppleWebKit/.test(navigator.userAgent) && !/(?:Chrome|Chromium|Edg)\//.test(navigator.userAgent);
      throw Error(webKit?'Este navegador no ha podido acceder directamente al motor. Puede usarlo por archivo y conservar esta prueba.':'No se ha podido contactar con el motor. Abra el lanzador de Neuro N en el Mac. Si ya está abierto, use el cálculo por archivo.');
    }
    await rememberView(analyze);
    location.assign(base+'/conectar');
  }
  async function restoreView(saved){
    const r=Lab.state.rounds.find(x=>x.id===saved.selected);
    if(saved.draft){const d=saved.draft;renderPrepare(d.parentId?{id:d.parentId}:null,!!d.fictional&&!d.parentId,d);}
    else if(r && saved.caseForm)renderCase(r);
    else if(r && saved.view==='prepare')showFrozen(r);
    else if(r && ['testing','results','correct'].includes(saved.view))go(saved.view,r);
    else home();
    for(const [id,value] of Object.entries(saved.fields||{})){const el=$(id);if(el)el.value=value;}
    if(paired && saved.analyze && r && Lab.state.motor?.enabled){
      try{await api('/api/rounds/'+r.id+'/analysis',{});await refresh();go('results',r.id);}
      catch(error){toast(error.message);}
    }
  }
  async function http(base,path,data,token){
    if (!path.startsWith('/api/')) throw Error('Ruta de servicio no válida.');
    const headers={Accept:'application/json'};if(token)headers['X-Neuro-Admin']=token;if(data!==undefined)headers['Content-Type']='application/json';
    let r;try{r=await fetch(base+path,{method:data===undefined?'GET':'POST',headers,body:data===undefined?undefined:JSON.stringify(data),credentials:'omit',cache:'no-store',redirect:'error'});}catch{throw Error('No se pudo contactar con el servicio. Compruebe la dirección, la conexión y el origen permitido.');}
    let body;try{body=await r.json();}catch{throw Error('El servicio no devolvió una respuesta JSON.');}
    if(!r.ok){const error=Error(typeof body.error==='string'?body.error:body.detail||body.message||'La solicitud no se pudo completar ('+r.status+').');error.status=r.status;throw error;}return body;
  }
  async function api(path,data){if(join){if(!path.startsWith('/api/join/'))throw Error('Esta vista solo permite responder a la prueba.');return participantBase?http(participantBase,path,data):LocalAPI.request(path,data);}
    if(connection.mode==='mac')return NeuroBridge.request(path,data,(route,payload)=>http(connection.url,route,payload,connection.token));
    return connection.url?http(connection.url,path,data,connection.token):LocalAPI.request(path,data);}
  async function refresh(){if(!join)Lab.state=await api('/api/state');return Lab.state;}
  function toast(msg){$('toast').textContent=String(msg||'');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').textContent='',5800);}
  function actions(){if(join){$('actions').innerHTML='';$('homeLink').removeAttribute('href');return;}
    $('actions').innerHTML='<button class="btn ghost" id="libraryBtn">'+icon('folder')+'Mis pruebas</button><button class="btn" id="settingsBtn">'+icon('sliders')+'Ajustes</button>';
    $('libraryBtn').onclick=()=>{focusLibrary=true;go('home');};$('settingsBtn').onclick=()=>Settings.open();$('homeLink').onclick=e=>{e.preventDefault();go('home');};}
  const steps=[['prepare','Preparar'],['testing','Probar'],['results','Comparar'],['correct','Corregir']];
  function nav(active,r){
    if(active==='home'||join){$('workflow').innerHTML='';return;}
    $('workflow').innerHTML='<div class="nav-work"><div class="wrap nav-inner"><button class="back" id="backHome">'+icon('back')+' Mis pruebas</button><nav class="steps" aria-label="Etapas del taller">'+steps.map(([k,t],i)=>(i?'<span class="chev" aria-hidden="true">›</span>':'')+'<button data-go="'+k+'" '+(active===k?'aria-current="step"':'')+' '+(!r&&k!=='prepare'?'disabled':'')+'>'+t+'</button>').join('')+'</nav></div></div>';
    $('backHome').onclick=()=>go('home');$('workflow').querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{if(b.dataset.go==='prepare'&&r){showFrozen(r);return;}go(b.dataset.go,r);});}
  function showFrozen(r){view='prepare';Lab.selected=r.id;nav('prepare',r);content.innerHTML='<header class="page-top"><p class="eyebrow">Prueba guardada</p><h1>'+esc(r.title)+'</h1><p>'+esc(r.objective)+'</p></header><section class="form-section"><h2>Versiones fijadas</h2><p class="small">La ronda conserva las dos piezas originales. Puede preparar una revisión al cerrarla.</p><div class="piece-grid">'+['A','B'].map(v=>'<section class="piece"><h3><span class="variant">'+v+'</span> Versión '+v+'</h3>'+preview(r[v])+'</section>').join('')+'</div></section><div class="stage-actions"><button class="btn primary" id="frozenNext">Ver la prueba '+icon('arrow')+'</button></div>'; $('frozenNext').onclick=()=>go('testing',r);}
  function go(next,round){if(join)return;const r=typeof round==='string'?Lab.state.rounds.find(x=>x.id===round):round||Lab.state.rounds.find(x=>x.id===Lab.selected);
    if(next==='prepare'){renderPrepare();return;}if(next==='testing'&&r?.analysisOnly){renderCase(r);return;}view=next;
    if(next==='home'){Lab.selected=null;currentDraft=null;home();}else if(r){Lab.selected=r.id;nav(next,r);Panels[next](r);}else{home();}if(!focusLibrary)scrollTo(0,0);}
  const stages={draft:'Preparada',open:'Abierta',closed:'Cerrada'};
  function track(letter,order){const labels={place:'Lugar',drop:'Requisito',tag:'Referencia',date:'Fecha'};return '<div class="track"><span class="letter">'+letter+'</span>'+order.map(k=>'<span class="tile '+(k==='drop'?'chosen':'')+'">'+icon(k)+labels[k]+'</span>').join('')+'</div>';}
  function home(){nav('home');view='home';
    const rounds=Lab.state.rounds||[];content.innerHTML='<section class="hero"><div><p class="eyebrow">'+icon('lab')+'Laboratorio de contenidos</p><h1>¿Qué versión <span>ayuda a decidir?</span></h1><p class="lede">Compare dos versiones de una pieza y observe qué decide cada pareja después de verla.</p></div><div class="hero-card"><div class="specimen" aria-label="Ejemplo de cómo adelantar un requisito"><div class="spec-head"><span>'+icon('split')+'Posición del requisito</span><small>Ejemplo del taller</small></div>'+track('A',['place','tag','date','drop'])+track('B',['place','drop','tag','date'])+'</div><div class="hero-actions"><button class="btn primary" id="newBtn">'+icon('plus')+'Crear prueba A/B</button><button class="example-link" id="exampleBtn">Abrir ejemplo de la toma de agua</button></div></div></section><section class="library" id="library" tabindex="-1"><div class="section-heading"><h2>Mis pruebas <span>'+rounds.length+'</span></h2>'+'<button class="btn" id="importInvite">'+icon('import')+'Abrir invitación</button>'+'</div>'+(!rounds.length?'<div class="empty library-item"><span class="icon-tile">'+icon('folder')+'</span><div><strong>Aún no hay pruebas guardadas</strong><p>Puede empezar con sus piezas o usar el ejemplo del taller.</p></div></div>':'<div class="library-item">'+rounds.map(r=>'<div class="list-row"><div><strong>'+esc(r.title)+'</strong><p class="small">'+esc(stages[r.status]||r.status)+' · '+(r.entries||[]).length+' parejas asignadas</p></div><button class="btn" data-round="'+esc(r.id)+'">Abrir '+icon('arrow')+'</button></div>').join('')+'</div>')+'</section>';
    if(localWorkshop() || Lab.state.motor?.enabled){
      const module=document.createElement('section');module.className='demo-strip';module.innerHTML='<div class="demo-title"><span class="demo-symbol" aria-hidden="true">'+icon('lab')+'</span><div><h2>Los mapas de la toma de agua</h2><p>Dos locuciones, un requisito en distinto momento. Explore la predicción cortical de TRIBE v2.</p></div></div><button id="demoOpen" class="btn">Ver los tres mapas '+icon('arrow')+'</button>';
      $('library').before(module);$('demoOpen').onclick=async e=>{const b=e.currentTarget;b.disabled=true;b.textContent='Abriendo mapas…';try{await openBuiltInResults();}catch(err){b.disabled=false;b.textContent='Ver los tres mapas';toast(err.message);}};
    }
    $('newBtn').onclick=()=>renderPrepare();$('exampleBtn').onclick=()=>renderPrepare(null,true);
    if($('importInvite'))$('importInvite').onclick=()=>$('invitationFile').click();
    content.querySelectorAll('[data-round]').forEach(b=>b.onclick=()=>{const r=rounds.find(r=>r.id===b.dataset.round);go(r.status==='closed'?'results':'testing',r);});
    if(focusLibrary){focusLibrary=false;requestAnimationFrame(()=>$('library')?.scrollIntoView({block:'start'}));}}
  $('invitationFile').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;if(file.size>36*1024*1024)throw Error('La invitación supera el tamaño admitido.');const {code}=await LocalAPI.acceptInvite(JSON.parse(await file.text()));const u=new URL(location.pathname,location.href);u.searchParams.set('join',code);location.assign(u.href);}catch(err){toast(err.message||'No se pudo abrir la invitación.');}finally{e.target.value='';}};
  async function attachIfExample(r){
    if(!localWorkshop() || r.A?.text!==example.A.text || r.B?.text!==example.B.text || typeof LocalAPI.attachDemo!=='function')return false;
    await LocalAPI.attachDemo(r.id);return true;
  }
  async function openBuiltInResults(){
    let r=Lab.state.rounds.find(x=>x.example&&x.A?.text===example.A.text&&x.B?.text===example.B.text);
    if(!r)r=await api('/api/rounds',{...structuredClone(example),example:true});
    if(!r.analysisId){
      if(localWorkshop()){if(!await attachIfExample(r))throw Error('El ejemplo está pendiente de sincronización. Vuelva a abrir la página.');}
      else await api('/api/rounds/'+r.id+'/analysis',{});
    }
    await refresh();go('results',Lab.state.rounds.find(x=>x.id===r.id));
  }
  function preview(p){if(!p)return '';if(p.type==='text'){const c=p.cards||[];return '<div class="preview"><details><summary>Vista previa · '+(c.length?c.length+' tarjetas':(p.text||'').trim().split(/\n\s*\n/).filter(Boolean).length+' bloques')+'</summary>'+(c.length?'<ol class="cards">'+c.map(x=>'<li><b>'+esc(x.title)+'</b> · '+esc(x.text)+'</li>').join('')+'</ol>':(p.text||'').split(/\n\s*\n/).map(x=>'<p>'+esc(x)+'</p>').join(''))+'</details></div>';}
    const source=p.dataUrl||p.url||'';const media=source.startsWith('/')?Lab.mediaBase()+source:source;if(!/^(data:(audio|video)\/|blob:|https?:\/\/|\/api\/)/i.test(media))return '';
    return '<div class="preview"><'+p.type+' src="'+esc(media)+'" controls preload="metadata"></'+p.type+'><small>'+esc(p.name||'Pieza cargada')+' · '+Math.round(p.duration||0)+' s</small></div>';}
  const cards={l:{title:'Lugar',text:'Elige dónde se instalará el equipo.'},w:{title:'Requisito',text:'Antes de reservar, comprueba que hay una toma de agua compatible.'},r:{title:'Referencia',text:'Ten a mano la referencia del equipo.'},d:{title:'Fecha',text:'Elige la fecha que prefieres para el montaje.'}};
  function examplePiece(order){const list=order.map(k=>cards[k]);return {type:'text',name:'Montaje',cards:list,text:list.map(c=>c.title+'\n'+c.text).join('\n\n')};}
  const example={title:'La toma de agua',objective:'Decidir si se puede confirmar la visita de montaje.',hypothesis:'Adelantar el requisito ayudará a comprobar la toma de agua antes de reservar.',change:'El requisito de la toma pasa de la cuarta tarjeta a la segunda.',metric:'Parejas que comprueban la toma antes de confirmar la visita.',anchor:'Tarjeta «Requisito»',A:examplePiece(['l','r','d','w']),B:examplePiece(['l','w','r','d']),question:'Una clienta quiere reservar el montaje en su lavadero. Ha comprobado que hay enchufe y desagüe. ¿Qué harías antes de confirmar la visita?',options:['Confirmar la fecha con esos datos','Preguntar si hay una toma de agua compatible','Pedir solo la referencia del equipo'],correct:1,criterion:'Distingue el desagüe de la toma de agua y comprueba la compatibilidad.',fictional:true};
  const empty={title:'',objective:'',hypothesis:'',change:'',metric:'Aciertos sobre respuestas válidas',A:{type:'text',text:''},B:{type:'text',text:''},options:['','',''],correct:0};
  function field(key,label,value,opts={}){return '<label class="field '+(opts.full?'full':'')+'"><span>'+esc(label)+'</span>'+(opts.long?'<textarea rows="2"':'<input type="text"')+' id="f_'+key+'" maxlength="6000" '+(opts.optional?'':'required')+' '+(opts.placeholder?'placeholder="'+esc(opts.placeholder)+'"':'')+(opts.long?'>'+esc(value)+'</textarea>':' value="'+esc(value)+'">')+'</label>';}
  function prepareEngineMessage(){return Lab.state.motor?.enabled ? Lab.state.motor.message : 'Para ver los mapas, añada ambas piezas y pulse «Comparar mis dos piezas». Podrá elegir el motor desde el informe.';}
  function pieceBox(v){return '<section class="piece" id="piece_'+v+'"></section>';}
  function renderPrepare(parent=null,seed=false,restored=null){
    view='prepare';Lab.selected=null;
    const d=structuredClone(restored||parent|| (seed?example:empty));if(parent&&!restored){d.parentId=parent.id;d.title=parent.title+' · revisión';d.revisionReason='';d.expected='';}
    currentDraft=d;nav('prepare');content.innerHTML='<header class="page-top"><p class="eyebrow">'+(seed?'Ejemplo ficticio del taller':parent?'Revisión de una ronda':'Preparar')+'</p><h1>'+(parent?'Corregir una escena':seed?'La toma de agua':'Crear prueba A/B')+'</h1><p>'+(seed?'Las palabras son idénticas. Solo cambia el momento en que aparece el requisito.':'Defina qué decisión quiere observar y cambie una sola cosa entre las dos piezas.')+'</p></header><form id="authorForm" class="author-form"><section class="form-section"><h2>Pregunta editorial</h2><div class="field-grid">'+field('title','Nombre de la prueba',d.title)+field('objective','¿Qué debe poder decidir el cliente?',d.objective)+field('hypothesis','Hipótesis',d.hypothesis,{long:true})+field('change','Único cambio previsto',d.change,{long:true})+field('metric','Métrica principal',d.metric)+field('anchor','Escena o bloque que cambia',d.anchor,{optional:true})+'</div></section><section class="form-section"><h2>Las dos piezas</h2><p class="small">Texto, TXT, WAV, MP3, MP4 o WebM. Para calcular en la nube, use hasta 600 caracteres por texto o hasta 30 segundos y 8 MiB por archivo. Para la prueba con parejas puede cargar hasta 50.000 caracteres o 10 minutos y 24 MiB por archivo.</p><div class="piece-grid">'+pieceBox('A')+pieceBox('B')+'</div><p class="notice" id="comparability" hidden></p></section><section class="form-section"><h2>Caso para las parejas</h2><p class="small">Para comparar los mapas puede dejar este apartado pendiente. Para abrir la ronda, prepare un caso que sirva para las dos versiones.</p><div class="field-grid">'+field('question','Pregunta del caso',d.question,{long:true,full:true})+(d.options||[]).map((x,i)=>field('option'+i,'Opción '+(i+1),x)).join('')+'<label class="field"><span>Respuesta esperada</span><select id="f_correct">'+(d.options||[]).map((_,i)=>'<option value="'+i+'" '+(d.correct===i?'selected':'')+'>Opción '+(i+1)+'</option>').join('')+'</select></label>'+field('criterion','¿Qué debe explicar la justificación?',d.criterion,{full:true,long:true})+'</div></section>'+(parent?'<section class="form-section"><h2>Revisión de la pieza</h2><div class="field-grid">'+field('revisionReason','¿Por qué cambia esta escena?',d.revisionReason,{long:true})+field('expected','¿Qué espera observar ahora?',d.expected,{long:true})+'</div></section>':'')+'<div class="notice" id="saveInfo">'+esc(prepareEngineMessage())+'</div><div class="stage-actions"><button class="btn" type="submit" value="draft">Guardar prueba</button><button class="btn" type="submit" value="analysis" formnovalidate>Comparar mis dos piezas</button><button class="btn primary" type="submit" value="open">Abrir prueba con parejas '+icon('arrow')+'</button></div><div id="formError" role="alert"></div></form>';
    ['A','B'].forEach(v=>paintPiece(v,d));$('authorForm').onsubmit=e=>save(e,d);scrollTo(0,0);}
  function paintPiece(v,d){
    const box=$('piece_'+v),p=d[v],isText=p.type==='text',txtId='text_'+v, max=50000;
    const accept=isText?'.txt,text/plain':p.type==='audio'?'.mp3,.wav,audio/mpeg,audio/wav':'.mp4,.webm,video/mp4,video/webm';
    box.innerHTML='<h3><span class="variant">'+v+'</span>Versión '+v+'</h3><div class="choice-kind" aria-label="Formato versión '+v+'">'+[['text','Texto'],['audio','Audio'],['video','Vídeo']].map(([key,l])=>'<button type="button" aria-pressed="'+(p.type===key)+'" data-type="'+key+'">'+l+'</button>').join('')+'</div>'+(isText?'<label class="field"><span>Contenido de la pieza '+v+'</span><textarea rows="5" id="'+txtId+'" maxlength="'+max+'" required>'+esc(p.text)+'</textarea></label>':'')+'<label class="dz">Arrastre '+(isText?'un TXT':'el archivo')+' o selecciónelo<input type="file" aria-label="Cargar archivo de la versión '+v+'" accept="'+accept+'"></label><div class="preview-slot">'+preview(p)+'</div><label class="field"><span>Segundo del requisito (opcional)</span><input data-marker type="number" min="0" max="600" step="1" value="'+esc(d.landmarks?.[v]??'')+'"></label><small class="upload-error" role="alert"></small>';
    box.querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>{if(b.dataset.type===p.type)return;if((p.text||p.dataUrl)&&!confirm('¿Sustituir el contenido de la versión '+v+'?'))return;d[v]={type:b.dataset.type,text:''};paintPiece(v,d);});
    if(isText)$(txtId).oninput=e=>{p.text=e.target.value;delete p.cards;box.querySelector('.preview-slot').innerHTML=preview(p);compareHint(d);};
    box.querySelector('[data-marker]').oninput=e=>{d.landmarks=d.landmarks||{};if(e.target.value==='')delete d.landmarks[v];else d.landmarks[v]=Number(e.target.value);};
    const upload=async file=>{if(!file)return;const f=$('authorForm');f.dataset.uploads=String(1+Number(f.dataset.uploads||0));box.querySelector('.upload-error').textContent='Leyendo el archivo…';
      try{const piece=await readPiece(file,p.type);if(d!==currentDraft||d[v]!==p)return;d[v]=piece;paintPiece(v,d);}catch(err){box.querySelector('.upload-error').textContent=err.message;}finally{f.dataset.uploads=String(Math.max(0,Number(f.dataset.uploads||1)-1));}};
    const dz=box.querySelector('.dz');dz.ondragover=e=>{e.preventDefault();dz.classList.add('drag');};dz.ondragleave=()=>dz.classList.remove('drag');dz.ondrop=e=>{e.preventDefault();dz.classList.remove('drag');upload(e.dataTransfer.files[0]);};
    box.querySelector('[type=file]').onchange=e=>upload(e.target.files[0]);compareHint(d);}
  function compareHint(d){const t=$('comparability');if(!t)return;let s='';if(d.A.type!==d.B.type)s='Las modalidades son distintas. Podrá probarlas con parejas. El contraste cortical necesita piezas comparables.';else if(d.A.type==='text'&&d.A.text&&d.B.text){const n=p=>p.text.trim().split(/\s+/).length;s='Extensión de las piezas · A: '+n(d.A)+' palabras · B: '+n(d.B)+' palabras.';}else if(d.A.duration&&d.B.duration)s='Duración · A: '+d.A.duration.toFixed(1)+' s · B: '+d.B.duration.toFixed(1)+' s. Revise también locución, volumen y metraje.';t.textContent=s;t.hidden=!s;}
  async function readPiece(file,type){if(file.size>24*1024*1024)throw Error('El archivo supera 24 MiB.');if(!file.size)throw Error('El archivo está vacío.');
    if(type==='text'){if(!/\.txt$/i.test(file.name))throw Error('Seleccione un TXT UTF-8.');const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());if(!text.trim()||text.length>50000||/[\0-\x08]/.test(text))throw Error('Revise el texto. El límite es de 50.000 caracteres.');return {type,text,name:file.name};}
    const h=new Uint8Array(await file.slice(0,32).arrayBuffer()),header=String.fromCharCode(...h);
    const mime=header.startsWith('RIFF')&&header.slice(8,12)==='WAVE'?'audio/wav':header.startsWith('ID3')||h[0]===255&&(h[1]&224)===224?'audio/mpeg':header.slice(4,8)==='ftyp'?'video/mp4':h[0]===26&&h[1]===69&&h[2]===223&&h[3]===163?'video/webm':'';
    if(!mime.startsWith(type+'/'))throw Error('El contenido del archivo no corresponde al formato seleccionado.');
    const blob=file.slice(0,file.size,mime),temp=URL.createObjectURL(blob),el=document.createElement(type);let duration;
    try{duration=await new Promise((ok,no)=>{const timeout=setTimeout(()=>no(Error('No se pudo leer la duración del archivo.')),12000);el.onloadedmetadata=()=>{clearTimeout(timeout);ok(el.duration);};el.onerror=()=>{clearTimeout(timeout);no(Error('Este navegador no puede reproducir la pieza.'));};el.src=temp;});
      if(!Number.isFinite(duration)||duration<=0||duration>600)throw Error('La pieza debe tener una duración conocida de hasta 10 minutos.');
      if(type==='video'&&!el.videoWidth)throw Error('La pieza no tiene imagen de vídeo reproducible.');
    }finally{el.removeAttribute('src');el.load();URL.revokeObjectURL(temp);}
    const dataUrl=await new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>no(Error('No se pudo leer el archivo.'));reader.readAsDataURL(blob);});
    return {type,name:file.name,mime,dataUrl,duration};}
  function renderCase(r){
    view='testing';nav('testing',r);Lab.selected=r.id;content.innerHTML='<header class="page-top"><p class="eyebrow">Probar con parejas</p><h1>Preparar el caso</h1><p>'+esc(r.title)+'</p></header><form id="caseForm" class="author-form"><section class="form-section"><h2>Una pregunta para las dos versiones</h2><div class="field-grid">'+field('question','Caso nuevo',r.question||'',{full:true,long:true})+[0,1,2].map(i=>field('option'+i,'Opción '+(i+1),'')).join('')+'<label class="field">Respuesta esperada<select id="f_correct"><option value="0">Opción 1</option><option value="1">Opción 2</option><option value="2">Opción 3</option></select></label>'+field('criterion','¿Qué debe demostrar el motivo?',r.criterion||'',{full:true})+'</div></section><div class="stage-actions"><button class="btn primary">Guardar caso y abrir ronda</button></div><p role="alert" id="caseError"></p></form>';
    $('caseForm').onsubmit=async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;const u='/api/rounds/'+r.id;
      try{await api(u+'/case',{question:$('f_question').value.trim(),options:[0,1,2].map(i=>$('f_option'+i).value.trim()),correct:Number($('f_correct').value),criterion:$('f_criterion').value.trim()});await api(u+'/open',{});await refresh();go('testing',r.id);}catch(err){$('caseError').textContent=err.message;}finally{button.disabled=false;}};scrollTo(0,0);
  }
  async function save(e,d){e.preventDefault();const f=e.currentTarget,act=e.submitter?.value||'draft';if(f.dataset.busy)return;const warn=msg=>{$('formError').innerHTML='<p class="notice error">'+esc(msg)+'</p>';};
    if(Number(f.dataset.uploads||0)){warn('Espere a que termine la carga de las piezas.');return;}
    for(const v of ['A','B'])if(d[v].type!=='text'&&!d[v].dataUrl&&!d[v].url){warn('Cargue el archivo de la versión '+v+'.');return;}
    for(const k of ['title','objective','hypothesis','change','metric','anchor','question','criterion','revisionReason','expected'])if($('f_'+k))d[k]=$('f_'+k).value.trim();
    d.options=d.options.map((_,i)=>$('f_option'+i).value.trim());d.correct=Number($('f_correct').value);
    if(act==='analysis'){
      if(!d.title||!d.objective){warn('Indique el nombre de la prueba y la decisión que desea estudiar.');return;}
      if(['A','B'].some(k=>d[k].type==='text'&&!d[k].text.trim())){warn('Introduzca ambas piezas antes de comparar.');return;}
      d.analysisOnly=!d.question||!d.criterion||d.options.some(o=>!o);}
    else d.analysisOnly=false;
    if(!d.analysisOnly&&new Set(d.options.map(x=>x.toLocaleLowerCase())).size!==d.options.length){warn('Escriba opciones de respuesta diferentes.');return;}
    f.dataset.busy='1';const buttons=[...f.querySelectorAll('[type=submit]')];buttons.forEach(b=>b.disabled=true);
    let r;try{r=await api('/api/rounds',d);Lab.selected=r.id;
      if(act==='open')r=await api('/api/rounds/'+r.id+'/open',{});
      let cached=false;if(act==='analysis'&&localWorkshop())cached=await attachIfExample(r);
      if(act==='analysis'&&!cached&&Lab.state.motor?.enabled){await api('/api/rounds/'+r.id+'/analysis',{});}
      await refresh();go(act==='analysis'?'results':'testing',Lab.state.rounds.find(x=>x.id===r.id)||r);
      if(act==='analysis'&&!cached&&!Lab.state.motor?.enabled)toast('Prueba guardada. Elija dónde calcular los mapas de sus piezas.');
    }catch(err){if(r){await refresh();go(act==='analysis'?'results':'testing',Lab.state.rounds.find(x=>x.id===r.id)||r);toast('La prueba se ha guardado. '+err.message);}else warn(err.message);}
    finally{delete f.dataset.busy;buttons.forEach(b=>b.disabled=false);}}
  async function boot(){actions();if(join){await Panels.participant(join);return;}try{
      await refresh();
      const saved=localWorkshop()?await takeView():null;
      if(paired)toast(Lab.state.motor.connected?(Lab.state.motor.enabled?'Motor de este Mac conectado.':Lab.state.motor.message):'El motor no ha aceptado el vínculo. Puede volver a conectarlo desde Ajustes.');
      if(saved)await restoreView(saved);else if(location.hash==='#demo')await openBuiltInResults();
      else if(new URLSearchParams(location.search).get('vista')==='comparar'){
        const url=new URL(location.href);
        url.searchParams.delete('vista');
        history.replaceState(null,'',url);
        renderPrepare();
      }else home();
      await window.Settings?.reloadCapabilities?.();
    }catch(err){content.innerHTML='<section class="page-error"><h1>No se pudo abrir el taller</h1><p class="notice error">'+esc(err.message)+'</p><button id="recover">Usar este navegador</button></section>';$('recover').onclick=async()=>{try{await Lab.setConnection('','');}catch(e){toast(e.message);}};}}
  boot().catch(err=>{content.textContent=err.message||'No se pudo abrir la aplicación.';});
})();
