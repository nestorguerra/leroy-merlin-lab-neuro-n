"""Perfil acústico de TRIBE. Las locuciones se sintetizan dentro de la máquina."""
import hashlib
import math
import os
import platform
import shutil
import sys
import uuid
from pathlib import Path

VOICE = "eSpeak NG · es"
AUDIO_REV = "da985ba0987f70aaeb84a80f2851cfac8c697a7b"


def ffmpeg():
    binary=shutil.which("ffmpeg")
    if binary:
        return binary
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def voice_cfg():
    return "eSpeak NG (es), voz formántica"


def synthesize(text, folder, wave, run):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly
    import re
    # Deterministic block presentation. Each block ends at a whole second for exact time matching.
    blocks=[b.strip() for b in re.split(r"\n\s*\n",text.strip()) if b.strip()]
    sounds, timings, pos=[],[],0
    store=folder/"speech-cache"
    store.mkdir(mode=0o700,parents=True,exist_ok=True)
    for block in blocks:
        spoken=". ".join(line.strip().rstrip(".") for line in block.splitlines() if line.strip())+"."
        stem=hashlib.sha256((voice_cfg()+platform.platform()+"150"+spoken).encode()).hexdigest()
        file=store/(stem+".wav")
        if not file.exists():
            tmp=store/(uuid.uuid4().hex+".wav")
            run([sys.executable,str(Path(__file__).with_name("motor_voz.py")),str(tmp)],
                "Síntesis local en castellano con eSpeak NG",stdin=spoken.encode())
            tmp.replace(file)
        audio,sr=sf.read(file,dtype="float32")
        audio=audio.mean(axis=1) if audio.ndim==2 else audio
        if sr!=16000:
            gcd=math.gcd(sr,16000)
            audio=resample_poly(audio,16000//gcd,sr//gcd).astype("float32")
        if len(audio)<1000:
            raise ValueError("La voz de referencia devolvió un bloque vacío.")
        length=math.ceil((len(audio)+4000)/16000)*16000
        timings.append({"start":pos/16000,"end":(pos+len(audio))/16000,"text":block})
        sounds.append(np.pad(audio,(0,length-len(audio))))
        pos+=length
        if pos>600*16000:
            raise ValueError("La locución de referencia supera los 600 segundos.")
    sf.write(wave,np.concatenate(sounds),16000,subtype="PCM_16")
    return timings


def prepare(path,kind,work,run):
    import pandas as pd
    import soundfile as sf
    from neuralset.events.utils import standardize_events
    from neuralset.events.transforms import ChunkEvents
    wav=work/"referencia.wav"
    transcript=[]
    if kind=="text":
        transcript=synthesize(path.read_text("utf-8"),work.parent.parent,wav,run)
    else:
        run([ffmpeg(),"-nostdin","-v","error","-y","-i",str(path),"-map","0:a:0","-vn","-t","601","-ar","16000","-ac","1","-c:a","pcm_s16le",str(wav)],
            "Lectura del canal acústico; compruebe que el archivo contiene audio")
    duration=sf.info(wav).duration
    if not math.isfinite(duration) or not 0<duration<=600:
        raise ValueError("El perfil acústico admite hasta 600 segundos por pieza.")
    events=standardize_events(pd.DataFrame([{"type":"Audio","start":0.0,"subject":"default","timeline":"default","filepath":str(wav)}]))
    events=standardize_events(ChunkEvents(event_type_to_chunk="Audio",max_duration=60,min_duration=30)(events))
    modalities=["solo canal acústico","locución de referencia" if kind=="text" else "pista de audio"]
    return events,{"duration":duration,"type":kind,"modalities":modalities,"transcript":transcript,
                   "audioSHA256":hashlib.sha256(wav.read_bytes()).hexdigest()}
