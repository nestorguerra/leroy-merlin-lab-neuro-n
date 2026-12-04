/* Almacenamiento del taller en el navegador. Los objetos que cruzan dispositivos
   tienen campos explícitos para conservar la asignación ciega. */
(() => {
  'use strict';
  const limits = {maxBytes: 24 * 1024 * 1024, maxSeconds: 600, maxText: 50000};
  const motor = {enabled: false, message: 'Permiso didáctico confirmado · Servicio TRIBE v2 sin conectar', model: 'facebook/tribev2', license: 'CC BY-NC 4.0'};
  const mimeTypes = {
    audio: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'audio/mp3'],
    video: ['video/mp4', 'video/webm']
  };
  const invitedFormat = 'neuro-n.invitacion';
  const returnedFormat = 'neuro-n.respuesta';
  let database;

  function fail(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }

  function id() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
  }

  function cleanText(value, maxLength, fallback = '') {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'string' || value.length > maxLength) fail('Uno de los campos supera la longitud admitida.');
    return value.trim();
  }

  function requiredText(value, maxLength, label) {
    const text = cleanText(value, maxLength);
    if (!text) fail('Complete el campo «' + label + '».');
    return text;
  }

  function token(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{16,160}$/.test(value)) {
      fail('El identificador de pareja no es válido.');
    }
    return value;
  }

  async function connect() {
    if (!database) {
      database = new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) { reject(new Error('Este navegador no permite guardar el taller. Abra el enlace de GitHub Pages en un navegador con almacenamiento local habilitado.')); return; }
        const opening = indexedDB.open('leroy-merlin-lab-neuro-n-v1', 2);
        opening.onupgradeneeded = event => {
          const db = opening.result;
          db.createObjectStore('analyses', {keyPath: 'id'});
          if (event.oldVersion > 0) return;
          const rounds = db.createObjectStore('rounds', {keyPath: 'id'});
          rounds.createIndex('joinCode', 'joinCode', {unique: true});
          const entries = db.createObjectStore('entries', {keyPath: 'id'});
          entries.createIndex('round', 'roundId');
          entries.createIndex('pair', ['roundId', 'participant'], {unique: true});
          db.createObjectStore('invitations', {keyPath: 'code'});
        };
        opening.onsuccess = () => {
          const db = opening.result;
          db.onversionchange = () => { db.close(); database = null; };
          resolve(db);
        };
        opening.onerror = () => reject(new Error('El navegador ha denegado el almacenamiento del taller. Revise sus permisos y el espacio disponible.'));
        opening.onblocked = () => reject(new Error('Cierre las otras pestañas de Neuro N y vuelva a intentarlo.'));
      }).catch(e => { database = null; throw e; });
    }
    return database;
  }

  function read(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transaction(stores, mode, action) {
    const db = await connect();
    const tx = db.transaction(stores, mode);
    const completed = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('No se pudo guardar el cambio.'));
    });
    // Query rejection can precede the transaction abort event.
    completed.catch(() => {});
    const tables = Object.fromEntries(stores.map(name => [name, tx.objectStore(name)]));
    try {
      const result = await action(tables);
      await completed;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* The failed request may already have aborted. */ }
      if (error?.name === 'QuotaExceededError' || tx.error?.name === 'QuotaExceededError') {
        fail('El navegador no tiene espacio para guardar las piezas. Reduzca el tamaño de los archivos o use el servicio privado.', 507);
      }
      throw error;
    }
  }

  function cleanPiece(value, blind = false) {
    if (!value || !['text', 'audio', 'video'].includes(value.type)) fail('Falta una pieza válida.');
    const piece = {type: value.type};
    if (!blind) piece.name = cleanText(value.name, 255);
    if (value.type === 'text') {
      piece.text = requiredText(value.text, limits.maxText, 'Texto de la pieza');
      piece.mime = 'text/plain';
      if (Array.isArray(value.cards) && value.cards.length) {
        if (value.cards.length > 200) fail('La pieza tiene demasiadas tarjetas.');
        piece.cards = value.cards.map(card => ({
          title: cleanText(card.title, 300),
          text: requiredText(card.text, limits.maxText, 'Contenido de tarjeta')
        }));
      }
    } else {
      const url = value.dataUrl;
      if (typeof url !== 'string' || url.length > Math.ceil(limits.maxBytes / 3) * 4 + 128) {
        fail('Cada archivo de audio o vídeo puede ocupar hasta 24 MiB.');
      }
      const comma = url.indexOf(',');
      const header = /^data:([a-z0-9.+/-]+);base64$/i.exec(url.slice(0, comma));
      const mime = header?.[1]?.toLowerCase();
      if (!mimeTypes[value.type].includes(mime) || value.mime && value.mime !== mime) fail('La pieza no tiene un formato de audio o vídeo admitido.');
      const encoded = url.slice(comma + 1);
      const n = encoded.length;
      const bytes = n * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
      if (n < 16 || n % 4 || bytes > limits.maxBytes || !/^[a-z0-9+/]+={0,2}$/i.test(encoded)) fail('El archivo multimedia está incompleto o supera 24 MiB.');
      const signature = atob(encoded.slice(0, 16));
      const headerMatches =
        (mime.includes('wav') && signature.startsWith('RIFF') && signature.slice(8,12) === 'WAVE') ||
        (['audio/mpeg','audio/mp3'].includes(mime) && (signature.startsWith('ID3') || signature.charCodeAt(0) === 255 && (signature.charCodeAt(1) & 224) === 224)) ||
        (mime === 'video/mp4' && signature.slice(4,8) === 'ftyp') ||
        (mime === 'video/webm' && [26,69,223,163].every((v,i) => signature.charCodeAt(i) === v));
      if (!headerMatches) fail('El contenido del archivo no coincide con su formato declarado.');
      piece.dataUrl = url;
      piece.mime = mime;
      if (value.duration != null) {
        if (!Number.isFinite(value.duration) || value.duration <= 0 || value.duration > limits.maxSeconds) fail('Cada pieza debe durar entre 0 y 600 segundos.');
        piece.duration = value.duration;
      }
    }
    if (!blind) {
      // Only include descriptive metadata supplied by the editor.
      for (const key of ['tracks', 'anchor', 'landmark', 'size', 'width', 'height', 'hasAudio', 'hasVideo']) {
        const val = value[key];
        if (typeof val === 'boolean' || Number.isFinite(val)) piece[key] = val;
        if (typeof val === 'string') piece[key] = cleanText(val, 1000);
        if (key === 'tracks' && Array.isArray(val)) piece[key] = val.slice(0, 8).map(item => cleanText(item, 100));
      }
    }
    return piece;
  }

  function validateOptions(value) {
    if (!Array.isArray(value) || value.length < 2 || value.length > 12) fail('Añada entre dos y doce opciones al caso.');
    const options = value.map(v => requiredText(v, 2000, 'Opción del caso'));
    if (new Set(options.map(s => s.toLocaleLowerCase('es'))).size !== options.length) fail('Cada opción debe ser distinta.');
    return options;
  }

  function sanitizeRound(input) {
    const round = {};
    for (const key of ['title','objective','hypothesis','change','metric','question','criterion','revisionReason','expected']) {
      round[key] = cleanText(input[key], 6000);
    }
    if (!round.title) fail('Escriba un título para la ronda.');
    if (!round.objective) fail('Escriba la decisión que debe tomar el cliente.');
    round.analysisOnly = input.analysisOnly === true;
    if (!round.analysisOnly && !round.question) fail('Escriba el caso que debe resolver la pareja.');
    if (typeof input.anchor === 'string') round.anchor = cleanText(input.anchor, 5000);
    if (input.landmarks && typeof input.landmarks === 'object') {
      round.landmarks = {};
      for (const key of ['A','B']) {
        const n = input.landmarks[key];
        if (n != null && Number.isFinite(n) && n >= 0) round.landmarks[key] = n;
      }
    }
    round.A = cleanPiece(input.A);
    round.B = cleanPiece(input.B);
    round.options = round.analysisOnly ? [] : validateOptions(input.options);
    if (!round.analysisOnly && (!Number.isInteger(input.correct) || input.correct < 0 || input.correct >= round.options.length)) {
      fail('Indique qué opción se considera correcta.');
    }
    round.correct = round.analysisOnly ? null : input.correct;
    round.parentId = input.parentId || null;
    round.example = input.example === true;
    round.fictional = input.fictional === true;
    if (Array.isArray(input.window) && input.window.length === 2 && input.window.every(Number.isFinite)) round.window = [...input.window];
    return round;
  }

  async function roundById(tables, roundId) {
    const round = await read(tables.rounds.get(roundId));
    if (!round) fail('No se encuentra la ronda en este navegador.', 404);
    return round;
  }

  function authorEntry(entry) {
    const {id, variant, stage, choice, reason, exposureMs, decisionMs, reasonMs, interrupted, label, portable, assignedAt, finishedAt} = entry;
    return {id, variant, stage, choice, reason, exposureMs, decisionMs, reasonMs, interrupted, label, portable, assignedAt, finishedAt};
  }

  async function roundForAuthor(tables, round) {
    const all = await read(tables.entries.index('round').getAll(round.id));
    return {...round, entries: all.sort((a,b) => a.assignedAt - b.assignedAt).map(authorEntry)};
  }

  async function assign(tables, round, participant, portable = false) {
    const entries = await read(tables.entries.index('round').getAll(round.id));
    const a = entries.filter(entry => entry.variant === 'A').length;
    const b = entries.length - a;
    const variant = a === b ? (crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? 'A' : 'B') : (a < b ? 'A' : 'B');
    const entry = {
      id: id(), roundId: round.id, participant, variant, stage: 'piece', assignedAt: Date.now(),
      exposedAt: portable ? null : Date.now(), caseAt: null, chosenAt: null, finishedAt: null,
      choice: null, reason: '', label: '', interrupted: false, portable,
      exposureMs: null, decisionMs: null, reasonMs: null
    };
    await read(tables.entries.add(entry));
    return entry;
  }

  function participantView(entry, piece, round, portable) {
    const result = {id: entry.id, stage: entry.stage, interrupted: entry.interrupted, portable};
    if (entry.stage === 'piece') result.piece = cleanPiece(piece, true);
    if (entry.stage === 'case') { result.question = round.question; result.options = round.options; }
    return result;
  }

  const elapsed = (now, before) => Math.max(0, now - before);

  function advance(entry, action, payload, options, open) {
    const now = Date.now();
    if (!action) return;
    if (action === 'interrupt') {
      if (entry.stage !== 'done' && open) entry.interrupted = true;
      return;
    }
    const stages = {piece: 0, case: 1, reason: 2, done: 3};
    const expected = {case: 'piece', visible: 'case', choose: 'case', reason: 'reason'}[action];
    if (!expected) fail('Acción de pareja desconocida.', 404);
    if (stages[entry.stage] > stages[expected]) return; // Réplicas tras doble clic o recarga.
    if (!open) fail('La ronda está cerrada.', 409);
    if (entry.stage !== expected) fail('Complete el paso anterior de la prueba.', 409);
    if (action === 'case') {
      entry.exposureMs = elapsed(now, entry.exposedAt || now);
      entry.stage = 'case';
    } else if (action === 'visible') {
      if (entry.caseAt === null) entry.caseAt = now;
    } else if (action === 'choose') {
      if (!Number.isInteger(payload.choice) || payload.choice < 0 || payload.choice >= options.length) fail('Elija una opción del caso.');
      if (entry.caseAt === null) fail('Vuelva a abrir el caso antes de registrar su decisión.', 409);
      entry.choice = payload.choice;
      entry.chosenAt = now;
      entry.decisionMs = elapsed(now, entry.caseAt);
      entry.stage = 'reason';
    } else if (action === 'reason') {
      entry.reason = requiredText(payload.reason, 4000, 'Motivo de la elección');
      entry.finishedAt = now;
      entry.reasonMs = elapsed(now, entry.chosenAt);
      entry.stage = 'done';
    }
  }

  async function participantRequest(code, action, payload) {
    return transaction(['rounds', 'entries', 'invitations'], 'readwrite', async tables => {
      const invite = await read(tables.invitations.get(code));
      if (invite) {
        if (invite.entry.exposedAt === null) invite.entry.exposedAt = Date.now();
        advance(invite.entry, action, payload, invite.options, true);
        await read(tables.invitations.put(invite));
        return participantView(invite.entry, invite.piece, invite, true);
      }
      const round = await read(tables.rounds.index('joinCode').get(code));
      if (!round) fail('Este código no está en este navegador. En otro dispositivo, abra el archivo de invitación que le ha entregado el autor.', 404);
      const participant = token(payload.participant);
      let entry = await read(tables.entries.index('pair').get([round.id, participant]));
      if (!entry) {
        if (round.status !== 'open') fail('La ronda no está abierta a nuevas parejas.', 409);
        if (action) fail('Abra primero la pieza de la pareja.', 409);
        entry = await assign(tables, round, participant);
      }
      if (round.status !== 'open' && entry.stage !== 'done') fail('La ronda está cerrada.', 409);
      advance(entry, action, payload, round.options, round.status === 'open');
      if (action) await read(tables.entries.put(entry));
      return participantView(entry, round[entry.variant], round, false);
    });
  }

  async function request(path, payload) {
    const parts = path.split('?')[0].split('/').filter(Boolean);
    const post = payload !== undefined && payload !== null;
    if (parts[0] !== 'api') fail('Ruta no disponible.', 404);
    if (parts[1] === 'state' && !post) {
      return transaction(['rounds','entries'], 'readonly', async tables => {
        const rounds = (await read(tables.rounds.getAll())).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
        return {rounds: await Promise.all(rounds.map(r => roundForAuthor(tables, r))), mode:'local', limits:{...limits}, motor:{...motor}};
      });
    }
    if (parts[1] === 'join' && post && parts.length <= 4) return participantRequest(parts[2], parts[3], payload);
    if (parts[1] === 'analysis' && parts.length === 3 && !post) {
      if (/^(cloud-session|signals|mesh)-/.test(parts[2])) fail('No se encuentra el análisis de la ronda.',404);
      const params = new URLSearchParams(path.split('?')[1] || '');
      const job = await transaction(['analyses'], 'readonly', tables => read(tables.analyses.get(parts[2])));
      if (!job) fail('No se encuentra el análisis de la ronda.', 404);
      if (job.mac) {
        if ([...params.keys()].some(k => k !== 'snapshot')) fail('Conecte el motor del Mac para calcular otra vista. Las vistas guardadas siguen disponibles.',503);
        const snapshot = params.get('snapshot');
        if (snapshot !== null && !/^\d+$/.test(snapshot)) fail('La vista guardada no existe.',404);
        return macView(job, {offline:true, snapshot:snapshot === null ? undefined : Number(snapshot)});
      }
      if (job.sourceRunId) {
        const reference = job.results[0];
        if (!params.size) return demoView(job, reference);
        const engine = await import('./cortical.js?r=a3d0da15e200');
        const {manifest} = await engine.demo();
        if (manifest.runId !== job.sourceRunId) fail('El recurso publicado ha cambiado. Abra de nuevo el ejemplo para vincular sus mapas.', 409);
        return demoView(job, await engine.windowResult(params,reference,job.landmarks));
      }
      if ([...params.keys()].some(k => k !== 'snapshot')) {
        if (!job.interactive) fail('Esta consulta requiere el motor en directo. Elija una vista incluida en el archivo importado.');
        const engine=await import('./cortical.js?r=a3d0da15e200');
        const [signal,surface]=await Promise.all([
          transaction(['analyses'],'readonly',tables=>read(tables.analyses.get('signals-'+job.id))),
          officialSurface(engine)
        ]);
        if (!signal) fail('Faltan las matrices de la ejecución. Importe de nuevo el resultado.');
        return {...portableView(job),snapshot:null,result:engine.portableWindow(signal.series,surface,params,job.results[0],job.landmarks)};
      }
      const position = params.get('snapshot') || '0';
      if (!/^\d+$/.test(position) || Number(position) >= job.results.length) fail('La vista solicitada no está incluida en el resultado.');
      return portableView(job, Number(position));
    }
    if (parts[3] === 'analysis') fail('El permiso didáctico está confirmado. GitHub Pages necesita que conecte un motor GPU o importe el resultado de Colab para mostrar las predicciones.', 503);
    if (parts[1] !== 'rounds') fail('Esta operación requiere el servicio privado.', 404);
    if (parts.length === 2 && post) {
      const input = sanitizeRound(payload);
      return transaction(['rounds'], 'readwrite', async tables => {
        if (input.parentId) {
          const parent = await roundById(tables, input.parentId);
          if (parent.status !== 'closed') fail('Cierre la ronda original antes de crear una revisión.', 409);
          if (!input.revisionReason || !input.expected) fail('Indique el motivo de la revisión y la respuesta que espera.');
        }
        const round = {...input, id:id(), joinCode:id(), status:'draft', analysisId:null, createdAt:new Date().toISOString(), closedAt:null};
        await read(tables.rounds.add(round));
        return {...round, entries:[]};
      });
    }
    if (parts.length < 3 || parts.length > 4) fail('Ruta de ronda desconocida.', 404);
    return transaction(['rounds','entries'], post ? 'readwrite':'readonly', async tables => {
      const round = await roundById(tables, parts[2]);
      if (!post && parts.length === 3) return roundForAuthor(tables, round);
      if (!post) fail('Ruta de ronda desconocida.', 404);
      switch (parts[3]) {
        case 'case': {
          if (round.status !== 'draft' || !round.analysisOnly) fail('El caso de esta ronda ya está fijado.', 409);
          const checked = sanitizeRound({...round,...Object.fromEntries(['question','options','correct','criterion'].map(k=>[k,payload[k]])),analysisOnly:false});
          for (const k of ['question','options','correct','criterion','analysisOnly']) round[k]=checked[k];
          break;
        }
        case 'open':
          if (round.analysisOnly) fail('Prepare el caso antes de abrir la ronda a las parejas.',409);
          if (round.status === 'closed') fail('Para repetir la prueba, cree una nueva ronda.', 409);
          round.status = 'open'; break;
        case 'close':
          if (round.status === 'draft') fail('Abra la ronda antes de cerrarla.', 409);
          round.status = 'closed'; round.closedAt ||= new Date().toISOString(); break;
        case 'label': {
          const entry = await read(tables.entries.get(payload.entryId));
          if (!entry || entry.roundId !== round.id) fail('No se encuentra la respuesta.', 404);
          entry.label = cleanText(payload.label, 150);
          await read(tables.entries.put(entry)); break;
        }
        default: fail('Ruta de ronda desconocida.', 404);
      }
      if (parts[3] !== 'label') await read(tables.rounds.put(round));
      return roundForAuthor(tables, round);
    });
  }

  async function exportInvite(roundId) {
    return transaction(['rounds','entries'], 'readwrite', async tables => {
      const round = await roundById(tables, roundId);
      if (round.status !== 'open') fail('Abra la ronda antes de preparar una invitación.', 409);
      const participant = id();
      const entry = await assign(tables, round, participant, true);
      return {format:invitedFormat, version:1, code:'p-' + entry.id, ticket:participant, piece:cleanPiece(round[entry.variant], true), question:round.question, options:round.options};
    });
  }

  async function acceptInvite(input) {
    if (!input || input.format !== invitedFormat || input.version !== 1 || !/^p-[a-f0-9]{32}$/.test(input.code)) {
      fail('Seleccione un archivo de invitación de Neuro N.');
    }
    const code = input.code;
    const participant = token(input.ticket);
    const piece = cleanPiece(input.piece, true);
    const question = requiredText(input.question, 12000, 'Caso');
    const options = validateOptions(input.options);
    return transaction(['invitations'], 'readwrite', async tables => {
      const existing = await read(tables.invitations.get(code));
      if (existing && existing.ticket !== participant) fail('La invitación no coincide con la que ya está abierta.');
      if (!existing) {
        await read(tables.invitations.add({
          code, ticket: participant, piece, question, options,
          entry: {id:code.slice(2), stage:'piece', interrupted:false, exposedAt:null, caseAt:null, chosenAt:null, finishedAt:null}
        }));
      }
      return {code, participant};
    });
  }

  async function exportResponse(code) {
    return transaction(['invitations'], 'readonly', async tables => {
      const invite = await read(tables.invitations.get(code));
      if (!invite || invite.entry.stage !== 'done') fail('Complete la decisión y el motivo antes de descargar la respuesta.', 409);
      const {id,choice,reason,exposureMs,decisionMs,reasonMs,interrupted} = invite.entry;
      return {format:returnedFormat, version:1, id, ticket:invite.ticket, choice, reason, exposureMs, decisionMs, reasonMs, interrupted};
    });
  }

  async function importResponse(roundId,input) {
    if (!input || input.format !== returnedFormat || input.version !== 1 || !/^[a-f0-9]{32}$/.test(input.id)) {
      fail('Seleccione un archivo de respuesta de Neuro N.');
    }
    return transaction(['rounds','entries'], 'readwrite', async tables => {
      const round = await roundById(tables, roundId);
      const entry = await read(tables.entries.get(input.id));
      if (!entry || !entry.portable || entry.roundId !== roundId || entry.participant !== input.ticket) {
        fail('La respuesta no corresponde a una invitación de esta ronda.', 409);
      }
      const data = {reason:requiredText(input.reason,4000,'Motivo de la elección'), choice:input.choice, interrupted:input.interrupted};
      if (!Number.isInteger(data.choice) || data.choice < 0 || data.choice >= round.options.length || typeof data.interrupted !== 'boolean') fail('La respuesta no contiene una elección válida.');
      for (const field of ['exposureMs','decisionMs','reasonMs']) {
        if (!Number.isSafeInteger(input[field]) || input[field] < 0) fail('Los tiempos del archivo de respuesta no son válidos.');
        data[field] = input[field];
      }
      if (entry.stage === 'done') {
        if (!Object.keys(data).every(key => data[key] === entry[key])) fail('Ya se incorporó una respuesta distinta de esta invitación.', 409);
        return {id:entry.id, duplicate:true};
      }
      if (round.status !== 'open') fail('La ronda está cerrada. Esta respuesta no se ha incorporado.', 409);
      Object.assign(entry, data, {stage:'done', finishedAt:Date.now()});
      await read(tables.entries.put(entry));
      return {id:entry.id, duplicate:false};
    });
  }

  async function pieceHash(piece) {
    if (!crypto.subtle) fail('Abra la app por HTTPS para verificar las huellas SHA-256 de las piezas.');
    const bytes = piece.type === 'text' ? new TextEncoder().encode(piece.text) :
      Uint8Array.from(atob(piece.dataUrl.slice(piece.dataUrl.indexOf(',') + 1)), char => char.charCodeAt(0));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function analysisInputs(roundId) {
    // Crypto APIs do not keep an IndexedDB transaction alive.
    const round = await transaction(['rounds'], 'readonly', tables => roundById(tables, roundId));
    const pieces = {}, sha256 = {};
    for (const k of ['A', 'B']) {
      const p = round[k];
      const ext = p.type === 'text' ? 'txt' : p.type === 'video' ? (p.mime === 'video/webm' ? 'webm' : 'mp4') : (p.mime.includes('wav') ? 'wav' : 'mp3');
      pieces[k] = p.type === 'text' ? {type:'text',name:k+'.txt',text:p.text} : {type:p.type,name:k+'.'+ext,mime:p.mime,dataUrl:p.dataUrl};
      sha256[k] = await pieceHash(p);
    }
    return {format:'neuro-n.entrada-tribe',version:1,roundId,landmarks:round.landmarks || {},pieces,sha256};
  }

  async function exportAnalysisInput(roundId) {
    const input = await analysisInputs(roundId);
    for (const p of Object.values(input.pieces)) {
      if (p.type === 'text' && [...p.text].length > 16000) fail('El motor admite hasta 16.000 caracteres por pieza de texto.');
    }
    return input;
  }

  const isSpan = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[1] > v[0];
  const isCount = v => Number.isSafeInteger(v) && v >= 0;
  const isMagnitude = v => Number.isFinite(v) && v >= 0;

  function checkPng(value) {
    if (typeof value !== 'string' || value.length > 8 * 1024 * 1024 ||
        !/^data:image\/png;base64,iVBORw0KGgo[a-z0-9+/]+={0,2}$/i.test(value)) fail('Falta una imagen PNG válida en la vista cortical.');
    const bytes = atob(value.slice(22,54));
    if (bytes.length < 24 || bytes.slice(12,16) !== 'IHDR') fail('La cabecera de uno de los mapas PNG no es válida.');
    const dims = new DataView(Uint8Array.from(bytes, c => c.charCodeAt(0)).buffer);
    if ([dims.getUint32(16),dims.getUint32(20)].some(n => n < 1 || n > 8192)) fail('Las dimensiones de un mapa están fuera de rango.');
  }

  function verifiedResult(job, expectedId, roundInput) {
    const res = job?.result, meta = res?.metadata;
    if (job?.status !== 'done' || job.id !== expectedId || job.roundId !== roundInput.roundId || meta?.runId !== expectedId) fail('Una vista no corresponde a la ejecución y ronda seleccionadas.');
    if (meta.model !== 'facebook/tribev2' || meta.mesh !== 'fsaverage5' || meta.vertices !== 20484 || meta.nominalHz !== 1 ||
        ![meta.code,meta.weights].every(s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s))) fail('La ficha de ejecución carece del modelo cortical o de las revisiones esperadas.');
    if (!isSpan(res.interval) || !isSpan(res.extent) || !['start','landmark'].includes(res.aligned) ||
        !['lateral','medial','dorsal','ventral'].includes(res.view) || !Number.isFinite(res.angle) || Math.abs(res.angle)>180 ||
        !['signal','difference'].every(k => isMagnitude(res.scales?.[k])) ||
        !isCount(res.matched) || !isCount(res.available) || res.matched > res.available ||
        typeof res.comparable !== 'boolean' || res.comparable !== (res.matched > 0)) fail('La ventana, las escalas o el emparejamiento son inválidos.');
    for (const key of ['A','B']) {
      const input = meta.inputs?.[key];
      if (input?.sha256 !== roundInput.sha256[key] || input.type !== roundInput.pieces[key].type) fail('La huella SHA-256 de la pieza '+key+' no coincide con esta ronda.');
      if (!isMagnitude(res.offsets?.[key]) || !isCount(res.excluded?.[key])) fail('Una vista contiene tiempos o exclusiones inválidos.');
    }
    let previous = -Infinity;
    if (!Array.isArray(res.distance) || res.distance.length !== res.available || res.distance.length > 1200 ||
        !res.distance.every(p => {const ok=Number.isFinite(p?.time) && p.time>previous && isMagnitude(p.value);previous=p?.time;return ok;})) {
      fail('La serie temporal de distancias no es válida.');
    }
    for (const key of ['A','B','difference']) {
      if (res.maps?.[key] == null) {
        if (res.comparable || res.numeric?.[key] !== null) fail('La ventana comparable requiere los tres mapas y sus valores.');
      } else {
        if (key === 'difference' && !res.comparable) fail('La ventana no admite una resta B − A.');
        checkPng(res.maps[key]);
        if (!Number.isFinite(res.numeric?.[key])) fail('Falta el valor numérico asociado a uno de los mapas.');
      }
    }
    return res;
  }

  function portableView(job, index = 0) {
    const origin=job.cloud ? 'Mapas del motor web.' : 'Mapas importados por archivo.';
    return {id:job.id,roundId:job.roundId,status:'done',message:origin+' Ambas piezas coinciden por SHA-256.',pieces:{A:'completada',B:'completada'},
      portable:true,interactive:!!job.interactive,snapshot:index,result:job.results[index],portableViews:job.results.map((r,i) => ({index:i,view:r.view,interval:r.interval,aligned:r.aligned,angle:r.angle}))};
  }

  async function officialSurface(engine) {
    const key='mesh-'+engine.surfaceSHA256;
    const saved=await transaction(['analyses'],'readonly',tables=>read(tables.analyses.get(key)));
    if (saved) return saved.bytes;
    const bytes=await engine.surfaceBytes();
    await transaction(['analyses'],'readwrite',tables=>read(tables.analyses.put({id:key,bytes})));
    return bytes;
  }

  // The local round keeps its pieces, assignments and answers. The private worker
  // receives just the two stimuli and the timing landmarks when the author starts it.
  async function beginMacJob(input) {
    const roundId=input.roundId;
    return transaction(['rounds','analyses'], 'readwrite', async tables => {
      const round=await roundById(tables, roundId);
      const key='mac-'+roundId;
      let job=await read(tables.analyses.get(key));
      if (!job) {
        job={id:key,roundId,mac:true,status:'pending',message:'Pendiente de confirmación del motor.',results:[],
          expected:{roundId,sha256:input.sha256,pieces:{A:{type:input.pieces.A.type},B:{type:input.pieces.B.type}}}};
        await read(tables.analyses.add(job));
      }
      round.analysisId=key;
      await read(tables.rounds.put(round));
      return key;
    });
  }

  function macView(job, {offline=false, snapshot, result, note}={}) {
    const saved=job.results;
    const index=snapshot ?? (offline ? Math.max(0,saved.length-1) : 0);
    if(snapshot !== undefined && !saved[index]) fail('La vista guardada no existe.',404);
    const selected=result || saved[index];
    const paused=offline && !selected && job.status !== 'error';
    return {id:job.id,roundId:job.roundId,sourceRunId:job.remoteId||null,
      status:selected?'done':paused?'offline':job.status,
      pieces:job.pieces||{},message:note || (paused?'Conecte el motor del Mac para recuperar el cálculo pendiente.':
        offline && selected?'Vista del motor guardada en este navegador.':job.message),
      ...(selected ? {result:selected,portable:offline,snapshot:index,portableViews:saved.map((v,i)=>({index:i,view:v.view,interval:v.interval,aligned:v.aligned,angle:v.angle}))} : {})};
  }

  async function macReference(key) {
    return transaction(['analyses'], 'readonly', async tables => {
      const job=await read(tables.analyses.get(key));
      if (!job?.mac) fail('No se encuentra la asociación con el motor de este Mac.',404);
      return {roundId:job.roundId,remoteId:job.remoteId,status:job.status,hasView:job.results.length>0};
    });
  }

  async function saveMacJob(key, incoming, isAlternate=false) {
    return transaction(['analyses'], 'readwrite', async tables => {
      const job=await read(tables.analyses.get(key));
      if (!job?.mac || !incoming || incoming.roundId !== job.roundId || !/^[a-f0-9]{32}$/.test(incoming.id) ||
          !['queued','running','done','error'].includes(incoming.status)) fail('La respuesta del motor no corresponde a esta ronda.',502);
      if (job.remoteId && job.remoteId !== incoming.id && job.status !== 'error') fail('La ejecución recibida difiere de la asociada a esta ronda.',409);
      if (job.results.length && incoming.status !== 'done') return macView(job);
      const result=incoming.result ? verifiedResult(incoming,incoming.id,job.expected) : undefined;
      if (result) job.results[isAlternate && job.results.length ? 1 : 0]=result;
      job.remoteId=incoming.id;
      job.status=incoming.status;
      job.message=cleanText(incoming.message,1500);
      const parts=incoming.pieces || {};
      job.pieces={A:cleanText(parts.A,80), B:cleanText(parts.B,80)};
      await read(tables.analyses.put(job));
      return macView(job,{result});
    });
  }

  // This private record shares the transaction with the final report. Author
  // state and portable invitations never enumerate this store.
  async function cloudSession(roundId, endpoint) {
    const key='cloud-session-'+roundId;
    return transaction(['rounds','analyses'], endpoint ? 'readwrite' : 'readonly', async tables => {
      await roundById(tables,roundId);
      let session=await read(tables.analyses.get(key));
      if (session && endpoint && endpoint !== session.endpoint) fail('Esta ronda ya se envió a otro motor web.',409);
      if (!session && endpoint) {
        session={id:key,endpoint,capability:id()+id()};
        await read(tables.analyses.add(session));
      }
      return session;
    });
  }

  async function importAnalysis(roundId, bundle, cloudEndpoint) {
    if (bundle?.format !== 'neuro-n.resultado-tribe' || bundle.version !== 1 || !/^[a-f0-9]{32}$/.test(bundle.job?.id) ||
        bundle.views !== undefined && (!Array.isArray(bundle.views) || bundle.views.length > 24)) fail('Se necesita un archivo de resultados TRIBE válido de Neuro N.');
    const input = await analysisInputs(roundId);
    const jobs = [bundle.job, ...(bundle.views || [])], sourceId = bundle.job.id;
    const verified = {id:sourceId,roundId,landmarks:input.landmarks,results:jobs.map(job => verifiedResult(job,sourceId,input))};
    let signals;
    if (bundle.signals !== undefined) {
      const engine=await import('./cortical.js?r=a3d0da15e200');
      const imported=await engine.importSignals(bundle.signals,verified.results[0],input);
      signals=imported.series;
      for (const result of verified.results) {
        for (const [k,blocks] of Object.entries(imported.blocks)) result.metadata.inputs[k].blocks=blocks;
      }
      // The reference PNGs remain usable during a temporary mesh download failure.
      // Subsequent interactive queries can fetch the same pinned surface.
      await officialSurface(engine).catch(()=>{});
    }
    return transaction(['rounds','analyses'], 'readwrite', async tables => {
      const round = await roundById(tables, roundId);
      const prior=await read(tables.analyses.get(sourceId));
      if (prior && prior.roundId!==roundId) fail('La ejecución ya corresponde a otra ronda.',409);
      verified.interactive=!!signals || !!prior?.interactive;
      verified.cloud=!!prior?.cloud;
      if (signals) await read(tables.analyses.put({id:'signals-'+sourceId,series:signals}));
      if (cloudEndpoint) {
        const key='cloud-session-'+roundId;
        const session=await read(tables.analyses.get(key));
        if (session?.endpoint !== cloudEndpoint) fail('El resultado procede de otro servicio.',409);
        if (session.resultId && session.resultId !== sourceId) fail('El motor devolvió otra ejecución para una ronda ya calculada.',409);
        verified.cloud=true;
        await read(tables.analyses.put({id:key,endpoint:cloudEndpoint,resultId:sourceId}));
      }
      round.analysisId = verified.id;
      await read(tables.analyses.put(verified));
      await read(tables.rounds.put(round));
      return portableView(verified);
    });
  }

  function demoView(job,result) {
    return {id:job.id,roundId:job.roundId,status:'done',message:'Predicción acústica de referencia. Piezas comprobadas por SHA-256.',
      portable:false,interactive:true,sourceRunId:job.sourceRunId,sourceRoundId:job.sourceRoundId,pieces:{A:'calculada',B:'calculada'},result};
  }

  async function attachDemo(roundId) {
    const input=await analysisInputs(roundId);
    if (input.pieces.A.type !== 'text' || input.pieces.B.type !== 'text') throw demoMismatch();
    const engine=await import('./cortical.js?r=a3d0da15e200'), {bundle}=await engine.demo();
    const original=bundle.job, metadata=original.result.metadata;
    if (['A','B'].some(k=>input.sha256[k] !== metadata.inputs[k].sha256 || input.pieces[k].type !== metadata.inputs[k].type)) throw demoMismatch();
    // Keep the original run and its round intact. The local record associates this
    // round's exact source texts with a previously computed pair of predictions.
    const reference=verifiedResult(original,original.id,{...input,roundId:original.roundId});
    const attached={id:'demo-'+roundId,roundId,sourceRunId:original.id,sourceRoundId:original.roundId,results:[reference],landmarks:input.landmarks};
    return transaction(['rounds','analyses'], 'readwrite', async tables=>{
      const round=await roundById(tables,roundId);
      if (round.analysisId && round.analysisId !== attached.id) {
        const prior=await read(tables.analyses.get(round.analysisId));
        if (prior) return prior.mac ? macView(prior,{offline:true}) : portableView(prior);
      }
      round.analysisId=attached.id;
      await read(tables.analyses.put(attached));
      await read(tables.rounds.put(round));
      return demoView(attached,reference);
    });
  }

  function demoMismatch() {
    const error=new Error('Las piezas de esta ronda son distintas de las de la demostración. Procéselas en Colab o con su servicio privado.');
    error.status=422;error.code='DEMO_PIECES_MISMATCH';return error;
  }

  window.LocalAPI = {request, exportInvite, acceptInvite, exportResponse, importResponse, exportAnalysisInput, importAnalysis, attachDemo, beginMacJob, macReference, saveMacJob, cloudSession};
})();
