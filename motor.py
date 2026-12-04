"""Interfaz privada para el proceso de inferencia. Importable sin paquetes científicos."""
import base64
import hashlib
import importlib.util
import json
import math
import multiprocessing
import os
import re
import shutil
import threading
import uuid
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

CODE = "af58661791a351a448a489042a28f6c37e1c14b7"
WEIGHTS = "f894e783020944dcd96e5568550afe2aa9743f9f"
ADAPTER = "neuro-n-es-3"
DIDACTIC_PERMISSION = "Demostración exclusivamente didáctica, confirmada por Néstor el 04/12/2026."
MODEL = "facebook/tribev2"
_pool = None
_render_pool = None
_lock = threading.RLock()
_active = {}
_session = uuid.uuid4().hex


def status():
    base = {"enabled": False, "model": MODEL, "license": "CC BY-NC 4.0", "revision": CODE, "scope":"docencia exclusivamente", "permission":DIDACTIC_PERMISSION, "profile":os.getenv("TRIBE_PROFILE","full")}
    if os.getenv("TRIBE_ENABLED") != "1":
        return dict(base, message="Uso didáctico confirmado. Motor de inferencia sin conectar.")
    if os.getenv("TRIBE_REMOTE_URL"):
        from motor_remote import call
        try:
            remote = call("/status", timeout=4)
            return dict(base, enabled=bool(remote.get("enabled")), message=remote.get("message", "Estado desconocido"), remote=True)
        except (ValueError, OSError) as exc:
            return dict(base, message=str(exc), remote=True)
    absent = [x for x in ("tribev2", "numpy", "nilearn", "matplotlib", "pandas") if importlib.util.find_spec(x) is None]
    profile = os.getenv("TRIBE_PROFILE", "full")
    if profile not in ("acoustic", "audiovisual", "full"):
        return dict(base, message="Perfil del motor no reconocido.")
    bins = () if profile in ("acoustic","audiovisual") else ("ffmpeg", "ffprobe", "espeak-ng", "whisperx")
    if profile in ("acoustic","audiovisual") and importlib.util.find_spec("espeakng_loader") is None:
        absent.append("espeakng-loader")
    absent += [x for x in bins if not shutil.which(x)]
    if absent:
        return dict(base, message="Falta preparar el entorno GPU: " + ", ".join(absent))
    if profile=="audiovisual":
        return dict(base, enabled=True, message="TRIBE v2 docente · imagen de vídeo con V-JEPA 2 y sonido con W2V-BERT, según las pistas.")
    return dict(base, enabled=True, message=("TRIBE v2 docente · solo canal acústico. Los textos se locutan en castellano." if profile=="acoustic" else "TRIBE v2 docente multimodal. Se comprobarán pesos, extractores y GPU en la primera ejecución."))


def write_json(path, obj):
    tmp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    tmp.replace(path)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _stage(base, piece):
    kind = piece.get("type")
    if kind == "text":
        text = piece.get("text", "")
        if not isinstance(text, str) or not text.strip() or len(text) > 16000:
            raise ValueError("Introduzca una pieza de texto con un máximo de 16.000 caracteres.")
        content, suffix = text.encode("utf-8"), ".txt"
    elif kind in ("audio", "video"):
        suffix = Path(str(piece.get("name", ""))).suffix.lower()
        allowed = {".mp3", ".wav"} if kind == "audio" else {".mp4", ".webm"}
        if suffix not in allowed:
            raise ValueError("El formato debe ser MP4, WebM, WAV o MP3.")
        url = piece.get("dataUrl", "")
        prefix, _, raw = url.partition(",")
        if not prefix.startswith("data:") or not prefix.endswith(";base64") or len(raw) > 90 * 1024**2:
            raise ValueError("Archivo multimedia inválido o demasiado grande.")
        try:
            content = base64.b64decode(raw, validate=True)
        except (ValueError, TypeError) as err:
            raise ValueError("El archivo multimedia es ilegible.") from err
        if not content:
            raise ValueError("El archivo está vacío.")
    else:
        raise ValueError("Modalidad desconocida.")
    digest = hashlib.sha256(content).hexdigest()
    src = base / "sources"
    src.mkdir(mode=0o700, exist_ok=True)
    file = src / (digest + suffix)
    if not file.exists():
        tmp = src / uuid.uuid4().hex
        tmp.write_bytes(content)
        tmp.replace(file)
    return {"type": kind, "filename": file.name, "sha256": digest}


