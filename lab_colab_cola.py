"""Cola HTTPS del taller para una T4 interactiva. Sin credenciales de Google ni acceso al kernel."""
import hashlib
import hmac
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import motor
from motor_maps import options
from nube.entradas import MAX_BODY, MAX_BYTES, MAX_CHARS, MAX_SECONDS, Problem, normalize

PROTOCOL = "neuro-n-cloud-v1"
ORIGIN = "https://nestorguerra.github.io"
ENV_REVISION = "colab-docencia-web-v1"
ID = r"([a-f0-9]{32})"
TTL = 1800
PULSE = 90
MAX_RESULT = 30 * 1024**2
MISSING = "La ronda no está disponible con esta credencial."
LIMIT_MESSAGE = "La GPU está calculando otra ronda. Vuelva a intentarlo cuando termine."
KEY = re.compile(r"Bearer ([a-f0-9]{64})")
PUBLIC = re.compile(r"/api/cloud/compute/" + ID + r"(/result)?")
ANALYSIS = re.compile(r"/api/cloud/analysis/" + ID)
WORK = re.compile(r"/api/colab/(claim|pulse|finish|close)")
UPLOADS = threading.BoundedSemaphore(2)


def scientific_id(data):
    inputs = {}
    for k, p in data["pieces"].items():
        digest = data["sha256"][k]
        inputs[k] = {"type":p["type"], "filename":digest + Path(p["name"]).suffix, "sha256":digest}
    recipe = {"roundId":data["roundId"], "inputs":inputs, "landmarks":motor._offsets(data),
              "version":motor.ADAPTER, "code":motor.CODE, "weights":motor.WEIGHTS,
              "profile":"audiovisual", "env":ENV_REVISION}
    return hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[:32]


def compact(row):
    return {"id":row["job"], "roundId":row["rid"], "status":row["status"], "message":row["message"],
            "pieces":dict.fromkeys(("A","B"), {"queued":"pendiente","running":"calculando","done":"calculada","error":"error"}[row["status"]])}


