#!/usr/bin/env python3
import argparse
import json
from pathlib import Path

from safetensors import safe_open
from safetensors.numpy import save_file
import numpy as np


def convert_mlx_to_peft(mlx_dir: Path, out_dir: Path, base_model: str, rank: int | None = None, alpha: float | None = None) -> dict:
    adapter_cfg_path = mlx_dir / "adapter_config.json"
    weights_path = mlx_dir / "adapters.safetensors"
    if not weights_path.exists():
        raise FileNotFoundError(f"Missing {weights_path}")

    mlx_cfg = json.loads(adapter_cfg_path.read_text()) if adapter_cfg_path.exists() else {}
    lora_params = mlx_cfg.get("lora_parameters", {})
    r = int(rank or lora_params.get("rank") or mlx_cfg.get("rank") or 16)
    lora_alpha = float(alpha or lora_params.get("scale", 20.0))
    if lora_alpha <= 4.0 and r >= 8:
        lora_alpha = float(r * 2)

    peft_tensors: dict[str, np.ndarray] = {}
    target_modules: set[str] = set()
    skipped: list[str] = []

    with safe_open(str(weights_path), framework="numpy") as f:
        for k in f.keys():
            t = f.get_tensor(k)
            if k.endswith(".lora_a"):
                base_key = k[:-len(".lora_a")]
                mod = base_key.split(".")[-1]
                target_modules.add(mod)
                peft_key = f"base_model.model.{base_key}.lora_A.weight"
                peft_tensors[peft_key] = np.ascontiguousarray(t.T)
            elif k.endswith(".lora_b"):
                base_key = k[:-len(".lora_b")]
                mod = base_key.split(".")[-1]
                target_modules.add(mod)
                peft_key = f"base_model.model.{base_key}.lora_B.weight"
                peft_tensors[peft_key] = np.ascontiguousarray(t.T)
            else:
                skipped.append(k)

    if not peft_tensors:
        raise RuntimeError(f"No .lora_a/.lora_b tensors found in {weights_path}")

    first_a = next((v for k, v in peft_tensors.items() if k.endswith(".lora_A.weight")), None)
    if first_a is not None:
        r = int(first_a.shape[0])

    out_dir.mkdir(parents=True, exist_ok=True)
    out_weights = out_dir / "adapter_model.safetensors"
    save_file(peft_tensors, str(out_weights))

    peft_cfg = {
        "peft_type": "LORA",
        "task_type": "CAUSAL_LM",
        "base_model_name_or_path": base_model,
        "r": r,
        "lora_alpha": int(round(lora_alpha)),
        "lora_dropout": float(lora_params.get("dropout", 0.0)),
        "bias": "none",
        "fan_in_fan_out": False,
        "inference_mode": True,
        "target_modules": sorted(target_modules),
    }
    (out_dir / "adapter_config.json").write_text(json.dumps(peft_cfg, indent=2) + "\n")

    size_bytes = out_weights.stat().st_size
    workers_ai_eligible_shape = (r <= 32) and (size_bytes < 300 * 1024 * 1024)

    with safe_open(str(out_weights), framework="numpy") as vf:
        verified_keys = len(list(vf.keys()))

    return {
        "source": str(mlx_dir),
        "output": str(out_dir),
        "base_model": base_model,
        "rank": r,
        "lora_alpha": peft_cfg["lora_alpha"],
        "target_modules": peft_cfg["target_modules"],
        "tensor_count": verified_keys,
        "skipped_non_lora": len(skipped),
        "safetensors_bytes": size_bytes,
        "safetensors_mb": round(size_bytes / (1024 * 1024), 2),
        "workers_ai_peft_limits_ok": workers_ai_eligible_shape,
    }


def main():
    ap = argparse.ArgumentParser(description="Convert MLX LoRA adapter to Hugging Face PEFT safetensors for Workers AI / vLLM.")
    ap.add_argument("--mlx-dir", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--base-model", required=True)
    ap.add_argument("--rank", type=int, default=None)
    ap.add_argument("--alpha", type=float, default=None)
    args = ap.parse_args()
    res = convert_mlx_to_peft(Path(args.mlx_dir), Path(args.out_dir), args.base_model, args.rank, args.alpha)
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
