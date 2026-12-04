"""Genera un fichero portable, conservando el informe inicial si el hito no define una ventana."""
import argparse
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import motor
from motor_portable import convert
from nube.series import export_signals


def run(source, target, storage):
    try:
        bundle = convert(source,target,storage)
    except ValueError:
        # Supplemental views can fail when a supplied landmark is on or beyond a clip's end.
        # Only reuse an already completed prediction, so this never repeats the inference.
        data = motor.read_json(source)
        candidates = [file for file in (storage/"tribe").glob("*/job.json") if (file.parent/"first.json").is_file()]
        if len(candidates) != 1:
            raise
        record = motor.read_json(candidates[0])
        if record["status"] != "done" or record["roundId"] != data["roundId"]:
            raise
        job = motor.get(record["id"],storage)
        if any(job["result"]["metadata"]["inputs"][k]["sha256"] != data["sha256"][k] for k in ("A","B")):
            raise
        job["message"] = "Inferencia completada. Los hitos no permiten una segunda ventana común."
        bundle = {"format":"neuro-n.resultado-tribe","version":1,"job":job,"views":[]}
    bundle["signals"] = export_signals(storage,bundle["job"])
    motor.write_json(target,bundle)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--storage",type=Path,required=True)
    args = parser.parse_args()
    run(args.input,args.output,args.storage)
