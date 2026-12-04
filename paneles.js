/* Workshop screens. A participant route only requests its own assignment. */
window.Panels = (() => {
  "use strict";
  const pane = () => document.getElementById("content");
  const esc = text => String(text ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const enc = encodeURIComponent;
  const nfmt = (v, digits = 2) => typeof v === "number" && Number.isFinite(v) ? v.toLocaleString("es-ES", {maximumFractionDigits:digits}) : "—";
  const num = v => typeof v === "number" && Number.isFinite(v);
  const local = () => window.Lab?.state?.mode === "local" || window.Lab?.mode === "local" || window.LocalAPI?.active === true;
  const id = name => pane().querySelector('[data-id="' + name + '"]');
  const errorMessage = error => String(error?.message || error || "No se pudo completar la operación.");
  const roundUrl = r => "/api/rounds/" + enc(r.id);
  const live = r => Lab.state.rounds.find(x => x.id === r.id) || r;
  const median = values => {
    const sorted = values.filter(num).sort((a,b) => a-b), length = sorted.length;
    return length ? (sorted[Math.floor((length-1)/2)] + sorted[Math.floor(length/2)]) / 2 : null;
  };
  const button = (key, text, primary=false) => '<button type="button" class="pn-button' + (primary ? ' pn-primary':'') + '" data-id="' + key + '">' + esc(text) + '</button>';
  const labels = ["Identifica la toma","Confunde toma y desagüe","Otro motivo","Ambiguo"];
  const suggested = new Map(), jobs = new Map();
  let stop = () => {};
  function page(markup) {
    stop(); stop = () => {};
    pane().innerHTML = '<div class="pn">' + markup + '</div>';
    return pane().firstElementChild;
  }
  function message(el, text, failed=false) {
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("pn-error", failed);
  }
  function handle(key, fn) {
    const el = id(key);
    if (!el) return;
    el.addEventListener("click", async event => {
      if (el.disabled) return;
      el.disabled = true;
      try { await fn(event); } catch (e) { message(id("feedback"), errorMessage(e), true); }
      finally { if (el.isConnected) el.disabled = false; }
    });
  }
  function saveFile(name, data, mime) {
    const href = URL.createObjectURL(new Blob([data], {type:mime}));
    const a = document.createElement("a");
    a.href = href; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
  function artifactName(s) { return String(s || "ronda").replace(/[^a-z0-9áéíóúñ_-]+/gi, "-").slice(0,65); }
  const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), v=>v.toString(16).padStart(2,"0")).join("");
  function safeMedia(src) {
    if (typeof src !== "string") return "";
    if (/^data:(video\/(mp4|webm)|audio\/(mpeg|mp3|wav|x-wav|wave|vnd.wave|webm));base64,[A-Za-z0-9+/=\s]+$/i.test(src)) return src;
    try {
      const connection = window.Lab?.getConnection?.();
      const base = new URL(window.Lab?.mediaBase?.() || (connection?.server && connection?.url) || location.href,location.href);
      const url = new URL(src,base);
      return url.origin === base.origin && /^https?:$/.test(url.protocol) && /^\/api\/media\//.test(url.pathname) ? url.href : "";
    } catch { return ""; }
  }
  function pieceView(p, label="Pieza asignada", time=null) {
    if (!p) return '<p>La pieza no está disponible.</p>';
    if (p.type === "text") {
      const content = Array.isArray(p.cards) && p.cards.length
        ? p.cards.map(c => '<div class="pn-step"><strong>' + esc(c.title) + '</strong><p>' + esc(c.text) + '</p></div>').join("")
        : String(p.text || "").split(/\n\s*\n|\n/).map(x => x.trim()).filter(Boolean).map(x => '<p>' + esc(x) + '</p>').join("");
      return '<div class="pn-stimulus" aria-label="'+esc(label)+'">' + content + '</div>';
    }
    const tag = p.type === "audio" ? "audio" : p.type === "video" ? "video" : null;
    const url = safeMedia(p.dataUrl || p.url);
    if (!tag || !url) return '<p>El archivo de esta pieza no está disponible.</p>';
    return '<' + tag + ' class="pn-media" controls preload="metadata" playsinline aria-label="' + esc(label) + '" src="' + esc(url) + '"' +
      (num(time) ? ' data-clip="' + time + '"' : '') + '></' + tag + '>';
  }
  function setClips() {
    pane().querySelectorAll("[data-clip]").forEach(media => {
      const seek = () => { if (Number.isFinite(media.duration)) media.currentTime = Math.max(0, Math.min(Number(media.dataset.clip), media.duration)); };
      if (media.readyState) seek(); else media.addEventListener("loadedmetadata",seek,{once:true});
    });
  }
  async function participant(code) {
    const key = "lm-neuro-pair-" + code;
    let token;
    try {
      token = localStorage.getItem(key) || randomId(); localStorage.setItem(key,token);
    } catch {
      page('<h1>Habilite el almacenamiento del navegador</h1><p>El taller lo necesita para conservar la asignación al recargar la página.</p>'); return;
    }
    const endpoint = "/api/join/" + enc(code);
    const send = (action, data={}) => Lab.api(endpoint + (action ? "/" + action : ""), {participant:token, ...data});
    let view = page('<div class="pn-part"><h1>Abriendo vuestra prueba…</h1><p role="status">Recuperando la asignación de la pareja.</p></div>');
    let latest, busy = false;
    function frame(title, content) {
      return '<section class="pn-part"><h1 tabindex="-1">' + esc(title) + '</h1>' + content + '<p data-id="feedback" aria-live="polite"></p></section>';
    }
    async function move(action, fields, trigger) {
      if (busy) return;
      busy = true;
      if (trigger) trigger.disabled = true;
      try { const next = await send(action,fields); if (view.isConnected) await show(next); }
      catch(e) { message(id("feedback"),errorMessage(e),true); if (trigger?.isConnected) trigger.disabled = false; }
      finally { busy = false; }
    }
    async function show(s) {
      latest = s;
      if (!view.isConnected) return;
      if (s.stage === "piece") {
        view.innerHTML = frame("Revisad esta pieza", '<p class="pn-lead">Al terminar, resolveréis juntos un caso nuevo.</p>' + pieceView(s.piece) +
          '<div class="pn-actions">'+button("next","Abrir el caso",true)+'</div>');
        id("next").onclick = e => move("case",{},e.currentTarget);
      } else if (s.stage === "case") {
        view.innerHTML = frame("Tomad una decisión", '<form data-id="caseform"><fieldset disabled><legend>' + esc(s.question) +
          '</legend>' + (s.options || []).map((o,i) => '<label class="pn-option"><input required type="radio" name="choice" value="'+i+'"><span>'+esc(o)+'</span></label>').join("") +
          '</fieldset><button type="submit" class="pn-button pn-primary" disabled>Confirmar elección</button></form>');
        const form = id("caseform"), field = form.querySelector("fieldset"), submit = form.querySelector("button");
        form.onsubmit = e => { e.preventDefault(); const sel = form.querySelector(":checked"); if (sel) move("choose",{choice:Number(sel.value)},submit); };
        const activate = async () => {
          try { await send("visible"); if (form.isConnected) { field.disabled = false; submit.disabled = false; message(id("feedback"),""); } }
          catch (e) { if (!form.isConnected) return; message(id("feedback"),errorMessage(e),true); const b = document.createElement("button"); b.className="pn-button"; b.textContent="Reintentar"; b.onclick=()=>{b.remove();activate();}; id("feedback").append(" ",b); }
        };
        requestAnimationFrame(activate);
      } else if (s.stage === "reason") {
        const draftKey = key + "-reason-" + token;
        view.innerHTML = frame("Explicad vuestra decisión", '<form data-id="reasonform"><label class="pn-formlabel" for="pn-why">¿Qué dato de la pieza os llevó a elegirla?</label><textarea id="pn-why" rows="4" required maxlength="2000" placeholder="Escribid el dato o la instrucción que utilizasteis."></textarea><button type="submit" class="pn-button pn-primary">Entregar respuesta</button></form>');
        const form = id("reasonform"), area = form.querySelector("textarea");
        area.value = sessionStorage.getItem(draftKey) || "";
        area.oninput = () => { area.setCustomValidity(""); sessionStorage.setItem(draftKey,area.value); };
        form.onsubmit = async e => {
          e.preventDefault(); const reason = area.value.trim();
          if (!reason) { area.setCustomValidity("Escribid el motivo de la elección."); area.reportValidity(); return; }
          await move("reason",{reason},form.querySelector("button"));
          if (latest?.stage==="done") sessionStorage.removeItem(draftKey);
        };
      } else if (s.stage === "done") {
        view.innerHTML = frame("Respuesta registrada", (s.portable ? '<p class="pn-lead">Descargad vuestra respuesta y devolved el archivo al equipo que os invitó.</p>' : '<p class="pn-lead">Habéis completado el caso. Ya podéis devolver el dispositivo.</p>') +
          '<div class="pn-actions">' + (s.portable ? button("export-response","Descargar respuesta",true) : button("another","Empezar con otra pareja")) + '</div>');
        handle("export-response",async () => { const data = await LocalAPI.exportResponse(code); saveFile("respuesta-"+artifactName(s.id)+".json",JSON.stringify(data),"application/json"); });
        handle("another",async () => { localStorage.removeItem(key); await participant(code); });
      } else { throw new Error("El estado de la respuesta es desconocido. Vuelva a abrir la invitación."); }
      view.querySelector("h1")?.focus({preventScroll:true});
    }
    try {
      const initial = await send("");
      if (!view.isConnected) return;
      await show(initial);
      let hidden = false;
      const interrupt = () => {
        if (!view.isConnected || latest?.stage==="done" || hidden) return;
        hidden = true; send("interrupt").catch(()=>{});
      };
      const visibility = () => { if (document.hidden) interrupt(); else hidden = false; };
      document.addEventListener("visibilitychange",visibility); window.addEventListener("pagehide",interrupt);
      stop = () => { document.removeEventListener("visibilitychange",visibility); window.removeEventListener("pagehide",interrupt); };
    } catch(e) {
      if(!view.isConnected) return;
      view.innerHTML = frame("No se ha podido abrir la prueba",'<p>'+esc(errorMessage(e))+'</p>'+button("retry","Reintentar"));
      handle("retry",()=>participant(code));
    }
  }
  function roundHead(r, title, lead) {
    return '<header class="pn-head"><p class="pn-kicker">' + esc(r.title || "Prueba A/B") + '</p><h1>'+esc(title)+'</h1><p class="pn-lead">'+esc(lead)+'</p></header>';
  }
  const feedback = '<p data-id="feedback" role="status" aria-live="polite"></p>';
  const entries = r => Array.isArray(r.entries) ? r.entries : [];
  function counts(r,v) {
    const group = entries(r).filter(x=>x.variant===v);
    const valid = group.filter(x=>Number.isInteger(x.choice) && x.choice>=0 && x.choice<r.options.length && typeof x.reason==="string" && x.reason.trim());
    const timed = valid.filter(x=>!x.interrupted && num(x.decisionMs));
    return {assigned:group.length, valid:valid.length, correct:valid.filter(x=>x.choice===r.correct).length, medianDecisionMs:median(timed.map(x=>x.decisionMs)), timed:timed.length, interrupted:group.filter(x=>x.interrupted).length, incomplete:group.length-valid.length, motives:valid};
  }
  function navigation(r) {
    return '<div class="pn-actions">'+button("open-results","Ver informe")+button("correction","Corregir una escena")+'</div>';
  }
  function navigate(r, next) { return typeof Lab.go==="function" ? Lab.go(next.name,r) : next(r); }
  async function update(r, next) {
    await Lab.refresh(); return navigate(live(r),next);
  }
  function testing(r) {
    if(r.analysisOnly){Lab.renderCase(r);return;}
    const u = new URL(Lab.joinURL(r.joinCode),location.href);
    const connection=Lab.getConnection();
    const service=connection.bridge?'':connection.url;
    const hostname = service ? new URL(service, location.href).hostname.toLowerCase() : "";
    const loopback = hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || /^127\./.test(hostname);
    const shareLink = !!service && !loopback;
    let pendingTicket;
    const isOpen = r.status==="open", isClosed = r.status==="closed";
    const intro = isOpen ? "La ronda está abierta. Entregue una invitación a cada pareja." : isClosed ? "La recogida de respuestas ha terminado." : "Al abrir la ronda quedarán fijados las piezas, el caso y el criterio de corrección.";
    page(roundHead(r,"Prueba con parejas", intro) + '<section class="pn-box"><h2>'+(isOpen?"Invitar a una pareja":isClosed?"Ronda cerrada":"Abrir la ronda")+'</h2>'+
      (isOpen ? (shareLink ? '<p>Comparta el enlace de participación con las parejas que tengan acceso al servicio privado. También puede entregar una invitación por archivo.</p>' :
        '<p>En este dispositivo, abra la evaluación y ceda el equipo a la pareja. Para otro dispositivo, descargue una invitación distinta por pareja. Cada archivo contiene una sola pieza. Al terminar, incorpore su respuesta aquí.</p>') +
        '<div class="pn-actions"><a class="pn-button pn-primary" target="_blank" rel="noopener noreferrer" href="'+esc(u.href)+'">Abrir evaluación</a>'+
          (shareLink ? button("copy","Copiar enlace de participación") : "")+
          button("invite","Descargar invitación para otra pareja")+button("import","Incorporar respuesta")+'</div>'+
          (shareLink ? '<input readonly class="pn-url" aria-label="Enlace de participación" value="'+esc(u.href)+'">' : "")+
          '<input hidden type="file" data-id="response-file" accept=".json,application/json">' :
        isClosed ? '<p>Puede consultar el informe y preparar una nueva revisión.</p>' : '<p>Las parejas verán el caso después de consultar la pieza que les toque.</p>'+button("start","Abrir prueba con parejas",true))+
      '</section><section class="pn-box"><h2>Participación</h2>'+progress(r)+'<div class="pn-actions">'+button("sync","Actualizar recuentos")+(isOpen?button("end","Cerrar ronda"):"")+'</div></section>'+navigation(r)+feedback);
    handle("sync",()=>update(r,testing));
    handle("open-results",()=>update(r,results));
    handle("correction",()=>navigate(r,correct));
    handle("start",async()=>{await Lab.api(roundUrl(r)+"/open",{});await update(r,testing);});
    handle("end",async()=>{if(!window.confirm("¿Cerrar esta ronda? Las parejas pendientes ya no podrán entregar su respuesta."))return;await Lab.api(roundUrl(r)+"/close",{});await update(r,testing);});
    handle("copy",async()=>{try{await navigator.clipboard.writeText(u.href);message(id("feedback"),"Enlace copiado.");}catch{pane().querySelector(".pn-url").select();message(id("feedback"),"Enlace seleccionado para copiar.");}});
    handle("invite",async()=>{pendingTicket ||= Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");const out=service?await Lab.api(roundUrl(r)+"/invitation",{ticket:pendingTicket}):await LocalAPI.exportInvite(r.id); saveFile("invitacion-"+artifactName(out.code)+".json",JSON.stringify(out),"application/json");pendingTicket=null; await update(r,testing); message(id("feedback"),"Invitación preparada. En el otro dispositivo, abra la app y elija «Abrir invitación».");});
    handle("import",()=>id("response-file").click());
    id("response-file")?.addEventListener("change",async e=>{
      try{const file=e.target.files[0]; if(!file)return;if(file.size>1024*1024)throw new Error("El archivo de respuesta es demasiado grande."); const data=JSON.parse(await file.text()); const out=service?await Lab.api(roundUrl(r)+"/response",data):await LocalAPI.importResponse(r.id,data);await update(r,testing);message(id("feedback"),out.duplicate?"Esta respuesta ya estaba incorporada.":"Respuesta incorporada.");}
      catch(e){message(id("feedback"),errorMessage(e),true);}finally{e.target.value="";}
    });
  }
  function progress(r) {
    return '<div class="pn-counts">' + ["A","B"].map(v=>{const c=counts(r,v);return '<div><span>Versión '+v+'</span><strong>'+c.valid+' / '+c.assigned+'</strong><small>respuestas completas / parejas asignadas</small></div>';}).join("") + '</div>';
  }
  function evidence(r,v) {
    const c=counts(r,v), percent=c.valid?Math.round(100*c.correct/c.valid):null;
    return '<div class="pn-stat"><h3>Versión '+v+'</h3><div class="pn-big">'+(c.valid?c.correct+' / '+c.valid:"Pendiente")+'</div>'+
      (c.valid?'<p>'+percent+' % de aciertos entre las respuestas completas.</p>':'<p>Aún no hay respuestas completas.</p>')+
      '<dl class="pn-values"><dt>Parejas asignadas</dt><dd>'+c.assigned+'</dd><dt>Respuestas completas</dt><dd>'+c.valid+'</dd><dt>'+ (r.status==="closed"?"Sin completar al cierre":"Por completar") +'</dt><dd>'+c.incomplete+'</dd><dt>Con interrupciones</dt><dd>'+c.interrupted+'</dd><dt>Mediana de decisión</dt><dd>'+(c.medianDecisionMs==null?"Pendiente":nfmt(c.medianDecisionMs/1000,1)+" s")+'</dd></dl>'+
      '<small>Tiempo calculado con '+c.timed+' respuesta'+(c.timed===1?"":"s")+' completa'+(c.timed===1?"":"s")+' sin interrupciones.</small></div>';
  }
  function decision(r,j) {
    const A=counts(r,"A"), B=counts(r,"B");
    if(!A.valid && !B.valid && j?.result?.comparable) {
      const t=j.result.interval,offs=j.result.offsets||{A:0,B:0};
      if(acoustic(j.result)) return "Escuche A entre "+nfmt(t[0]+offs.A)+" y "+nfmt(t[1]+offs.A)+" s y B entre "+nfmt(t[0]+offs.B)+" y "+nfmt(t[1]+offs.B)+" s. Pruebe con parejas si el cambio de orden ayuda a tomar la decisión.";
      return "Revise el contenido de ambas piezas durante el tramo seleccionado y pruebe con parejas la instrucción que cambia.";
    }
    if (!A.valid || !B.valid) return "Recoger al menos una decisión completa por versión antes de elegir qué escena revisar.";
    const pa=A.correct/A.valid,pb=B.correct/B.valid;
    if(pa===pb) return "El porcentaje de aciertos coincide en esta ronda. Revise las justificaciones antes de decidir qué escena editar.";
    return "La versión "+(pa>pb?"A":"B")+" tuvo mayor proporción de aciertos en esta ronda. Revise qué dato citaron las parejas y contraste el cambio con un caso nuevo.";
  }
  function motiveTable(r){
    const rows = entries(r);
    if (!rows.length) return '<p>Todavía no hay decisiones registradas.</p>';
    return '<div class="pn-scroll"><table><thead><tr><th>Pareja</th><th>Versión</th><th>Elección y motivo</th><th>Exposición / decisión / motivo</th></tr></thead><tbody>'+
      rows.map((x,i)=>'<tr><th scope="row">'+(i+1)+'</th><td>'+esc(x.variant)+'</td><td>'+(Number.isInteger(x.choice)?'<strong>'+esc(r.options[x.choice])+'</strong>':'Elección pendiente')+
        (x.reason?'<p>'+esc(x.reason)+'</p>':'<p>Motivo pendiente</p>')+(x.label?'<small>'+esc(x.label)+'</small>':'')+'</td><td>'+[x.exposureMs,x.decisionMs,x.reasonMs].map(t=>num(t)?nfmt(t/1000,1)+" s":"—").join(" / ")+(x.interrupted?"<small>Interrupción registrada</small>":"")+'</td></tr>').join("")+'</tbody></table></div>';
  }
  // Manifest of the teaching example. Round fields and speech artifacts are checked independently.
  const demo = Object.freeze({
    job:"9fa76ea2551d13f5a518f60848457e7a",
    A:{text:"570e0d2ea8bbd41a1b7a936a5ddfe1d390d860e2d770367f735ee6aed79af8c3",wav:"fe0e73fef4d9667114fbb870b3d21ff0479930601b5fee388df7ba26327b9750",url:"./assets/demo-toma-A.wav"},
    B:{text:"4ca6ab52e2f7282aa62b63ac4189230096396689b1137f8ede877cc09895e840",wav:"b86c816b16b097576025df17d0c5a84eb015a03d092c98c094c604e40e752544",url:"./assets/demo-toma-B.wav"}
  });
  const sha256 = async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)), b=>b.toString(16).padStart(2,"0")).join("");
  const demoAudio = new Map(), pendingAudio = new Map();
  function builtInJob(j) {
    const m=j?.result?.metadata;
    return (j?.sourceRunId||j?.id)===demo.job && m?.runId===demo.job && ["A","B"].every(v=>m.inputs?.[v]?.type==="text" && m.inputs[v].sha256===demo[v].text && m.inputs[v].audioSHA256===demo[v].wav);
  }
  async function loadDemoAudio(r,j) {
    if(!builtInJob(j) || !crypto.subtle || demoAudio.has(r.id))return;
    if(pendingAudio.has(r.id))return pendingAudio.get(r.id);
    const task=(async()=>{
      const pairs=await Promise.all(["A","B"].map(async v=>{
        if(r[v]?.type!=="text" || await sha256(new TextEncoder().encode(r[v].text))!==demo[v].text) throw new Error("La pieza de la ronda no coincide con la locución.");
        const resp=await fetch(demo[v].url,{credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
        if(!resp.ok)throw new Error("No se pudo recuperar el audio de referencia.");
        const wav=await resp.arrayBuffer();
        if(await sha256(wav)!==demo[v].wav)throw new Error("La huella de la locución no coincide con la ejecución.");
        const src=await new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>no(Error("No se pudo leer la locución."));reader.readAsDataURL(new Blob([wav],{type:"audio/wav"}));});
        return [v,src];
      }));demoAudio.set(r.id,Object.fromEntries(pairs));
    })().finally(()=>pendingAudio.delete(r.id));
    pendingAudio.set(r.id,task);return task;
  }
  function acoustic(res) {
    const meta=res?.metadata, both=["A","B"].every(v=>Array.isArray(meta?.inputs?.[v]?.modalities)&&meta.inputs[v].modalities.some(x=>x==="solo canal acústico"));
    return both || meta?.profile==="acoustic";
  }
  function demoPlayers(r,j) {
    const src=demoAudio.get(r.id),res=j?.result;
    if(!builtInJob(j)||!src)return "";
    return '<div class="pn-audiobox"><h3>Escuchar las dos locuciones</h3><div class="pn-pair">'+["A","B"].map(v=>{const start=res.interval[0]+(res.offsets?.[v]||0);
      return '<div><strong>Versión '+v+'</strong><audio aria-label="Locución de referencia, versión '+v+'" controls preload="metadata" src="'+src[v]+'#t='+Math.max(0,start)+'"></audio></div>';
    }).join("")+'</div></div>';
  }
  function technicalSummary(res, j) {
    const m=res.metadata||{}, inputs=m.inputs||{};
    const field=(k,v)=>v===undefined||v===null||v==="" ? "" : '<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>';
    return '<details><summary>Ficha de la ejecución</summary><dl class="pn-values">'+
      field("Ejecución",j.sourceRunId||j.id)+field("Modelo y licencia",[m.model,m.license].filter(Boolean).join(" · "))+field("Revisión del código",m.code)+field("Revisión de los pesos",m.weights)+field("Superficie cortical",[m.mesh,num(m.vertices)?nfmt(m.vertices,0)+" vértices":"",num(m.nominalHz)?nfmt(m.nominalHz)+" Hz":""].filter(Boolean).join(" · "))+field("Cómputo",m.device)+field("Voz de referencia",["A","B"].some(v=>inputs[v]?.type==="text")?m.voice:null)+field("Alineación",res.aligned==="landmark"?"Al requisito":"Al inicio")+field("Convención temporal",m.lag)+
      ["A","B"].map(v=>{const inp=inputs[v]||{};return field("Pieza "+v,[inp.type,num(inp.duration)?nfmt(inp.duration,2)+" s":"",Array.isArray(inp.modalities)?inp.modalities.join(", "):""].filter(Boolean).join(" · "));}).join("")+
      '</dl><details><summary>Metadatos completos</summary><pre>'+esc(JSON.stringify(m,null,2))+'</pre></details></details>';
  }
  function figures(res, job, r) {
    const cols=["A","B","difference"];
    function figure(k) {
      const src=res.maps?.[k];
      const recognized = typeof src==="string" && /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/.test(src);
      if (!recognized) return "";
      const maximum=k==="difference"?res.scales?.difference:res.scales?.signal;
      const name=k==="difference"?"B − A":"Versión "+k;
      return '<figure><a href="'+src+'" download="mapa-'+esc(k)+'-'+artifactName(job.sourceRunId || job.id)+'.png" title="Descargar mapa con su escala"><img src="'+src+'" alt="Predicción cortical para '+name+', ambos hemisferios"></a><figcaption><strong>'+name+'</strong><br>Escala de −'+nfmt(maximum,4)+' a +'+nfmt(maximum,4)+' · Media '+nfmt(res.numeric?.[k],4)+'<br>'+nfmt(res.interval?.[0])+'–'+nfmt(res.interval?.[1])+' s · unidades relativas del modelo</figcaption></figure>';
    }
    const visual = res.metadata?.profile==="audiovisual";
    const profile=acoustic(res) ? '<p class="pn-profile"><strong>Modelo con solo canal acústico.</strong> '+(["A","B"].every(v=>res.metadata?.inputs?.[v]?.type==="text")?"TRIBE v2 procesó una locución de referencia de cada texto. ":"")+'La interpretación se limita al sonido de ambas piezas.</p>' : visual ? '<p class="pn-profile"><strong>Modelo audiovisual sin extractor lingüístico.</strong> '+["A","B"].map(v=>"Versión "+v+": "+esc((res.metadata.inputs?.[v]?.modalities||[]).join(", "))).join(". ")+'.</p>' : "";
    return '<h3>Predicción de señal BOLD para el sujeto medio</h3>'+profile+'<div class="pn-figures">'+cols.map(figure).join("")+'</div>'+demoPlayers(r,job)+'<p>La señal BOLD está relacionada con los cambios de oxigenación de la sangre. Estos mapas son predicciones de TRIBE v2.</p><p>'+esc(res.summary)+'</p>'+
      '<p>En B − A, un valor positivo indica una predicción mayor en B. Ventana de '+nfmt(res.interval?.[0])+' a '+nfmt(res.interval?.[1])+' s. '+nfmt(res.matched,0)+' tiempos emparejados. Sin correspondencia en A: '+nfmt(res.excluded?.A,0)+'. En B: '+nfmt(res.excluded?.B,0)+'.</p>'+
      '<dl class="pn-values"><dt>Fragmento A</dt><dd>'+esc(res.excerpts?.A||"Consulte la pieza en el tramo indicado.")+'</dd><dt>Fragmento B</dt><dd>'+esc(res.excerpts?.B||"Consulte la pieza en el tramo indicado.")+'</dd></dl>'+
      '<p><strong>Pregunta editorial.</strong> ¿Qué instrucción o cambio de escena explica que merezca la pena volver a probar este tramo?</p>'+distances(res.distance)+
      technicalSummary(res,job);
  }
  function distances(rows) {
    if(!Array.isArray(rows) || !rows.length)return "";
    const data=rows.filter(x=>num(x.time)&&num(x.value));if(!data.length)return "";
    const width=640,height=88, min=data[0].time,max=data[data.length-1].time, high=data.reduce((v,p)=>Math.max(v,p.value),0);
    const pts=data.map(p=>[4+(p.time-min)/(max-min||1)*(width-8),height-4-p.value/(high||1)*(height-10)].join(",")).join(" ");
    return '<h3>Cuánto difieren los patrones predichos</h3><svg class="pn-curve" role="img" aria-label="Raíz de la diferencia cuadrática media entre patrones. Valores en la tabla." viewBox="0 0 '+width+' '+height+'" preserveAspectRatio="none"><polyline points="'+pts+'" fill="none" stroke="#424c79" stroke-width="2"/></svg><div class="pn-axis"><span>'+nfmt(min)+' s</span><span>'+nfmt(max)+' s</span></div><details><summary>Ver tiempos y distancias</summary><div class="pn-scroll"><table><thead><tr><th>Tiempo (s)</th><th>Distancia RMS (unidades relativas)</th></tr></thead><tbody>'+data.map(x=>'<tr><td>'+nfmt(x.time,2)+'</td><td>'+nfmt(x.value,5)+'</td></tr>').join("")+'</tbody></table></div></details>';
  }
  function inferenceBox(r,j) {
    const m=Lab.state.motor||{}, res=j?.result;
    if(j?.status==="done" && res) return figures(res,j,r);
    let status = j?.message || (local() ? "Aún no hay mapas calculados para esta ronda." : m.message || "El motor está pendiente de conexión.");
    if (m.enabled && !j) status="El motor está disponible. Compare las dos piezas para generar los mapas.";
    return '<div class="pn-notice"><strong>'+esc(status)+'</strong><p>El informe del taller puede consultarse con las respuestas disponibles.</p></div>';
  }
  function editorialReading(r,j) {
    const A=counts(r,"A"),B=counts(r,"B");
    const res=j?.status==="done" ? j.result : null;
    const out=[];
    const answered = A.valid+B.valid;
    if(answered){
      const recorded=["A","B"].map(v=>{const c=v==="A"?A:B;return c.valid?("En "+v+", "+c.correct+" de "+c.valid+" parejas eligieron «"+r.options[r.correct]+"»."):("En "+v+" aún falta una respuesta completa.");}).join(" ");
      out.push("<p>"+esc(recorded)+"</p>");
      const incorrect = [...A.motives,...B.motives].filter(x=>x.choice!==r.correct);
      if(incorrect.length) {
        const counter=new Map();
        for(const x of incorrect)counter.set(x.choice,(counter.get(x.choice)||0)+1);
        const top=[...counter].sort((a,b)=>b[1]-a[1]);
        const repeated=top.filter(x=>x[1]===top[0][1]);
        const finding=repeated.map(([choice,ct])=>"«"+r.options[choice]+"» ("+ct+" de "+incorrect.length+")").join(", ");
        out.push("<p><strong>Elecciones que conviene revisar.</strong> "+esc(finding)+". Consulte sus motivos para conocer el dato que utilizaron.</p>");
      }
    }
    const start=res?.interval?.[0],end=res?.interval?.[1];
    if(res?.comparable && num(start) && num(end)){
      const range=(res.distance||[]).filter(p=>num(p.time)&&num(p.value)&&p.time>=start&&p.time<end);
      if(range.length){
        const peak=range.reduce((a,b)=>b.value>a.value?b:a);
        const line=peak.value===0?"Los patrones coinciden en los "+range.length+" tiempos emparejados de esta ventana.":"Dentro de la ventana seleccionada, la mayor distancia entre patrones se sitúa en "+nfmt(peak.time,2)+" s (RMS "+nfmt(peak.value,5)+").";
        out.push("<p><strong>Tramo de la predicción.</strong> "+esc(line)+" Revise la instrucción y el contexto de ambas piezas en ese instante.</p>");
      }
    }
    out.push("<p><strong>Hipótesis para la siguiente edición.</strong> "+esc(r.hypothesis || "El cambio de escena podría ayudar al cliente a identificar el requisito.")+"</p>");
    return out.join("");
  }
  function reportText(r,j) {
    const changed = r.change || "Cambio pendiente de definir", focus = r.anchor || "la escena en que aparece el requisito";
    const text = suggested.get(r.id);
    const cortical = '<section class="pn-cortical"><h2>¿Dónde difieren las predicciones?</h2>'+inferenceBox(r,j)+'</section>';
    const actual = entries(r).length>0;
    const workshop = '<section><h2>¿Qué ocurrió en el taller?</h2>'+(actual?'<div class="pn-pair">'+evidence(r,"A")+evidence(r,"B")+'</div><h3>Decisiones de las parejas</h3>'+'<div data-motives>'+motiveTable(r)+'</div>':'<p>La ronda todavía no tiene respuestas de parejas.</p>')+'</section>';
    const hasMaps=j?.status==="done" && j.result;
    return (hasMaps?cortical:"")+'<section><h2>¿Qué cambiamos?</h2><dl class="pn-values"><dt>Decisión del cliente</dt><dd>'+esc(r.objective)+'</dd><dt>Cambio entre las piezas</dt><dd>'+esc(changed)+'</dd><dt>Hipótesis editorial</dt><dd>'+esc(r.hypothesis)+'</dd><dt>Métrica principal</dt><dd>'+esc(r.metric)+'</dd><dt>Caso de transferencia</dt><dd>'+esc(r.question)+'</dd><dt>Respuesta prevista</dt><dd>'+esc(r.options[r.correct]||"Caso pendiente")+'</dd><dt>Criterio para el motivo</dt><dd>'+esc(r.criterion)+'</dd></dl>'+
      (r.parentId?'<p>Revisión de la ronda '+esc(r.parentId)+'. Motivo del cambio: '+esc(r.revisionReason)+'. Respuesta esperada: '+esc(r.expected)+'.</p>':'')+'</section>'+
      workshop+(hasMaps?"":cortical)+
      '<section><h2>¿Qué significa para la pieza?</h2>'+editorialReading(r,j)+'<p>'+esc(decision(r,j))+'</p><p><strong>Tramo que revisar.</strong> '+esc(focus)+'.</p><p><strong>Siguiente prueba.</strong> Mantenga la decisión objetivo, corrija una escena y pida a otras parejas que apliquen el requisito en un caso nuevo.</p>'+
      (text?'<h3>Borrador editorial asistido por IA</h3><p class="pn-verbatim">'+esc(text)+'</p>':'')+'</section>'+
      '<footer>'+(r.fictional||r.example?'Material ficticio del taller · ':'')+'Ronda '+esc(r.id)+' · '+esc(r.status==="closed"?"Cerrada":r.status==="open"?"Abierta":"Preparada")+' · '+esc(r.A.type)+' / '+esc(r.B.type)+'. Las decisiones y los motivos proceden de las parejas. Los valores corticales, si están disponibles, proceden del modelo.</footer>';
  }
  const exportCss = 'html{color:#1d1d1f;background:white;font:16px/1.5 system-ui,sans-serif}body{max-width:980px;margin:40px auto;padding:0 24px}h1{font-size:38px;line-height:1.04}h2{font-size:24px;margin-top:1.5em}h3{font-size:18px}section{border-top:1px solid #ddd;margin-top:22px;padding-top:8px}dt,strong,summary{font-weight:bold}dd{margin:0 0 .55em}.pn-pair,.pn-figures{display:flex;flex-wrap:wrap;gap:12px}.pn-stat,figure{flex:1;min-width:190px;padding:12px;margin:0;border:1px solid #ccc;border-radius:12px}.pn-big{font-size:28px}.pn-figures img,.pn-curve{width:100%;height:auto}audio{width:100%;max-width:380px;display:block}.pn-curve{height:88px}.pn-axis{display:flex;justify-content:space-between}table{width:100%;border-collapse:collapse;font-size:.88rem}td,th{padding:7px;text-align:left;border-bottom:1px solid #ddd;vertical-align:top}p,td,dd,pre{overflow-wrap:anywhere;white-space:pre-wrap}td p{margin:4px 0}td small{display:block}footer,small{font-size:.83rem;color:#48484b}footer{margin-top:24px}figure,tr,.pn-stat{break-inside:avoid}h2,h3{break-after:avoid}@page{margin:15mm}@media print{body{margin:0;padding:0}details:not([open])>summary{display:none}details[open]>summary{display:block;font-weight:bold}}';
  function exportDoc(r,j) {
    const title="Informe de neuromarketing de contenidos";
    const summary='<header><p>Leroy Merlin Lab Neuro N</p><h1>'+title+'</h1><h2>'+esc(r.title)+'</h2><p>'+esc(r.objective)+'</p><p><strong>Decisión práctica.</strong> '+esc(decision(r,j))+'</p><small>Exportación del '+esc(new Date().toLocaleString("es-ES"))+'</small></header>';
    let body = reportText(r,j) + '<section><h2>Material de la ronda</h2>'+["A","B"].map(v=>{const p=r[v];return '<h3>Versión '+v+'</h3>'+(p.type==="text"?pieceView(p,"Versión "+v):'<p>'+esc(p.name||"Archivo multimedia")+' · '+esc(p.mime||p.type)+(num(p.duration)?" · "+nfmt(p.duration)+" s":"")+'</p>');}).join("")+'</section>';
    body = body.replaceAll("<details><summary>Ficha","<details open><summary>Ficha");
    /* Numeric time series remain expandable in the standalone file. */
    return '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+' · '+esc(r.title)+'</title><style>'+exportCss+'</style><body>'+summary+body+'</body></html>';
  }
  async function printDoc(r,j) {
    const frame=document.createElement("iframe"); frame.title="Informe para imprimir";frame.className="pn-printframe";
    const loaded=new Promise(resolve=>frame.onload=resolve); frame.srcdoc=exportDoc(r,j);document.body.append(frame);await loaded;
    await Promise.all([...frame.contentDocument.images].map(img=>img.decode?.().catch(()=>{})));
    frame.contentWindow.focus(); frame.contentWindow.print();setTimeout(()=>frame.remove(),120000);
  }
  function colabTools() {
    if(!local() || typeof window.LocalAPI?.exportAnalysisInput !== "function") return "";
    const path = location.pathname.split("/").filter(Boolean)[0];
    const account = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i)?.[1];
    const notebook = account && path && /^[a-z0-9_-]+$/i.test(path) ?
      'https://colab.research.google.com/github/'+account+'/'+path+'/blob/main/motor_colab.ipynb' : null;
    const link=notebook ? '<a class="pn-button" target="_blank" rel="noopener noreferrer" href="'+notebook+'">Abrir cuaderno en Colab</a>' : '<a class="pn-button" download="motor_colab.ipynb" href="./motor_colab.ipynb">Descargar cuaderno de Colab</a>';
    return '<section class="pn-box"><h2>Analizar las piezas en Colab</h2><p>Descargue las piezas, ejecute el cuaderno en su sesión privada con GPU e importe el archivo de mapas. Las huellas del contenido permiten comprobar que el resultado corresponde a esta ronda.</p><div class="pn-actions">'+button("colab-export","Descargar piezas para Colab",true)+link+button("colab-import","Importar mapas de Colab")+'</div><input hidden type="file" data-id="colab-file" accept=".json,application/json"><p data-id="colab-feedback" role="status"></p></section>';
  }
  function bindColab(r, receive) {
    handle("colab-export",async()=>{const out=await LocalAPI.exportAnalysisInput(r.id); saveFile("piezas-colab-"+artifactName(r.id)+".json",JSON.stringify(out),"application/json");message(id("colab-feedback"),"Piezas descargadas. Cargue este archivo cuando se lo pida el cuaderno.");});
    handle("mac-export",async()=>{const out=await LocalAPI.exportAnalysisInput(r.id);saveFile("piezas-mac-"+artifactName(r.id)+".json",JSON.stringify(out),"application/json");message(id("mac-file-feedback"),"Piezas descargadas. Abra el motor local y seleccione este archivo.");});
    handle("mac-import",()=>id("colab-file").click());
    handle("colab-import",()=>id("colab-file").click());
    id("colab-file")?.addEventListener("change",async e=>{
      const file=e.target.files[0]; if(!file)return;
      const submit=id("colab-import");submit.disabled=true;
      try{if(file.size>100*1024*1024)throw new Error("El archivo supera el límite de 100 MiB.");message(id("colab-feedback"),"Comprobando las piezas y los mapas…");const out=await LocalAPI.importAnalysis(r.id,JSON.parse(await file.text()));await Lab.refresh();await receive(out);}
      catch(error){message(id("colab-feedback"),errorMessage(error),true);message(id("mac-file-feedback"),errorMessage(error),true);}finally{e.target.value="";if(submit.isConnected)submit.disabled=false;}
    });
  }
  function viewer(r,j) {
    if(j?.status!=="done" || !j.result)return "";
    const res=j.result, start=res.interval?.[0]??0,end=res.interval?.[1]??1;
    let savedViews="";
    const views=Array.isArray(j.portableViews)?j.portableViews:[];
    if(j.portable && views.length>1){
      const names={lateral:"Lateral",medial:"Medial",dorsal:"Superior",ventral:"Inferior"};
      savedViews='<div class="pn-box"><form class="pn-viewform" data-id="snapshot"><label>Vistas guardadas en la ejecución<select name="snapshot">'+views.map((v,i)=>'<option value="'+esc(Number.isInteger(v.index)?v.index:i)+'"'+((j.snapshot??0)===(v.index??i)?" selected":"")+'>'+esc((names[v.view]||v.view||"Mapa")+" · "+nfmt(v.interval?.[0])+"–"+nfmt(v.interval?.[1])+" s · "+(v.aligned==="landmark"?"al requisito":"al inicio")+(v.angle?" · giro "+v.angle+"°":""))+'</option>').join("")+'</select></label><button type="submit" class="pn-button">Abrir vista</button></form></div>';
    }
    if(j.portable && !j.interactive)return savedViews;
    const landmarkValue=v=>r.landmarks?.[v]??(res.aligned==="landmark"?res.offsets?.[v]:builtInJob(j)?res.metadata.inputs[v].blocks?.find(x=>x.text.split("\n")[0]==="Requisito")?.start:"");
    const span=res.extent||[start,end];
    const slider=span.every(num)&&span[1]>span[0]?'<label class="pn-scrub">Desplazar el tramo<span data-tramo>'+nfmt(start)+'–'+nfmt(end)+' s</span><input aria-label="Desplazar el tramo de comparación" type="range" min="'+esc(span[0])+'" max="'+esc(Math.max(span[0],span[1]-(end-start)))+'" value="'+esc(start)+'" step="1" data-scrub></label>':"";
    return savedViews+'<details class="pn-box"><summary>Explorar otros tramos y vistas</summary><form data-id="viewform" class="pn-viewform">'+slider+
      '<label>Desde (s)<input name="start" type="number" step="any" value="'+esc(start)+'" required></label><label>Hasta (s)<input name="end" type="number" step="any" value="'+esc(end)+'" required></label>'+
      '<label>Giro (°)<input name="angle" type="number" step="1" min="-180" max="180" value="'+esc(res.angle||0)+'"></label>'+
      '<label>Hito A (s)<input name="a" type="number" step="any" min="0" placeholder="Opcional" value="'+esc(landmarkValue("A")??"")+'"></label><label>Hito B (s)<input name="b" type="number" step="any" min="0" placeholder="Opcional" value="'+esc(landmarkValue("B")??"")+'"></label>'+
      '<label>Alineación<select name="align"><option value="start">Al inicio</option><option value="landmark"'+(res.aligned==="landmark"?" selected":"")+'>Al requisito</option></select></label>'+
      '<label>Vista cortical<select name="view">'+[["lateral","Lateral"],["medial","Medial"],["dorsal","Superior"],["ventral","Inferior"]].map(([value,label])=>'<option value="'+value+'"'+((j.view||res.view)===value?" selected":"")+'>'+label+'</option>').join("")+'</select></label>'+
      '<button class="pn-button" type="submit">Aplicar ventana</button></form></details>';
  }
  function material(r,j) {
    const start=j?.result?.interval?.[0], offsets=j?.result?.offsets||{};
    return '<details class="pn-box"><summary>Volver a las piezas y a la escena</summary><p>'+esc(r.anchor||"Revise las dos versiones antes de decidir qué escena corregir.")+'</p><div class="pn-pair">'+["A","B"].map(v=>'<div class="pn-inspect"><h3>Versión '+v+'</h3>'+pieceView(r[v],"Versión "+v,num(start)?start+(offsets[v]||0):null)+'</div>').join("")+'</div></details>';
  }
  function blindReview(r) {
    const motives=entries(r).filter(x=>x.reason);
    if(!motives.length) return "";
    const customLabels = !(r.criterion+" "+r.options[r.correct]).toLowerCase().includes("toma") ? ["Aplica el criterio","Confunde el criterio","Otro motivo","Ambiguo"] : labels;
    return '<details class="pn-box"><summary>Revisar los motivos a ciegas</summary><p>Valore cada motivo según este criterio: '+esc(r.criterion)+'. En esta revisión se ocultan la versión y la elección.</p><div class="pn-review">'+
      motives.slice().sort((a,b)=>String(a.id).localeCompare(String(b.id))).map(x=>'<div data-entry="'+esc(x.id)+'"><blockquote>'+esc(x.reason)+'</blockquote><label>Etiqueta<select data-label><option value="">Sin revisar</option>'+[...new Set([...customLabels,...(x.label?[x.label]:[])])].map(t=>'<option'+(x.label===t?" selected":"")+'>'+esc(t)+'</option>').join("")+'</select></label><div class="pn-actions"><button type="button" class="pn-button" data-keep>Guardar etiqueta</button>'+
      (customLabels===labels && window.Settings?.hasDecisions?.()?'<button type="button" class="pn-button" data-suggest>Proponer con Decisions</button>':'')+'</div><small role="status" data-review-status></small></div>').join("")+'</div></details>';
  }
  function bindReview(r) {
    pane().querySelectorAll("[data-entry]").forEach(card=>{
      const entry=entries(r).find(x=>String(x.id)===card.dataset.entry), select=card.querySelector("[data-label]");
      card.querySelector("[data-keep]").onclick=async e=>{
        const trigger=e.currentTarget;trigger.disabled=true;
        try{await Lab.api(roundUrl(r)+"/label",{entryId:entry.id,label:select.value});await Lab.refresh();entry.label=select.value;
          const motives=id("report")?.querySelector("[data-motives]");if(motives)motives.innerHTML=motiveTable(r);
          message(card.querySelector("[data-review-status]"),"Etiqueta guardada.");}
        catch(e){message(card.querySelector("[data-review-status]"),errorMessage(e),true);}finally{trigger.disabled=false;}
      };
      const btn=card.querySelector("[data-suggest]");if(btn)btn.onclick=async()=>{
        btn.disabled=true;try{const suggestion=await Settings.label(entry.reason);if(!suggestion)return;const found=[...select.options].find(x=>x.value.toLowerCase()===suggestion.toLowerCase());if(found)select.value=found.value;message(card.querySelector("[data-review-status]"),"Propuesta pendiente de su revisión.");}catch(e){message(card.querySelector("[data-review-status]"),errorMessage(e),true);}finally{btn.disabled=false;}
      };
    });
  }
  async function results(r, suppliedJob) {
    let j=suppliedJob||jobs.get(r.id);
    if(r.analysisId && j?.id!==r.analysisId)j=null;
    let jobId=r.analysisId||j?.id;
    const token=page(roundHead(r,"Informe de neuromarketing de contenidos",r.objective||r.title));
    function paint() {
      if(!token.isConnected)return;
      const hasMaps=j?.status==="done" && j.result;
      const decisionBox='<div class="pn-decision"><strong>Decisión práctica</strong><p>'+esc(decision(r,j))+'</p></div>';
      const exportButtons='<div class="pn-actions">'+button("download","Descargar informe HTML",true)+button("pdf","Imprimir o guardar PDF")+button("sync","Actualizar datos")+'</div>';
      token.classList.toggle("pn-mapreport",!!hasMaps);
      const review='<article data-id="report" class="pn-report">'+reportText(r,j)+'</article>';
      const needsEngine=!jobId || (j && !["running","queued","done"].includes(j.status));
      const cloudSlot=local() && needsEngine && window.NeuroCloud ? '<div data-id="cloud"></div>' : '';
      const engineButton=needsEngine && Lab.state.motor?.enabled ? button("analyze",Lab.getConnection().bridge?"Calcular en este Mac":"Calcular con TRIBE v2",true) :
        needsEngine && Lab.canConnectMac?.() ? button("pair","Conectar este Mac y calcular") : '';
      const macFiles=local() && Lab.canConnectMac?.() && needsEngine ?
        '<details class="pn-box" data-id="mac-files" '+(Lab.macFileSuggested?.()?'open':'')+'><summary>Usar el Mac por archivo</summary><p>Abra el lanzador del taller en este Mac. Descargue sus dos piezas y abra el motor local en otra pestaña. Seleccione allí el archivo y calcule los mapas. Al volver, impórtelos en esta misma ronda.</p><div class="pn-actions">'+button("mac-export","Descargar mis piezas")+'<a class="pn-button" href="'+esc(Lab.macFileURL())+'" target="_blank" rel="noopener noreferrer">Abrir el motor local</a>'+button("mac-import","Importar mis mapas")+'</div><p data-id="mac-file-feedback" role="status"></p></details>':'';
      const engineActions=(engineButton||cloudSlot)?'<section class="pn-box"><h2>Calcular los mapas de esta prueba</h2>'+cloudSlot+'<div class="pn-actions">'+engineButton+'</div><p data-id="engine-feedback" role="status"></p></section>':'';
      const colab=colabTools();
      token.innerHTML=roundHead(r,"Informe de neuromarketing de contenidos",r.objective||r.title)+engineActions+macFiles+(needsEngine?colab:'')+(hasMaps?review+decisionBox+exportButtons:decisionBox+exportButtons+review)+(hasMaps?'':viewer(r,j))+(needsEngine?'':colab)+material(r,j)+blindReview(r)+
        '<div class="pn-actions">'+button("testing","Ver prueba con parejas")+button("correction","Corregir una escena")+
        (window.Settings?.improveReport?button("ai","Redactar interpretación con IA"):"")+'</div>'+feedback;
      if(hasMaps){
        const mapRow=id("report").querySelector(".pn-figures");
        if(mapRow)mapRow.insertAdjacentHTML("afterend",viewer(r,j));
      }
      handle("sync",()=>update(r,results));
      handle("download",()=>saveFile("informe-"+artifactName(r.id)+".html",exportDoc(r,j),"text/html;charset=utf-8"));
      handle("pdf",()=>printDoc(r,j));
      handle("testing",()=>navigate(r,testing));
      handle("correction",()=>navigate(r,correct));
      handle("analyze",async()=>{try{j=await Lab.api(roundUrl(r)+"/analysis",{});jobId=j.id;jobs.set(r.id,j);await update(r,results);}catch(error){message(id("engine-feedback"),errorMessage(error),true);}});
      handle("pair",async()=>{try{message(id("engine-feedback"),"Buscando el motor en este Mac…");await Lab.connectMac({analyze:true});}catch(error){message(id("engine-feedback"),errorMessage(error),true);const box=id("mac-files");if(box && Lab.macFileSuggested?.())box.open=true;}});
      handle("ai",async()=>{
        if(window.Settings?.ready && !Settings.ready()){Settings.open();return;}
        const filter=c=>({assigned:c.assigned,valid:c.valid,correct:c.correct,medianDecisionMs:c.medianDecisionMs});
        const dist=j?.result?.distance||[];const mean=dist.length?dist.reduce((s,x)=>s+x.value,0)/dist.length:null;
        const ev={objective:r.objective,change:r.change,question:r.question,hypothesis:r.hypothesis,metric:r.metric,counts:{A:filter(counts(r,"A")),B:filter(counts(r,"B"))},cortical:{available:j?.status==="done",interval:j?.result?.interval||null,distance:mean}};
        const text=await Settings.improveReport(ev);if(text){suggested.set(r.id,text);paint();message(id("feedback"),"Borrador incorporado al informe. Puede guardarlo con «Descargar informe HTML».");}
      });
      const receive=async out=>{
        if(!token.isConnected)return;
        j=out;jobId=out.id;jobs.set(r.id,j);await Lab.refresh();r=live(r);await loadDemoAudio(r,j);
        if(!token.isConnected)return;
        paint();Lab.toast("Mapas incorporados al informe de esta ronda.");
      };
      bindColab(r,receive);
      const slot=id("cloud");
      if(slot){
        const feedback=(value,failed=false)=>message(slot.parentNode?.querySelector('[data-id="engine-feedback"]'),value,failed);
        Promise.resolve().then(()=>window.NeuroCloud.mount(slot,r,{receive,feedback})).catch(error=>feedback(errorMessage(error),true));
      }
      const snaps=id("snapshot");if(snaps)snaps.onsubmit=async e=>{e.preventDefault();const ix=Number(new FormData(snaps).get("snapshot"));const btn=snaps.querySelector("button");btn.disabled=true;try{const next=await Lab.api("/api/analysis/"+enc(jobId)+"?snapshot="+ix);if(!token.isConnected)return;j=next;j.snapshot=ix;jobs.set(r.id,j);paint();}catch(err){message(id("feedback"),errorMessage(err),true);}finally{btn.disabled=false;}};
      const f=id("viewform");
      if(f){
        const slider=f.querySelector("[data-scrub]"),lo=f.elements.start,hi=f.elements.end;
        if(slider){
          const describe=()=>{f.querySelector("[data-tramo]").textContent=nfmt(+lo.value)+"–"+nfmt(+hi.value)+" s";slider.setAttribute("aria-valuetext",f.querySelector("[data-tramo]").textContent);};
          slider.oninput=()=>{const length=Math.max(1,+hi.value-(+lo.value));lo.value=slider.value;hi.value=+slider.value+length;describe();};
          lo.oninput=hi.oninput=()=>{const length=Math.max(0,+hi.value-(+lo.value));slider.max=Math.max(+slider.min,(j.result.extent||j.result.interval)[1]-length);slider.value=lo.value;describe();};
        }
      }
      if(f)f.onsubmit=async e=>{
        e.preventDefault();const query=new URLSearchParams(new FormData(f)),send=f.querySelector("button");for(const key of ["a","b"])if(!query.get(key))query.delete(key);
        if(Number(query.get("end"))<=Number(query.get("start"))){message(id("feedback"),"El final del tramo debe ser posterior al inicio.",true);return;}
        send.disabled=true;try{const next=await Lab.api("/api/analysis/"+enc(jobId)+"?"+query);if(!token.isConnected)return;j=next;j.view=query.get("view");jobs.set(r.id,j);paint();id("report").querySelector("figure")?.scrollIntoView({block:"center"});}
        catch(e){message(id("feedback"),errorMessage(e),true);}finally{send.disabled=false;}
      };
      setClips();bindReview(r);
    }
    if(builtInJob(j)){try{await loadDemoAudio(r,j);}catch(e){if(token.isConnected)Lab.toast?.(errorMessage(e));}}
    if(!token.isConnected)return;
    paint();
    if(!jobId)return;
    let timer;
    stop=()=>clearTimeout(timer);
    async function poll() {
      if(!token.isConnected)return;
      try{const next=await Lab.api("/api/analysis/"+enc(jobId));if(!token.isConnected)return;j=next;jobs.set(r.id,j);try{await loadDemoAudio(r,j);}catch(err){if(token.isConnected)Lab.toast?.(errorMessage(err));}if(!token.isConnected)return;paint();if(["running","queued"].includes(j.status))timer=setTimeout(poll,2600);}
      catch(e){if(token.isConnected)message(id("feedback"),errorMessage(e),true);}
    }
    if(!j || j.status==="running" || j.status==="queued" || jobId.startsWith("mac-")) await poll();
  }
  function correct(r) {
    const closed=r.status==="closed";
    page(roundHead(r,"Corregir una escena",closed?"Prepare una revisión con una sola modificación. La ronda original seguirá disponible.":r.status==="draft"?"Para corregir una escena a partir de las decisiones observadas, abra primero la prueba con parejas.":"Cierre la ronda para fijar sus resultados antes de preparar la revisión.")+
      '<section class="pn-box"><h2>Qué probar a continuación</h2><p>'+esc(decision(r))+'</p><dl class="pn-values"><dt>Cambio evaluado</dt><dd>'+esc(r.change)+'</dd><dt>Escena señalada</dt><dd>'+esc(r.anchor||"Por seleccionar al preparar la revisión.")+'</dd></dl><div class="pn-actions">'+
      (closed?button("edit","Preparar versión corregida",true):r.status==="draft"?button("begin","Ir a la prueba con parejas",true):button("close","Cerrar ronda y preparar revisión",true))+button("results","Volver al informe")+'</div></section>'+material(r,jobs.get(r.id))+feedback);
    handle("begin",()=>navigate(r,testing));handle("edit",()=>Lab.renderPrepare(r));handle("results",()=>navigate(r,results));
    handle("close",async()=>{if(!window.confirm("¿Cerrar esta ronda y preparar una nueva revisión?"))return;await Lab.api(roundUrl(r)+"/close",{});await Lab.refresh();Lab.renderPrepare(live(r));});setClips();
  }
  return {participant, testing, results, correct};
})();