class Queue:
    def __init__(self, path, secret):
        if not re.fullmatch(r"[a-f0-9]{64}", secret):
            raise ValueError("Configure el secreto del agente con 64 caracteres hexadecimales.")
        self.secret = secret
        self.path = str(path)
        self.lock = threading.RLock()
        self.seen = 0
        self.session = None
        self.gpu = None
        self.starts = []
        with self.db() as db:
            db.execute("CREATE TABLE IF NOT EXISTS jobs (rid TEXT PRIMARY KEY, job TEXT UNIQUE, owner TEXT, fingerprint TEXT, status TEXT, message TEXT, input TEXT, bundle TEXT, updated REAL)")
            db.execute("UPDATE jobs SET status='error', input=NULL, message='La cola se reinició durante el cálculo.', updated=? WHERE status IN ('queued','running')", (time.time(),))

    @contextmanager
    def db(self):
        with self.lock:
            conn = sqlite3.connect(self.path,timeout=10)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA secure_delete=ON")
            try:
                with conn:
                    yield conn
            finally:
                conn.close()

    def expire(self):
        now=time.time()
        with self.db() as db:
            db.execute("DELETE FROM jobs WHERE status IN ('done','error') AND updated<?", (now-TTL,))
            if self.seen and now-self.seen > PULSE:
                self.depart(db)

    def depart(self, db):
        self.seen=0
        self.session=None
        self.gpu=None
        db.execute("UPDATE jobs SET status='error',input=NULL,message='La sesión Colab terminó antes de guardar el resultado.',updated=? WHERE status IN ('queued','running')", (time.time(),))

    def status(self):
        self.expire()
        with self.lock:
            online = bool(self.seen)
            gpu = self.gpu
        return {"protocol":PROTOCOL, "enabled":online, "model":motor.MODEL, "profile":"audiovisual", "device":gpu,
                "modalities":["text","audio","video"], "license":"CC BY-NC 4.0", "engine":"colab",
                "message":f"{gpu} de Google Colab preparada para el taller." if online else "La GPU está apagada. El docente puede iniciar la sesión en Colab.",
                "limits":{"maxBytes":MAX_BYTES,"maxSeconds":MAX_SECONDS,"maxText":MAX_CHARS,"maxParallel":1,"retentionSeconds":TTL}}

    def lookup(self, db, column, value, owner):
        query={"rid":"SELECT * FROM jobs WHERE rid=?", "job":"SELECT * FROM jobs WHERE job=?"}[column]
        row=db.execute(query, (value,)).fetchone()
        if row is None or not hmac.compare_digest(row["owner"],owner):
            raise Problem(404,MISSING)
        return row

    def submit(self,rid,owner,body):
        self.expire()
        data, fingerprint, _ = normalize(rid,body)
        with self.db() as db:
            if db.execute("SELECT 1 FROM jobs WHERE rid=?",(rid,)).fetchone():
                row=self.lookup(db,"rid",rid,owner)
                if row["fingerprint"] != fingerprint:
                    raise Problem(409,"Ya se enviaron otras piezas en esta ronda.")
                if row["status"]!="error":
                    return compact(row)
            if not self.seen:
                raise Problem(503,"La GPU del taller está desconectada.")
            if db.execute("SELECT 1 FROM jobs WHERE status IN ('queued','running')").fetchone():
                raise Problem(429,LIMIT_MESSAGE)
            now=time.time()
            self.starts=[start for start in self.starts if start > now-3600]
            if len(self.starts)>=6:
                raise Problem(429,"Se han iniciado seis rondas en la última hora.")
            job=scientific_id(data)
            db.execute("INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,NULL,?)",
                       (rid,job,owner,fingerprint,"queued","Esperando a la GPU de Colab.",json.dumps(data),now))
            self.starts.append(now)
            return compact(self.lookup(db,"rid",rid,owner))

    def read(self,which,value,owner,result=False,query=""):
        self.expire()
        with self.db() as db:
            row=self.lookup(db,which,value,owner)
            if result and row["status"]!="done":
                raise Problem(409,"El resultado aún no está disponible.")
            if not result and (which=="rid" or row["status"]!="done"):
                return compact(row)
            bundle=json.loads(row["bundle"])
        if result:
            return bundle
        if not query:
            return bundle["job"]
        q=options(parse_qs(query,max_num_fields=12),{})
        for item in [bundle["job"],*bundle["views"]]:
            rep=item["result"]
            if (q["align"]==rep["aligned"] and q["view"]==rep["view"] and q["angle"]==rep["angle"]
                and q["offsets"]==rep["offsets"] and all(n is None or n==v for n,v in zip((q["start"],q["end"]),rep["interval"]))):
                return item
        raise Problem(422,"Seleccione una de las vistas precalculadas en el resultado.")

    def agent(self,action,auth,body):
        if not hmac.compare_digest(self.secret,auth):
            raise Problem(404,"Recurso desconocido.")
        session=body.get("session")
        if not isinstance(session,str) or not re.fullmatch(ID,session):
            raise Problem(400,"Sesión no válida.")
        self.expire()
        with self.db() as db:
            if self.session and self.session!=session:
                raise Problem(409,"Ya hay otra sesión Colab vinculada.")
            if action=="close":
                if self.session==session:
                    self.depart(db)
                return {"ok":True}
            if not self.session and action!="claim":
                raise Problem(409,"La sesión dejó de estar vinculada.")
            if action=="claim":
                gpu=body.get("gpu","Tesla T4")
                if gpu not in ("Tesla T4","NVIDIA T4","NVIDIA L4","Test local"):
                    raise Problem(400,"Acelerador del taller no reconocido.")
                self.gpu=gpu
            self.session=session
            self.seen=time.time()
            if action=="claim":
                row=db.execute("SELECT * FROM jobs WHERE status IN ('running','queued') ORDER BY updated LIMIT 1").fetchone()
                if not row:
                    return {"work":None}
                db.execute("UPDATE jobs SET status='running',message='Calculando las dos piezas en la GPU.' WHERE rid=?",(row["rid"],))
                return {"work":json.loads(row["input"]),"job":row["job"]}
            if action=="pulse":
                return {"ok":True}
            rid=body.get("roundId")
            row=db.execute("SELECT * FROM jobs WHERE rid=?",(rid,)).fetchone()
            if not row:
                raise Problem(404,MISSING)
            if row["status"] in ("done","error"):
                return {"ok":True}
            if row["status"]!="running":
                raise Problem(409,"La ronda no se ha asignado.")
            bundle=body.get("bundle")
            if bundle is None:
                db.execute("UPDATE jobs SET status='error',message=?,input=NULL,updated=? WHERE rid=?",
                           ("La GPU no pudo procesar estas piezas. Compruebe sus pistas y duración.",time.time(),rid))
            else:
                input_data=json.loads(row["input"])
                if not isinstance(bundle,dict) or bundle.get("format")!="neuro-n.resultado-tribe" or bundle.get("version")!=1 or not isinstance(bundle.get("views"),list) or len(bundle["views"])>24:
                    raise Problem(422,"Resultado no válido.")
                for j in [bundle.get("job",{}),*bundle["views"]]:
                    meta=j["result"]["metadata"]
                    if (j.get("id")!=row["job"] or j.get("roundId")!=rid or j.get("status")!="done" or meta.get("runId")!=row["job"] or meta.get("model")!=motor.MODEL or
                        any(meta["inputs"][k]["sha256"]!=input_data["sha256"][k] for k in ("A","B"))):
                        raise Problem(422,"La predicción no coincide con esta ronda.")
                    j["result"]["excerpts"]={"A":"","B":""}
                    for p in meta["inputs"].values():
                        p.pop("blocks",None)
                db.execute("UPDATE jobs SET status='done',message='Cálculo completado en Google Colab.',input=NULL,bundle=?,updated=? WHERE rid=?",
                           (json.dumps(bundle,separators=(",",":")),time.time(),rid))
            return {"ok":True}


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(35)

    def send(self,status,data=None):
        raw=json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode() if data is not None else b""
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(raw)))
        self.send_header("Cache-Control","no-store, private")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Vary","Origin")
        if self.headers.get("Origin")==ORIGIN:
            self.send_header("Access-Control-Allow-Origin",ORIGIN)
            self.send_header("Access-Control-Allow-Methods","GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers","Content-Type, Authorization")
        if status in (429,503):
            self.send_header("Retry-After","15")
        self.end_headers()
        if raw:
            self.wfile.write(raw)

    def json_body(self,limit):
        length=self.headers.get("Content-Length","")
        if not length.isascii() or not length.isdigit() or not 1<=int(length)<=limit:
            raise Problem(413,"Tamaño de solicitud no admitido.")
        if self.headers.get_content_type()!="application/json":
            raise Problem(415,"Se requiere JSON.")
        try:
            obj=json.loads(self.rfile.read(int(length)))
        except (ValueError,RecursionError,UnicodeError):
            raise Problem(400,"JSON ilegible.") from None
        if not isinstance(obj,dict):
            raise Problem(400,"Se requiere un objeto JSON.")
        return obj

    def route(self):
        path=urlsplit(self.path)
        q=self.server.queue
        worker=WORK.fullmatch(path.path)
        origin=self.headers.get("Origin")
        if origin and (origin!=ORIGIN or worker):
            raise Problem(403,"Origen no autorizado.")
        if self.command=="OPTIONS":
            self.send(204)
            return
        if self.command=="GET" and path.path in ("/","/api/cloud/status"):
            self.send(200,q.status())
            return
        token=KEY.fullmatch(self.headers.get("Authorization",""))
        if not token:
            raise Problem(401,"Se necesita la credencial de la ronda.")
        raw=token[1]
        if worker and self.command=="POST":
            if not hmac.compare_digest(q.secret,raw):
                raise Problem(404,"Recurso desconocido.")
            body=self.json_body(MAX_RESULT if worker[1]=="finish" else 500)
            self.send(200,q.agent(worker[1],raw,body))
            return
        owner=hashlib.sha256(raw.encode()).hexdigest()
        match=PUBLIC.fullmatch(path.path)
        if match and self.command=="GET":
            self.send(200,q.read("rid",match[1],owner,result=bool(match[2])))
            return
        if match and self.command=="POST" and not match[2]:
            if not UPLOADS.acquire(blocking=False):
                raise Problem(429,LIMIT_MESSAGE)
            try:
                self.send(202,q.submit(match[1],owner,self.json_body(MAX_BODY)))
            finally:
                UPLOADS.release()
            return
        match=ANALYSIS.fullmatch(path.path)
        if match and self.command=="GET":
            self.send(200,q.read("job",match[1],owner,query=path.query))
            return
        raise Problem(404,"Recurso desconocido.")

    def api(self):
        try:
            self.route()
        except Problem as ex:
            self.send(ex.status,{"error":str(ex),"message":str(ex)})
        except (BrokenPipeError,ConnectionError,TimeoutError):
            return
        except (ValueError,KeyError,TypeError):
            self.send(400,{"error":"La solicitud contiene parámetros no válidos."})
        except Exception:
            self.send(500,{"error":"No se pudo completar la solicitud."})

    do_GET=do_POST=do_OPTIONS=api


def main():
    os.umask(0o077)
    queue=Queue(os.environ.get("LAB_COLAB_DB","/tmp/lab-colab-queue.sqlite3"),os.environ.get("LAB_COLAB_SECRET",""))
    server=ThreadingHTTPServer((os.environ.get("LAB_COLAB_BIND","0.0.0.0"),int(os.environ.get("PORT","7860"))),Handler)
    server.queue=queue
    def sweep():
        while True:
            time.sleep(20)
            queue.expire()
    threading.Thread(target=sweep,daemon=True).start()
    server.serve_forever()


if __name__=="__main__":
    main()
