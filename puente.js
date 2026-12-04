/* En modo motor del Mac la ronda pertenece a IndexedDB. El servicio calcula
   las predicciones y admite sus consultas de IA autenticadas. */
(() => {
  'use strict';
  const submissions = new Map();
  const roundAnalysis = /^\/api\/rounds\/([a-f0-9]{32})\/analysis$/;
  const macAnalysis = /^\/api\/analysis\/(mac-[a-f0-9]{32})$/;

  async function workshopState(send) {
    const [state, engine] = await Promise.all([
      LocalAPI.request('/api/state'),
      send('/api/engine').then(value => {
        if (typeof value?.enabled !== 'boolean') throw new Error('Respuesta de motor desconocida.');
        return {...value, connected:true};
      }).catch(() => ({enabled:false,connected:false,message:'El motor de este Mac está desconectado. Las pruebas y los mapas guardados siguen en este navegador.'}))
    ]);
    return {...state, motor:{...state.motor,...engine}};
  }

  // One submission per tab while the upload is pending. The server independently
  // deduplicates by round ID and fingerprints, including retries from other tabs.
  async function submit(roundId, send) {
    if (submissions.has(roundId)) return submissions.get(roundId);
    const pending = (async () => {
      const input = await LocalAPI.exportAnalysisInput(roundId);
      const key = await LocalAPI.beginMacJob(input);
      let job;
      try {
        job = await send('/api/compute/'+roundId,input);
      } catch (error) {
        // If the connection dropped after acceptance, recover the original job.
        if (Number.isInteger(error.status) && error.status < 500) throw error;
        try { job = await send('/api/compute/'+roundId); }
        catch { throw error; }
      }
      const saved = await LocalAPI.saveMacJob(key,job);
      if (job.status === 'done' && !job.result && !saved.result) return readJob(key,'',send);
      return saved;
    })();
    submissions.set(roundId,pending);
    try { return await pending; }
    finally { submissions.delete(roundId); }
  }

  async function readJob(key, search, send) {
    const localPath = '/api/analysis/'+key;
    const params = new URLSearchParams(search);
    if (params.has('snapshot')) return LocalAPI.request(localPath+search);
    const ref = await LocalAPI.macReference(key);
    const url = ref.remoteId ? '/api/analysis/'+ref.remoteId : '/api/compute/'+ref.roundId;
    let job;
    try { job = await send(url+search); }
    catch (error) {
      if (params.size) throw error;
      const saved = await LocalAPI.request(localPath);
      if (saved.result) return saved;
      if (error.status === 404) return {...saved,status:'error',message:'El motor no tiene un cálculo activo para esta ronda. Puede volver a comparar las piezas.'};
      if (error.status === 401 || error.status === 403 || !Number.isInteger(error.status)) return saved;
      throw error;
    }
    return LocalAPI.saveMacJob(key,job,params.size>0);
  }

  async function request(path, data, send) {
    const [route, query] = path.split('?');
    const search = query ? '?'+query : '';
    const post = data != null;
    if (route === '/api/state' && !post) return workshopState(send);
    if (route.startsWith('/api/ai/')) return send(path,data);
    const round = roundAnalysis.exec(route);
    if (round) {
      if (post) return submit(round[1],send);
      const local = await LocalAPI.request('/api/rounds/'+round[1]);
      return local.analysisId ? request('/api/analysis/'+local.analysisId+search,undefined,send) : {id:null,status:'idle'};
    }
    const job = macAnalysis.exec(route);
    if (job && !post) return readJob(job[1],search,send);
    return LocalAPI.request(path,data);
  }

  window.NeuroBridge = Object.freeze({request});
})();
