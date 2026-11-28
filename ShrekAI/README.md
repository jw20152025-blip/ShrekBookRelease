# ShrekAI — fast CPU-friendly training system

ShrekAI now uses **HuggingFaceTB/SmolLM2-135M-Instruct**, a much smaller instruction model chosen for practical local fine-tuning on modest Windows hardware. It trains portable LoRA adapters rather than changing the tokenizer or rebuilding a vocabulary.

## Hardware profile

The default configuration is designed around a Windows PC with 32 GB RAM and an NVIDIA MX570 with 2 GB VRAM:

- 135-million-parameter base model instead of the previous 600-million-parameter Qwen3 model
- CPU-first training on GPUs with less than 4 GB VRAM
- 128-token sequence length
- micro-batch 1 with gradient accumulation 4
- LoRA rank 4
- 3,000 training records and 256 validation records in the initial fast run
- The training subset is selected **before tokenization**, so the program does not tokenize the entire imported corpus before starting

This is a speed-focused starter configuration, not a promise of desktop-GPU training speed. CPU fine-tuning still takes time, but it is substantially lighter than the previous configuration.

## One-command setup

From the repository root:

```bat
ShrekAI\install_import_train.bat
```

This creates the virtual environment, installs dependencies, downloads SmolLM2, imports the English datasets and starts training.

To install and import without starting training:

```bat
ShrekAI\install_import_train.bat --prepare-only
```

To train again after adding examples to `ShrekAI\data\custom.jsonl`:

```bat
ShrekAI\train.bat
```

The training script reuses the existing imported JSONL files instead of re-importing the full datasets on every run.

## Chat and export

```bat
ShrekAI\chat.bat
ShrekAI\merge_adapter.bat
```

Chat loads the exact base model revision recorded with the adapter. Merge exports a standalone model.

## Dataset sources

The importer uses English WikiText-103 and English-filtered OpenAssistant OASST1 conversations, plus optional custom JSONL examples. The full imported datasets stay local and are not committed to Git. The fast training slice is selected from those local files.

Custom JSONL accepts either:

- `{"text":"A plain English training passage."}`
- `{"messages":[{"role":"user","content":"Question"},{"role":"assistant","content":"Answer"}]}`

Each line must be valid JSON.

## Weight compatibility

- Dataset changes do not require token-ID translation; re-import and train an adapter.
- The adapter metadata records the exact base model revision, tokenizer and dataset fingerprint.
- An adapter requires the same base model architecture/revision and tokenizer.
- Moving from the old Qwen3 base to SmolLM2 is a model change, not a direct weight translation. The old Qwen3 adapter is not compatible with SmolLM2; train a fresh SmolLM2 adapter.

## Important

This creates a local model and adapter. It does not automatically connect the new model to the hosted ShrekBook chat service; deployment integration is separate.