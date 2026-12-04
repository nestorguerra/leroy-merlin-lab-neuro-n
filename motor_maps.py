"""Contraste sobre segmentos reales de fsaverage5, con escalas invariantes al cambiar de ventana."""
import base64
import functools
import io
import math
from pathlib import Path

from motor import read_json


def options(query, landmarks):
    def val(name, default):
        item = query.get(name, default)
        return item[0] if isinstance(item,(list,tuple)) and item else item
    def number(name, default=None):
        value = val(name, default)
        if value is None or value == "":
            return None
        try:
            n = float(value)
        except (ValueError,TypeError) as err:
            raise ValueError("Introduzca una ventana en segundos.") from err
        if not math.isfinite(n) or abs(n)>3600:
            raise ValueError("La ventana temporal queda fuera de rango.")
        return n
    align, view = val("align","start"), val("view","lateral")
    if align not in ("start","landmark") or view not in ("lateral","medial","dorsal","ventral"):
        raise ValueError("Alineación o vista desconocida.")
    offsets = {k:0.0 for k in ("A","B")}
    if align == "landmark":
        for k in offsets:
            offsets[k] = number(k.lower(),landmarks.get(k))
            if offsets[k] is None or not 0 <= offsets[k] <= 600:
                raise ValueError("Indique en segundos dónde aparece el requisito en ambas piezas.")
    start, end = number("start"), number("end")
    if start is not None and end is not None and end<=start:
        raise ValueError("El final debe ser posterior al inicio.")
    angle = number("angle", 0)
    if angle is None or not -180 <= angle <= 180:
        raise ValueError("Indique un giro entre −180 y 180 grados.")
    return {"start":start,"end":end,"align":align,"offsets":offsets,"view":view,"angle":angle}


def align_rows(times, durations, lengths, offsets):
    """Match complete coverage, including partial end bins, to 0.1 ms precision."""
    ticks = {}
    for k in ("A","B"):
        ticks[k] = {}
        for i,(t,d) in enumerate(zip(times[k],durations[k])):
            begin, end = float(t), min(float(t+d),float(lengths[k]))
            if end > begin:
                interval = (round(begin-offsets[k],4), round(end-offsets[k],4))
                if interval in ticks[k]:
                    raise ValueError("Tiempos de segmento ambiguos.")
                ticks[k][interval] = i
    common = sorted(ticks["A"].keys() & ticks["B"].keys())
    return [(s,e,ticks["A"][(s,e)],ticks["B"][(s,e)]) for s,e in common]


def comparison(matrices,times,durations,metas,opts):
    import numpy as np
    keys = ("A","B")
    offsets = opts["offsets"]
    lengths = {k:metas[k]["duration"] for k in keys}
    same = metas["A"]["type"] == metas["B"]["type"]
    paired = align_rows(times,durations,lengths,offsets) if same else []
    tick_min = min(float(times[k].min())-offsets[k] for k in keys)
    tick_max = max(min(float((times[k]+durations[k]).max()),lengths[k])-offsets[k] for k in keys)
    start = opts["start"] if opts["start"] is not None else (paired[0][0] if paired else tick_min)
    end = opts["end"] if opts["end"] is not None else min(paired[-1][1] if paired else tick_max,start+6)
    if end <= start or end <= tick_min or start >= tick_max:
        raise ValueError("La ventana solicitada queda fuera de las piezas.")
    start,end=max(tick_min,start),min(tick_max,end)
    selected = [r for r in paired if r[0]>=start-1e-4 and r[1]<=end+1e-4]
    diff_scale, curve = 0.0, []
    for s,_,ia,ib in paired:
        diff = matrices["B"][ib].astype("float64")-matrices["A"][ia]
        diff_scale = max(diff_scale,float(np.max(np.abs(diff))))
        curve.append({"time":s,"value":float(np.sqrt(np.mean(np.square(diff))))})
    maps = {}
    def weighted(k,indices,weights):
        if not len(indices):
            return None
        return np.average(matrices[k][indices],axis=0,weights=weights)
    for k in keys:
        if selected:
            ix = 2 if k=="A" else 3
            maps[k] = weighted(k,[r[ix] for r in selected],[r[1]-r[0] for r in selected])
        else:
            begins = times[k]-offsets[k]
            ends = np.minimum(times[k]+durations[k],lengths[k])-offsets[k]
            use = np.where((begins>=start-1e-4)&(ends<=end+1e-4))[0]
            maps[k] = weighted(k,use,(ends-begins)[use])
    maps["difference"] = maps["B"]-maps["A"] if selected else None
    scale = max(float(np.max(np.abs(matrices[k]))) for k in keys)
    summary = (
        f"{len(selected)} segmentos emparejados. Un valor positivo de B − A indica una predicción mayor en B."
        if selected else ("Las piezas tienen distinta modalidad. Se presentan predicciones individuales." if not same else
                          "La ventana carece de segmentos completos con la misma cobertura. Se presentan las predicciones individuales disponibles."))
    excerpts = {}
    for k in keys:
        a,b=start+offsets[k],end+offsets[k]
        excerpts[k] = " ".join(w["text"] for w in metas[k].get("transcript",[]) if w["start"]<b and w["end"]>a)
    numeric = {k:float(v.mean()) if v is not None else None for k,v in maps.items()}
    response = {"interval":[start,end],"extent":[tick_min,tick_max],"aligned":opts["align"],"offsets":offsets,
                "view":opts["view"],"angle":opts["angle"],"scales":{"signal":scale,"difference":diff_scale},
                "distance":curve,"matched":len(selected),"available":len(paired),"comparable":bool(selected),
                "excluded":{k:len(times[k])-len(paired) for k in keys},"numeric":numeric,"excerpts":excerpts,"summary":summary}
    return maps,response


