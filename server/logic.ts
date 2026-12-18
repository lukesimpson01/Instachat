export type GenerationTask = {
  id: string;
  label: string;
  weight: number;
  status: "pending" | "running" | "completed" | "failed";
  progress: number;
  error?: string;
};

export function calculateGenerationProgress(tasks: GenerationTask[]): number {
  const total = tasks.reduce((sum, task) => sum + task.weight, 0);
  if (total <= 0) return 0;
  const completed = tasks.reduce((sum, task) => {
    const fraction = task.status === "completed" ? 1 : Math.min(1, Math.max(0, task.progress / 100));
    return sum + task.weight * fraction;
  }, 0);
  return Math.min(100, Math.round((completed / total) * 100));
}

export function rankMemory(input: {
  semanticSimilarity: number;
  recency: number;
  importance: number;
  emotionalWeight: number;
  relationshipRelevance: number;
  conversationRelevance: number;
}): number {
  return input.semanticSimilarity * 0.4 +
    input.importance * 0.18 +
    input.recency * 0.14 +
    input.emotionalWeight * 0.1 +
    input.relationshipRelevance * 0.1 +
    input.conversationRelevance * 0.08;
}

export function boundedText(value: unknown, max = 400): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
