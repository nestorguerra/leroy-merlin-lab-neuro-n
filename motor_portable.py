"""Entrada/salida del cuaderno o del runtime privado. Exporta predicciones trazables para la web estática."""
import argparse
import hashlib
import json
import os
import time
from pathlib import Path
import motor
from motor_maps import options,render


def convert(input_file,output_file,storage,include_views=True):
    data=motor.read_json(input_file)
    if data.get("format")!="neuro-n.entrada-tribe" or data.get("version")!=1:
        raise ValueError("Seleccione la entrada TRIBE descargada desde Neuro N.")
    job=motor.start(data["roundId"],data,storage)
    last=None
    while job["status"] in ("running","queued"):
        if job["message"]!=last:
            print(job["message"],flush=True)
            last=job["message"]
        time.sleep(2)
        job=motor.get(job["id"],storage)
    if job["status"]!="done":
        raise RuntimeError(job["message"])
    rep=job["result"]
    fields=rep["metadata"]["inputs"]
    if not all(fields[k]["sha256"]==data["sha256"][k] for k in ("A","B")):
        raise ValueError("Las huellas no coinciden con la entrada exportada.")
    views=[]
    if include_views and rep["distance"]:
        peak=max(rep["distance"],key=lambda p:p["value"])["time"]
        bounds=rep["extent"]
        begin=max(bounds[0],peak-2)
        finish=min(bounds[1],peak+3)
        if [begin,finish]!=rep["interval"]:
            views.append(motor.get(job["id"],storage,{"start":begin,"end":finish}))
        # Use the actual synthesized start of the named requirement if recorded in both pieces.
        landmarks=data.get("landmarks") or {}
        if not landmarks:
            source=Path(storage)/"tribe"/job["id"]/"job.json"
            if source.is_file():
                record=motor.read_json(source)
                blocks={k:motor.read_json(source.parent.parent/"cache"/record["cache"][k]/"meta.json").get("transcript",[]) for k in ("A","B")}
                hits={k:[b["start"] for b in blocks[k] if b["text"].splitlines()[0].strip().lower()=="requisito"] for k in blocks}
                if all(len(hits[k])==1 for k in hits):
                    landmarks={k:hits[k][0] for k in hits}
        if all(k in landmarks for k in ("A","B")):
            v=motor.get(job["id"],storage,{"align":"landmark","a":landmarks["A"],"b":landmarks["B"],"start":0,"end":min(5,fields["A"]["duration"]-float(landmarks["A"]),fields["B"]["duration"]-float(landmarks["B"]))})
            views.append(v)
    output={"format":"neuro-n.resultado-tribe","version":1,"job":job,"views":views}
    motor.write_json(output_file,output)
    print("Resultado para importar:",output_file,flush=True)
    return output


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--storage",type=Path,required=True)
    parser.add_argument("--first-only",action="store_true")
    args=parser.parse_args()
    convert(args.input,args.output,args.storage,not args.first_only)