@functools.lru_cache(maxsize=1)
def meshes():
    from nilearn.datasets import fetch_surf_fsaverage
    from nilearn.surface import load_surf_mesh
    brain = fetch_surf_fsaverage(mesh="fsaverage5")
    result = []
    for hemi in ("left","right"):
        mesh = load_surf_mesh(brain["infl_"+hemi])
        if len(mesh.coordinates)!=10242:
            raise ValueError("La malla de superficie no tiene 10.242 vértices por hemisferio.")
        result.append((mesh,brain["sulc_"+hemi]))
    return result


def figure(signal, limit, title, opts, interval):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import Normalize
    from nilearn.plotting import plot_surf_stat_map
    import numpy as np
    fig = plt.figure(figsize=(7.1,3.8),dpi=105)
    try:
        # Positive and negative values keep their sign in all three views.
        cmap = "RdBu_r" if title=="B − A" else "PuOr_r"
        effective = max(float(limit),1e-12)
        for i,((mesh,sulcus),vertices) in enumerate(zip(meshes(),np.split(signal,2))):
            hemi = ("left","right")[i]
            ax=fig.add_subplot(1,2,i+1,projection="3d")
            view = opts["view"]
            if opts["angle"]:
                directions = {"lateral":(0,180 if i==0 else 0),"medial":(0,0 if i==0 else 180),"dorsal":(90,0),"ventral":(-90,0)}
                elevation,azimuth=directions[view]
                view=(elevation,azimuth+opts["angle"])
            plot_surf_stat_map(mesh,vertices,hemi=hemi,view=view,axes=ax,figure=fig,colorbar=False,
                               bg_map=sulcus,bg_on_data=True,darkness=None,cmap=cmap,vmin=-effective,vmax=effective,symmetric_cbar=True,threshold=None)
            ax.set_title(("Hemisferio izquierdo","Hemisferio derecho")[i],fontsize=9)
        fig.subplots_adjust(left=.01,right=.99,top=.81,bottom=.22,wspace=.02)
        fig.suptitle(f"{title} · {interval[0]:g}–{interval[1]:g} s"+(" · canal acústico" if opts.get("acoustic") else ""),fontsize=13)
        bar=fig.add_axes((.28,.13,.44,.032))
        artist=plt.cm.ScalarMappable(norm=Normalize(-effective,effective),cmap=cmap)
        cb=fig.colorbar(artist,cax=bar,orientation="horizontal",ticks=[-effective,0,effective] if limit else [0])
        cb.ax.tick_params(labelsize=8)
        cb.set_label("Unidades relativas del modelo",size=8)
        buffer=io.BytesIO()
        fig.savefig(buffer,format="png",facecolor="white",bbox_inches="tight")
        return "data:image/png;base64,"+base64.b64encode(buffer.getvalue()).decode("ascii")
    finally:
        plt.close(fig)


def render(root,job_id,opts):
    import numpy as np
    base = Path(root)
    job = read_json(base/job_id/"job.json")
    metas, matrices, times, durations = {},{},{},{}
    for k,cache in job["cache"].items():
        folder = base/"cache"/cache
        metas[k] = read_json(folder/"meta.json")
        with np.load(folder/"signal.npz",allow_pickle=False) as archive:
            matrices[k],times[k],durations[k] = (archive[field] for field in ("matrix","times","durations"))
    maps,report = comparison(matrices,times,durations,metas,opts)
    figures = {}
    for k,signal in maps.items():
        limit = report["scales"]["difference" if k=="difference" else "signal"]
        figures[k] = figure(signal,limit,"B − A" if k=="difference" else "Pieza "+k,dict(opts, acoustic=metas["A"]["runtime"].get("profile")=="acoustic"),report["interval"]) if signal is not None else None
    report["maps"] = figures
    if metas["A"]["runtime"].get("profile") == "acoustic":
        report["summary"] += " Solo canal acústico del estímulo. En textos, el modelo recibe una locución de referencia."
    
    report["metadata"] = dict(metas["A"]["runtime"],runId=job_id,nominalHz=1,license="CC BY-NC 4.0",author="Meta Platforms, Inc.",
                              legend="Predicción de señal BOLD para el sujeto medio",
                              inputs={k:{field:metas[k][field] for field in ("type","duration","sha256","modalities","outside")} for k in metas})
    for k in metas:
        if metas[k].get("audioSHA256"):
            report["metadata"]["inputs"][k]["audioSHA256"] = metas[k]["audioSHA256"]
        if metas[k]["type"] == "text":
            report["metadata"]["inputs"][k]["blocks"] = metas[k].get("transcript",[])
    return report
