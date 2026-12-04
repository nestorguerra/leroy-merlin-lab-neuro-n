"""Serie cortical portable sin pérdida. La malla común se distribuye con el visor web."""
import base64
import hashlib
import json
import math
import re
from pathlib import Path


def export_signals(storage, job):
    import numpy as np

    run_id = job["id"]
    if not isinstance(run_id,str) or not re.fullmatch(r"[a-f0-9]{32}",run_id) or job["status"] != "done":
        raise ValueError("La predicción debe haber terminado antes de exportar su serie.")
    root = Path(storage)/"tribe"
    origin = json.loads((root/run_id/"job.json").read_text(encoding="utf-8"))
    report = job["result"]["metadata"]
    if (origin["id"] != run_id or origin["status"] != "done" or origin["roundId"] != job["roundId"] or
        report.get("runId") != run_id or report.get("mesh") != "fsaverage5" or report.get("vertices") != 20484):
        raise ValueError("La serie y el informe no corresponden a la misma ejecución.")
    pieces = {}
    for key in ("A","B"):
        cache_key = origin["cache"][key]
        if not re.fullmatch(r"[a-f0-9]{64}",cache_key):
            raise ValueError("No se reconoce la caché científica de la pieza.")
        folder = root/"cache"/cache_key
        meta = json.loads((folder/"meta.json").read_text(encoding="utf-8"))
        digest = meta["sha256"]
        descriptor = report["inputs"][key]
        if (not re.fullmatch(r"[a-f0-9]{64}",digest) or descriptor["sha256"] != digest or
            origin["inputs"][key]["sha256"] != digest or meta["type"] != descriptor["type"]):
            raise ValueError("El informe y los bloques no pertenecen a la misma pieza.")
        length = float(meta["duration"])
        if not math.isfinite(length) or length <= 0 or abs(length-float(descriptor["duration"])) > 1e-4:
            raise ValueError("La duración de la señal no coincide con su ficha.")
        if meta["type"] != "text" and length > 30.05:
            raise ValueError("El perfil de nube admite hasta 30 s de audio o vídeo.")
        with np.load(folder/"signal.npz",allow_pickle=False) as archive:
            times = np.asarray(archive["times"],dtype="<f8")
            durations = np.asarray(archive["durations"],dtype="<f8")
            matrix = np.asarray(archive["matrix"],dtype="<f4",order="C")
        n = len(times)
        if not 1 <= n <= 120 or times.shape != (n,) or durations.shape != (n,) or matrix.shape != (n,20484):
            raise ValueError("El número de segmentos no es admisible en la nube docente.")
        if (not np.isfinite(matrix).all() or not np.isfinite(times).all() or not np.isfinite(durations).all() or
            (times < -.0001).any() or (times >= length).any() or (np.diff(times) < .999).any() or
            not np.allclose(durations,1.0,rtol=0,atol=.0001)):
            raise ValueError("La matriz contiene valores o tiempos incompatibles con la malla de 1 Hz.")
        payload = times.tobytes()+durations.tobytes()+matrix.tobytes()
        item = {"inputSHA256":digest,"rows":n,"sha256":hashlib.sha256(payload).hexdigest(),
                "data":base64.b64encode(payload).decode("ascii")}
        if meta["type"] == "text":
            blocks = []
            for index,block in enumerate(meta.get("transcript",[])):
                begin,end = float(block["start"]),float(block["end"])
                if not 0 <= begin < end <= length + .0001 or (blocks and begin < blocks[-1]["end"]):
                    raise ValueError("El bloque de locución no tiene una temporización válida.")
                blocks.append({"index":index,"start":begin,"end":end})
            item["blocks"] = blocks
        pieces[key] = item
    return {"format":"neuro-n.senales-corticales","version":1,"runId":run_id,
            "mesh":"fsaverage5","vertices":20484,"pieces":pieces}
