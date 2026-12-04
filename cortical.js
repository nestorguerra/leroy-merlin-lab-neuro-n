/* Visor local de las predicciones TRIBE v2. No ejecuta inferencia.
   Los 20.484 valores conservan el orden fsaverage5 de Nilearn y sus unidades. */
const base = new URL('./assets/', import.meta.url);
const K = ['A','B'];
const V = 20484, H = 10242, F = 20480;
export const surfaceSHA256 = 'fb68999fcac80cd741ba25b900d4d325953382396aa6425b905f0f4cff31cd72';
let opening, loading, surfaceDownload, cachedMesh, lastProjection;

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
}

async function download(name, expected) {
  const response = await fetch(new URL(name, base), {credentials:'omit'});
  if (!response.ok) throw Error('No se pudo abrir el recurso cortical. Vuelva a cargar la página.');
  const bytes = await response.arrayBuffer();
  if (expected) {
    if (await digest(bytes) !== expected) throw Error('Los archivos corticales pertenecen a distintas publicaciones. Actualice la página.');
  }
  return bytes;
}
const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));

export function demo() {
  if (!opening) opening = (async()=>{
    const manifest = decode(await download('cortical-manifiesto.json'));
    if (manifest.format !== 'neuro-n.matrices-corticales' || manifest.version !== 1 || manifest.vertices !== V ||
        manifest.hemisphereVertices !== H || manifest.hemisphereFaces !== F) throw Error('La malla de la demostración es incompatible.');
    const bundle = decode(await download('demo-toma-tribe.json',manifest.demoSHA256));
    if (bundle.job?.id !== manifest.runId || bundle.job?.result?.metadata?.runId !== manifest.runId) throw Error('Los mapas no corresponden a esta ejecución.');
    return {manifest,bundle};
  })().catch(error=>{opening=null;throw error;});
  return opening;
}

async function assets() {
  if (!loading) loading = (async()=>{
    const {manifest} = await demo();
    const [signals,surface] = await Promise.all([download('cortical-senales.bin',manifest.files['cortical-senales.bin'].sha256),surfaceBytes()]);
    let pos = 0;
    const series = {};
    for (const k of K) {
      const n = manifest.rows[k];
      const times = new Float64Array(signals,pos,n); pos += 8*n;
      const durations = new Float64Array(signals,pos,n); pos += 8*n;
      const matrix = new Float32Array(signals,pos,n*V); pos += 4*n*V;
      series[k] = {times,durations,matrix};
    }
    if (pos !== signals.byteLength) throw Error('La matriz no coincide con los segmentos disponibles.');
    return {series,mesh:meshFrom(surface)};
  })().catch(error=>{loading=null;throw error;});
  return loading;
}

// Independent of the example signals: every run uses these same vertex indices.
export function surfaceBytes() {
  if (!surfaceDownload) surfaceDownload=download('cortical-superficie.bin',surfaceSHA256).catch(error=>{surfaceDownload=null;throw error;});
  return surfaceDownload;
}

function meshFrom(bytes) {
  if (cachedMesh) return cachedMesh;
  if (bytes.byteLength !== 2*(H*3*4+F*3*2)) throw Error('La malla de fsaverage5 está incompleta.');
  const mesh=[];
  let pos=0;
  for (let i=0;i<2;i++) {
    const xyz=new Float32Array(bytes,pos,H*3);pos+=4*H*3;
    const faces=new Uint16Array(bytes,pos,F*3);pos+=2*F*3;
    mesh.push({xyz,faces});
  }
  cachedMesh=mesh;
  return mesh;
}

