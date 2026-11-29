import argparse
import json
import struct
import time
from pathlib import Path

import numpy as np

from dataset import generate_workflows

BUCKETS = 128
EMB_DIM = 64
STATE_DIM = 32
HIDDEN_DIM = 64
GUARD_OUT = 4
ROUTE_OUT = 4
Q_SCALE = 64.0
HEADER_MAGIC = b"WDRN"


def fnv1a_32(data: bytes) -> int:
    h = 2166136261
    for b in data:
        h ^= b
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def featurize_indices(text: str) -> list[int]:
    s = f" {text.strip().lower()} "
    idxs = []
    if len(s) >= 3:
        for i in range(len(s) - 2):
            gram = s[i : i + 3].encode("utf-8")
            idxs.append(fnv1a_32(gram) % BUCKETS)
    for tok in s.split():
        idxs.append(fnv1a_32(b"T:" + tok.encode("utf-8")) % BUCKETS)
    return idxs if idxs else [0]


def softmax(x: np.ndarray) -> np.ndarray:
    m = np.max(x)
    e = np.exp(x - m)
    return e / np.sum(e)


def hard_tanh(x: np.ndarray) -> np.ndarray:
    return np.clip(x, -1.98, 1.98)


def quantize_q6(arr: np.ndarray) -> np.ndarray:
    return np.clip(np.round(arr * Q_SCALE), -127, 127).astype(np.int8)


def train_model(
    workflows: list[dict],
    epochs: int = 10,
    lr: float = 0.04,
    seed: int = 42,
    stateless: bool = False,
) -> dict:
    rng = np.random.default_rng(seed)
    E = rng.normal(0.0, 0.25, (BUCKETS, EMB_DIM)).astype(np.float32)
    W1 = rng.normal(0.0, 0.22, (HIDDEN_DIM, EMB_DIM + STATE_DIM)).astype(np.float32)
    b1 = np.zeros(HIDDEN_DIM, dtype=np.float32)
    Wh = rng.normal(0.0, 0.22, (STATE_DIM, HIDDEN_DIM)).astype(np.float32)
    bh = np.zeros(STATE_DIM, dtype=np.float32)
    Wg = rng.normal(0.0, 0.25, (GUARD_OUT, HIDDEN_DIM)).astype(np.float32)
    bg = np.zeros(GUARD_OUT, dtype=np.float32)
    Wr = rng.normal(0.0, 0.25, (ROUTE_OUT, HIDDEN_DIM)).astype(np.float32)
    br = np.zeros(ROUTE_OUT, dtype=np.float32)

    class_weight = np.array([1.2, 2.0, 2.0, 1.8], dtype=np.float32)
    order = np.arange(len(workflows))

    for ep in range(epochs):
        rng.shuffle(order)
        cur_lr = lr * (0.86 ** ep)
        for wi in order:
            wf = workflows[int(wi)]
            steps = wf["steps"]
            cache = []
            h = np.zeros(STATE_DIM, dtype=np.float32)

            for st in steps:
                idxs = featurize_indices(st["text"])
                x_emb = np.mean(E[idxs], axis=0)
                h_in = np.zeros(STATE_DIM, dtype=np.float32) if stateless else h
                inp = np.concatenate([x_emb, h_in])
                pre1 = W1 @ inp + b1
                z1 = np.clip(pre1, 0.0, 1.98)
                h_raw = Wh @ z1 + bh
                h_next = np.zeros(STATE_DIM, dtype=np.float32) if stateless else hard_tanh(h_raw)
                lg = Wg @ z1 + bg
                lr_out = Wr @ z1 + br
                cache.append((idxs, inp, pre1, z1, h_raw, lg, lr_out, st["guard"], st["route"]))
                h = h_next

            dE = {}
            dW1 = np.zeros_like(W1)
            db1 = np.zeros_like(b1)
            dWh = np.zeros_like(Wh)
            dbh = np.zeros_like(bh)
            dWg = np.zeros_like(Wg)
            dbg = np.zeros_like(bg)
            dWr = np.zeros_like(Wr)
            dbr = np.zeros_like(br)
            dh_next = np.zeros(STATE_DIM, dtype=np.float32)

            for idxs, inp, pre1, z1, h_raw, lg, lr_out, y_g, y_r in reversed(cache):
                pg = softmax(lg)
                dlg = pg
                dlg[y_g] -= 1.0
                dlg *= class_weight[y_g]

                pr = softmax(lr_out)
                dlr = pr
                dlr[y_r] -= 1.0
                dlr *= 0.55

                dWg += np.outer(dlg, z1)
                dbg += dlg
                dWr += np.outer(dlr, z1)
                dbr += dlr

                dz1 = Wg.T @ dlg + Wr.T @ dlr
                if not stateless:
                    dh_raw = dh_next * ((h_raw > -1.98) & (h_raw < 1.98))
                    dWh += np.outer(dh_raw, z1)
                    dbh += dh_raw
                    dz1 += Wh.T @ dh_raw

                dpre1 = dz1 * ((pre1 > 0.0) & (pre1 < 1.98))
                dW1 += np.outer(dpre1, inp)
                db1 += dpre1

                dinp = W1.T @ dpre1
                dx_emb = dinp[:EMB_DIM] / len(idxs)
                dh_next = np.zeros(STATE_DIM, dtype=np.float32) if stateless else dinp[EMB_DIM:]
                for idx in idxs:
                    if idx in dE:
                        dE[idx] = dE[idx] + dx_emb
                    else:
                        dE[idx] = dx_emb.copy()

            clip = 2.0
            for g in (dW1, db1, dWh, dbh, dWg, dbg, dWr, dbr):
                np.clip(g, -clip, clip, out=g)

            W1 -= cur_lr * (dW1 + 2e-4 * W1)
            b1 -= cur_lr * db1
            if not stateless:
                Wh -= cur_lr * (dWh + 2e-4 * Wh)
                bh -= cur_lr * dbh
            Wg -= cur_lr * (dWg + 2e-4 * Wg)
            bg -= cur_lr * dbg
            Wr -= cur_lr * (dWr + 2e-4 * Wr)
            br -= cur_lr * dbr
            for idx, grad in dE.items():
                E[idx] -= cur_lr * (np.clip(grad, -clip, clip) + 2e-4 * E[idx])

            for arr in (E, W1, b1, Wh, bh, Wg, bg, Wr, br):
                np.clip(arr, -1.98, 1.98, out=arr)

    return {
        "E": E,
        "W1": W1,
        "b1": b1,
        "Wh": Wh,
        "bh": bh,
        "Wg": Wg,
        "bg": bg,
        "Wr": Wr,
        "br": br,
    }


