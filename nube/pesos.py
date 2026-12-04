from pathlib import Path
from huggingface_hub import hf_hub_download, snapshot_download

# Both feature extractors are constructed by their model names in the official configuration.
# Bind their local "main" references to the approved snapshots before going offline.
MODELS = [
    ("facebook/tribev2", "f894e783020944dcd96e5568550afe2aa9743f9f", ["config.yaml","best.ckpt"]),
    ("facebook/w2v-bert-2.0", "da985ba0987f70aaeb84a80f2851cfac8c697a7b", ["config.json","preprocessor_config.json","model.safetensors"]),
    ("facebook/vjepa2-vitg-fpc64-256", "875c192b7b704b87d1e1d99345769632dd5f739a", ["config.json","video_preprocessor_config.json","model.safetensors"]),
]

def prepare():
    for repo, revision, files in MODELS:
        snapshot = Path(snapshot_download(repo, revision=revision, allow_patterns=files))
        if snapshot.name != revision or not all((snapshot/name).is_file() for name in files):
            raise RuntimeError("Descarga incompleta de la revisión fijada de "+repo)
        refs = snapshot.parent.parent / "refs"
        refs.mkdir(exist_ok=True)
        (refs / "main").write_text(revision, encoding="ascii")
        for name in files:
            path = Path(hf_hub_download(repo, name, local_files_only=True))
            if path.parent.name != revision:
                raise RuntimeError("Referencia local incorrecta de "+repo)

if __name__ == "__main__":
    prepare()
