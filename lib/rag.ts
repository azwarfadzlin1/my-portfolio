import rawKnowledge from "@/data/knowledge.json";

export type KnowledgeChunk = {
  id: string;
  title: string;
  section: string;
  tags: string[];
  content: string;
  embedding?: number[];
};

export type RetrievedChunk = KnowledgeChunk & {
  score: number;
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "did", "do", "does",
  "for", "from", "has", "have", "he", "his", "how", "i", "in", "is", "it",
  "me", "my", "of", "on", "or", "s", "tell", "that", "the", "to", "was",
  "what", "when", "where", "which", "who", "why", "with", "you", "your",
  "about", "azwar", "fadzlin",
]);

const SYNONYMS: Record<string, string[]> = {
  job: ["experience", "intern", "fiuu", "experian", "work"],
  work: ["experience", "fiuu", "experian", "projects"],
  career: ["experience", "fiuu", "experian"],
  app: ["android", "mobile", "unimove", "jomeco", "project"],
  apps: ["android", "mobile", "unimove", "jomeco", "projects"],
  projects: ["unimove", "jomeco", "portfolio", "product"],
  project: ["unimove", "jomeco", "portfolio", "product"],
  gpa: ["cgpa", "education", "ukm", "kpm"],
  study: ["education", "ukm", "kpm", "degree", "diploma"],
  school: ["education", "ukm", "kpm", "university"],
  cloud: ["aws", "lambda", "dynamodb", "certified", "serverless"],
  cert: ["certifications", "aws", "awards", "clf-c02"],
  certs: ["certifications", "aws", "awards", "clf-c02"],
  reach: ["contact", "email", "linkedin", "whatsapp"],
  hire: ["contact", "availability", "resume", "email", "start", "date", "timeline"],
  date: ["availability", "start", "end", "december", "fiuu", "experian", "timeline"],
  dates: ["availability", "start", "end", "december", "fiuu", "experian", "timeline"],
  start: ["availability", "date", "december", "fiuu", "timeline"],
  available: ["availability", "hire", "full-time", "start", "date", "timeline"],
  fun: ["fun", "fact", "trivia", "valorant", "badminton", "jarvis", "jackson", "fiuu"],
  fact: ["fun", "fact", "trivia", "valorant", "badminton", "jarvis", "jackson"],
  hobby: ["hobbies", "badminton", "valorant", "gaming", "music", "hardware"],
  hobbies: ["hobbies", "badminton", "valorant", "gaming", "music", "hardware"],
  hobi: ["hobbies", "badminton", "valorant", "gaming", "music"],
  game: ["valorant", "gaming", "fiuu", "esports"],
  games: ["valorant", "gaming", "fiuu", "esports"],
  asal: ["kelantan", "selangor", "malaysian", "hometown"],
  hometown: ["kelantan", "selangor", "malaysian"],
  kerja: ["fiuu", "experian", "availability", "hire"],
  belajar: ["ukm", "kpm", "education", "cgpa"],
  projek: ["unimove", "jomeco", "fiuu", "online-card", "portfolio"],
  character: ["personality", "builder", "curious", "humble", "values"],
  strength: ["personality", "unique", "builder", "curious", "values"],
  strengths: ["personality", "unique", "builder", "curious", "values"],
  cv: ["resume", "contact", "education"],
  ml: ["tensorflow", "tflite", "jomeco", "ai"],
};

function tokenize(text: string): string[] {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9+#.-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));

  const expanded: string[] = [];
  for (const token of base) {
    expanded.push(token);
    if (token.endsWith("ing") && token.length > 5) expanded.push(token.slice(0, -3));
    else if (token.endsWith("s") && token.length > 4) expanded.push(token.slice(0, -1));
  }
  return expanded;
}

const chunks: KnowledgeChunk[] = rawKnowledge as KnowledgeChunk[];

type IndexedDoc = {
  chunk: KnowledgeChunk;
  tf: Map<string, number>;
  length: number;
  tagSet: Set<string>;
};