const precision = time => Math.round(time*10000)/10000;
function number(params,key,fallback) {
  const raw = params.get(key);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw Error('Indique tiempos y ángulo numéricos.');
  return n;
}
function selections(series, metadata, params, marks) {
  const aligned = params.get('align') || 'start', view = params.get('view') || 'lateral', angle=number(params,'angle',0);
  if (!['start','landmark'].includes(aligned) || !['lateral','medial','dorsal','ventral'].includes(view) || Math.abs(angle)>180) throw Error('La vista, el ángulo o la alineación no son válidos.');
  const offsets = {A:0,B:0}, intervals = {};
  for (const k of K) {
    if (aligned==='landmark') {
      offsets[k]=number(params,k.toLowerCase(),marks?.[k]);
      if (!Number.isFinite(offsets[k]) || offsets[k]<0 || offsets[k]>600) throw Error('Indique cuándo aparece el requisito en ambas piezas.');
    }
    intervals[k]=Array.from(series[k].times,(t,i)=>({
      i, start:t-offsets[k], end:Math.min(t+series[k].durations[i],metadata.inputs[k].duration)-offsets[k]
    })).filter(r=>r.end>r.start);
  }
  const ticks = row => precision(row.start)+'/'+precision(row.end);
  const lookup = new Map(intervals.B.map(row=>[ticks(row),row]));
  const common = metadata.inputs.A.type===metadata.inputs.B.type ? intervals.A.flatMap(a=>{
    const b=lookup.get(ticks(a));return b?[{start:precision(a.start),end:precision(a.end),A:a.i,B:b.i}]:[];
  }) : [];
  const all=intervals.A.concat(intervals.B);
  const extent=[Math.min(...all.map(x=>x.start)),Math.max(...all.map(x=>x.end))];
  const start=Math.max(extent[0],number(params,'start',common[0]?.start??extent[0]));
  const end=Math.min(extent[1],number(params,'end',Math.min(common.at(-1)?.end??extent[1],start+6)));
  if (end<=start || end<=extent[0] || start>=extent[1]) throw Error('La ventana solicitada queda fuera de las piezas.');
  const inside = x=>x.start>=start-0.0001 && x.end<=end+0.0001;
  return {aligned,view,angle,offsets,intervals,extent,interval:[start,end],common,selected:common.filter(inside),inside};
}

function compare(series,metadata,selection) {
  const {common, selected, intervals, inside}=selection;
  const signals={}, numeric={}, excluded={}, distance=[];
  let difference=0,signal=0;
  for (const k of K) {
    const {matrix}=series[k];
    for (const v of matrix) signal=Math.max(signal,Math.abs(v));
    const rows=selected.length?selected.map(x=>({i:x[k],start:x.start,end:x.end})):intervals[k].filter(inside);
    let sumDuration=0;
    const mean=new Float64Array(V);
    for(const {i,start,end} of rows) {
      const dt=end-start, offset=i*V;
      for(let v=0;v<V;v++) mean[v]+=matrix[offset+v]*dt;
      sumDuration+=dt;
    }
    if(sumDuration) for(let v=0;v<V;v++) mean[v]/=sumDuration;
    signals[k]=sumDuration?mean:null;
    excluded[k]=series[k].times.length-common.length;
  }
  for(const row of common) {
    let squared=0;
    const a=series.A.matrix,b=series.B.matrix,ia=row.A*V,ib=row.B*V;
    for(let v=0;v<V;v++){
      const delta=b[ib+v]-a[ia+v];difference=Math.max(difference,Math.abs(delta));squared+=delta*delta;
    }
    distance.push({time:row.start,value:Math.sqrt(squared/V)});
  }
  signals.difference=selected.length?signals.B.map((b,i)=>b-signals.A[i]):null;
  for(const k of [...K,'difference']) numeric[k]=signals[k]?signals[k].reduce((sum,v)=>sum+v,0)/V:null;
  return {signals,scales:{signal,difference},excluded,numeric,distance};
}

// ColorBrewer PuOr and RdBu, reversed as in the Python figures.
const palettes = {
  signal:['2d004b','542788','8073ac','b2abd2','d8daeb','f7f7f7','fee0b6','fdb863','e08214','b35806','7f3b08'],
  difference:['053061','2166ac','4393c3','92c5de','d1e5f0','f7f7f7','fddbc7','f4a582','d6604d','b2182b','67001f']
};
function palette(stops) {
  const colors=stops.map(s=>[0,2,4].map(i=>parseInt(s.slice(i,i+2),16))), out=new Uint8ClampedArray(3*257);
  for(let i=0;i<=256;i++){
    const p=(colors.length-1)*i/256, j=Math.min(colors.length-2,Math.floor(p));
    for(let k=0;k<3;k++)out[i*3+k]=colors[j][k]*(j+1-p)+colors[j+1][k]*(p-j);
  }
  return out;
}
const lut = Object.fromEntries(Object.entries(palettes).map(([k,v])=>[k,palette(v)]));
const W=376, HEIGHT=203;

