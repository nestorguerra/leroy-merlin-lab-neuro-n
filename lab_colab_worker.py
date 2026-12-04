"""Procesa una ronda del taller en la VM. El navegador del alumno sólo contacta con la cola."""
import argparse
import contextlib
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib import error, request
from urllib.parse import urlsplit

from nube.entradas import Problem, normalize, verify_media

ENV_REVISION = "colab-docencia-web-v1"


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Worker:
    def __init__(self,url,secret,deadline,idle=600,gpu="Test local"):
        origin=urlsplit(url)
        local=origin.hostname in ("localhost","127.0.0.1") and origin.scheme=="http"
        if (not origin.hostname or not (origin.scheme=="https" or local)
            or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ("","/")):
            raise ValueError("Se necesita el origen HTTPS de la cola del taller.")
        if not re.fullmatch(r"[a-f0-9]{64}",secret):
            raise ValueError("El secreto del docente requiere 64 caracteres hexadecimales.")
        self.url=url.rstrip("/")+"/api/colab/"
        self.secret=secret
        self.session=secrets.token_hex(16)
        self.deadline=deadline
        self.idle=idle
        self.gpu=gpu
        self.http=request.build_opener(NoRedirect(),request.ProxyHandler({}))

    def post(self,operation,body=None):
        data={"session":self.session,**(body or {})}
        req=request.Request(self.url+operation,data=json.dumps(data,ensure_ascii=False,separators=(",",":")).encode(),
                            headers={"Content-Type":"application/json","Authorization":"Bearer "+self.secret})
        with self.http.open(req,timeout=25) as response:
            return json.load(response)

    def convert(self,data,job):
        root=Path(__file__).resolve().parent
        rid=data["roundId"]
        cleaned,_,media=normalize(rid,data)
        for content,mime in media:
            verify_media(content,mime)
        with tempfile.TemporaryDirectory(prefix="neuro-ronda-") as directory:
            tmp=Path(directory)
            input_file,output=tmp/"entrada.json",tmp/"salida.json"
            input_file.write_text(json.dumps(cleaned),encoding="utf-8")
            env={k:v for k,v in os.environ.items() if k in
                 ("HOME","PATH","LANG","LC_ALL","HF_HOME","HF_HUB_CACHE","HUGGINGFACE_HUB_CACHE","LD_LIBRARY_PATH",
                  "CUDA_VISIBLE_DEVICES","NVIDIA_VISIBLE_DEVICES","NVIDIA_DRIVER_CAPABILITIES")}
            env.update(TRIBE_PROFILE="audiovisual",TRIBE_ENABLED="1",TRIBE_ENV_REVISION=ENV_REVISION,
                       HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1",HF_HUB_DISABLE_TELEMETRY="1",
                       MPLBACKEND="Agg",MPLCONFIGDIR=str(tmp/"mpl"),TMPDIR=str(tmp))
            proc=subprocess.Popen([sys.executable,str(root/"nube"/"calcular.py"),str(input_file),str(output),"--storage",str(tmp/"datos")],
                                  env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
            try:
                code=proc.wait(timeout=max(1,self.deadline-time.monotonic()))
                if code:
                    raise RuntimeError("La inferencia no produjo una salida completa.")
            finally:
                if proc.poll() is None:
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(proc.pid,signal.SIGKILL)
                    proc.wait()
            result=json.loads(output.read_bytes())
            if result.get("job",{}).get("id")!=job:
                raise RuntimeError("La identidad científica de la salida no corresponde con la solicitada.")
            return result

    def serve(self):
        idle_since=time.monotonic()
        registered=False
        last_ok=idle_since
        print("Conectando la GPU con el taller.",flush=True)
        try:
            while time.monotonic()<min(self.deadline,idle_since+self.idle):
                try:
                    task=self.post("claim",{"gpu":self.gpu})
                    last_ok=time.monotonic()
                except error.HTTPError as ex:
                    if 400<=ex.code<500 and ex.code not in (408,429):
                        raise RuntimeError("No se pudo vincular la GPU. Compruebe el secreto y que no haya otra sesión.") from None
                    if time.monotonic()-last_ok>120:
                        break
                    time.sleep(4)
                    continue
                except (OSError,ValueError):
                    if time.monotonic()-last_ok>120:
                        break
                    time.sleep(4)
                    continue
                if not registered:
                    registered=True
                    print(f"{self.gpu} conectada. El alumnado puede iniciar una ronda desde GitHub Pages.",flush=True)
                if not task.get("work"):
                    time.sleep(4)
                    continue
                data=task["work"]
                stop=threading.Event()
                def heartbeat():
                    while not stop.wait(15):
                        with contextlib.suppress(OSError,ValueError):
                            self.post("pulse")
                pulse=threading.Thread(target=heartbeat,daemon=True)
                pulse.start()
                try:
                    try:
                        bundle=self.convert(data,task["job"])
                    except (Problem,OSError,ValueError,RuntimeError,subprocess.SubprocessError):
                        bundle=None
                    payload={"roundId":data["roundId"],"bundle":bundle}
                    for attempt in range(4):
                        try:
                            self.post("finish",payload)
                            print("Resultado entregado a la ronda." if bundle else "El motor ha devuelto un error a la ronda.",flush=True)
                            break
                        except error.HTTPError as ex:
                            if ex.code<500 and ex.code not in (408,429):
                                raise RuntimeError("La cola no ha aceptado el resultado de la ronda.") from None
                            if attempt==3: raise
                            time.sleep(2**attempt)
                        except OSError:
                            if attempt==3: raise
                            time.sleep(2**attempt)
                finally:
                    stop.set()
                    pulse.join(1)
                idle_since=time.monotonic()
        finally:
            if registered:
                with contextlib.suppress(OSError,ValueError):
                    self.post("close")
            print("Sesión del taller cerrada.",flush=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url",required=True)
    parser.add_argument("--idle",type=int,default=600)
    parser.add_argument("--seconds",type=int,default=3600)
    args=parser.parse_args()
    secret=os.environ.pop("LAB_COLAB_SECRET","")
    gpu="Test local"
    if urlsplit(args.url).hostname not in ("localhost","127.0.0.1"):
        import torch
        gpu=torch.cuda.get_device_name(0) if torch.cuda.is_available() else ""
        if not os.environ.get("TBE_RUNTIME_ADDR") or gpu not in ("Tesla T4","NVIDIA T4","NVIDIA L4"):
            raise SystemExit("Seleccione una GPU T4 o L4 en Google Colab antes de iniciar la sesión.")
    Worker(args.url,secret,time.monotonic()+min(max(1,args.seconds),3600),idle=min(max(1,args.idle),600),gpu=gpu).serve()


if __name__=="__main__":
    main()
