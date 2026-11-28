from __future__ import annotations

import inspect
import json
import math
import os
from pathlib import Path

import torch
from datasets import load_dataset
from peft import LoraConfig, get_peft_model
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    DataCollatorForLanguageModeling,
    Trainer,
    TrainingArguments,
)

ROOT = Path(__file__).resolve().parent
CONFIG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
BASE_MODEL = CONFIG["base_model"]
MODEL_DIR = ROOT / CONFIG["model_dir"]
DATA_DIR = ROOT / CONFIG["dataset_dir"]
OUTPUT_DIR = ROOT / CONFIG["output_dir"]
MAX_LENGTH = int(CONFIG["max_seq_length"])


def load_base():
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    # A model-specific revision file prevents an old Qwen commit hash from
    # accidentally being reused for the new SmolLM2 model.
    safe_name = BASE_MODEL.replace("/", "__").replace(":", "_")
    revision_file = MODEL_DIR / f"resolved_revision_{safe_name}.txt"
    requested_revision = (
        revision_file.read_text(encoding="utf-8").strip()
        if revision_file.exists()
        else CONFIG["base_revision"]
    )
    print(f"[ShrekAI] Loading compact model {BASE_MODEL}...")
    tokenizer = AutoTokenizer.from_pretrained(
        BASE_MODEL, revision=requested_revision, use_fast=True
    )
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    # On this 2 GB MX570, CPU is the reliable default. A CUDA device is used
    # only when it has at least 4 GB available for model training.
    use_cuda = False
    if torch.cuda.is_available():
        try:
            vram = torch.cuda.get_device_properties(0).total_memory
            use_cuda = vram >= 4 * 1024**3
        except Exception:
            use_cuda = False

    if use_cuda:
        print("[ShrekAI] Using CUDA FP16.")
        model = AutoModelForCausalLM.from_pretrained(
            BASE_MODEL, revision=requested_revision,
            torch_dtype=torch.float16, low_cpu_mem_usage=True
        ).to("cuda")
    else:
        threads = max(1, min(8, os.cpu_count() or 4))
        torch.set_num_threads(threads)
        try:
            torch.set_num_interop_threads(1)
        except RuntimeError:
            pass
        print(f"[ShrekAI] Using CPU with {threads} PyTorch threads and compact 135M model.")
        model = AutoModelForCausalLM.from_pretrained(
            BASE_MODEL, revision=requested_revision,
            torch_dtype=torch.float32, low_cpu_mem_usage=True
        )

    resolved = (
        getattr(model.config, "_commit_hash", None)
        or tokenizer.init_kwargs.get("_commit_hash")
        or requested_revision
    )
    revision_file.write_text(resolved, encoding="utf-8")
    model.config.use_cache = False
    lora = LoraConfig(
        r=int(CONFIG["lora_r"]),
        lora_alpha=int(CONFIG["lora_alpha"]),
        lora_dropout=float(CONFIG["lora_dropout"]),
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
    )
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()
    return model, tokenizer, use_cuda, resolved


def record_to_text(record, tokenizer):
    messages = record.get("messages")
    if isinstance(messages, list):
        safe = [
            {"role": m.get("role"), "content": m.get("content")}
            for m in messages
            if isinstance(m, dict)
            and m.get("role") in ("system", "user", "assistant")
            and isinstance(m.get("content"), str)
        ]
        if safe:
            return tokenizer.apply_chat_template(
                safe, tokenize=False, add_generation_prompt=False
            )
    text = record.get("text", "")
    if not isinstance(text, str) or not text.strip():
        return ""
    return text.strip() + tokenizer.eos_token