def _public(job):
    return {k: job[k] for k in ("id", "roundId", "status", "message", "pieces")}


def _error_finished(future, file):
    with _lock:
        try:
            future.result()
        except BaseException as e:
            job = read_json(file)
            if job["status"] in ("queued", "running"):
                job.update(status="error", message="El proceso de inferencia terminó antes de guardar resultados (" + type(e).__name__ + "). Puede reintentarlo.")
                write_json(file, job)
        finally:
            _active.pop(file.parent.name, None)


def _offsets(data):
    lm = data.get("landmarks") or {}
    result = {}
    for key in ("A", "B"):
        try:
            value = float(lm[key])
        except (KeyError, ValueError, TypeError):
            return {}
        if not math.isfinite(value) or not 0 <= value <= 600:
            return {}
        result[key] = value
    return result


def start(round_id, data, storage_dir):
    """Encola matrices y producto inicial. El cliente no puede habilitar este control."""
    state = status()
    if not state["enabled"]:
        raise PermissionError(state["message"])
    if os.getenv("TRIBE_REMOTE_URL"):
        from motor_remote import submit
        return submit(round_id, data, storage_dir)
    from motor_worker import run_job
    global _pool
    base = Path(storage_dir).resolve() / "tribe"
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    pieces = data.get("pieces", {})
    if not isinstance(pieces, dict) or not all(isinstance(pieces.get(k), dict) for k in ("A", "B")):
        raise ValueError("Se necesitan dos piezas.")
    with _lock:
        inputs = {k: _stage(base, pieces[k]) for k in ("A", "B")}
        recipe = {"roundId": str(round_id), "inputs": inputs, "landmarks": _offsets(data), "version": ADAPTER,
                  "code": CODE, "weights": WEIGHTS, "profile":os.getenv("TRIBE_PROFILE","full"), "env": os.getenv("TRIBE_ENV_REVISION", "")}
        key = hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[:32]
        folder = base / key
        folder.mkdir(mode=0o700, exist_ok=True)
        file = folder / "job.json"
        if file.is_file():
            last = read_json(file)
            if last["status"] == "done" or (key in _active and last["status"] in ("queued", "running")):
                return _public(last)
        if len(_active) >= 4:
            raise ValueError("El motor tiene cuatro análisis en curso. Espere a que finalice uno.")
        job = dict(recipe, id=key, session=_session, status="queued", message="Esperando turno en el motor privado.", pieces={"A":"pendiente", "B":"pendiente"})
        write_json(file, job)
        if _pool is None or getattr(_pool, "_broken", False):
            _pool = ProcessPoolExecutor(max_workers=1, mp_context=multiprocessing.get_context("spawn"))
        future = _pool.submit(run_job, str(base), key)
        _active[key] = future
        future.add_done_callback(lambda f: _error_finished(f, file))
        return _public(job)


def get(job_id, storage_dir, query=None):
    if not isinstance(job_id, str) or not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise FileNotFoundError("Análisis desconocido.")
    remote = Path(storage_dir).resolve() / "tribe-remote" / (job_id + ".json")
    if remote.is_file():
        from motor_remote import collect
        return collect(job_id, remote, query)
    folder = Path(storage_dir).resolve() / "tribe" / job_id
    file = folder / "job.json"
    job = read_json(file)
    if job["status"] in ("running", "queued") and job["session"] != _session:
        job.update(status="error", message="Se reinició el servidor. Vuelva a solicitar este análisis.")
    public = _public(job)
    if job["status"] == "done":
        from motor_maps import options, render
        selected = options(query or {}, job["landmarks"])
        if selected == options({}, job["landmarks"]):
            result = read_json(folder / "first.json")
        else:
            global _render_pool
            with _lock:
                if _render_pool is None or getattr(_render_pool, "_broken", False):
                    _render_pool = ProcessPoolExecutor(max_workers=1, mp_context=multiprocessing.get_context("spawn"))
            result = _render_pool.submit(render, str(folder.parent), job_id, selected).result(timeout=120)
        public["result"] = result
    return public
