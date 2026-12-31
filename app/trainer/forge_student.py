"""Train the Forge student from random weights.

This is a small decoder-only transformer with no pretrained weights. It learns from
lessons made by a teacher (see forge_teacher.py): Luau code, logic steps and plain
answers. It is a real from-scratch training loop, not a fine-tune.

For speed on a CPU it uses word tokens built from the lessons at run time (up to 1,400
lesson words on a fresh run, up to 1,600 extra lesson words kept on resume, with a byte
fallback; --vocab-limit changes the cap), length-bucketed batches, keyword prompts, and
a compact model. It trains only Forge V1.0's own student checkpoint; the teacher is read
only and is never trained or changed.
For a code lesson it trains on the Lua code block only, not on the explanation text; chat lessons (coding with script placement, speech, planning and building) and plain logic and prose lessons stay whole.

Chat lesson rows can carry a sampling `weight` (for example 24). The trainer multiplies
that weight with the length weight so speech and thinking plans from finished chats move
the weights more than a single bank row.

Every fresh training run creates a new model with random weights. It never loads a
pretrained base model. --resume continues our own random-start checkpoint (for example
after a stop or to add lessons); --load is only for answering from a finished student
and never feeds training.

New runs also learn a thinking step: the student writes a short plan (from the lesson's
`think` field) before its answer. The server sends that plan as the reply's
reasoning text, then the code, logic answer or plain explanation as the visible answer.

    python trainer/forge_student.py --self-test
    python trainer/forge_student.py --verify --load trainer/forge-student.pt
    python trainer/forge_student.py --lessons trainer/lessons.jsonl --steps 1400
    python trainer/forge_student.py --load trainer/forge-student.pt --prompt "print hello"

The default CLI shape is small enough for a CPU; a full round on the Lua course takes
a few minutes on a normal desktop CPU. train_student.py uses a small local LLM fresh-run
shape (512 wide, 8 layers, about 25M parameters); train_student.py --model-size large
starts a bigger fresh model (768 wide, 12 layers, hidden 2048, about 86M parameters).
To train a different shape by hand, give --save a path other than the bundled
trainer/forge-student.pt.

Training can also run on a GPU. --device auto picks CUDA, DirectML (AMD and Intel GPUs
on Windows), XPU or MPS when the installed PyTorch has one, and uses the CPU otherwise.
Checkpoints are always saved as CPU tensors, so a GPU-trained file loads on any PC.
"""

from __future__ import annotations

import argparse
import hashlib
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
    """Keep only the Lua block for code lessons; plain answers stay whole."""
    blocks = re.findall(r"```(?:lua|luau)[ \t]*\n(.*?)```", text, re.S | re.I)
    if not blocks:
        return text
    return "```lua\n" + "\n\n".join(block.strip() for block in blocks) + "\n```"


def marker_ids(vocab: int) -> tuple[int, int]:
    """Plan markers sit after the learned word tokens in a plan-stage checkpoint."""
    return vocab, vocab + 1


def default_plan(user: str) -> str:
    """Fallback plan text when a lesson has no teacher-made plan."""
    task = normalize_prompt(user).strip().rstrip("?.!")
    return f"I will solve this task: {task}." if task else "I will answer this task carefully."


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


def build_vocab_tokens(texts: Iterable[str], limit: int = 1400) -> list[str]:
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
    user: str, assistant: str, tokenizer: Tokenizer | None = None,
    think: str = "", plan_stage: bool = False,
) -> tuple[list[int], list[int], int]:
    """Return input ids, labels and the prompt length. Only the answer is scored."""
    tok = tokenizer or Tokenizer()
    prompt = [USER, *tok.encode_prompt(user), END, ASSISTANT]
    answer: list[int] = []
    if plan_stage:
        think_id, answer_id = marker_ids(VOCAB + len(tok.extra))
        plan_text = (think or default_plan(user)).strip()
        answer = [think_id, *tok.encode(plan_text), answer_id]
    answer += [*tok.encode(assistant), END]
    ids = prompt + answer
    labels = [-100] * len(prompt) + answer
    return ids, labels, len(prompt)


