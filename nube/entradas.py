"""Valida únicamente los estímulos que necesita el cálculo docente."""
import base64
import hashlib
import json
import math
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

MAX_BYTES = 8 * 1024**2
MAX_SECONDS = 30
MAX_CHARS = 600
MAX_BODY = 2 * ((MAX_BYTES + 2) // 3 * 4) + 32_768
FORMATS = {
    "audio/wav": ("audio", "wav", "wav"),
    "audio/mpeg": ("audio", "mp3", "mp3"),
    "video/mp4": ("video", "mp4", "mov"),
    "video/webm": ("video", "webm", "matroska"),
}
MIME_ALIASES = {"audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav", "audio/mp3": "audio/mpeg"}


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def ffmpeg():
    binary = shutil.which("ffmpeg")
    if binary:
        return binary
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def verify_media(data, mime):
    kind, ext, demux = FORMATS[mime]
    valid = {"wav": data[:4] == b"RIFF" and data[8:12] == b"WAVE",
             "mp3": data[:3] == b"ID3" or (len(data) > 2 and data[0] == 255 and data[1] & 224 == 224),
             "mp4": data[4:8] == b"ftyp",
             "webm": data[:4] == bytes.fromhex("1a45dfa3") and b"webm" in data[:2000].lower()}
    if not valid[ext]:
        raise Problem(422, "El contenido no coincide con su formato multimedia.")
    with tempfile.TemporaryDirectory(prefix="neuro-media-") as tmp:
        source = Path(tmp) / ("pieza." + ext)
        source.write_bytes(data)
        cmd = [ffmpeg(), "-nostdin", "-hide_banner", "-nostats", "-max_alloc", "134217728",
               "-protocol_whitelist", "file", "-threads", "1", "-f", demux, "-i", str(source)]
        # Read stream headers before decoding, to reject disproportionate image sizes.
        try:
            head = subprocess.run(cmd, capture_output=True, timeout=8).stderr.decode("utf8", "replace")
            streams = [line for line in head.splitlines() if re.search(r"^\s*Stream #\d+:\d+", line)]
            if kind == "audio":
                streams = [line for line in streams if "(attached pic)" not in line]
            video = [line for line in streams if ": Video:" in line]
            audio = [line for line in streams if ": Audio:" in line]
            if ((kind == "audio" and (len(audio) != 1 or video)) or
                (kind == "video" and (len(video) != 1 or len(audio) > 1)) or len(streams) > 2):
                raise Problem(422, "Use una pista de audio o un vídeo con una única imagen y sonido opcional.")
            if video:
                dims = re.search(r"(?:,| )\s*(\d{2,5})x(\d{2,5})(?:\s|,|$)", video[0])
                fps = re.search(r"([\d.]+) fps", video[0])
                if not dims or int(dims[1]) * int(dims[2]) > 1920 * 1080 or (fps and float(fps[1]) > 60):
                    raise Problem(422, "El vídeo admite hasta 1920 × 1080 píxeles y 60 imágenes por segundo.")
            duration = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", head)
            if duration and 3600 * int(duration[1]) + 60 * int(duration[2]) + float(duration[3]) > MAX_SECONDS + .005:
                raise Problem(413, f"El motor de nube admite hasta {MAX_SECONDS} s por pieza.")
            tracks = ["-map", "0:a:0"] if kind == "audio" else ["-map", "0:v:0", "-map", "0:a:0?"]
            run = subprocess.run(cmd + tracks + ["-t", str(MAX_SECONDS + 1), "-threads", "1", "-xerror",
                                 "-progress", "pipe:1", "-f", "null", "-"],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=35)
            times = re.findall(rb"^out_time_us=(\d+)", run.stdout, re.M)
            if run.returncode or not times or int(times[-1]) <= 0:
                raise Problem(422, "La pista multimedia está incompleta o no puede reproducirse.")
            if int(times[-1]) > 1_000_000 * (MAX_SECONDS + .05):
                raise Problem(413, f"El motor de nube admite hasta {MAX_SECONDS} s por pieza.")
        except subprocess.TimeoutExpired:
            raise Problem(422, "La decodificación superó el tiempo disponible.") from None


def normalize(rid, obj):
    required = {"format", "version", "roundId", "pieces", "landmarks", "sha256"}
    if (not isinstance(obj, dict) or set(obj) != required or obj["format"] != "neuro-n.entrada-tribe"
        or type(obj["version"]) is not int or obj["version"] != 1 or obj["roundId"] != rid):
        raise Problem(400, "Se necesita la entrada TRIBE exportada de esta ronda.")
    if not all(isinstance(obj[k], dict) and set(obj[k]) == {"A", "B"} for k in ("pieces", "sha256")):
        raise Problem(400, "Se necesitan A y B con sus dos huellas SHA-256.")
    marks = obj["landmarks"]
    if not isinstance(marks, dict) or any(k not in ("A", "B") or type(v) not in (int, float)
            or not math.isfinite(v) or not 0 <= v <= 600 for k, v in marks.items()):
        raise Problem(400, "Los hitos se expresan en segundos finitos.")
    pieces = {}
    signature = {}
    media = []
    for key in ("A", "B"):
        piece = obj["pieces"][key]
        if not isinstance(piece, dict):
            raise Problem(400, "Revise el formato de las dos piezas.")
        kind = piece.get("type")
        if kind == "text":
            text = piece.get("text")
            if set(piece) - {"type","name","text"} or not isinstance(text, str) or not text.strip():
                raise Problem(400, "La pieza de texto está vacía o tiene campos ajenos.")
            if len(text) > MAX_CHARS:
                raise Problem(413, f"Use hasta {MAX_CHARS} caracteres por pieza de texto en la nube.")
            if len(re.split(r"\n\s*\n", text.strip())) > 12:
                raise Problem(413, "Use hasta doce bloques de texto en cada pieza.")
            try:
                content = text.encode("utf-8")
            except UnicodeEncodeError:
                raise Problem(400, "El texto contiene un carácter Unicode ilegible.") from None
            clean = {"name": key+".txt", "type": kind, "text": text}
        elif kind in ("audio", "video"):
            url = piece.get("dataUrl")
            if set(piece) - {"type","name","mime","dataUrl"} or not isinstance(url,str) or "," not in url:
                raise Problem(400, "Falta el archivo multimedia de la pieza.")
            header, raw = url.split(",", 1)
            match = re.fullmatch(r"data:([^;,]+);base64", header, re.I)
            mime = match[1].lower() if match else ""
            mime = MIME_ALIASES.get(mime, mime)
            declared = piece.get("mime", mime)
            if not isinstance(declared, str) or MIME_ALIASES.get(declared.lower(), declared.lower()) != mime:
                raise Problem(415, "La modalidad declarada y el fichero difieren.")
            if mime not in FORMATS or FORMATS[mime][0] != kind:
                raise Problem(415, "Use WAV, MP3, MP4 o WebM.")
            if len(raw) > (MAX_BYTES + 2) // 3 * 4:
                raise Problem(413, "El límite por archivo es de 8 MiB.")
            try:
                content = base64.b64decode(raw, validate=True)
            except (TypeError, ValueError):
                raise Problem(400, "El archivo multimedia es ilegible.") from None
            if not content or len(content) > MAX_BYTES:
                raise Problem(413, "Cada archivo debe contener entre un byte y 8 MiB.")
            clean = {"name": key+"."+FORMATS[mime][1], "type":kind, "mime":mime, "dataUrl":url}
            media.append((content,mime))
        else:
            raise Problem(400, "Modalidad desconocida.")
        digest = hashlib.sha256(content).hexdigest()
        if obj["sha256"][key] != digest:
            raise Problem(422, "La huella SHA-256 no coincide con el contenido.")
        pieces[key] = clean
        signature[key] = (kind, digest)
    marks = {k:float(v) for k,v in marks.items()}
    fp = hashlib.sha256(json.dumps([signature, marks], sort_keys=True).encode()).hexdigest()
    return dict(obj, pieces=pieces, landmarks=marks), fp, media