def main():
    if not (DATA_DIR / "train.jsonl").exists():
        raise SystemExit("Training data is missing. Run prepare_data.py first.")
    if not (DATA_DIR / "validation.jsonl").exists():
        raise SystemExit("Validation data is missing. Run prepare_data.py first.")

    model, tokenizer, use_cuda, resolved_revision = load_base()
    raw = load_dataset(
        "json",
        data_files={
            "train": str(DATA_DIR / "train.jsonl"),
            "validation": str(DATA_DIR / "validation.jsonl"),
        },
    )

    # CRITICAL SPEED FIX: select the small training slice BEFORE tokenization.
    # The previous script tokenized the entire 250k-record corpus first, which
    # made the progress bar appear stuck at 0% for a very long time.
    train_limit = int(CONFIG.get("max_train_records", 3000))
    valid_limit = int(CONFIG.get("max_validation_records", 256))
    raw["train"] = raw["train"].shuffle(seed=int(CONFIG["seed"])).select(
        range(min(train_limit, len(raw["train"])))
    )
    raw["validation"] = raw["validation"].select(
        range(min(valid_limit, len(raw["validation"])))
    )
    print(
        f"[ShrekAI] Selected {len(raw['train']):,} training and "
        f"{len(raw['validation']):,} validation records BEFORE tokenization."
    )

    def tokenize_batch(batch):
        texts = []
        text_values = batch.get("text", [None] * len(batch["source"]))
        message_values = batch.get("messages", [None] * len(batch["source"]))
        for text_value, message_value in zip(text_values, message_values):
            texts.append(record_to_text(
                {"text": text_value, "messages": message_value}, tokenizer
            ))
        return tokenizer(
            texts, truncation=True, max_length=MAX_LENGTH, padding=False
        )

    remove_columns = raw["train"].column_names
    tokenized = raw.map(
        tokenize_batch,
        batched=True,
        batch_size=64,
        remove_columns=remove_columns,
        desc="Tokenizing the small fast-training slice",
    )
    tokenized = tokenized.filter(lambda row: len(row["input_ids"]) >= 8)
    print(
        f"[ShrekAI] Ready: {len(tokenized['train']):,} train / "
        f"{len(tokenized['validation']):,} validation records."
    )

    effective_batch = (
        int(CONFIG["micro_batch_size"])
        * int(CONFIG["gradient_accumulation_steps"])
    )
    estimated_steps = max(1, math.ceil(
        len(tokenized["train"]) / max(1, effective_batch)
        * float(CONFIG["epochs"])
    ))
    kwargs = {
        "output_dir": str(OUTPUT_DIR),
        "num_train_epochs": float(CONFIG["epochs"]),
        "per_device_train_batch_size": int(CONFIG["micro_batch_size"]),
        "per_device_eval_batch_size": 1,
        "gradient_accumulation_steps": int(CONFIG["gradient_accumulation_steps"]),
        "learning_rate": float(CONFIG["learning_rate"]),
        "warmup_steps": max(1, int(estimated_steps * float(CONFIG["warmup_ratio"]))),
        "weight_decay": float(CONFIG["weight_decay"]),
        "logging_steps": int(CONFIG["logging_steps"]),
        "save_strategy": "epoch",
        "save_total_limit": 2,
        "fp16": use_cuda,
        "bf16": False,
        "gradient_checkpointing": False,
        "optim": "adamw_torch",
        "lr_scheduler_type": "cosine",
        "report_to": "none",
        "dataloader_num_workers": 0,
        "group_by_length": True,
        "remove_unused_columns": False,
        "seed": int(CONFIG["seed"]),
    }
    supported = inspect.signature(TrainingArguments.__init__).parameters
    kwargs = {k: v for k, v in kwargs.items() if k in supported}
    args = TrainingArguments(**kwargs)
    collator = DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False)
    trainer = Trainer(
        model=model,
        args=args,
        train_dataset=tokenized["train"],
        data_collator=collator,
        processing_class=tokenizer,
    )

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = DATA_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    metadata = {
        "base_model": BASE_MODEL,
        "base_revision": resolved_revision,
        "tokenizer": BASE_MODEL,
        "dataset_sha256": manifest.get("dataset_sha256"),
        "max_seq_length": MAX_LENGTH,
        "lora": {
            "r": CONFIG["lora_r"],
            "alpha": CONFIG["lora_alpha"],
            "dropout": CONFIG["lora_dropout"],
        },
        "note": "Adapter requires this exact base model revision and tokenizer.",
    }
    (OUTPUT_DIR / "shrekai_adapter_metadata.json").write_text(
        json.dumps(metadata, indent=2), encoding="utf-8"
    )

    print("[ShrekAI] Starting compact-model training now...")
    trainer.train()
    final_dir = OUTPUT_DIR / "final-adapter"
    trainer.model.save_pretrained(final_dir, safe_serialization=True)
    tokenizer.save_pretrained(final_dir)
    (final_dir / "shrekai_adapter_metadata.json").write_text(
        json.dumps(metadata, indent=2), encoding="utf-8"
    )
    print(f"[ShrekAI] Training complete. Adapter saved to: {final_dir}")


if __name__ == "__main__":
    main()