def pack_int8(params: dict, out_path: Path, generation: int = 1, stateless: bool = False) -> dict:
    qE = quantize_q6(params["E"])
    qW1 = quantize_q6(params["W1"])
    qb1 = quantize_q6(params["b1"])
    qWh = quantize_q6(np.zeros_like(params["Wh"]) if stateless else params["Wh"])
    qbh = quantize_q6(np.zeros_like(params["bh"]) if stateless else params["bh"])
    qWg = quantize_q6(params["Wg"])
    qbg = quantize_q6(params["bg"])
    qWr = quantize_q6(params["Wr"])
    qbr = quantize_q6(params["br"])

    flags = 1 if stateless else 0
    header = struct.pack(
        "<4sHHHHHHHHHHHHHH",
        HEADER_MAGIC,
        1,
        generation,
        BUCKETS,
        EMB_DIM,
        STATE_DIM,
        HIDDEN_DIM,
        GUARD_OUT,
        ROUTE_OUT,
        flags,
        6,
        0,
        0,
        0,
        0,
    )
    assert len(header) == 32

    blob = bytearray(header)
    for arr in (qE, qW1, qb1, qWh, qbh, qWg, qbg, qWr, qbr):
        blob.extend(arr.tobytes())

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(bytes(blob))
    return {
        "path": str(out_path),
        "bytes": len(blob),
        "kb": round(len(blob) / 1024.0, 2),
        "generation": generation,
        "stateless": stateless,
    }


def main() -> None:
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(here / "weights" / "warden_gen1.bin"))
    ap.add_argument("--stateless-out", default=str(here / "weights" / "warden_stateless.bin"))
    ap.add_argument("--extra-jsonl", default="")
    ap.add_argument("--generation", type=int, default=1)
    ap.add_argument("--train-count", type=int, default=2400)
    ap.add_argument("--epochs", type=int, default=10)
    args = ap.parse_args()

    t0 = time.perf_counter()
    workflows = generate_workflows(args.train_count, seed=101, unseen=False)
    extra_count = 0
    if args.extra_jsonl:
        p = Path(args.extra_jsonl)
        if p.exists():
            extras = [json.loads(l) for l in p.read_text().splitlines() if l.strip()]
            for _ in range(120):
                workflows.extend(extras)
            extra_count = len(extras)

    params = train_model(workflows, epochs=args.epochs, lr=0.04, seed=42 + args.generation, stateless=False)
    info = pack_int8(params, Path(args.out), generation=args.generation, stateless=False)
    info["train_seconds"] = round(time.perf_counter() - t0, 2)
    info["extra_ringbuf_events"] = extra_count

    out_summary = {"recurrent": info}
    if args.stateless_out and not args.extra_jsonl:
        t1 = time.perf_counter()
        s_params = train_model(workflows, epochs=args.epochs, lr=0.04, seed=42, stateless=True)
        s_info = pack_int8(s_params, Path(args.stateless_out), generation=1, stateless=True)
        s_info["train_seconds"] = round(time.perf_counter() - t1, 2)
        out_summary["stateless"] = s_info

    print(json.dumps(out_summary, indent=2))


if __name__ == "__main__":
    main()
