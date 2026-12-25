# Azwar’s AI companion

Every turn starts with a model decision about the latest message, its subject and the reply language. The server validates that decision. Portfolio questions retrieve public notes, feedback uses the dialogue alone, and a hiring decision receives a brief acknowledgement. Unrelated tasks receive a scope reminder. Language corrections receive a short confirmation without an invented explanation. A failed planning step returns an error instead of handing an unclassified task to the writer.

Loopback development requests use Ollama by default. Set OLLAMA_MODEL to an installed model tag to change the default llama3:8b. To run the real Workers AI provider from Windows PowerShell, stop the existing dev server, run the commands below in separate terminals, and keep CF_ACCOUNT_ID and CF_API_TOKEN in .env.local. Cloudflare mode disables Ollama fallback so the replay cannot accidentally pass on a local model. The chat header shows the configured local model on open and the serving provider and model after a response. For a scope or language acknowledgement the reported model classified the turn and the server supplied the message.

### Run Workers AI from localhost

In the server terminal:

    $env:COMPANION_PROVIDER = 'cloudflare'
    npm run dev -- --port 3177

In the test terminal:

    npm run chat:eval -- http://localhost:3177 cloudflare

Production shows Online and omits model and evidence diagnostics from chat responses. Local development shows the actual provider and model.

## Replay the reported conversation

Run the development server and then run npm run chat:eval. The default endpoint is http://localhost:3000. To select another endpoint or check the cloud route, pass the origin and expected provider, for example npm run chat:eval -- http://localhost:3177 cloudflare. Cloud testing consumes Workers AI quota.

The replay keeps the visitor’s original typos and seeds specific prior assistant mistakes to test recovery. It checks routing, language, topic drift, unsupported compensation and both response formats. Each turn prints the actual model and reply. Review those replies alongside the pass count: pattern checks cannot prove that arbitrary answers are correct.

## Updating the companion

- Put verified profile details in the content fields of `data/knowledge.json`. The runtime skips the duplicate fun-fact summary, tags and vectors.
- Add public stories to `data/stories.json` as an array of objects with a `text` field. Include what happened, Azwar’s role and why he remembers it. These notes go to the model and may be shared with any visitor. Leave out secrets and other people’s private information.
- The companion-persona JSON file holds Azwar’s personal accounts and labeled fictional desk-bot lore. Both the inference route and training generator read this file.
- Style and conversation rules live in `lib/companionConversation.ts`. Changes to facts and stories require no training or embedding generation.
- Set `CF_ACCOUNT_ID` and `CF_API_TOKEN` on the server. `CF_CHAT_MODEL` selects the writer, defaulting to GPT-OSS 120B. `CF_AI_MODEL` selects the context model, defaulting to Llama 3.3 70B. A LoRA adapter requires a compatible writer.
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