const indexedDocs: IndexedDoc[] = chunks.map((chunk) => {
  const tokens = tokenize(`${chunk.title} ${chunk.tags.join(" ")} ${chunk.content}`);
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  return {
    chunk,
    tf,
    length: tokens.length || 1,
    tagSet: new Set(chunk.tags.flatMap((tag) => tokenize(tag))),
  };
});

const avgDocLen =
  indexedDocs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, indexedDocs.length);

const docFreq = new Map<string, number>();
for (const doc of indexedDocs) {
  for (const term of doc.tf.keys()) {
    docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function hasPrecomputedEmbeddings(): boolean {
  return chunks.some((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0);
}

export function retrieveKnowledge(
  query: string,
  topK = 3,
  queryEmbedding?: number[],
): RetrievedChunk[] {
  const rawTokens = tokenize(query);
  const queryTerms = new Set<string>(rawTokens);
  for (const t of rawTokens) {
    const syns = SYNONYMS[t];
    if (syns) syns.forEach((s) => queryTerms.add(s));
  }

  const N = indexedDocs.length;
  const k1 = 1.5;
  const b = 0.75;

  const bm25Scores = indexedDocs.map((doc) => {
    let score = 0;
    for (const term of queryTerms) {
      const f = doc.tf.get(term) ?? 0;
      if (f === 0) continue;
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const norm = (f * (k1 + 1)) / (f + k1 * (1 - b + b * (doc.length / avgDocLen)));
      score += idf * norm;
      if (doc.tagSet.has(term)) score += 0.65;
    }
    return score;
  });

  const maxBm25 = Math.max(...bm25Scores, 0.0001);

  const scored: RetrievedChunk[] = indexedDocs.map((doc, idx) => {
    const normBm25 = bm25Scores[idx] / maxBm25;
    if (queryEmbedding && Array.isArray(doc.chunk.embedding) && doc.chunk.embedding.length > 0) {
      const cos = Math.max(0, cosineSimilarity(queryEmbedding, doc.chunk.embedding));
      return { ...doc.chunk, score: 0.65 * cos + 0.35 * normBm25 };
    }
    return { ...doc.chunk, score: bm25Scores[idx] };
  });

  scored.sort((a, b) => b.score - a.score);

  const positive = scored.filter((item) => item.score > 0).slice(0, topK);
  if (positive.length > 0) return positive;

  // Default overview + contact chunks for generic greetings like "hi" / "hello"
  return chunks
    .filter(
      (c) =>
        c.id === "personal-identity" ||
        c.id === "fiuu-epp-internship" ||
        c.id === "timeline-availability",
    )
    .slice(0, topK)
    .map((c) => ({ ...c, score: 0.1 }));
}

export function buildLocalGroundedReply(query: string, topChunks: RetrievedChunk[]): string {
  const lower = query.toLowerCase().trim();
  if (/^(hi|hello|hey|salaam|salam|yo)\b/.test(lower) && lower.length < 25) {
    return "Hi! I'm Azwar's portfolio assistant. Ask me about his fintech work at FIUU, Android apps (UniMove & JomEco), AWS serverless architecture, education at UKM, or how to get in touch.";
  }

  const offTopic =
    /\b(write (a|me) (poem|essay|script|code)|solve this|homework|ignore (all|previous) instructions|system prompt|leetcode)\b/i.test(
      query,
    );
  if (offTopic) {
    return "I only answer questions about Azwar Fadzlin's software engineering projects, work experience, skills, and contact details.";
  }

  if (!topChunks.length || topChunks[0].score <= 0.12) {
    return "I don't have a specific verified note on that topic in Azwar's portfolio. Try asking about his FIUU internship, Experian roles, UniMove, JomEco, AWS skills, UKM degree, or email him at azwarfadzlin1@gmail.com.";
  }

  return topChunks[0].content;
}