def lesson_windows(
    user: str, assistant: str, context: int, tokenizer: Tokenizer | None = None,
    think: str = "", plan_stage: bool = False,
) -> list[tuple[list[int], list[int], int]]:
    """Split a long answer into context-sized windows. Every window keeps the question."""
    tok = tokenizer or Tokenizer()
    prompt = [USER, *tok.encode_prompt(user), END, ASSISTANT]
    if len(prompt) >= context:
        prompt = prompt[:context - 1] + [ASSISTANT]
    answer: list[int] = []
    if plan_stage:
        think_id, answer_id = marker_ids(VOCAB + len(tok.extra))
        plan_text = (think or default_plan(user)).strip()
        answer = [think_id, *tok.encode(plan_text), answer_id]
    answer += [*tok.encode(assistant), END]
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
    plan_stage: bool = False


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
        self.plan_extra = 2 if cfg.plan_stage else 0
        vocab_size = cfg.vocab + self.plan_extra
        self.think_id, self.answer_id = marker_ids(cfg.vocab)
        self.tok = nn.Embedding(vocab_size, cfg.dim)
        self.blocks = nn.ModuleList(Block(cfg) for _ in range(cfg.layers))
        self.norm = RMSNorm(cfg.dim)
        self.head = nn.Linear(cfg.dim, vocab_size, bias=False)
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
                logits.reshape(-1, self.cfg.vocab + self.plan_extra),
                shifted[:, first:].reshape(-1),
                ignore_index=-100,
            )
        logits = self.head(self.norm(x))
        if use_cache:
            return logits, presents
        return logits

    def _next_token(
        self,
        last: torch.Tensor,
        ids: list[int],
        temperature: float,
        repetition_penalty: float,
    ) -> int:
        # Pick the next token on the CPU, so sampling also works when the model is on a GPU.
        scores = last[0].detach().to("cpu").clone()
        if repetition_penalty != 1.0:
            for token in set(ids[-64:]):
                value = scores[token]
                scores[token] = value / repetition_penalty if value > 0 else value * repetition_penalty
        if temperature <= 0:
            return int(scores.argmax(-1))
        probs = torch.softmax(scores / temperature, dim=-1)
        return int(torch.multinomial(probs, 1))

    @torch.no_grad()
    def generate_thought(
        self,
        prompt: str,
        max_new: int = 160,
        temperature: float = 0.8,
        repetition_penalty: float = 1.0,
    ) -> tuple[str, str]:
        """Write a short plan first (plan-stage checkpoints), then the answer."""
        self.eval()
        device = next(self.parameters()).device
        prefix = [USER, *self.tokenizer.encode_prompt(prompt), END, ASSISTANT]
        ids = list(prefix)
        # Read the prompt once and keep the key/value pairs, so each new token is cheap.
        window = ids[-self.cfg.context:]
        logits, past = self(torch.tensor([window], dtype=torch.long, device=device), use_cache=True)
        position = len(window)
        generated: list[int] = []
        budget = max(1, max_new)

        def feed(token: int) -> None:
            nonlocal logits, past, position
            ids.append(token)
            generated.append(token)
            # Keep the cache inside the trained context window. Positions must keep
            # counting up so cached keys and the new query stay in step.
            if past[0][0].shape[2] >= self.cfg.context:
                keep = self.cfg.context - 1
                past = [(k[:, :, -keep:, :], v[:, :, -keep:, :]) for k, v in past]
            logits, past = self(
                torch.tensor([[token]], dtype=torch.long, device=device),
                offset=position,
                past=past,
                use_cache=True,
            )
            position += 1

        if not self.cfg.plan_stage:
            for _ in range(budget):
                nxt = self._next_token(logits[:, -1, :], ids, temperature, repetition_penalty)
                if nxt == END:
                    break
                feed(nxt)
            return "", self.tokenizer.decode(generated).strip()

        think_id, answer_id = self.think_id, self.answer_id
        feed(think_id)
        think_cap = min(112, max(8, budget // 3))
        for _ in range(think_cap):
            if len(generated) >= budget:
                break
            nxt = self._next_token(logits[:, -1, :], ids, temperature, repetition_penalty)
            if nxt == answer_id:
                break
            if nxt in (END, PAD, USER, ASSISTANT, think_id):
                break
            feed(nxt)
        # A plan marker must close before the answer, even if the small model misses it.
        if len(generated) < budget:
            feed(answer_id)
        for _ in range(max(0, budget - len(generated))):
            nxt = self._next_token(logits[:, -1, :], ids, temperature, repetition_penalty)
            if nxt == END:
                break
            if nxt in (PAD, USER, ASSISTANT, think_id, answer_id):
                break
            feed(nxt)
        if answer_id in generated:
            cut = generated.index(answer_id)
            think_tokens = [token for token in generated[:cut] if token != think_id]
            answer_tokens = [token for token in generated[cut + 1:] if token not in (think_id, answer_id)]
        else:
            think_tokens, answer_tokens = [], [token for token in generated if token != think_id]
        return (
            self.tokenizer.decode(think_tokens).strip(),
            self.tokenizer.decode(answer_tokens).strip(),
        )

    @torch.no_grad()
    def generate(
        self,
        prompt: str,
        max_new: int = 160,
        temperature: float = 0.8,
        repetition_penalty: float = 1.0,
    ) -> str:
        """Return the visible answer. Use generate_thought() to also get the plan."""
        thinking, answer = self.generate_thought(prompt, max_new, temperature, repetition_penalty)
        return answer if answer.strip() else thinking


# ---------------------------------------------------------------- data


ROBLOX_STAGES = frozenset(stage["name"] for stage in STAGES if stage["roblox"])
# Chat lessons keep their whole answer in code-only mode: coding chat lessons keep script
# placement prose, and speech, planning and building lessons must not be cut to a code block.
CHAT_PROSE_STAGES = frozenset({"roblox-chat", "speech", "planning", "building"})


def is_roblox_stage(stage: object) -> bool:
    """True for a lesson row from a Roblox stage of the teacher course."""
    return isinstance(stage, str) and stage in ROBLOX_STAGES


def keeps_full_answer(stage: object) -> bool:
    """True when a row keeps its complete answer in code-only mode."""
    return is_roblox_stage(stage) or (isinstance(stage, str) and stage in CHAT_PROSE_STAGES)


def read_rows_weighted(paths: list[str], code_only: bool = False) -> list[tuple[str, str, str, float]]:
    rows: list[tuple[str, str, str, float]] = []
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
                    # Roblox rows and chat lessons keep the script placement and speech text, so
                    # the student learns where each script goes and how to talk; plain Luau rows
                    # stay code-only to keep training compact.
                    if code_only and not keeps_full_answer(row.get("stage")):
                        assistant = code_answer(str(assistant))
                    think = str(row.get("think") or "").strip()
                    try:
                        weight = float(row.get("weight", 1.0))
                    except (TypeError, ValueError):
                        weight = 1.0
                    if not math.isfinite(weight):
                        weight = 1.0
                    rows.append((str(user), str(assistant), think, max(0.05, min(100.0, weight))))
    return rows


def read_rows(paths: list[str], code_only: bool = False) -> list[tuple[str, str, str]]:
    return [(user, assistant, think) for user, assistant, think, _ in read_rows_weighted(paths, code_only)]


def read_lessons_weighted(
    paths: list[str], context: int, tokenizer: Tokenizer | None = None,
    code_only: bool = False, plan_stage: bool = False,
) -> tuple[list[list[tuple[list[int], list[int], int]]], list[float]]:
    """Read lessons as windows with each lesson's sampling priority."""
    tok = tokenizer or Tokenizer()
    groups: list[list[tuple[list[int], list[int], int]]] = []
    weights: list[float] = []
    for user, assistant, think, weight in read_rows_weighted(paths, code_only):
        windows = lesson_windows(user, assistant, context, tok, think, plan_stage)
        if windows:
            groups.append(windows)
            weights.append(weight)
    return groups, weights


def read_lessons(
    paths: list[str], context: int, tokenizer: Tokenizer | None = None,
    code_only: bool = False, plan_stage: bool = False,
) -> list[list[tuple[list[int], list[int], int]]]:
    """Read lessons as groups of windows, so one lesson cannot be split across train and valid."""
    return read_lessons_weighted(paths, context, tokenizer, code_only, plan_stage)[0]


def sampling_weights(
    samples: list[tuple[list[int], list[int], int]], power: float,
    priorities: list[float] | None = None,
) -> list[float] | None:
    """Give longer answers more draws so long code gets enough practice. Lesson priorities
    (for example the extra chat-lesson weight) multiply that length weight."""
    if power <= 0:
        if priorities is None:
            return None
        return [max(0.05, float(priority)) for priority in priorities]
    counts = [max(1, sum(1 for label in targets if label != -100)) for _, targets, _ in samples]
    average = sum(counts) / max(1, len(counts))
    length_weights = [(count / max(1.0, average)) ** power for count in counts]
    if priorities is None:
        return length_weights
    return [
        length_weights[index] * max(0.05, float(priorities[index]) if index < len(priorities) else 1.0)
        for index in range(len(samples))
    ]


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


def _to_device(ids: torch.Tensor, labels: torch.Tensor, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
    """Move one batch to the training device; CPU batches are not copied."""
    if device.type == "cpu":
        return ids, labels
    return ids.to(device), labels.to(device)


def resolve_device(spec: str = "auto") -> dict:
    """Pick the training device: CUDA, DirectML (AMD/Intel on Windows), XPU, MPS or CPU.

    "auto" uses a GPU when the installed PyTorch has one. An explicitly requested device
    that is missing falls back to the next best available device instead of failing.
    """
    original = str(spec or "auto").strip().lower()
    base = original.split(":")[0]
    if base not in ("auto", "cpu", "cuda", "directml", "xpu", "mps"):
        raise ValueError(f"unknown device: {spec}")
    if base == "cuda" and ":" in original and not original.split(":", 1)[1].isdigit():
        raise ValueError(f"unknown device: {spec}")
    wanted = base

    def choice(kind: str, device: torch.device, name: str, fallback: bool = False) -> dict:
        clean = " ".join(str(name or "").replace("\x00", " ").split()) or kind.upper()
        return {"kind": kind, "device": device, "name": clean, "requested": original, "fallback": fallback}

    if wanted == "cpu":
        return choice("cpu", torch.device("cpu"), "CPU")
    if wanted in ("auto", "cuda"):
        try:
            if torch.cuda.is_available() and torch.cuda.device_count() > 0:
                index = int(original.split(":", 1)[1]) if original.startswith("cuda:") else 0
                return choice("cuda", torch.device(f"cuda:{index}"), torch.cuda.get_device_name(index))
        except Exception:
            pass
        if wanted == "cuda":
            wanted = "auto"
    if wanted in ("auto", "directml") and sys.platform == "win32":
        try:
            import torch_directml  # type: ignore

            if torch_directml.is_available() and torch_directml.device_count() > 0:
                return choice("directml", torch_directml.device(), torch_directml.device_name(0))
        except Exception:
            pass
        if wanted == "directml":
            wanted = "auto"
    if wanted in ("auto", "xpu"):
        try:
            xpu = getattr(torch, "xpu", None)
            if xpu is not None and xpu.is_available() and xpu.device_count() > 0:
                return choice("xpu", torch.device("xpu"), xpu.get_device_name(0))
        except Exception:
            pass
        if wanted == "xpu":
            wanted = "auto"
    if wanted in ("auto", "mps"):
        try:
            mps = getattr(torch.backends, "mps", None)
            if mps is not None and mps.is_available():
                return choice("mps", torch.device("mps"), "Apple GPU")
        except Exception:
            pass
    return choice("cpu", torch.device("cpu"), "CPU", fallback=base not in ("auto", "cpu"))


def _out_of_memory(error: RuntimeError) -> bool:
    """True for a GPU allocation failure. DirectML says 'not enough GPU video memory'."""
    text = str(error).lower()
    return any(part in text for part in (
        "out of memory", "not enough gpu video memory", "could not allocate tensor",
        "allocation failed", "unable to allocate",
    ))


def micro_batch_for_width(batch: int, width: int, device_kind: str, budget: int = 2_500_000) -> int:
    """Rows per micro-batch for one batch width.

    DirectML attention keeps a width x width score tensor per layer, so a wide batch can
    exceed a small card's video memory. CUDA and the CPU keep the whole batch.
    """
    batch = max(1, int(batch))
    if device_kind != "directml":
        return batch
    width = max(1, int(width))
    return max(1, min(batch, budget // (width * width)))


def _release_device_cache(device: torch.device) -> None:
    """Drop cached device blocks after an out-of-memory retry."""
    import gc

    gc.collect()
    try:
        if device.type == "cuda":
            torch.cuda.empty_cache()
        elif device.type == "xpu" and hasattr(torch, "xpu"):
            torch.xpu.empty_cache()
    except Exception:
        pass


def backward_batch(
    model: Student,
    ids: torch.Tensor,
    labels: torch.Tensor,
    device: torch.device,
    micro: int,
    optimizer: torch.optim.Optimizer | None = None,
) -> float:
    """Backward one CPU batch in micro-batches that fit video memory.

    Each micro-batch is weighted by its answer tokens, so a split batch gives the same
    mean loss and gradients as one full batch. Returns that mean loss.
    """
    if optimizer is not None:
        optimizer.zero_grad(set_to_none=True)
    rows = int(ids.shape[0])
    micro = max(1, min(int(micro), rows))
    total_tokens = int((labels[:, 1:] != -100).sum())
    if total_tokens <= 0:
        # The model returns a zero loss for a batch with no answer tokens; split those rows
        # too, so a wide empty batch cannot run out of video memory at micro == 1.
        total = 0.0
        chunks = 0
        for start in range(0, rows, micro):
            chunk_ids, chunk_labels = _to_device(ids[start:start + micro], labels[start:start + micro], device)
            loss = model(chunk_ids, chunk_labels)
            loss.backward()
            total += float(loss.detach().to("cpu"))
            chunks += 1
        return total / max(1, chunks)
    total_loss = 0.0
    for start in range(0, rows, micro):
        chunk_ids = ids[start:start + micro]
        chunk_labels = labels[start:start + micro]
        tokens = int((chunk_labels[:, 1:] != -100).sum())
        if tokens <= 0:
            continue
        chunk_ids, chunk_labels = _to_device(chunk_ids, chunk_labels, device)
        loss = model(chunk_ids, chunk_labels)
        if micro < rows:
            (loss * (tokens / total_tokens)).backward()
        else:
            loss.backward()
        total_loss += float(loss.detach().to("cpu")) * tokens
    return total_loss / total_tokens


def _eval_batch(model: Student, ids: torch.Tensor, labels: torch.Tensor, device: torch.device, micro: int) -> float:
    """Mean loss of one evaluation batch, split into micro-batches when memory is short."""
    rows = int(ids.shape[0])
    micro = max(1, min(int(micro), rows))
    total, count = 0.0, 0
    for start in range(0, rows, micro):
        chunk_ids, chunk_labels = _to_device(ids[start:start + micro], labels[start:start + micro], device)
        total += float(model(chunk_ids, chunk_labels).detach().to("cpu"))
        count += 1
    return total / max(1, count)


def eval_loss(model: Student, samples: list[tuple[list[int], list[int], int]], size: int, context: int, rng: torch.Generator) -> float | None:
    if not samples:
        return None
    device = next(model.parameters()).device
    model.eval()
    total, count = 0.0, 0
    with torch.no_grad():
        for _ in range(min(8, max(1, len(samples) // max(1, size)))):
            ids, labels = batch(samples, min(size, len(samples)), context, rng)
            micro = min(size, len(samples))
            while True:
                try:
                    total += _eval_batch(model, ids, labels, device, micro)
                    break
                except RuntimeError as error:
                    if not _out_of_memory(error) or micro <= 1:
                        raise
                    micro = max(1, micro // 2)
                    _release_device_cache(device)
            count += 1
    model.train()
    return round(total / max(1, count), 4)


def dataset_loss(model: Student, groups: list[list[tuple[list[int], list[int], int]]], context: int, batch_size: int = 8) -> float:
    """Average answer loss over every lesson window, weighted by answer tokens."""
    windows = [window for group in groups for window in group]
    if not windows:
        return 0.0
    device = next(model.parameters()).device
    model.eval()
    total_loss = 0.0
    total_tokens = 0
    with torch.no_grad():
        for start in range(0, len(windows), batch_size):
            ids, labels = collate(windows[start:start + batch_size], context)
            tokens = int((labels[:, 1:] != -100).sum())
            if tokens <= 0:
                continue
            chunk_ids, chunk_labels = _to_device(ids, labels, device)
            total_loss += float(model(chunk_ids, chunk_labels).detach().to("cpu")) * tokens
            total_tokens += tokens
    model.train()
    return round(total_loss / max(1, total_tokens), 4)


def train(args: argparse.Namespace) -> dict:
    if args.steps <= 0:
        raise SystemExit("--steps must be greater than zero")
    device_spec = getattr(args, "device", "auto")
    try:
        chosen = resolve_device(device_spec)
    except ValueError as error:
        raise SystemExit(str(error))
    device = chosen["device"]
    device_kind = chosen["kind"]
    device_name = chosen["name"]
    print(json.dumps({
        "device": device_kind,
        "device_name": device_name,
        "requested_device": chosen["requested"],
    }), flush=True)
    if chosen["fallback"]:
        print(json.dumps({
            "device_fallback": f"{device_spec} is not available on this PC; using {device_kind} ({device_name})",
        }), flush=True)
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
        if not args.no_plan and not cfg.plan_stage:
            print(json.dumps({"plan_stage_added": True}), flush=True)
            cfg.plan_stage = True
        if cfg.vocab_tokens:
            weighted_rows = read_rows_weighted(args.lessons, cfg.code_only)
            texts: list[str] = []
            priority_texts: list[str] = []
            for user, assistant, think, weight in weighted_rows:
                row_texts: list[str] = [normalize_prompt(user) if cfg.prompt_keywords else user]
                if cfg.plan_stage:
                    row_texts.append(think or default_plan(user))
                row_texts.append(assistant)
                texts.extend(row_texts)
                if weight > 1.0:
                    priority_texts.extend(row_texts)
            known = set(cfg.vocab_tokens)
            room = max(0, (args.vocab_limit or 1600) - len(cfg.vocab_tokens))
            fresh_tokens: list[str] = []
            if room > 0 and priority_texts:
                # Only new chat and own-lesson words join the vocabulary, so existing bank
                # prompts keep their exact tokens. New rows start near the mean of their byte
                # tokens, so a new word does not behave like a random unseen token.
                for token in build_vocab_tokens(priority_texts, room * 4):
                    if len(token) <= 3 or token in known or token in fresh_tokens:
                        continue
                    fresh_tokens.append(token)
                    if len(fresh_tokens) >= room:
                        break
                fresh_tokens = fresh_tokens[:room]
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
            for user, assistant, think in rows:
                texts.append(normalize_prompt(user) if keywords else user)
                if not args.no_plan:
                    texts.append(think or default_plan(user))
                texts.append(assistant)
            extra = build_vocab_tokens(texts, args.vocab_limit or 1400)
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
            plan_stage=not args.no_plan,
        )
    tokenizer = Tokenizer(cfg.vocab_tokens, cfg.prompt_keywords)
    groups, group_weights = read_lessons_weighted(
        args.lessons, cfg.context, tokenizer, cfg.code_only, cfg.plan_stage,
    )
    if not groups:
        raise SystemExit("No lessons. Run trainer/train_student.py first so the AI teacher can make lessons.")
    # Hold out whole lessons, not windows. Training loss alone cannot show whether the
    # student learned the task or only memorized the lessons. --holdout-every 0 keeps
    # every lesson for training and relies on the generation gate instead.
    holdout = max(0, args.holdout_every)
    if holdout > 0 and len(groups) >= holdout:
        valid_groups = groups[::holdout]
        train_groups = [group for index, group in enumerate(groups) if index % holdout != 0]
        train_group_weights = [weight for index, weight in enumerate(group_weights) if index % holdout != 0]
    else:
        valid_groups = []
        train_groups = list(groups)
        train_group_weights = list(group_weights)
    valid = [window for group in valid_groups for window in group]
    if not train_groups:
        train_groups = list(groups)
        train_group_weights = list(group_weights)
    train_samples = [window for group in train_groups for window in group]
    # One priority per training window, so chat lessons keep their extra sampling weight.
    train_priorities = [
        weight for group, weight in zip(train_groups, train_group_weights) for _ in group
    ]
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
        old_cfg = resume["config"]
        old_vocab = int(old_cfg.get("vocab", VOCAB))
        old_plan = bool(old_cfg.get("plan_stage", False))
        old_tok = state.get("tok.weight")
        new_size = cfg.vocab + (2 if cfg.plan_stage else 0)
        if old_tok is not None and old_tok.shape[0] != new_size:
            token_rows = old_tok[:old_vocab]
            old_markers = old_tok[old_vocab:old_vocab + (2 if old_plan else 0)]
            if cfg.vocab > old_vocab:
                # Start each new word near the mean of its existing byte tokens. A random row
                # would make every prompt with a new chat word behave like an unseen token;
                # this keeps the old byte-level behavior until training moves the row.
                grew: list[torch.Tensor] = []
                for word in cfg.vocab_tokens[old_vocab - VOCAB:]:
                    byte_ids = [value for value in str(word).encode("utf-8") if 0 < value < 256]
                    if byte_ids:
                        grew.append(old_tok[byte_ids].mean(dim=0))
                    else:
                        grew.append(torch.zeros(old_tok.shape[1], dtype=old_tok.dtype))
                grown = torch.stack(grew, dim=0) if grew else torch.empty((0, old_tok.shape[1]), dtype=old_tok.dtype)
                token_rows = torch.cat((token_rows, grown), dim=0)
            if cfg.plan_stage:
                markers = old_markers if old_markers.shape[0] == 2 else torch.randn(2, old_tok.shape[1]) * 0.02
                state["tok.weight"] = torch.cat((token_rows, markers), dim=0)
            else:
                state["tok.weight"] = token_rows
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
    if device.type != "cpu":
        # Prove the GPU forward pass works before the run commits to it, so a broken driver
        # or missing kernel falls back to the CPU instead of failing. The probe runs under
        # no_grad and keeps no saved tensors, so it leaves the video memory free for step 1.
        try:
            model.to(device)
            model.train()
            probe_ids = torch.randint(0, cfg.vocab, (2, max(8, min(32, cfg.context))), dtype=torch.long)
            with torch.no_grad():
                probe_ids = probe_ids.to(device)
                probe_logits = model(probe_ids)
                probe_ok = bool(torch.isfinite(probe_logits).all())
                del probe_logits
            del probe_ids
            if not probe_ok:
                raise RuntimeError("the device produced non-finite logits")
            optimizer.zero_grad(set_to_none=True)
        except Exception as error:
            message = " ".join(str(error).split())[:200]
            print(json.dumps({"device_fallback": f"{device_kind} could not train: {message}; using cpu"}), flush=True)
            try:
                model.to("cpu")
            except Exception:
                pass
            optimizer.zero_grad(set_to_none=True)
            _release_device_cache(device)
            device = torch.device("cpu")
            device_kind = "cpu"
            device_name = "CPU"
    micro_arg = int(getattr(args, "micro_batch", 0) or 0)
    base_micro = max(1, min(micro_arg if micro_arg > 0 else args.batch, args.batch))
    micro = base_micro
    warmup = max(1, min(args.warmup, args.steps // 4 or 1))
    start = time.time()
    history: list[dict] = []
    last_step = 0
    best_state: dict[str, torch.Tensor] | None = None
    best_valid: float | None = None
    best_step = 0
    stale = 0
    total_samples = len(train_samples) + len(valid)

    def save_checkpoint(state: dict[str, torch.Tensor], step: int, value: float | None = None) -> None:
        """Write a resumable checkpoint atomically, so a stop cannot leave a half file."""
        os.makedirs(os.path.dirname(os.path.abspath(args.checkpoint)), exist_ok=True)
        tmp_path = args.checkpoint + ".tmp"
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
            "target_model": "forge-own-v1",
            "reset": bool(args.reset),
            "resumed_from": os.path.abspath(args.resume) if args.resume else None,
        }, tmp_path)
        os.replace(tmp_path, args.checkpoint)

    def training_data(step: int) -> tuple[list[tuple[list[int], list[int], int]], list[float]]:
        """With --curriculum, start on the first lessons and add later stages over time."""
        if not args.curriculum or len(train_groups) <= 1:
            return train_samples, train_priorities
        progress = (step - 1) / max(1, args.steps - 1)
        fraction = min(1.0, 0.15 + 0.85 * progress)
        count = max(1, math.ceil(len(train_groups) * fraction))
        pool = [window for group in train_groups[:count] for window in group]
        priorities = [
            weight
            for index in range(count)
            for weight in [train_group_weights[index]] * len(train_groups[index])
        ]
        return pool, priorities

    model.train()
    for step in range(1, args.steps + 1):
        if args.max_minutes > 0 and (time.time() - start) / 60 >= args.max_minutes:
            print(f"time limit reached at step {step}", flush=True)
            break
        lr = args.lr * (step / warmup if step < warmup else 0.5 * (1 + math.cos(math.pi * (step - warmup) / max(1, args.steps - warmup))))
        for group in optimizer.param_groups:
            group["lr"] = lr
        pool, priorities = training_data(step)
        ids, labels = batch(
            pool, args.batch, cfg.context, rng,
            weights=sampling_weights(pool, args.length_weight, priorities),
            prompt_dropout=args.prompt_dropout,
        )
        # Pick the micro-batch from this batch's width every step, so a wide lesson does not
        # keep every later short lesson split forever. --micro-batch pins it for the run.
        rows = int(ids.shape[0])
        micro = min(base_micro, rows)
        if device_kind == "directml" and micro_arg <= 0:
            micro = micro_batch_for_width(micro, int(ids.shape[1]), device_kind)
        while True:
            try:
                value = backward_batch(model, ids, labels, device, micro, optimizer)
                break
            except RuntimeError as error:
                if not _out_of_memory(error) or micro <= 1:
                    raise
                micro = max(1, min(micro, rows) // 2)
                optimizer.zero_grad(set_to_none=True)
                _release_device_cache(device)
                print(json.dumps({
                    "out_of_memory": " ".join(str(error).split())[:140],
                    "micro_batch": micro,
                }), flush=True)
        torch.nn.utils.clip_grad_norm_(params, 1.0)
        optimizer.step()
        last_step = step
        if args.save_every > 0 and step % args.save_every == 0 and step < args.steps:
            # Keep a resumable snapshot during long runs, so a stop does not lose progress.
            save_checkpoint(
                {name: tensor.detach().to("cpu").clone() for name, tensor in model.state_dict().items()},
                step,
            )
        if step == 1 or step % args.log_every == 0 or step == args.steps:
            history.append({"step": step, "loss": round(value, 4), "lr": round(lr, 7)})
            print(f"step {step:4d}  loss {value:.4f}  lr {lr:.2e}", flush=True)
        if valid and (step % args.eval_every == 0 or step == args.steps):
            valid_now = eval_loss(model, valid, args.batch, cfg.context, rng)
            if valid_now is not None:
                if best_valid is None or valid_now < best_valid:
                    best_valid = valid_now
                    best_step = step
                    best_state = {name: tensor.detach().to("cpu").clone() for name, tensor in model.state_dict().items()}
                    stale = 0
                    save_checkpoint(best_state, best_step, best_valid)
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
    final_tmp = args.checkpoint + ".tmp"
    torch.save({
        "config": asdict(cfg),
        "state": {name: tensor.detach().to("cpu") for name, tensor in model.state_dict().items()},
        "lessons": len(groups),
        "samples": total_samples,
        "train_samples": len(train_samples),
        "valid_samples": len(valid),
        "history": history,
        "valid_loss": final_valid,
        "best_step": best_step,
        "initialization": "random",
        "base_model": None,
        "target_model": "forge-own-v1",
        "reset": bool(args.reset),
        "resumed_from": os.path.abspath(args.resume) if args.resume else None,
    }, final_tmp)
    os.replace(final_tmp, args.checkpoint)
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
        "device": device_kind,
        "device_name": device_name,
        "micro_batch": micro,
        "context": cfg.context,
        "vocab": cfg.vocab,
        "tokens": "words" if cfg.vocab_tokens else "bytes",
        "code_only": bool(cfg.code_only),
        "prompt_keywords": bool(cfg.prompt_keywords),
        "plan_stage": bool(cfg.plan_stage),
        "checkpoint": os.path.abspath(args.checkpoint),
        "initialization": "random",
        "base_model": None,
        "target_model": "forge-own-v1",
        "reset": bool(args.reset),
        "resumed_from": os.path.abspath(args.resume) if args.resume else None,
    }
    if args.prompt:
        torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
        thinking, answer = model.generate_thought(
            args.prompt, args.max_new, args.temperature, args.repetition_penalty
        )
        result["sample"] = answer
        if thinking:
            result["sample_thinking"] = thinking
    print(json.dumps(result, indent=2))
    return result


# ---------------------------------------------------------------- load


def load(path: str) -> tuple[Student, Config]:
    # The checkpoint is local data. Do not allow pickle objects to run code if it is shared.
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or "config" not in payload or "state" not in payload:
        raise ValueError(f"{path} is not a Forge V1.0 checkpoint (config and state are missing)")
    cfg = Config(**payload["config"])
    model = Student(cfg)
    model.load_state_dict(payload["state"])
    model.eval()
    model.checkpoint_meta = {
        "initialization": payload.get("initialization"),
        "base_model": payload.get("base_model"),
        "target_model": payload.get("target_model"),
        "method": payload.get("method"),
        "best_step": payload.get("best_step"),
        "lessons": payload.get("lessons"),
        "samples": payload.get("samples"),
    }
    return model, cfg


AI_ENGINE = "pytorch-transformer"
AI_ARCHITECTURE = "decoder-only transformer (RMSNorm, RoPE, SwiGLU, tied embeddings)"
# Forge V1.0 is the 512-wide, 8-layer, ~25M-parameter model. Smaller test models must say so.
FORGE_V1_MIN_PARAMS = 20_000_000


def weights_fingerprint(model: Student) -> str:
    """A stable SHA-256 of the model's learned tensors, for proof of which weights are loaded."""
    digest = hashlib.sha256()
    state = model.state_dict()
    for key in sorted(state):
        tensor = state[key].detach().cpu().contiguous()
        digest.update(key.encode("utf-8"))
        digest.update(str(tensor.dtype).encode("utf-8"))
        digest.update(tensor.numpy().tobytes())
    return digest.hexdigest()


def verify_model(model: Student, cfg: Config, min_params: int = FORGE_V1_MIN_PARAMS) -> dict:
    """Prove that a loaded checkpoint is a real PyTorch transformer that computes answers.

    Raises ValueError when the checkpoint is too small, lacks transformer tensors, has
    non-finite, zero or constant weights, produces flat or input-independent logits, or
    cannot generate different text for different prompts. Returns the facts the server
    and app show as proof, including the parameter count and a weights fingerprint.
    """
    if not isinstance(model, Student):
        raise ValueError("the checkpoint did not load into the Forge V1.0 transformer")
    params = sum(int(parameter.numel()) for parameter in model.parameters())
    if params < min_params:
        raise ValueError(
            f"the model has only {params:,} parameters; expected a real transformer with at least {min_params:,}"
        )
    if cfg.layers < 1 or cfg.heads < 1 or cfg.dim < 8 or cfg.dim % cfg.heads != 0 or cfg.vocab < VOCAB:
        raise ValueError("the checkpoint config is not a valid transformer shape")
    if len(model.blocks) != cfg.layers:
        raise ValueError(f"the checkpoint has {len(model.blocks)} transformer blocks but its config says {cfg.layers}")
    state = model.state_dict()
    required = ("tok.weight", "blocks.0.attn.qkv.weight", "blocks.0.gate.weight", "blocks.0.down.weight")
    if any(key not in state for key in required):
        raise ValueError("the checkpoint is missing the transformer attention and feed-forward tensors")
    total = 0.0
    total_sq = 0.0
    count = 0
    for name, tensor in state.items():
        values = tensor.detach().to(torch.float64)
        if not bool(torch.isfinite(values).all()):
            raise ValueError(f"the checkpoint has non-finite weights in {name}")
        total += float(values.sum())
        total_sq += float((values * values).sum())
        count += int(values.numel())
    if count == 0 or total_sq == 0.0:
        raise ValueError("the checkpoint weights are all zero")
    mean = total / max(1, count)
    variance = max(0.0, total_sq / max(1, count) - mean * mean)
    if math.sqrt(variance) < 1e-4:
        raise ValueError("the checkpoint weights have no variation, so the model cannot compute")
    model.eval()
    rows: list[torch.Tensor] = []
    with torch.no_grad():
        for prompt in ("hello", "add two numbers"):
            ids = [USER, *model.tokenizer.encode_prompt(prompt), END, ASSISTANT]
            batch = torch.tensor([ids[-cfg.context:]], dtype=torch.long)
            logits = model(batch)
            if tuple(logits.shape) != (1, batch.shape[1], cfg.vocab + model.plan_extra):
                raise ValueError("the forward pass returned the wrong logits shape")
            if not bool(torch.isfinite(logits).all()):
                raise ValueError("the forward pass returned non-finite logits")
            row = logits[0, -1].detach().to(torch.float32)
            if float(row.std()) <= 1e-3:
                raise ValueError("the forward pass returned flat logits, so the model is not computing a distribution")
            rows.append(row)
        if rows[0].shape != rows[1].shape or float((rows[0] - rows[1]).abs().max()) <= 1e-4:
            raise ValueError("different prompts produced identical logits, so the model is not reading its input")
    generated: list[tuple[str, str]] = []
    for prompt in ("hello", "add two numbers", "make a coin pickup", "Write a Lua function that adds two numbers"):
        thought, answer = model.generate_thought(prompt, max_new=24, temperature=0.0)
        generated.append((thought.strip(), answer.strip()))
        if len(generated) >= 2 and len(set(generated)) >= 2:
            break
    if not any(thought or answer for thought, answer in generated):
        raise ValueError("the model generated no tokens")
    if len(generated) < 2 or len(set(generated)) < 2:
        raise ValueError("different prompts produced the same generation, so the model is not answering from its input")
    meta = getattr(model, "checkpoint_meta", {}) or {}
    return {
        "verified": True,
        "engine": AI_ENGINE,
        "architecture": AI_ARCHITECTURE,
        "framework": f"PyTorch {torch.__version__}",
        "params": params,
        "layers": len(model.blocks),
        "heads": cfg.heads,
        "dim": cfg.dim,
        "hidden": cfg.hidden,
        "context": cfg.context,
        "vocab": cfg.vocab,
        "plan_stage": bool(cfg.plan_stage),
        "tokenizer": "words+bytes" if cfg.vocab_tokens else "bytes",
        "initialization": str(meta.get("initialization") or "unknown"),
        "base_model": meta.get("base_model"),
        "target_model": str(meta.get("target_model") or "forge-own-v1"),
        "method": str(meta.get("method") or ""),
        "trained_steps": int(meta.get("best_step") or 0),
        "weights_sha256": weights_fingerprint(model),
        "checks": {
            "transformer_tensors": True,
            "finite_weights": True,
            "nonzero_weights": True,
            "forward_pass": True,
            "input_dependent": True,
            "generation": True,
        },
    }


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
    # A plan-stage student scores a short plan before the answer, using two marker tokens.
    plan_cfg = Config(context=96, dim=32, layers=1, heads=4, hidden=64, dropout=0.0, vocab=VOCAB + len(tok.extra), vocab_tokens=tok.extra, code_only=True, prompt_keywords=True, plan_stage=True)
    plan_model = Student(plan_cfg)
    think_id, answer_id = marker_ids(plan_cfg.vocab)
    plan_ids, plan_labels, _ = lesson_tokens(
        "add two numbers", sample, tok, think="Use a function that returns a + b.", plan_stage=True
    )
    assert think_id in plan_ids and answer_id in plan_ids
    thought_start = plan_ids.index(think_id)
    assert plan_labels[:thought_start] == [-100] * thought_start
    assert plan_labels[thought_start] == think_id
    plan_loss = plan_model(
        torch.tensor([plan_ids[:plan_cfg.context]]),
        torch.tensor([plan_labels[:plan_cfg.context]]),
    )
    assert math.isfinite(float(plan_loss))
    thought, plan_answer = plan_model.generate_thought("add two numbers", max_new=16, temperature=0.0)
    assert isinstance(thought, str) and isinstance(plan_answer, str)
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
    parser.add_argument("--verify", action="store_true", help="load with --load and prove the checkpoint is a real PyTorch transformer")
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
    parser.add_argument("--vocab-limit", type=int, default=0, help="most word tokens to learn (0 keeps the default: 1400 fresh, up to 1600 on resume)")
    parser.add_argument("--full-answers", action="store_true", help="train on the full answer, including the explanation, instead of only the Lua code block")
    parser.add_argument("--raw-prompts", action="store_true", help="use the full question text instead of keyword prompts")
    parser.add_argument("--no-plan", action="store_true", help="train without the plan (thinking) stage; new runs think first by default")
    parser.add_argument("--weight-decay", type=float, default=0.01)
    parser.add_argument("--length-weight", type=float, default=0.0, help="sample longer answers more often; 1.0 means proportional to answer length")
    parser.add_argument("--prompt-dropout", type=float, default=0.0, help="drop this share of question words while training")
    parser.add_argument("--lr", type=float, default=3e-3)
    parser.add_argument("--warmup", type=int, default=40)
    parser.add_argument("--threads", type=int, default=max(1, min(16, (os.cpu_count() or 4) - 1)))
    parser.add_argument("--device", default="auto", help="training device: auto, cpu, cuda, directml, xpu or mps; auto picks a GPU when PyTorch has one")
    parser.add_argument("--micro-batch", type=int, default=0, help="rows per micro-batch; 0 uses --batch, lets DirectML shrink wide batches and splits when video memory runs out")
    parser.add_argument("--max-minutes", type=float, default=0)
    parser.add_argument("--eval-every", type=int, default=100)
    parser.add_argument("--patience", type=int, default=4, help="held-out checks without gain before stopping; 0 disables")
    parser.add_argument("--keep-final", action="store_true", help="save the last step instead of the best held-out step")
    parser.add_argument("--curriculum", action="store_true", help="start with the first lessons and add later stages as training goes")
    parser.add_argument("--holdout-every", type=int, default=5, help="hold out every Nth lesson for validation; 0 trains on every lesson")
    parser.add_argument("--log-every", type=int, default=25)
    parser.add_argument("--save-every", type=int, default=0, help="save a resumable checkpoint every N steps; 0 saves only at the end")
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
    if args.verify:
        if not args.load:
            parser.error("--verify needs --load <checkpoint>")
        torch.set_num_threads(max(1, min(2, os.cpu_count() or 1)))
        try:
            model, cfg = load(args.load)
            info = verify_model(model, cfg)
        except Exception as error:
            message = " ".join(str(error).split())
            low = message.lower()
            if any(part in low for part in (
                "weights only load failed", "unpickling", "central directory", "invalid load key",
                "failed finding", "not a zip", "failed reading",
            )):
                message = "the checkpoint file is damaged or is not a valid PyTorch Forge V1.0 checkpoint"
            elif len(message) > 240:
                message = message[:239].rstrip() + "…"
            print(json.dumps({"ok": False, "verified": False, "error": message}), flush=True)
            return 1
        info["ok"] = True
        info["checkpoint"] = os.path.abspath(args.load)
        print(json.dumps(info), flush=True)
        return 0
    if args.eval_every <= 0:
        parser.error("--eval-every must be greater than zero")
    if args.patience < 0:
        parser.error("--patience cannot be negative")
    if args.save_every < 0:
        parser.error("--save-every cannot be negative")
    if args.holdout_every < 0:
        parser.error("--holdout-every cannot be negative")
    if args.dropout is not None and not 0 <= args.dropout < 1:
        parser.error("--dropout must be in [0, 1)")
    if args.vocab_limit < 0:
        parser.error("--vocab-limit cannot be negative")
    if args.weight_decay < 0 or args.length_weight < 0:
        parser.error("--weight-decay and --length-weight cannot be negative")
    if not 0 <= args.prompt_dropout < 1:
        parser.error("--prompt-dropout must be in [0, 1)")
    if args.device.strip().lower().split(":")[0] not in ("auto", "cpu", "cuda", "directml", "xpu", "mps"):
        parser.error("--device must be auto, cpu, cuda, directml, xpu or mps")
    if args.micro_batch < 0:
        parser.error("--micro-batch cannot be negative")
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