// Depth buffering selects the visible fsaverage5 triangle at each pixel.
// Barycentric interpolation keeps colors in the same scale as the legend.
function projection(mesh, view, angle, side) {
  const azimuth=({lateral:[180,0], medial:[0,180], dorsal:[0,0],ventral:[0,0]}[view][side]+angle)*Math.PI/180;
  const elevation=(view==='dorsal'?90:view==='ventral'?-90:0)*Math.PI/180;
  const ca=Math.cos(azimuth),sa=Math.sin(azimuth),ce=Math.cos(elevation),se=Math.sin(elevation);
  const {xyz,faces}=mesh, x=new Float64Array(H),y=new Float64Array(H),z=new Float64Array(H);
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(let i=0;i<H;i++){
    const a=xyz[3*i],b=xyz[3*i+1],c=xyz[3*i+2];
    x[i]=-sa*a+ca*b;y[i]=se*(ca*a+sa*b)-ce*c;z[i]=ce*(ca*a+sa*b)+se*c;
    minX=Math.min(minX,x[i]);maxX=Math.max(maxX,x[i]);minY=Math.min(minY,y[i]);maxY=Math.max(maxY,y[i]);
  }
  const scale=Math.min((W-14)/(maxX-minX),(HEIGHT-12)/(maxY-minY)),cx=(maxX+minX)/2,cy=(maxY+minY)/2;
  for(let i=0;i<H;i++){x[i]=(x[i]-cx)*scale+W/2;y[i]=(y[i]-cy)*scale+HEIGHT/2;}
  const depth=new Float32Array(W*HEIGHT).fill(-Infinity), triangles=new Int32Array(W*HEIGHT).fill(-1);
  const weights1=new Float32Array(W*HEIGHT),weights2=new Float32Array(W*HEIGHT);
  for(let f=0;f<faces.length;f+=3){
    const i=faces[f],j=faces[f+1],k=faces[f+2];
    const x0=x[i],y0=y[i],x1=x[j],y1=y[j],x2=x[k],y2=y[k];
    const den=(y1-y2)*(x0-x2)+(x2-x1)*(y0-y2);
    if(Math.abs(den)<1e-8)continue;
    const firstX=Math.max(0,Math.floor(Math.min(x0,x1,x2))), lastX=Math.min(W-1,Math.ceil(Math.max(x0,x1,x2)));
    const firstY=Math.max(0,Math.floor(Math.min(y0,y1,y2))), lastY=Math.min(HEIGHT-1,Math.ceil(Math.max(y0,y1,y2)));
    for(let py=firstY;py<=lastY;py++)for(let px=firstX;px<=lastX;px++){
      const dx=px+.5-x2,dy=py+.5-y2,w0=((y1-y2)*dx+(x2-x1)*dy)/den,w1=((y2-y0)*dx+(x0-x2)*dy)/den,w2=1-w0-w1;
      if(w0<0||w1<0||w2<0)continue;
      const d=z[i]*w0+z[j]*w1+z[k]*w2, n=py*W+px;
      if(d>depth[n]){depth[n]=d;triangles[n]=f;weights1[n]=w0;weights2[n]=w1;}
    }
  }
  return {faces,triangles,weights1,weights2,base:side*H};
}
function geometry(mesh,view,angle) {
  const key=view+'/'+angle;
  if(lastProjection?.key!==key)lastProjection={key,hemis:mesh.map((m,i)=>projection(m,view,angle,i))};
  return lastProjection.hemis;
}
const fmt = v=>new Intl.NumberFormat('es-ES',{maximumSignificantDigits:4}).format(v);
function figure(values,limit,key,geometries,sel) {
  if(!values)return null;
  const canvas=document.createElement('canvas');canvas.width=800;canvas.height=327;
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,800,327);
  ctx.fillStyle='#242627';ctx.textAlign='center';ctx.font='bold 20px system-ui';
  ctx.fillText((key==='difference'?'B − A':'Pieza '+key)+' · '+fmt(sel.interval[0])+'–'+fmt(sel.interval[1])+' s',400,24);
  ctx.font='14px system-ui';ctx.fillText('Hemisferio izquierdo',208,47);ctx.fillText('Hemisferio derecho',592,47);
  const colors=lut[key==='difference'?'difference':'signal'];
  for(let side=0;side<2;side++){
    const {faces,triangles,weights1,weights2,base}=geometries[side];
    const pixels=ctx.createImageData(W,HEIGHT);pixels.data.fill(255);
    for(let n=0;n<triangles.length;n++){
      const f=triangles[n];if(f<0)continue;
      const u=weights1[n],v=weights2[n];
      const value=values[base+faces[f]]*u+values[base+faces[f+1]]*v+values[base+faces[f+2]]*(1-u-v);
      const ix=3*Math.max(0,Math.min(256,Math.round(128+(limit?128*value/limit:0))));
      pixels.data[4*n]=colors[ix];pixels.data[4*n+1]=colors[ix+1];pixels.data[4*n+2]=colors[ix+2];
    }
    ctx.putImageData(pixels,20+side*384,53);
  }
  for(let i=0;i<=256;i++){ctx.fillStyle='rgb('+colors.slice(i*3,i*3+3).join(',')+')';ctx.fillRect(272+i,266,1,10);}
  ctx.fillStyle='#242627';ctx.font='13px system-ui';
  ctx.fillText(limit?'−'+fmt(limit):'0',272,293);ctx.fillText('0',400,293);ctx.fillText(limit?'+'+fmt(limit):'0',528,293);
  ctx.fillText('Unidades relativas del modelo',400,312);
  return canvas.toDataURL('image/png');
}

