"""Locución local con la distribución eSpeak NG disponible en espeakng-loader."""
import ctypes as C
from pathlib import Path
import sys
import wave


def speak(text,wav):
    import espeakng_loader
    lib=C.CDLL(espeakng_loader.get_library_path())
    audio=[]
    cbtype=C.CFUNCTYPE(C.c_int,C.POINTER(C.c_short),C.c_int,C.c_void_p)
    @cbtype
    def callback(samples,count,events):
        if samples and count>0:
            audio.append(C.string_at(samples,2*count))
        return 0
    lib.espeak_Initialize.argtypes=(C.c_int,C.c_int,C.c_char_p,C.c_int)
    lib.espeak_SetVoiceByName.argtypes=(C.c_char_p,)
    lib.espeak_SetSynthCallback.argtypes=(cbtype,)
    lib.espeak_SetParameter.argtypes=(C.c_int,C.c_int,C.c_int)
    lib.espeak_Synth.argtypes=(C.c_char_p,C.c_size_t,C.c_uint,C.c_int,C.c_uint,C.c_uint,C.c_void_p,C.c_void_p)
    langroot=str(Path(espeakng_loader.get_data_path()).parent).encode()
    rate=lib.espeak_Initialize(2,0,langroot,0)
    if rate<=0:
        raise RuntimeError("No se pudo inicializar eSpeak NG.")
    try:
        lib.espeak_SetSynthCallback(callback)
        if lib.espeak_SetVoiceByName(b"es") or lib.espeak_SetParameter(1,150,0):
            raise RuntimeError("Falta la voz española de eSpeak NG.")
        data=text.encode("utf-8")
        if lib.espeak_Synth(data,len(data)+1,0,1,0,1,None,None) or not audio:
            raise RuntimeError("La voz de referencia no produjo audio.")
        with wave.open(str(wav),"wb") as file:
            file.setparams((1,2,rate,0,"NONE","not compressed"))
            file.writeframes(b"".join(audio))
    finally:
        lib.espeak_Terminate()


if __name__=="__main__":
    speak(sys.stdin.read(),sys.argv[1])
