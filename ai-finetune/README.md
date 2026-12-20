# Azwar AI Assistant — Build-Time Mini-RAG + Cloudflare Workers AI LoRA

This folder contains the fine-tuning dataset generator and Google Colab notebook for Azwar's portfolio assistant (`/api/chat` + `components/desktop/AiAssistant.tsx`).

## How It Works Right Now (Out of the Box)
Even **before** you configure Cloudflare credentials, the chat widget works immediately using **Build-Time Mini-RAG** (`data/knowledge.json` + BM25/synonym retrieval in `lib/rag.ts`) and grounded local answers.

---

## Phase 1: Enable Free Serverless LLM Inference (`< 1s` responses, $0/month)

1. Sign in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) (Free plan includes **10,000 Workers AI Neurons/day**).
2. Copy your **Account ID** from the Workers & Pages overview sidebar.
3. Go to **My Profile → API Tokens → Create Token** using the **Workers AI (Read)** template.
4. Add to `.env.local` (and your Vercel Environment Variables):
   ```env
   CF_ACCOUNT_ID=your_account_id_here
   CF_API_TOKEN=your_workers_ai_token_here
   ```
5. *(Optional — Hybrid Vector + BM25 RAG)* Precompute 384-dim embeddings (`@cf/baai/bge-small-en-v1.5`) into `data/knowledge.json` once at build time:
   ```bash
   npm run rag:embed
   ```

---

## Phase 2: Train & Attach Your Custom LoRA Persona Adapter (Google Colab Free T4)

1. **Regenerate `train.jsonl` anytime your portfolio facts change:**
   ```bash
   node ai-finetune/generate-dataset.mjs
   ```
2. **Train on Google Colab (Free T4 GPU):**
   - Open [Google Colab](https://colab.research.google.com/), upload `ai-finetune/azwar_lora_colab.ipynb`, and switch **Runtime → Change runtime type → T4 GPU**.
   - Run all cells and upload `ai-finetune/train.jsonl` when prompted.
   - Colab will download `azwar-lora-adapter.zip` (`adapter_model.safetensors` + `adapter_config.json`, `r=8`, unquantized `fp16`, ~18 MB — matching Cloudflare's `< 100 MB` & `rank <= 8` spec).
3. **Upload the LoRA adapter to Cloudflare Workers AI:**
   Unzip `azwar-lora-adapter.zip` into `./azwar-lora-adapter` and run:
   ```bash
   npx wrangler login
   npx wrangler ai finetune create @cf/google/gemma-2b-it-lora azwar-persona ./azwar-lora-adapter
   ```
4. **Activate in `.env.local` / Vercel:**
   ```env
   CF_AI_MODEL=@cf/google/gemma-2b-it-lora
   CF_LORA_ID=azwar-persona
   ```
   Restart `npm run dev` — the chat window header badge will switch to **`Mini-RAG + Custom LoRA`**.