function renderWindow(series,mesh,params,reference,marks) {
  const metadata=reference.metadata;
  const sel=selections(series,metadata,params,marks), c=compare(series,metadata,sel);
  const geo=geometry(mesh,sel.view,sel.angle), maps={},excerpts={};
  for(const k of [...K,'difference']) maps[k]=figure(c.signals[k],c.scales[k==='difference'?'difference':'signal'],k,geo,sel);
  for(const k of K) {
    const [start,end]=sel.interval.map(n=>n+sel.offsets[k]);
    excerpts[k]=(metadata.inputs[k].blocks||[]).filter(x=>x.start<end&&x.end>start).map(x=>x.text).join(' ');
  }
  return {interval:sel.interval,extent:sel.extent,aligned:sel.aligned,offsets:sel.offsets,view:sel.view,angle:sel.angle,
    matched:sel.selected.length,available:sel.common.length,comparable:!!sel.selected.length,scales:c.scales,numeric:c.numeric,
    distance:c.distance,excluded:c.excluded,excerpts,maps,
    summary:(sel.selected.length?sel.selected.length+' segmentos emparejados. Un valor positivo de B − A indica una predicción mayor en B.':
      metadata.inputs.A.type!==metadata.inputs.B.type ? 'Las piezas tienen distinta modalidad. Se presentan predicciones individuales.' :
      'La ventana carece de segmentos completos con la misma cobertura. Se presentan las predicciones individuales disponibles.')+' '+(metadata.scope||''),
    metadata:{...metadata,visualization:'Proyección local de las superficies infladas de fsaverage5 (Nilearn), con escala lineal e interpolación por vértice.'}};
}

export async function windowResult(params,reference,marks) {
  const {series,mesh}=await assets();
  return renderWindow(series,mesh,params,reference,marks);
}

export function portableWindow(series,surface,params,reference,marks) {
  return renderWindow(series,meshFrom(surface),params,reference,marks);
}

