# Azwar’s AI companion

Cloudflare Workers AI writes the replies. The context model sees the public profile and up to 16 recent exchanges (12,000 history characters). It can select existing note IDs, never supply new facts. The response model receives those notes and the conversation. An empty selection means no personal notes are needed. Invalid selections fall back to the full public profile.

A normal turn uses two inference calls. The context model can also answer if the response model fails, costing a third call. All calls count against the per-process daily cap of 400. If neither model can answer, the UI shows an error and restores the question. No answer cache or offline reply templates are used.

On localhost in development, the server can fall back to an existing Ollama installation with `llama3:8b`. The local route ranks the same notes using the current question, recent questions and word rarity. Ollama receives the highest-ranked notes and conversation history. The first response may take longer as the model loads. The production route never contacts Ollama.

## Updating the companion

- Put verified profile details in the content fields of `data/knowledge.json`. The runtime skips the duplicate fun-fact summary, tags and vectors.
- Add public stories to `data/stories.json` as an array of objects with a `text` field. Include what happened, Azwar’s role and why he remembers it. These notes go to the model and may be shared with any visitor. Leave out secrets and other people’s private information.
- The companion-persona JSON file holds Azwar’s personal accounts and labeled fictional desk-bot lore. Both the inference route and training generator read this file.
- Style and conversation rules live in `lib/companionConversation.ts`. Changes to facts and stories require no training or embedding generation.
- Set `CF_ACCOUNT_ID` and `CF_API_TOKEN` on the server. `CF_CHAT_MODEL` selects the writer, defaulting to GPT-OSS 120B. `CF_AI_MODEL` selects the context model, defaulting to Llama 3.3 70B. Using the same model for both skips selection. Setting `CF_LORA_ID` also skips selection and requires a compatible writer.
- With Node 24, run `node --test scripts/test-conversation.mjs` for offline tests. Run `node scripts/test-companion.mjs 3177` against a local server on that port for eight live turns. This uses inference quota.

## Optional training experiments

The generator, training set and notebook are separate experiments. The running chat does not load the training examples. Review them for stale facts and compatibility before training any new adapter. The old Gemma 2B configuration is ignored by the route.

1. **Regenerate `train.jsonl` anytime your portfolio facts change:**
   ```bash
   node ai-finetune/generate-dataset.mjs
   ```
2. **Train on Google Colab (Free T4 GPU):**
   - Open [Google Colab](https://colab.research.google.com/), upload `ai-finetune/azwar_lora_colab.ipynb`, and switch **Runtime → Change runtime type → T4 GPU**.
   - Run all cells and upload `ai-finetune/train.jsonl` when prompted.
   - Colab will download `azwar-lora-adapter.zip` (`adapter_model.safetensors` + `adapter_config.json`, `r=8`, unquantized `fp16`, ~18 MB — matching Cloudflare's `< 100 MB` & `rank <= 8` spec).
