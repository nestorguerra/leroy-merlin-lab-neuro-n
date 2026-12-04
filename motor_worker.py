"""Trabajo aislado. Únicamente importa ML después de la autorización registrada por el servidor."""
import hashlib
import importlib.metadata
import json
import math
import os
import subprocess
import unicodedata
import uuid
from pathlib import Path

from motor import ADAPTER, CODE, MODEL, WEIGHTS, read_json, write_json

_model = None
_model_folder = None


def command(args, stage, timeout=600, stdin=None):
    try:
        proc = subprocess.run(args, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ValueError(f"{stage}: {type(e).__name__}. Compruebe los binarios y la memoria disponible.") from e
    if proc.returncode:
        # ffmpeg and transcription tools may put source content or provider tokens in stderr.
        raise ValueError(f"{stage}: {Path(args[0]).name} terminó con código {proc.returncode}. Revise dependencias, códecs y caché de modelos.")
    return proc.stdout


def runtime(base):
    import torch
    from huggingface_hub import snapshot_download
    from tribev2.demo_utils import TribeModel
    global _model, _model_folder
    profile = os.getenv("TRIBE_PROFILE", "full")
    if profile == "full" and not torch.cuda.is_available():
        raise ValueError("Este checkpoint requiere una GPU CUDA para sus extractores.")
    meta = importlib.metadata.distribution("tribev2").read_text("direct_url.json")
    if json.loads(meta or "{}").get("vcs_info", {}).get("commit_id") != CODE:
        raise ValueError("Instale la revisión fijada de TRIBE v2 mediante el comando de motor_GPU.md.")
    if profile in ("acoustic", "audiovisual"):
        from huggingface_hub import hf_hub_download
        from motor_acoustic import AUDIO_REV
        public_audio = hf_hub_download("facebook/w2v-bert-2.0","model.safetensors",local_files_only=True)
        if Path(public_audio).parent.name != AUDIO_REV:
            raise ValueError("El extractor acústico no corresponde a la revisión fijada. Prepare la caché con motor_GPU.md.")
    if _model is None or _model_folder != base:
        snapshot = snapshot_download(MODEL, revision=WEIGHTS, allow_patterns=["best.ckpt","config.yaml"], local_files_only=True)
        device = "cuda" if torch.cuda.is_available() else "cpu"
        overrides = {"data.num_workers":0, "data.batch_size":1}
        if profile == "audiovisual":
            overrides["data.video_feature.image.device"] = device
            # V-JEPA 2 uses the image sequence. W2V-BERT handles the sound separately.
            overrides["data.video_feature.use_audio"] = False
        if profile in ("acoustic","audiovisual"):
            overrides["data.audio_feature.device"] = device
            if device == "cpu":
                torch.set_num_threads(min(6,os.cpu_count() or 2))
        _model = TribeModel.from_pretrained(snapshot, cache_folder=str(base / "features"), device=device, config_update=overrides)
        _model_folder = base
    if not math.isclose(float(_model.data.TR), 1.0, abs_tol=0.00001):
        raise ValueError("La frecuencia del modelo es incompatible con el visor a 1 Hz.")
    return _model


def probe(path):
    meta = json.loads(command(["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)], "Lectura del archivo"))
    streams = [s for s in meta.get("streams", []) if s.get("codec_type") in ("audio", "video") and not s.get("disposition", {}).get("attached_pic")]
    dur = float(meta["format"]["duration"])
    if not math.isfinite(dur) or not 0 < dur <= 600:
        raise ValueError("La duración debe estar entre 0 y 600 segundos.")
    times = [float(s.get("start_time", 0)) for s in streams if s.get("start_time") not in ("N/A", None)]
    if len(times) > 1 and max(times) - min(times) > 0.1:
        raise ValueError("Audio y vídeo tienen inicios desplazados. Exporte la pieza con las pistas sincronizadas desde el inicio.")
    return [s["codec_type"] for s in streams], dur


def spanish_words(wav, cache):
    # Separate CLI avoids dependency conflicts between WhisperX and Meta.
    name = "jonatasgrosman/wav2vec2-large-xlsr-53-spanish"
    command(["whisperx", str(wav), "--model", "large-v3", "--language", "es",
             "--device", "cuda", "--compute_type", "float16", "--align_model", name,
             "--output_dir", str(cache), "--output_format", "json"], "Transcripción y alineación en castellano", timeout=1800)
    segments = read_json(cache / (wav.stem + ".json")).get("segments", [])
    words = []
    for i, segment in enumerate(segments):
        for w in segment.get("words", []):
            if w.get("start") is None or w.get("end") is None:
                continue
            t, e = float(w["start"]), float(w["end"])
            word = str(w["word"]).strip()
            if word and math.isfinite(t) and math.isfinite(e) and 0 <= t < e:
                words.append({"type":"Word", "start":t, "duration":e-t, "text":word,
                              "language":"spanish", "sequence_id":i, "sentence":segment["text"],
                              "subject":"default", "timeline":"default"})
    if segments and not words and any(str(x.get("text", "")).strip() for x in segments):
        raise ValueError("WhisperX detectó una locución pero no alineó ninguna palabra en español.")
    return words


def normalized(text):
    return "".join(c if c.isalpha() else " " for c in unicodedata.normalize("NFC", text.lower())).split()


def events_for(path, kind, work):
    if os.getenv("TRIBE_PROFILE") == "audiovisual":
        from motor_visual import prepare
        return prepare(path,kind,work,command)
    if os.getenv("TRIBE_PROFILE") == "acoustic":
        from motor_acoustic import prepare
        return prepare(path,kind,work,command)
    import pandas as pd
    from neuralset.events.transforms import AddContextToWords, AddSentenceToWords, AddText, ChunkEvents, RemoveMissing
    from neuralset.events.utils import standardize_events
    original = path.read_text("utf-8") if kind == "text" else None
    if kind == "text":
        path = work / "referencia.wav"
        command(["espeak-ng", "-b", "1", "-v", "es", "-s", "150", "-w", str(path), "--stdin"],
                "Locución española de referencia", stdin=original.encode("utf-8"))
    streams, duration = probe(path)
    if kind == "video" and "video" not in streams:
        raise ValueError("La pieza de vídeo carece de una pista visual.")
    if kind in ("text","audio") and "audio" not in streams:
        raise ValueError("La pieza carece de una pista de sonido.")
    rows, words, modalities = [], [], []
    def add(etype, file):
        rows.append({"type":etype, "start":0.0, "filepath":str(file), "subject":"default", "timeline":"default"})
    if kind == "video":
        add("Video", path)
        modalities.append("vídeo")
    if "audio" in streams:
        wav = work / "voz.wav"
        command(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path),
                 "-map", "0:a:0", "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(wav)], "Decodificación del audio")
        add("Audio", wav)
        modalities.append("locución de referencia" if kind == "text" else "audio")
        words = spanish_words(wav, work)
        if original:
            tokens = set(normalized(original))
            decoded = set(normalized(" ".join(w["text"] for w in words)))
            missing = (tokens & {"toma","desagüe"}) - decoded
            if not words or missing:
                raise ValueError("La transcripción de la locución de referencia omite palabras decisivas. Revise voz y alineación.")
        if words:
            modalities.append("palabras con tiempos en español")
    events = standardize_events(pd.DataFrame(rows + words))
    for etype in ("Audio","Video"):
        if etype in events.type.values:
            events = ChunkEvents(event_type_to_chunk=etype, max_duration=60, min_duration=30)(events)
    if words:
        for transform in (AddText(), AddSentenceToWords(max_unmatched_ratio=0.05),
                          AddContextToWords(sentence_only=False,max_context_len=1024,split_field=""), RemoveMissing()):
            events = transform(events)
    transcript = [{"start":w["start"], "end":w["start"]+w["duration"], "text":w["text"]} for w in words]
    return standardize_events(events), {"transcript":transcript,"modalities":modalities,"duration":duration,"type":kind}


def environment():
    import torch
    from huggingface_hub.constants import HF_HUB_CACHE
    versions = {name:importlib.metadata.version(name) for name in ("tribev2","neuralset","torch","numpy","transformers","nilearn")}
    revisions = {}
    profile=os.getenv("TRIBE_PROFILE","full")
    candidates={"models--facebook--w2v-bert-2.0"}
    if profile in ("audiovisual","full"):
        candidates.add("models--facebook--vjepa2-vitg-fpc64-256")
    if profile=="full":
        candidates.update(("models--meta-llama--Llama-3.2-3B","models--jonatasgrosman--wav2vec2-large-xlsr-53-spanish","models--Systran--faster-whisper-large-v3"))
    for ref in Path(HF_HUB_CACHE).glob("models--*/refs/main"):
        # Record only extractors used by the adaptation, never user identities or unrelated caches.
        if ref.parents[1].name in candidates:
            revisions[ref.parents[1].name.removeprefix("models--").replace("--","/")] = ref.read_text().strip()
    acoustic=profile in ("acoustic","audiovisual")
    from motor_acoustic import voice_cfg
    import platform
    scope={"acoustic":"Solo canal acústico. La predicción de textos corresponde a su locución de referencia.",
           "audiovisual":"V-JEPA 2 procesa las imágenes de vídeo. W2V-BERT procesa la pista sonora cuando existe. Los textos se locutan en castellano. Sin extractor lingüístico.",
           "full":"Eventos visuales, acústicos y lingüísticos disponibles."}
    return {"profile":profile, "scope":scope[profile],
            "adapter":ADAPTER, "model":MODEL, "code":CODE, "weights":WEIGHTS,"device":torch.cuda.get_device_name(0) if torch.cuda.is_available() else platform.machine()+" / CPU",
            "versions":versions, "extractors":revisions, "environment":os.getenv("TRIBE_ENV_REVISION",""),
            "language":"es","voice":(voice_cfg() if acoustic else "espeak-ng es")+", 150 palabras/minuto","aligner":"bloques de locución con tiempos de audio" if acoustic else "WhisperX large-v3 / XLSR-53 Spanish",
            "TR":1,"mesh":"fsaverage5","vertices":20484,"lag":"5 s ya compensados por el modelo","units":"unidades relativas del modelo"}


def predict(base, src, model, env):
    import numpy as np
    # Disable cross-job reuse unless the operator supplied a frozen, versioned runtime (including binaries and ASR).
    tag = env["environment"] or "session-" + str(os.getpid())
    key = hashlib.sha256(json.dumps([src,env,tag],sort_keys=True).encode()).hexdigest()
    folder = base / "cache" / key
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    file = folder / "signal.npz"
    if file.exists() and (folder / "meta.json").is_file():
        return key
    events, meta = events_for(base/"sources"/src["filename"],src["type"],folder)
    matrix, segments = model.predict(events=events, verbose=False)
    times = np.asarray([float(s.start) for s in segments],dtype="float64")
    duration = np.asarray([float(s.duration) for s in segments],dtype="float64")
    matrix = np.asarray(matrix,dtype="float32")
    if matrix.shape != (len(times),20484) or not len(times) or not np.isfinite(matrix).all():
        raise ValueError("Forma o valores inválidos en la matriz cortical fsaverage5.")
    if not np.isfinite(times).all() or not np.allclose(duration,1,rtol=0,atol=1e-4):
        raise ValueError("La temporización de segmentos no coincide con el checkpoint de 1 Hz.")
    order = np.argsort(times)
    times, matrix, duration = times[order], matrix[order], duration[order]
    if np.any(np.diff(times) < 0.999):
        raise ValueError("Los segmentos temporales se solapan. Revise la correspondencia antes de comparar.")
    # Keep actual stimulus segments; the last 1-s model bin can be partially outside the clip.
    keep = (times >= -0.0001) & (times < meta["duration"] - 0.0001)
    if not keep.any():
        raise ValueError("La matriz no contiene ningún segmento sobre la pieza.")
    meta.update(sha256=src["sha256"], runtime=env, outside=int((~keep).sum()))
    tmp = folder / (uuid.uuid4().hex + ".npz")
    np.savez(tmp, matrix=matrix[keep], times=times[keep], durations=duration[keep])
    write_json(folder/"meta.json",meta)
    tmp.replace(file)
    return key


def run_job(root, job_id):
    import numpy as np
    from motor_maps import options, render
    folder = Path(root) / job_id
    file = folder / "job.json"
    job = read_json(file)
    def step(message):
        job["message"] = message
        write_json(file, job)
    try:
        if os.getenv("TRIBE_ENABLED") != "1":
            raise PermissionError("Motor docente sin conectar.")
        job["status"] = "running"
        step("Comprobando dispositivo, pesos y extractores.")
        np.random.seed(0)
        import torch
        torch.manual_seed(0)
        model = runtime(folder.parent)
        env = environment()
        job["cache"] = {}
        for variant in ("A","B"):
            job["pieces"][variant] = "procesando"
            step("Preparando eventos y prediciendo la pieza " + variant + ".")
            job["cache"][variant] = predict(folder.parent, job["inputs"][variant], model, env)
            job["pieces"][variant] = "calculada"
        step("Preparando los mapas corticales a partir de las dos matrices.")
        first = render(root,job_id,options({},job["landmarks"]))
        write_json(folder/"first.json",first)
        job["status"] = "done"
        step("Inferencia calculada con TRIBE v2.")
    except Exception as e:
        # Known input diagnostics are written by this adapter. Library errors may contain private content.
        where = e.__traceback__
        while where and where.tb_next:
            where = where.tb_next
        known = where and Path(where.tb_frame.f_code.co_filename).name in ("motor_worker.py","motor_maps.py","motor_visual.py","motor_acoustic.py")
        detail = str(e) if known and isinstance(e,(PermissionError,ValueError)) else type(e).__name__
        stage = job["message"]
        job["status"] = "error"
        step(f"{stage} Fallo: {detail}")