function readBase64(encoded,expected) {
  if (typeof encoded!=='string' || encoded.length!==4*Math.ceil(expected/3)) throw Error('La matriz cortical tiene un tamaño incorrecto.');
  let bytes;
  try {
    if (typeof Uint8Array.fromBase64==='function') bytes=Uint8Array.fromBase64(encoded);
    else {
      const raw=atob(encoded);
      bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    }
  } catch {throw Error('La matriz cortical contiene datos binarios ilegibles.');}
  if(bytes.byteLength!==expected)throw Error('La matriz cortical está incompleta.');
  return bytes.buffer;
}

function readBlocks(source,text,duration) {
  if(source===undefined)return;
  const paragraphs=text?.trim().split(/\n\s*\n/).filter(Boolean);
  if(!paragraphs || !Array.isArray(source) || source.length>paragraphs.length) throw Error('Los hitos de locución no corresponden a la pieza.');
  let priorEnd=0, priorIndex=-1;
  return source.map(row=>{
    if(!Number.isInteger(row?.index) || row.index<=priorIndex || row.index>=paragraphs.length ||
       !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.start<priorEnd-0.001 || row.start<0 ||
       row.end<=row.start || row.end>duration+0.001) throw Error('La temporización de la locución no es válida.');
    priorEnd=row.end;priorIndex=row.index;
    return {start:row.start,end:row.end,text:paragraphs[row.index].trim()};
  });
}

function checkReference(series,reference) {
  const close=(a,b)=>a===b || (Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-7+1e-5*Math.abs(b));
  const params=new URLSearchParams({align:reference.aligned,start:reference.interval[0],end:reference.interval[1]});
  const sel=selections(series,reference.metadata,params,reference.offsets);
  const c=compare(series,reference.metadata,sel);
  if (sel.selected.length!==reference.matched || sel.common.length!==reference.available ||
      !['signal','difference'].every(k=>close(c.scales[k],reference.scales[k])) ||
      ![...K,'difference'].every(k=>close(c.numeric[k],reference.numeric[k])) ||
      !c.distance.every((point,i)=>close(point.time,reference.distance[i]?.time) && close(point.value,reference.distance[i]?.value))) {
    throw Error('Las matrices corticales no reproducen los valores de la ficha original.');
  }
}

// The encoded layout uses the same little-endian arrays as the model adapter
// and the published demonstration. No vertices are inferred or resampled here.
export async function importSignals(source,reference,input) {
  const meta=reference.metadata;
  if (source?.format!=='neuro-n.senales-corticales' || source.version!==1 || source.runId!==meta.runId ||
      source.mesh!=='fsaverage5' || source.vertices!==V) throw Error('La señal cortical pertenece a otra ejecución o superficie.');
  const series={}, blocks={};
  for (const k of K) {
    const piece=source.pieces?.[k], official=meta.inputs[k], length=official.duration;
    // Container timestamps may leave a partial 31st bin at the 30 s boundary.
    const text=official.type==='text', rows=piece?.rows, limit=text?120:31;
    if (!Number.isInteger(rows) || rows<1 || rows>limit || !Number.isFinite(length) || length<=0 || length>(text?600:30.05) ||
        piece.inputSHA256!==input.sha256[k] || !/^[a-f0-9]{64}$/.test(piece.sha256)) throw Error('La señal de la pieza '+k+' no corresponde a esta ronda.');
    const buffer=readBase64(piece.data,rows*(16+4*V));
    if (await digest(buffer)!==piece.sha256) throw Error('La huella SHA-256 de la señal '+k+' no coincide.');
    const times=new Float64Array(buffer,0,rows),durations=new Float64Array(buffer,8*rows,rows);
    const matrix=new Float32Array(buffer,16*rows,rows*V);
    if (!times.every((t,i)=>Number.isFinite(t) && t>=-0.0001 && t<length-0.0001 && (!i||t-times[i-1]>=0.999)) ||
        !durations.every(dt=>Number.isFinite(dt)&&Math.abs(dt-1)<=0.000101) || !matrix.every(Number.isFinite)) {
      throw Error('La matriz cortical contiene tiempos, duraciones o vértices inválidos.');
    }
    series[k]={times,durations,matrix};
    if(piece.blocks!==undefined)blocks[k]=readBlocks(piece.blocks,input.pieces[k].text,length);
  }
  checkReference(series,reference);
  return {series,blocks};
}
