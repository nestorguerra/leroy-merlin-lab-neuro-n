/* Cálculo docente en un endpoint publicado por el propietario del taller.
   El motor recibe las dos piezas únicamente tras confirmar su destino. */
(() => {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const protocol = 'neuro-n-cloud-v1';
  const probes = new Map();
  const starts = new Map();
  const queues = new Map();
  const resultLimit = 100 * 1024 * 1024;
  let configuration;

  function endpoint(value) {
    const url = new URL(value.url);
    const loopback = ['localhost','127.0.0.1','[::1]'];
    const localTest = loopback.includes(location.hostname) && loopback.includes(url.hostname) && url.protocol === 'http:';
    if ((!localTest && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
      throw new Error('Dirección de motor web inválida.');
    }
    return {url:url.href.replace(/\/+$/, ''), label:String(value.label || url.host)};
  }

  async function json(url, {capability, data, timeout=10000, maxBytes=65536}={}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),timeout);
    const headers = {Accept:'application/json'};
    if (capability) headers.Authorization = 'Bearer '+capability;
    if (data) headers['Content-Type'] = 'application/json';
    try {
      const response = await fetch(url,{method:data?'POST':'GET',headers,body:data?JSON.stringify(data):undefined,
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:controller.signal});
      if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        const error = new Error(typeof problem.error === 'string' ? problem.error.slice(0,350) : 'El motor ha respondido con HTTP '+response.status+'.');
        error.status = response.status;
        throw error;
      }
      if (Number(response.headers.get('Content-Length')) > maxBytes) throw new Error('La respuesta del motor supera el tamaño admitido.');
      const bytes = await response.blob();
      if (bytes.size > maxBytes) throw new Error('La respuesta del motor supera el tamaño admitido.');
      return JSON.parse(await bytes.text());
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('El motor web tarda en responder. Puede volver a comprobarlo.');
      if (error instanceof TypeError) throw new Error('No se pudo conectar con el motor web.');
      throw error;
    } finally { clearTimeout(timer); }
  }

  function endpoints(refresh=false) {
    if (!configuration || refresh) configuration = json(new URL('nube-config.json',base)).then(value => {
      if (value.version !== 1 || !Array.isArray(value.endpoints)) throw new Error('Configuración del motor web inválida.');
      return value.endpoints.map(endpoint);
    }).catch(error => {configuration=undefined;throw error;});
    return configuration;
  }

  function probe(service, refresh) {
    const cached = probes.get(service.url);
    if (!refresh && cached && cached.until > Date.now()) return cached.promise;
    const promise = json(service.url+'/api/cloud/status',{timeout:refresh?70000:11000}).then(info => {
      if (info.protocol !== protocol || info.model !== 'facebook/tribev2' || typeof info.enabled !== 'boolean') {
        throw new Error('El servicio no ha confirmado el protocolo TRIBE v2 del taller.');
      }
      if (!info.enabled) {
        const error=new Error(info.message || 'El motor web espera una GPU.');
        error.colabOffline=info.engine==='colab';
        throw error;
      }
      return {...service, ...{profile:info.profile,limits:info.limits || {},modalities:info.modalities || ['text','audio','video']}};
    });
    probes.set(service.url,{until:Date.now()+20000,promise});
    return promise;
  }

  async function status({refresh=false, bound, round}={}) {
    const all = await endpoints(refresh);
    const candidates = bound ? all.filter(service => service.url === bound) : all;
    if (!candidates.length) return {enabled:false,message:bound ? 'El motor que recibió esta ronda ya no figura en la configuración.' : 'El taller aún no tiene un motor web conectado.'};
    try {
      // A paused or cold standby must not block a healthy service.
      const service = await Promise.any(candidates.map(async candidate => {
        const ready = await probe(candidate,refresh);
        if (round) checkPieces(round,ready);
        return ready;
      }));
      return {enabled:true,service};
    } catch (failure) {
      return {enabled:false,colabOffline:failure.errors.some(error=>error.colabOffline),message:candidates.map((c,i) => c.label+' · '+failure.errors[i].message).join(' · ')};
    }
  }

  function checkPieces(round,service) {
    const {maxBytes,maxSeconds,maxText} = service.limits;
    for (const key of ['A','B']) {
      const p=round[key];
      if (!service.modalities.includes(p.type)) throw new Error('Este motor no admite la modalidad de la pieza '+key+'.');
      if (p.type === 'text') {
        if (maxText && [...p.text].length > maxText) throw new Error('La pieza '+key+' supera los '+maxText+' caracteres que admite este motor.');
      } else {
        const data = p.dataUrl?.split(',')[1];
        const size = p.size || (data && data.length*3/4 - (data.endsWith('==')?2:data.endsWith('=')?1:0));
        if (maxBytes && size > maxBytes) throw new Error('La pieza '+key+' supera el límite de '+(maxBytes/1048576)+' MiB.');
        if (maxSeconds && p.duration > maxSeconds) throw new Error('La pieza '+key+' supera los '+maxSeconds+' segundos.');
      }
    }
  }

  function route(round,session) {
    return session.endpoint+'/api/cloud/compute/'+round.id;
  }

  function validateJob(job,round) {
    if (job?.roundId !== round.id || !['queued','running','done','error'].includes(job.status)) {
      throw new Error('El motor no devolvió un trabajo válido de esta ronda.');
    }
    return job;
  }

  async function recover(round,session) {
    return validateJob(await json(route(round,session),{capability:session.capability,timeout:18000}),round);
  }

  // Gradio assigns GPU quota to the visitor who opens its queue. The one-use
  // ticket carries no materials and cannot read the private job or its result.
  async function gradioQueue(roundId,endpoint,ticket) {
    const url=new URL('/gradio_api/call/run',endpoint).href;
    const event=await json(url,{data:{data:[roundId,ticket]},timeout:45000});
    if (!/^[a-f0-9]{32}$/.test(event.event_id)) throw new Error('La cola no devolvió un identificador de ejecución válido.');
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),3600000);
    try {
      const response=await fetch(url+'/'+event.event_id,{headers:{Accept:'text/event-stream'},credentials:'omit',
        cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:controller.signal});
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) throw new Error('No se pudo abrir la cola de GPU del taller.');
      const reader=response.body.getReader(), decoder=new TextDecoder();
      let buffer='', name='';
      try {
        while(true){
          const part=await reader.read();
          if(part.done) break;
          buffer+=decoder.decode(part.value,{stream:true});
          let newline;
          while((newline=buffer.indexOf('\n'))!==-1) {
            const line=buffer.slice(0,newline).trimEnd();
            buffer=buffer.slice(newline+1);
            if(line.startsWith('event:')) name=line.slice(6).trim();
            if(line===''){
              if(name==='complete')return;
              if(name==='error')throw new Error('La cola de GPU comunicó un error.');
              name='';
            }
          }
          if(buffer.length>65536)throw new Error('Respuesta inválida de la cola de GPU.');
        }
      } finally {await reader.cancel().catch(()=>{});}
      throw new Error('Se interrumpió la conexión con la cola de GPU.');
    } finally {clearTimeout(timer);}
  }

  function dispatch(round,session,grant) {
    if(grant.protocol!=='gradio-queue-v1' || !/^[a-f0-9]{64}$/.test(grant.ticket)) throw new Error('El motor devolvió un billete de cola inválido.');
    const previous=queues.get(round.id);
    if(previous?.ticket===grant.ticket) {
      if(previous.error)throw new Error(previous.error);
      return;
    }
    const entry={ticket:grant.ticket};
    queues.set(round.id,entry);
    const run=()=>gradioQueue(round.id,session.endpoint,grant.ticket);
    const pending=navigator.locks ? navigator.locks.request('neuro-gradio-'+round.id,{ifAvailable:true},lock=>{
      if(lock)return run();
      // Another tab is keeping this GPU reservation alive. Check again if the
      // server asks for dispatch after that tab has been closed.
      queues.delete(round.id);
    }) : run();
    pending.catch(()=>{entry.error='La cola de GPU se ha interrumpido. Vuelva a comprobar el trabajo para recuperarlo.';});
  }

  async function submit(round,service) {
    if (starts.has(round.id)) return starts.get(round.id);
    const sending = (async () => {
      const session = await LocalAPI.cloudSession(round.id,service.url);
      if (session.resultId) return {saved:await LocalAPI.request('/api/analysis/'+session.resultId)};
      // Also check across reloads/tabs before uploading. The service deduplicates
      // identical requests atomically if two tabs both observe a missing job.
      try { return {session,job:await recover(round,session)}; }
      catch (error) { if (error.status !== 404) throw error; }
      const input = await LocalAPI.exportAnalysisInput(round.id);
      try {
        const job = await json(route(round,session),{capability:session.capability,data:input,timeout:90000});
        return {session,job:validateJob(job,round)};
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        // A dropped response can still mean an accepted job. Never replay here.
        try { return {session,job:await recover(round,session)}; } catch { throw error; }
      }
    })();
    starts.set(round.id,sending);
    try {return await sending;} finally {starts.delete(round.id);}
  }

  async function mount(slot,round,{receive,feedback}) {
    const text = document.createElement('p');
    text.setAttribute('role','status');
    const actions = document.createElement('div');
    actions.className='pn-actions';
    slot.replaceChildren(text,actions);
    const live=() => text.isConnected && text.parentNode===slot;
    const message = value => {if(live()) text.textContent=value;};
    function button(label,action,primary=false) {
      if (!live()) return;
      const node=document.createElement('button');
      node.type='button';node.className='pn-button'+(primary?' pn-primary':'');node.textContent=label;
      node.onclick=async()=>{if(node.disabled)return;node.disabled=true;actions.replaceChildren();await action().catch(failed);};
      actions.append(node);
    }
    function failed(error) {
      if (!live()) return;
      message(error.message);feedback?.(error.message,true);
      actions.replaceChildren();
      button('Volver a comprobar',()=>inspect(true));
    }
    async function watch(session,job) {
      if (!live()) return;
      if (job.status === 'error') throw new Error(job.message || 'El motor no pudo terminar el cálculo.');
      if (job.status === 'done') {
        queues.delete(round.id);
        message('Comprobando los mapas y las huellas SHA-256 de ambas piezas…');
        const bundle=await json(route(round,session)+'/result',{capability:session.capability,timeout:90000,maxBytes:resultLimit});
        if (bundle?.job?.id !== job.id) throw new Error('La ficha de resultados no coincide con la ejecución solicitada.');
        const saved=await LocalAPI.importAnalysis(round.id,bundle,session.endpoint);
        if (live()) await receive(saved);
        return;
      }
      if (job.dispatch) dispatch(round,session,job.dispatch);
      message(job.message || 'El motor está calculando las dos piezas.');
      setTimeout(async()=>{
        if (!live()) return;
        try {await watch(session,await recover(round,session));} catch(error){failed(error);}
      },4500);
    }
    async function inspect(refresh=false) {
      if (!live()) return;
      if (refresh && queues.get(round.id)?.error) queues.delete(round.id);
      actions.replaceChildren();
      message(refresh?'Buscando el motor web. El arranque puede tardar un minuto…':'Comprobando el motor web…');
      const session=await LocalAPI.cloudSession(round.id);
      if (session?.resultId) {
        const saved=await LocalAPI.request('/api/analysis/'+session.resultId);
        if (live()) await receive(saved);
        return;
      }
      if (session) {
        const allowed=await endpoints(refresh);
        if (allowed.some(service=>service.url===session.endpoint)) {
          let current;
          try {current=await recover(round,session);}
          catch (error) {if(error.status!==404)throw error;}
          if (current) {await watch(session,current);return;}
        }
      }
      const state=await status({bound:session?.endpoint,refresh,round});
      if (!live()) return;
      if (!state.enabled) {
        message(state.message);
        button('Volver a comprobar',()=>inspect(true));
        if(state.colabOffline){
          const link=document.createElement('a');
          link.href='https://colab.research.google.com/github/nestorguerra/leroy-merlin-lab-neuro-n/blob/main/lab_colab_sesion.ipynb';
          link.target='_blank';link.rel='noopener noreferrer';
          link.textContent='Abrir cuaderno del docente';
          actions.append(link);
        }
        return;
      }
      const service=state.service, host=new URL(service.url).host;
      message(service.label+' disponible. El cálculo enviará las piezas A y B a '+host+'.');
      button('Calcular en la nube',async()=>{
        const retention=service.limits.retentionSeconds;
        const expiry=retention?' El servicio conserva el resultado durante '+Math.ceil(retention/60)+' minutos.':'';
        const confirmed=window.confirm('¿Enviar las piezas A y B a '+service.label+' ('+host+') para calcular sus mapas con TRIBE v2? Se enviarán los contenidos, sus huellas, los hitos temporales y un identificador de ronda. Las respuestas de las parejas quedan en este navegador.'+expiry);
        if(!confirmed){await inspect();return;}
        message('Enviando las piezas al motor web…');
        const state=await submit(round,service);
        if (state.saved) {if(live())await receive(state.saved);}
        else await watch(state.session,state.job);
      },true);
    }
    try {await inspect();} catch (error) {failed(error);}
  }

  window.NeuroCloud=Object.freeze({mount,status});
})();
