"""Train the Forge student from random weights.

This is a small decoder-only transformer with no pretrained weights. It learns from
lessons made by a teacher (see forge_teacher.py). It is a real from-scratch training
loop, not a fine-tune.

For speed on a CPU it uses word tokens built from the lessons at run time (with a
byte fallback), length-bucketed batches, keyword prompts, and a compact model.
By default it trains on the Lua code block only, not on the explanation text.

Every training run creates a new model with random weights. It does not load a base
model and does not resume an old checkpoint. --load is only for answering from a
finished student; it never feeds training.

    python trainer/forge_student.py --self-test
    python trainer/forge_student.py --lessons trainer/lessons.jsonl --steps 1400
    python trainer/forge_student.py --load trainer/forge-student.pt --prompt "print hello"

Defaults are small enough for a CPU. A full round on the Lua course takes under a
minute on a normal desktop CPU.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
from collections import Counter
from dataclasses import asdict, dataclass, field
from typing import Iterable

import torch
import torch.nn as nn
import torch.nn.functional as F

TRAINER_DIR = os.path.dirname(os.path.abspath(__file__))
if TRAINER_DIR not in sys.path:
    sys.path.insert(0, TRAINER_DIR)
from forge_teacher import STAGES  # noqa: E402


# ---------------------------------------------------------------- tokens

PAD = 0
USER = 256
ASSISTANT = 257
END = 258
VOCAB = 259

_SPLIT = re.compile(
    r"```lua|[A-Za-z_][A-Za-z0-9_]*|\d+|[ \t]+|\n+|\.\.\.|\.\.|==|~=|<=|>=|::|[^\sA-Za-z0-9_]"
)


PROMPT_STOP_WORDS = frozenset({
    "a", "an", "the", "how", "do", "i", "can", "could", "would", "should",
    "write", "create", "make", "give", "show", "me", "please", "in", "lua",
    "luau", "code", "snippet", "that", "using", "use", "with",
})


def normalize_prompt(text: str) -> str:
    """Keep the key words of a question so a tiny student sees short, steady prompts."""
    words = re.findall(r"[A-Za-z_][A-Za-z0-9_]*|\d+", text)
    kept = [word.lower() for word in words if word.lower() not in PROMPT_STOP_WORDS]
    return " ".join(kept) if kept else text


def code_answer(text: str) -> str:
    """Keep only the Lua block, so training pays for code and not for the chat text."""
    blocks = re.findall(r"```(?:lua|luau)[ \t]*\n(.*?)```", text, re.S | re.I)
    if not blocks:
        return text
    return "```lua\n" + "\n\n".join(block.strip() for block in blocks) + "\n```"


class Tokenizer:
    """Byte tokens for old checkpoints, and word tokens with a byte fallback for new ones."""

    def __init__(self, extra: list[str] | None = None, keywords: bool = False):
        self.extra = list(extra or [])
        self.keywords = keywords
        self.ids = {token: VOCAB + index for index, token in enumerate(self.extra)}

    def encode(self, text: str) -> list[int]:
        if not self.extra:
            return list(text.encode("utf-8"))
        out: list[int] = []
        for token in _SPLIT.findall(text):
            value = self.ids.get(token)
            if value is not None:
                out.append(value)
            else:
                out.extend(token.encode("utf-8"))
        return out

    def encode_prompt(self, text: str) -> list[int]:
        return self.encode(normalize_prompt(text) if self.keywords else text)

    def decode(self, tokens: Iterable[int]) -> str:
        if not self.extra:
            return bytes(int(token) for token in tokens if 0 <= int(token) < 256).decode("utf-8", "replace")
        parts: list[bytes] = []
        for token in tokens:
            value = int(token)
            if value == PAD:
                continue
            if value < 256:
                parts.append(bytes((value,)))
            elif VOCAB <= value < VOCAB + len(self.extra):
                parts.append(self.extra[value - VOCAB].encode("utf-8"))
        return b"".join(parts).decode("utf-8", "replace")


def build_vocab_tokens(texts: Iterable[str], limit: int = 512) -> list[str]:
    """Pick the most common words and symbols from the lessons, so one token is one word."""
    counts: Counter[str] = Counter()
    for text in texts:
        for token in _SPLIT.findall(text):
            if len(token) > 1:
                counts[token] += 1
    return [token for token, _ in counts.most_common(limit)]


def encode(text: str) -> list[int]:
    return Tokenizer().encode(text)


def decode(tokens: Iterable[int]) -> str:
    return Tokenizer().decode(tokens)


def lesson_tokens(
    user: str, assistant: str, tokenizer: Tokenizer | None = None
) -> tuple[list[int], list[int], int]:
    """Return input ids, labels and the prompt length. Only the answer is scored."""
    tok = tokenizer or Tokenizer()
    prompt = [USER, *tok.encode_prompt(user), END, ASSISTANT]
    answer = [*tok.encode(assistant), END]
    ids = prompt + answer
    labels = [-100] * len(prompt) + answer
    return ids, labels, len(prompt)


def lesson_windows(
    user: str, assistant: str, context: int, tokenizer: Tokenizer | None = None
) -> list[tuple[list[int], list[int], int]]:
    """Split a long answer into context-sized windows. Every window keeps the question."""
    tok = tokenizer or Tokenizer()
    prompt = [USER, *tok.encode_prompt(user), END, ASSISTANT]
    if len(prompt) >= context:
        prompt = prompt[:context - 1] + [ASSISTANT]
    answer = [*tok.encode(assistant), END]
    if len(prompt) + len(answer) <= context:
        return [(prompt + answer, [-100] * len(prompt) + answer, len(prompt))]
    overlap = min(64, max(8, context // 8))
    size = max(32, context - len(prompt) - overlap)
    windows: list[tuple[list[int], list[int], int]] = []
    start = 0
    while start < len(answer):
        end = min(len(answer), start + size)
        prior = answer[max(0, start - overlap):start]
        piece = answer[start:end]
        ids = prompt + prior + piece
        labels = [-100] * (len(prompt) + len(prior)) + piece
        windows.append((ids, labels, len(prompt)))
        if end >= len(answer):
            break
        start = end
    return windows


# ---------------------------------------------------------------- model


@dataclass
class Config:
    vocab: int = VOCAB
    context: int = 768
    dim: int = 128
    layers: int = 2
    heads: int = 4
    hidden: int = 320
    dropout: float = 0.0
    vocab_tokens: list[str] = field(default_factory=list)
    code_only: bool = False
    prompt_keywords: bool = False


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

    def forward(
        self,
        x: torch.Tensor,
        offset: int = 0,
        past: tuple[torch.Tensor, torch.Tensor] | None = None,
    ) -> tuple[torch.Tensor, tuple[torch.Tensor, torch.Tensor]]:
        batch, time, _ = x.shape
        qkv = self.qkv(x).view(batch, time, 3, self.heads, self.head_dim)
        q, k, v = qkv.permute(2, 0, 3, 1, 4)
        q, k = rope(q, offset), rope(k, offset)
        if past is not None and past[0].shape[2] > 0:
            k = torch.cat((past[0], k), dim=2)
            v = torch.cat((past[1], v), dim=2)
        # A cached query is the newest token, so every cached key is in its past.
        causal = past is None or past[0].shape[2] == 0
        y = F.scaled_dot_product_attention(
            q, k, v,
            dropout_p=self.dropout if self.training else 0.0,
            is_causal=causal,
        )
        return self.out(y.transpose(1, 2).contiguous().view(batch, time, -1)), (k, v)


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

    def forward(
        self,
        x: torch.Tensor,
        offset: int = 0,
        past: tuple[torch.Tensor, torch.Tensor] | None = None,
    ) -> tuple[torch.Tensor, tuple[torch.Tensor, torch.Tensor]]:
        attended, present = self.attn(self.norm1(x), offset, past)
        x = x + self.dropout(attended)
        h = self.norm2(x)
        x = x + self.dropout(self.down(F.silu(self.gate(h)) * self.up(h)))
        return x, present


class Student(nn.Module):
    def __init__(self, cfg: Config):
        super().__init__()
        self.cfg = cfg
        self.tokenizer = Tokenizer(cfg.vocab_tokens, cfg.prompt_keywords)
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

    def forward(
        self,
        ids: torch.Tensor,
        labels: torch.Tensor | None = None,
        offset: int = 0,
        past: list[tuple[torch.Tensor, torch.Tensor]] | None = None,
        use_cache: bool = False,
    ):
        x = self.tok(ids)
        presents: list[tuple[torch.Tensor, torch.Tensor]] | None = [] if use_cache else None
        for index, block in enumerate(self.blocks):
            x, present = block(x, offset, past[index] if past is not None else None)
            if presents is not None:
                presents.append(present)
        if labels is not None:
            # Only answer positions need logits, so the prompt does not pay for the vocabulary head.
            shifted = labels[:, 1:]
            active = shifted != -100
            if not bool(active.any()):
                return x.sum() * 0.0
            first = int(active.any(dim=0).to(torch.int8).argmax())
            logits = self.head(self.norm(x[:, first:-1]))
            # A causal model predicts the next token. Compare position t with label t + 1;
            # comparing t with label t teaches copying and cannot answer a prompt.
            return F.cross_entropy(
                logits.reshape(-1, self.cfg.vocab),
                shifted[:, first:].reshape(-1),
                ignore_index=-100,
            )
        logits = self.head(self.norm(x))
        if use_cache:
            return logits, presents
        return logits

    @torch.no_grad()
    def generate(
        self,
        prompt: str,
        max_new: int = 160,
        temperature: float = 0.8,
        repetition_penalty: float = 1.0,
    ) -> str:
        self.eval()
        prefix = [USER, *self.tokenizer.encode_prompt(prompt), END, ASSISTANT]
        ids = list(prefix)
        # Read the prompt once and keep the key/value pairs. The old loop ran the whole
        # prompt again for every new token, which made long answers very slow.
        window = ids[-self.cfg.context:]
        logits, past = self(torch.tensor([window], dtype=torch.long), use_cache=True)
        position = len(window)
        for _ in range(max_new):
            last = logits[:, -1, :]
            if repetition_penalty != 1.0:
                for token in set(ids[-64:]):
                    value = last[0, token]
                    last[0, token] = value / repetition_penalty if value > 0 else value * repetition_penalty
            if temperature <= 0:
                nxt = int(last.argmax(-1))
            else:
                probs = torch.softmax(last / temperature, dim=-1)
                nxt = int(torch.multinomial(probs, 1))
            if nxt == END:
                break
            ids.append(nxt)
            # Keep the cache inside the trained context window. Positions must keep
            # counting up so cached keys and the new query stay in step.
            if past[0][0].shape[2] >= self.cfg.context:
                keep = self.cfg.context - 1
                past = [(k[:, :, -keep:, :], v[:, :, -keep:, :]) for k, v in past]
            logits, past = self(
                torch.tensor([[nxt]], dtype=torch.long),
                offset=position,
                past=past,
                use_cache=True,
            )
            position += 1
        return self.tokenizer.decode(ids[len(prefix):])


# ---------------------------------------------------------------- data


ROBLOX_STAGES = frozenset(stage["name"] for stage in STAGES if stage["roblox"])


def is_roblox_stage(stage: object) -> bool:
    """True for a lesson row from a Roblox stage of the teacher course."""
    return isinstance(stage, str) and stage in ROBLOX_STAGES


def read_rows(paths: list[str], code_only: bool = False) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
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
                    # Roblox rows keep the script placement text, so the student learns where each
                    # script goes; plain Luau rows stay code-only to keep training compact.
                    if code_only and not is_roblox_stage(row.get("stage")):
                        assistant = code_answer(str(assistant))
                    rows.append((str(user), str(assistant)))
    return rows


def read_lessons(
    paths: list[str], context: int, tokenizer: Tokenizer | None = None, code_only: bool = False
) -> list[list[tuple[list[int], list[int], int]]]:
    """Read lessons as groups of windows, so one lesson cannot be split across train and valid."""
    tok = tokenizer or Tokenizer()
    groups: list[list[tuple[list[int], list[int], int]]] = []
    for user, assistant in read_rows(paths, code_only):
        windows = lesson_windows(user, assistant, context, tok)
        if windows:
            groups.append(windows)
    return groups


def sampling_weights(samples: list[tuple[list[int], list[int], int]], power: float) -> list[float] | None:
    """Give longer answers more draws so long code gets enough practice."""
    if power <= 0:
        return None
    counts = [max(1, sum(1 for label in targets if label != -100)) for _, targets, _ in samples]
    average = sum(counts) / max(1, len(counts))
    return [(count / max(1.0, average)) ** power for count in counts]


def batch_indices(
    samples: list[tuple[list[int], list[int], int]],
    size: int,
    rng: torch.Generator,
    weights: list[float] | None = None,
) -> list[int]:
    """Draw a batch from one length bucket, so padding does not waste compute."""
    count = len(samples)
    if count <= size:
        if weights is not None:
            return torch.multinomial(torch.tensor(weights, dtype=torch.double), size, replacement=True, generator=rng).tolist()
        return torch.randint(0, count, (size,), generator=rng).tolist()
    order = sorted(range(count), key=lambda index: len(samples[index][0]))
    bucket_size = max(8, size * 2)
    buckets = [order[start:start + bucket_size] for start in range(0, count, bucket_size)]
    if weights is None:
        bucket_weights = torch.tensor([float(len(bucket)) for bucket in buckets], dtype=torch.double)
    else:
        bucket_weights = torch.tensor([sum(weights[i] for i in bucket) for bucket in buckets], dtype=torch.double)
    chosen = buckets[int(torch.multinomial(bucket_weights, 1, generator=rng))]
    if weights is None:
        local_weights = torch.ones(len(chosen), dtype=torch.double)
    else:
        local_weights = torch.tensor([weights[i] for i in chosen], dtype=torch.double)
    local = torch.multinomial(local_weights, size, replacement=True, generator=rng).tolist()
    return [chosen[i] for i in local]


def batch(
    samples: list[tuple[list[int], list[int], int]],
    size: int,
    context: int,
    rng: torch.Generator,
    weights: list[float] | None = None,
    prompt_dropout: float = 0.0,
):
    picks = batch_indices(samples, size, rng, weights)
    rows = [samples[i] for i in picks]
    if prompt_dropout > 0:
        # Drop a few question words so the student still finds the right code when
        # the user asks in shorter or slightly different words.
        changed = []
        for tokens, targets, prompt_len in rows:
            prompt = tokens[:prompt_len]
            body = prompt[1:-2]
            if len(body) > 4:
                kept = [token for token in body if float(torch.rand((), generator=rng)) >= prompt_dropout]
                if len(kept) >= 4:
                    prompt = [prompt[0], *kept, *prompt[-2:]]
                    tokens = prompt + tokens[prompt_len:]
                    targets = [-100] * len(prompt) + targets[prompt_len:]
                    prompt_len = len(prompt)
            changed.append((tokens, targets, prompt_len))
        rows = changed
    return collate(rows, context)


def collate(rows: list[tuple[list[int], list[int], int]], context: int):
    size = len(rows)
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


def dataset_loss(model: Student, groups: list[list[tuple[list[int], list[int], int]]], context: int, batch_size: int = 8) -> float:
    """Average answer loss over every lesson window, weighted by answer tokens."""
    windows = [window for group in groups for window in group]
    if not windows:
        return 0.0
    model.eval()
    total_loss = 0.0
    total_tokens = 0
    with torch.no_grad():
        for start in range(0, len(windows), batch_size):
            ids, labels = collate(windows[start:start + batch_size], context)
            tokens = int((labels[:, 1:] != -100).sum())
            if tokens <= 0:
                continue
            total_loss += float(model(ids, labels)) * tokens
            total_tokens += tokens
    model.train()
    return round(total_loss / max(1, total_tokens), 4)


def train(args: argparse.Namespace) -> dict:
    if args.steps <= 0:
        raise SystemExit("--steps must be greater than zero")
    torch.set_num_threads(max(1, args.threads))
    torch.manual_seed(args.seed)
    rng = torch.Generator().manual_seed(args.seed)
    resume = None
    if args.resume:
        if not os.path.exists(args.resume):
            raise SystemExit(f"resume checkpoint not found: {args.resume}")
        resume = torch.load(args.resume, map_location="cpu", weights_only=True)
        cfg = Config(**resume["config"])
        # RoPE has no learned position table, so a longer window can continue from an
        # older checkpoint. New lessons can need a bigger window than the old ones.
        if args.context > cfg.context:
            print(json.dumps({"context_extended": {"from": cfg.context, "to": args.context}}), flush=True)
            cfg.context = args.context
        if args.dropout is not None and args.dropout != cfg.dropout:
            print(json.dumps({"dropout_changed": {"from": cfg.dropout, "to": args.dropout}}), flush=True)
            cfg.dropout = args.dropout
        if cfg.vocab_tokens:
            rows = read_rows(args.lessons, cfg.code_only)
            texts: list[str] = []
            for user, assistant in rows:
                texts.append(normalize_prompt(user) if cfg.prompt_keywords else user)
                texts.append(assistant)
            known = set(cfg.vocab_tokens)
            room = max(0, 768 - len(cfg.vocab_tokens))
            fresh_tokens = [token for token in build_vocab_tokens(texts) if token not in known][:room]
            if fresh_tokens:
                before_vocab = cfg.vocab
                cfg.vocab_tokens = [*cfg.vocab_tokens, *fresh_tokens]
                cfg.vocab = VOCAB + len(cfg.vocab_tokens)
                print(json.dumps({"vocab_extended": {"from": before_vocab, "to": cfg.vocab}}), flush=True)
    else:
        rows = read_rows(args.lessons, not args.full_answers)
        keywords = not args.raw_prompts
        extra: list[str] = []
        if not args.byte_tokens:
            texts: list[str] = []
            for user, assistant in rows:
                texts.append(normalize_prompt(user) if keywords else user)
                texts.append(assistant)
            extra = build_vocab_tokens(texts)
        cfg = Config(
            context=args.context,
            dim=args.dim,
            layers=args.layers,
            heads=args.heads,
            hidden=args.hidden,
            dropout=0.0 if args.dropout is None else args.dropout,
            vocab=VOCAB + len(extra),
            vocab_tokens=extra,
            code_only=not args.full_answers,
            prompt_keywords=keywords,
        )
    tokenizer = Tokenizer(cfg.vocab_tokens, cfg.prompt_keywords)
    groups = read_lessons(args.lessons, cfg.context, tokenizer, cfg.code_only)
    if not groups:
        raise SystemExit("No lessons. Run trainer/train_student.py first so the AI teacher can make lessons.")
    # Hold out whole lessons, not windows. Training loss alone cannot show whether the
    # student learned the task or only memorized the lessons. --holdout-every 0 keeps
    # every lesson for training and relies on the generation gate instead.
    holdout = max(0, args.holdout_every)
    valid_groups = groups[::holdout] if holdout > 0 and len(groups) >= holdout else []
    train_groups = [
        group for index, group in enumerate(groups)
        if not valid_groups or index % holdout != 0
    ]
    valid = [window for group in valid_groups for window in group]
    train_samples = [window for group in train_groups for window in group]
    if not train_samples:
        train_samples = [window for group in groups for window in group]
    if args.reset and os.path.exists(args.checkpoint):
        os.remove(args.checkpoint)
        print("removed old checkpoint; starting from zero", flush=True)
    elif not args.resume and os.path.exists(args.checkpoint):
        print("training from random weights; the old checkpoint is not loaded", flush=True)
    model = Student(cfg)
    if resume is not None:
        # Continuing our own random-start checkpoint is not a pretrained base. It keeps
        # the lessons already learned and adds the new ones.
        state = dict(resume["state"])
        old_vocab = int(resume["config"].get("vocab", VOCAB))
        if cfg.vocab > old_vocab and "tok.weight" in state:
            grown = torch.randn(cfg.vocab - old_vocab, state["tok.weight"].shape[1]) * 0.02
            state["tok.weight"] = torch.cat((state["tok.weight"], grown), dim=0)
            if "head.weight" in state:
                state["head.weight"] = state["tok.weight"]
        model.load_state_dict(state)
        print(json.dumps({
            "resumed": os.path.abspath(args.resume),
            "from_lessons": resume.get("lessons"),
            "from_best_step": resume.get("best_step"),
        }), flush=True)
    else:
        # There is deliberately no load_state_dict here. A fresh run starts at random.
        print("training from random weights", flush=True)
    total = sum(p.numel() for p in model.parameters())
    params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(params, lr=args.lr, betas=(0.9, 0.95), weight_decay=args.weight_decay)
    warmup = max(1, min(args.warmup, args.steps // 4 or 1))
    start = time.time()
    history: list[dict] = []
    last_step = 0
    best_state: dict[str, torch.Tensor] | None = None
    best_valid: float | None = None
    best_step = 0
    stale = 0
    total_samples = len(train_samples) + len(valid)

    def save_best(state: dict[str, torch.Tensor], step: int, value: float) -> None:
        """Write the best weights as soon as they improve, so a stop keeps the model."""
        os.makedirs(os.path.dirname(os.path.abspath(args.checkpoint)), exist_ok=True)
        torch.save({
            "config": asdict(cfg),
            "state": state,
            "lessons": len(groups),
            "samples": total_samples,
            "train_samples": len(train_samples),
            "valid_samples": len(valid),
            "history": list(history),
            "valid_loss": value,
            "best_step": step,
            "initialization": "random",
            "base_model": None,
            "reset": bool(args.reset),
            "resumed_from": os.path.abspath(args.resume) if args.resume else None,
        }, args.checkpoint)

    def training_pool(step: int) -> list[tuple[list[int], list[int], int]]:
        """With --curriculum, start on the first lessons and add later stages over time."""
        if not args.curriculum or len(train_groups) <= 1:
            return train_samples
        progress = (step - 1) / max(1, args.steps - 1)
        fraction = min(1.0, 0.15 + 0.85 * progress)
        count = max(1, math.ceil(len(train_groups) * fraction))
        return [window for group in train_groups[:count] for window in group]

    model.train()
    for step in range(1, args.steps + 1):
        if args.max_minutes > 0 and (time.time() - start) / 60 >= args.max_minutes:
            print(f"time limit reached at step {step}", flush=True)
            break
        lr = args.lr * (step / warmup if step < warmup else 0.5 * (1 + math.cos(math.pi * (step - warmup) / max(1, args.steps - warmup))))
        for group in optimizer.param_groups:
            group["lr"] = lr
        pool = training_pool(step)
        ids, labels = batch(
            pool, args.batch, cfg.context, rng,
            weights=sampling_weights(pool, args.length_weight),
            prompt_dropout=args.prompt_dropout,
        )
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
        if valid and (step % args.eval_every == 0 or step == args.steps):
            valid_now = eval_loss(model, valid, args.batch, cfg.context, rng)
            if valid_now is not None:
                if best_valid is None or valid_now < best_valid:
                    best_valid = valid_now
                    best_step = step
                    best_state = {name: tensor.detach().clone() for name, tensor in model.state_dict().items()}
                    stale = 0
                    save_best(best_state, best_step, best_valid)
                else:
                    stale += 1
                    if args.patience > 0 and stale >= args.patience:
                        print(f"no held-out gain for {stale} checks; stopping at step {step}", flush=True)
                        break
            print(f"step {step:4d}  valid {valid_now}", flush=True)
    # Keep the weights that generalized best, not the final and most overfit weights,
    # unless the caller asks for the last step.
    if best_state is not None and not args.keep_final:
        model.load_state_dict(best_state)
    elapsed = time.time() - start
    os.makedirs(os.path.dirname(os.path.abspath(args.checkpoint)), exist_ok=True)
    final_valid = best_valid if valid else None
    torch.save({
        "config": asdict(cfg),
        "state": model.state_dict(),
        "lessons": len(groups),
        "samples": total_samples,
        "train_samples": len(train_samples),
        "valid_samples": len(valid),
        "history": history,
        "valid_loss": final_valid,
        "best_step": best_step,
        "initialization": "random",
        "base_model": None,
        "reset": bool(args.reset),
        "resumed_from": os.path.abspath(args.resume) if args.resume else None,
    }, args.checkpoint)
    result = {
        "ok": last_step > 0,
        "params": total,
        "lessons": len(groups),
        "samples": total_samples,
        "train_samples": len(train_samples),
        "valid_samples": len(valid),
        "steps": last_step,
        "seconds": round(elapsed, 1),
        "final_loss": history[-1]["loss"] if history else None,
        "valid_loss": final_valid,
        "best_step": best_step,
        "kept": "final" if args.keep_final or best_state is None else "best",
        "curriculum": bool(args.curriculum),
        "batch": args.batch,
        "context": cfg.context,
        "vocab": cfg.vocab,
        "tokens": "words" if cfg.vocab_tokens else "bytes",
        "code_only": bool(cfg.code_only),
        "prompt_keywords": bool(cfg.prompt_keywords),
        "checkpoint": os.path.abspath(args.checkpoint),
        "initialization": "random",
        "base_model": None,
        "reset": bool(args.reset),
        "resumed_from": os.path.abspath(args.resume) if args.resume else None,
    }
    if args.prompt:
        torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
        result["sample"] = model.generate(
            args.prompt, args.max_new, args.temperature, args.repetition_penalty
        )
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
    tok = Tokenizer(build_vocab_tokens(["local function add(a, b)", 'print("hello")']))
    sample = '```lua\nlocal function add(a, b)\n    return a + b\nend\n```'
    assert tok.decode(tok.encode(sample)) == sample
    assert len(tok.encode(sample)) < len(sample)
    word_cfg = Config(context=64, dim=32, layers=1, heads=4, hidden=64, dropout=0.0, vocab=VOCAB + len(tok.extra), vocab_tokens=tok.extra, code_only=True, prompt_keywords=True)
    word_model = Student(word_cfg)
    assert code_answer("Hi.\n" + sample + "\nDone.") == sample
    assert is_roblox_stage("roblox-saving") and is_roblox_stage("full-game-obby")
    assert not is_roblox_stage("values") and not is_roblox_stage(None)
    assert normalize_prompt("How do I print the numbers from 1 to 5 in Lua?") == "print numbers from 1 to 5"
    word_ids, word_labels, _ = lesson_tokens("add two numbers", sample, tok)
    word_ids = word_ids[:64]
    word_labels = word_labels[:64]
    word_loss = word_model(torch.tensor([word_ids]), torch.tensor([word_labels]))
    assert math.isfinite(float(word_loss))
    windows = lesson_windows("Write a long answer", "x" * 2000, 512)
    assert len(windows) > 1, len(windows)
    assert all(len(ids) <= 512 and len(ids) == len(labels) for ids, labels, _ in windows)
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
    # The cache must give the same logits as a full forward pass, or answers get worse.
    model.eval()
    prefix = [USER, *encode("Write print hello"), END, ASSISTANT]
    answer = encode('print("hello")')
    full = torch.tensor([prefix + answer])
    with torch.no_grad():
        full_logits = model(full)
        prompt_logits, cache = model(torch.tensor([prefix]), use_cache=True)
        step_logits, _ = model(torch.tensor([[answer[0]]]), offset=len(prefix), past=cache, use_cache=True)
    assert torch.allclose(prompt_logits[:, -1], full_logits[:, len(prefix) - 1], atol=1e-4)
    assert torch.allclose(step_logits[:, 0], full_logits[:, len(prefix)], atol=1e-4)
    print(json.dumps({
        "ok": True,
        "loss_before": round(before, 4),
        "loss_after": round(after, 4),
        "params": sum(p.numel() for p in model.parameters()),
        "initialization": "random",
        "base_model": None,
    }))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--lessons", nargs="+", default=["trainer/lessons.jsonl"])
    parser.add_argument("--checkpoint", default="trainer/forge-student.pt")
    parser.add_argument("--steps", type=int, default=1400)
    parser.add_argument("--batch", type=int, default=4)
    parser.add_argument("--context", type=int, default=768)
    parser.add_argument("--dim", type=int, default=128)
    parser.add_argument("--layers", type=int, default=2)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--hidden", type=int, default=320)
    parser.add_argument("--dropout", type=float, default=None, help="dropout for a fresh run, or an override for a resumed run")
    parser.add_argument("--byte-tokens", action="store_true", help="use raw UTF-8 bytes instead of learned word tokens")
    parser.add_argument("--full-answers", action="store_true", help="train on the full answer, including the explanation, instead of only the Lua code block")
    parser.add_argument("--raw-prompts", action="store_true", help="use the full question text instead of keyword prompts")
    parser.add_argument("--weight-decay", type=float, default=0.01)
    parser.add_argument("--length-weight", type=float, default=0.0, help="sample longer answers more often; 1.0 means proportional to answer length")
    parser.add_argument("--prompt-dropout", type=float, default=0.0, help="drop this share of question words while training")
    parser.add_argument("--lr", type=float, default=3e-3)
    parser.add_argument("--warmup", type=int, default=40)
    parser.add_argument("--threads", type=int, default=max(1, min(8, (os.cpu_count() or 4) - 1)))
    parser.add_argument("--max-minutes", type=float, default=0)
    parser.add_argument("--eval-every", type=int, default=100)
    parser.add_argument("--patience", type=int, default=4, help="held-out checks without gain before stopping; 0 disables")
    parser.add_argument("--keep-final", action="store_true", help="save the last step instead of the best held-out step")
    parser.add_argument("--curriculum", action="store_true", help="start with the first lessons and add later stages as training goes")
    parser.add_argument("--holdout-every", type=int, default=5, help="hold out every Nth lesson for validation; 0 trains on every lesson")
    parser.add_argument("--log-every", type=int, default=25)
    parser.add_argument("--seed", type=int, default=11)
    parser.add_argument("--prompt", default="")
    parser.add_argument("--max-new", type=int, default=140)
    parser.add_argument("--temperature", type=float, default=0.8)
    parser.add_argument("--repetition-penalty", type=float, default=1.0)
    parser.add_argument(
        "--reset",
        action="store_true",
        help="delete the old checkpoint before this zero-base training run",
    )
    parser.add_argument(
        "--load",
        default="",
        help="answer from a finished student; this checkpoint never feeds training",
    )
    parser.add_argument(
        "--resume",
        default="",
        help="continue training from our own checkpoint; this is not a pretrained base",
    )
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.eval_every <= 0:
        parser.error("--eval-every must be greater than zero")
    if args.patience < 0:
        parser.error("--patience cannot be negative")
    if args.holdout_every < 0:
        parser.error("--holdout-every cannot be negative")
    if args.dropout is not None and not 0 <= args.dropout < 1:
        parser.error("--dropout must be in [0, 1)")
    if args.weight_decay < 0 or args.length_weight < 0:
        parser.error("--weight-decay and --length-weight cannot be negative")
    if not 0 <= args.prompt_dropout < 1:
        parser.error("--prompt-dropout must be in [0, 1)")
    if args.reset and args.resume:
        parser.error("--reset and --resume cannot be used together")
    if args.load:
        torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
        model, _ = load(args.load)
        print(model.generate(
            args.prompt, args.max_new, args.temperature, args.repetition_penalty
        ))
        return 0
    train(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
