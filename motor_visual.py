"""Entrada audiovisual para TRIBE v2, con V-JEPA 2 y W2V-BERT según las pistas presentes."""
import math
from fractions import Fraction
from pathlib import Path

from motor_acoustic import ffmpeg, prepare as prepare_audio

VIDEO_MODEL = "facebook/vjepa2-vitg-fpc64-256"
VIDEO_REVISION = "875c192b7b704b87d1e1d99345769632dd5f739a"


def check_weights():
    from huggingface_hub import hf_hub_download

    checkpoint = Path(hf_hub_download(VIDEO_MODEL, "model.safetensors", local_files_only=True))
    if checkpoint.parent.name != VIDEO_REVISION:
        raise ValueError("Prepare la revisión de V-JEPA 2 indicada en el cuaderno del taller.")


def track_span(path, track, run):
    # Packet presentation times expose a cut-off or delayed track even when the
    # container advertises matching durations. This pass does not decode frames.
    raw = run([ffmpeg(), "-nostdin", "-v", "error", "-copyts", "-i", str(path),
               "-map", "0:"+track+":0", "-c", "copy", "-f", "framecrc", "-"],
              "Comprobación de cobertura de pista")
    lines = raw.decode("ascii").splitlines()
    try:
        unit = Fraction(next(line.split(":",1)[1].strip() for line in lines if line.startswith("#tb ")))
        packets = [line.split(",") for line in lines if line and not line.startswith("#")]
        first = min(int(p[2]) for p in packets)
        last = max(int(p[2])+int(p[3]) for p in packets)
        return float(unit*first), float(unit*last)
    except (ValueError, StopIteration, IndexError, ZeroDivisionError) as err:
        raise ValueError("No se pudo identificar la cobertura temporal de una pista del vídeo.") from err


def prepare(path, kind, work, run):
    if kind != "video":
        return prepare_audio(path, kind, work, run)

    import pandas as pd
    from moviepy.video.io.ffmpeg_reader import ffmpeg_parse_infos
    from neuralset.events.transforms import ChunkEvents
    from neuralset.events.utils import standardize_events

    check_weights()
    path = path.resolve()
    info = ffmpeg_parse_infos(str(path))
    duration = info.get("video_duration") or info.get("duration")
    if not info.get("video_found") or not duration or not math.isfinite(duration) or not 0 < duration <= 600:
        raise ValueError("El perfil audiovisual necesita imagen reproducible y una duración de hasta 600 segundos.")
    frame = pd.DataFrame([{"type":"Video", "start":0.0, "duration":duration, "filepath":str(path),
                           "subject":"default", "timeline":"default"}])
    video = ChunkEvents(event_type_to_chunk="Video", max_duration=60, min_duration=30)(standardize_events(frame))
    meta = {"duration":duration, "type":"video", "modalities":["imagen en movimiento · V-JEPA 2"], "transcript":[]}
    if info.get("audio_found"):
        visual_span, audio_span = track_span(path,"v",run), track_span(path,"a",run)
        if any(abs(a-b)>0.1 for a,b in zip(visual_span,audio_span)):
            raise ValueError("La imagen y el sonido no cubren el mismo tramo. Sincronice las pistas antes de comparar.")
        audio, props = prepare_audio(path, kind, work, run)
        if abs(props["duration"] - duration) > 0.1:
            raise ValueError("La duración de las pistas de imagen y sonido difiere. Sincronice las pistas antes de comparar.")
        video = pd.concat([video, audio], ignore_index=True)
        meta["modalities"].append("pista de audio · W2V-BERT")
        meta["audioSHA256"] = props["audioSHA256"]
    return standardize_events(video), meta
