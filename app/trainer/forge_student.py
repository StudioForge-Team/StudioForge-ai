"""Train the Forge student from random weights.

This is a small decoder-only transformer with no pretrained weights. It learns from
lessons made by a local teacher (see forge_teacher.py). It is a real from-scratch
training loop, not a fine-tune, and it uses only this PC.

    python trainer/forge_student.py --self-test
    python trainer/forge_student.py --lessons trainer/lessons.jsonl --steps 600
    python trainer/forge_student.py --checkpoint trainer/forge-student.pt --prompt "Write a kill brick"

Defaults are small enough for a CPU. The model is a prototype: it can learn the
lesson format and short answers, but it is not a replacement for a large model.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from dataclasses import asdict, dataclass
from typing import Iterable

import torch
import torch.nn as nn
import torch.nn.functional as F


# ---------------------------------------------------------------- tokens

PAD = 0
USER = 256
ASSISTANT = 257
END = 258
VOCAB = 259


def encode(text: str) -> list[int]:
    return list(text.encode("utf-8"))


def decode(tokens: Iterable[int]) -> str:
    return bytes(int(token) for token in tokens if 0 <= int(token) < 256).decode("utf-8", "replace")


def lesson_tokens(user: str, assistant: str) -> tuple[list[int], list[int], int]:
    """Return input ids, labels and the prompt length. Only the answer is scored."""
    prompt = [USER, *encode(user), END, ASSISTANT]
    answer = [*encode(assistant), END]
    ids = prompt + answer
    labels = [-100] * len(prompt) + answer
    return ids, labels, len(prompt)


# ---------------------------------------------------------------- model


@dataclass
class Config:
    vocab: int = VOCAB
    context: int = 512
    dim: int = 256
    layers: int = 6
    heads: int = 8
    hidden: int = 768
    dropout: float = 0.05


class RMSNorm(nn.Module):
    def __init__(self, dim: int):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.weight * x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + 1e-6)


def rope(x: torch.Tensor, offset: int = 0) -> torch.Tensor:
    """Rotary position embedding for [batch, heads, time, head_dim]."""
    time = x.shape[-2]
    head_dim = x.shape[-1]
    half = head_dim // 2
    position = torch.arange(offset, offset + time, device=x.device, dtype=torch.float32)
    freq = torch.exp(-math.log(10000.0) * torch.arange(half, device=x.device, dtype=torch.float32) / half)
    angle = position[:, None] * freq[None, :]
    cos = angle.cos()[None, None, :, :]
    sin = angle.sin()[None, None, :, :]
    left, right = x[..., :half], x[..., half:]
    return torch.cat((left * cos - right * sin, left * sin + right * cos), dim=-1)


class Attention(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.heads = cfg.heads
        self.head_dim = cfg.dim // cfg.heads
        self.qkv = nn.Linear(cfg.dim, cfg.dim * 3, bias=False)
        self.out = nn.Linear(cfg.dim, cfg.dim, bias=False)
        self.dropout = cfg.dropout

    def forward(self, x: torch.Tensor, offset: int = 0) -> torch.Tensor:
        batch, time, _ = x.shape
        qkv = self.qkv(x).view(batch, time, 3, self.heads, self.head_dim)
        q, k, v = qkv.permute(2, 0, 3, 1, 4)
        q, k = rope(q, offset), rope(k, offset)
        y = F.scaled_dot_product_attention(
            q, k, v,
            dropout_p=self.dropout if self.training else 0.0,
            is_causal=True,
        )
        return self.out(y.transpose(1, 2).contiguous().view(batch, time, -1))


class Block(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.norm1 = RMSNorm(cfg.dim)
        self.attn = Attention(cfg)
        self.norm2 = RMSNorm(cfg.dim)
        self.gate = nn.Linear(cfg.dim, cfg.hidden, bias=False)
        self.up = nn.Linear(cfg.dim, cfg.hidden, bias=False)
        self.down = nn.Linear(cfg.hidden, cfg.dim, bias=False)
        self.dropout = nn.Dropout(cfg.dropout)

    def forward(self, x: torch.Tensor, offset: int = 0) -> torch.Tensor:
        x = x + self.dropout(self.attn(self.norm1(x), offset))
        h = self.norm2(x)
        x = x + self.dropout(self.down(F.silu(self.gate(h)) * self.up(h)))
        return x


class Student(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.cfg = cfg
        self.tok = nn.Embedding(cfg.vocab, cfg.dim)
        self.blocks = nn.ModuleList(Block(cfg) for _ in range(cfg.layers))
        self.norm = RMSNorm(cfg.dim)
        self.head = nn.Linear(cfg.dim, cfg.vocab, bias=False)
        self.head.weight = self.tok.weight
        self.apply(self._init)
        self._scale_residual()

    def _init(self, module: nn.Module) -> None:
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    def _scale_residual(self) -> None:
        for block in self.blocks:
            block.down.weight.data.mul_(1.0 / math.sqrt(2 * self.cfg.layers))

    def forward(self, ids: torch.Tensor, labels: torch.Tensor | None = None, offset: int = 0):
        x = self.tok(ids)
        for block in self.blocks:
            x = block(x, offset)
        logits = self.head(self.norm(x))
        if labels is None:
            return logits
        # A causal model predicts the next token. Compare position t with label t + 1;
        # comparing t with label t teaches copying and cannot answer a prompt.
        return F.cross_entropy(
            logits[:, :-1, :].reshape(-1, self.cfg.vocab),
            labels[:, 1:].reshape(-1),
            ignore_index=-100,
        )

    @torch.no_grad()
    def generate(self, prompt: str, max_new: int = 160, temperature: float = 0.8) -> str:
        self.eval()
        prefix = [USER, *encode(prompt), END, ASSISTANT]
        ids = list(prefix)
        for _ in range(max_new):
            offset = max(0, len(ids) - self.cfg.context)
            window = ids[-self.cfg.context:]
            logits = self(torch.tensor([window], dtype=torch.long), offset=offset)[:, -1, :]
            if temperature <= 0:
                nxt = int(logits.argmax(-1))
            else:
                probs = torch.softmax(logits / temperature, dim=-1)
                nxt = int(torch.multinomial(probs, 1))
            if nxt == END:
                break
            ids.append(nxt)
        return decode(ids[len(prefix):])


# ---------------------------------------------------------------- data


def read_lessons(paths: list[str]) -> list[tuple[list[int], list[int], int]]:
    samples: list[tuple[list[int], list[int], int]] = []
    for path in paths:
        if not os.path.exists(path):
            raise FileNotFoundError(path)
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                row = json.loads(line)
                messages = row.get("messages") or []
                user = next((m["content"] for m in messages if m.get("role") == "user"), "")
                assistant = next((m["content"] for m in messages if m.get("role") == "assistant"), "")
                if user and assistant:
                    samples.append(lesson_tokens(str(user), str(assistant)))
    return samples


def batch(samples: list[tuple[list[int], list[int], int]], size: int, context: int, rng: torch.Generator):
    picks = torch.randint(0, len(samples), (size,), generator=rng).tolist()
    rows = [samples[i] for i in picks]
    width = min(context, max(len(ids) for ids, _, _ in rows))
    ids = torch.full((size, width), PAD, dtype=torch.long)
    labels = torch.full((size, width), -100, dtype=torch.long)
    for row, (tokens, targets, prompt_len) in enumerate(rows):
        if len(tokens) > width:
            # Keep the whole question. Cutting the question taught the model answers without
            # the instruction, so a prompt at generation time could not reach the answer.
            keep_prompt = min(prompt_len, width)
            keep_answer = max(0, width - keep_prompt)
            tokens = tokens[:keep_prompt] + tokens[prompt_len:prompt_len + keep_answer]
            targets = targets[:keep_prompt] + targets[prompt_len:prompt_len + keep_answer]
        ids[row, :len(tokens)] = torch.tensor(tokens)
        labels[row, :len(targets)] = torch.tensor(targets)
    return ids, labels


# ---------------------------------------------------------------- train


def eval_loss(model: Student, samples: list[tuple[list[int], list[int], int]], size: int, context: int, rng: torch.Generator) -> float | None:
    if not samples:
        return None
    model.eval()
    total, count = 0.0, 0
    with torch.no_grad():
        for _ in range(min(8, max(1, len(samples) // max(1, size)))):
            ids, labels = batch(samples, min(size, len(samples)), context, rng)
            total += float(model(ids, labels))
            count += 1
    model.train()
    return round(total / max(1, count), 4)


def train(args: argparse.Namespace) -> dict:
    if args.steps <= 0:
        raise SystemExit("--steps must be greater than zero")
    torch.set_num_threads(max(1, args.threads))
    torch.manual_seed(args.seed)
    rng = torch.Generator().manual_seed(args.seed)
    samples = read_lessons(args.lessons)
    if not samples:
        raise SystemExit("No lessons. Run trainer/forge_teacher.py first.")
    # Hold out every fifth lesson. Training loss alone cannot show whether the student
    # learned the task or only memorized the lessons.
    valid = samples[::5] if len(samples) >= 10 else []
    train_samples = [sample for index, sample in enumerate(samples) if index % 5 != 0] if valid else samples
    if not train_samples:
        train_samples = samples
    cfg = Config(
        context=args.context,
        dim=args.dim,
        layers=args.layers,
        heads=args.heads,
        hidden=args.hidden,
        dropout=args.dropout,
    )
    model = Student(cfg)
    total = sum(p.numel() for p in model.parameters())
    params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(params, lr=args.lr, betas=(0.9, 0.95), weight_decay=0.1)
    warmup = max(1, min(args.warmup, args.steps // 4 or 1))
    start = time.time()
    history: list[dict] = []
    last_step = 0
    model.train()
    for step in range(1, args.steps + 1):
        if args.max_minutes > 0 and (time.time() - start) / 60 >= args.max_minutes:
            print(f"time limit reached at step {step}", flush=True)
            break
        lr = args.lr * (step / warmup if step < warmup else 0.5 * (1 + math.cos(math.pi * (step - warmup) / max(1, args.steps - warmup))))
        for group in optimizer.param_groups:
            group["lr"] = lr
        ids, labels = batch(train_samples, args.batch, cfg.context, rng)
        loss = model(ids, labels)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(params, 1.0)
        optimizer.step()
        last_step = step
        if step == 1 or step % args.log_every == 0 or step == args.steps:
            value = float(loss.detach())
            history.append({"step": step, "loss": round(value, 4), "lr": round(lr, 7)})
            print(f"step {step:4d}  loss {value:.4f}  lr {lr:.2e}", flush=True)
    elapsed = time.time() - start
    os.makedirs(os.path.dirname(os.path.abspath(args.checkpoint)), exist_ok=True)
    torch.save({
        "config": asdict(cfg),
        "state": model.state_dict(),
        "samples": len(samples),
        "history": history,
    }, args.checkpoint)
    result = {
        "ok": last_step > 0,
        "params": total,
        "samples": len(samples),
        "train_samples": len(train_samples),
        "valid_samples": len(valid),
        "steps": last_step,
        "seconds": round(elapsed, 1),
        "final_loss": history[-1]["loss"] if history else None,
        "valid_loss": eval_loss(model, valid, args.batch, cfg.context, rng),
        "checkpoint": os.path.abspath(args.checkpoint),
    }
    if args.prompt:
        result["sample"] = model.generate(args.prompt, args.max_new, args.temperature)
    print(json.dumps(result, indent=2))
    return result


# ---------------------------------------------------------------- load


def load(path: str) -> tuple[Student, Config]:
    # The checkpoint is local data. Do not allow pickle objects to run code if it is shared.
    payload = torch.load(path, map_location="cpu", weights_only=True)
    cfg = Config(**payload["config"])
    model = Student(cfg)
    model.load_state_dict(payload["state"])
    model.eval()
    return model, cfg


def self_test() -> int:
    """Overfit a tiny model on one lesson. The loss must fall, or the trainer is broken."""
    torch.set_num_threads(2)
    torch.manual_seed(0)
    cfg = Config(context=64, dim=64, layers=2, heads=4, hidden=128, dropout=0.0)
    model = Student(cfg)
    ids, labels, _ = lesson_tokens("Write print hello", "print(\"hello\")")
    ids_t = torch.tensor([ids[:64]])
    labels_t = torch.tensor([labels[:64]])
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3)
    before = None
    after = None
    for step in range(60):
        loss = model(ids_t, labels_t)
        if step == 0:
            before = float(loss.detach())
        after = float(loss.detach())
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
    logits = model(ids_t)
    assert logits.shape == (1, ids_t.shape[1], cfg.vocab)
    assert math.isfinite(before) and math.isfinite(after)
    assert after < before * 0.5, f"loss did not fall: {before:.3f} -> {after:.3f}"
    print(json.dumps({"ok": True, "loss_before": round(before, 4), "loss_after": round(after, 4), "params": sum(p.numel() for p in model.parameters())}))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--lessons", nargs="+", default=["trainer/lessons.jsonl"])
    parser.add_argument("--checkpoint", default="trainer/forge-student.pt")
    parser.add_argument("--steps", type=int, default=600)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--context", type=int, default=512)
    parser.add_argument("--dim", type=int, default=256)
    parser.add_argument("--layers", type=int, default=6)
    parser.add_argument("--heads", type=int, default=8)
    parser.add_argument("--hidden", type=int, default=768)
    parser.add_argument("--dropout", type=float, default=0.05)
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--warmup", type=int, default=50)
    parser.add_argument("--threads", type=int, default=max(1, min(8, (os.cpu_count() or 4) - 1)))
    parser.add_argument("--max-minutes", type=float, default=0)
    parser.add_argument("--log-every", type=int, default=25)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--prompt", default="")
    parser.add_argument("--max-new", type=int, default=140)
    parser.add_argument("--temperature", type=float, default=0.8)
    parser.add_argument("--load", default="", help="load a checkpoint and answer --prompt")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.load:
        model, _ = load(args.load)
        print(model.generate(args.prompt, args.max_new, args.temperature))
        return 0
    train(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
