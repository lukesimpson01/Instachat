import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { db, newId, now } from "./db.js";
import { decryptSecret, encryptSecret, maskSecret } from "./security.js";

export type ProviderId = "deepseek" | "openai" | "custom";
export type ModelTask = "chat" | "social_decision" | "comment" | "post" | "story" | "memory" | "world_generation" | "character_research" | "personality_generation" | "relationship_reasoning" | "image_verification" | "structured_output";
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string | ChatContentPart[] };
export type ProviderInput = { providerId: ProviderId; label?: string; apiKey: string; baseUrl?: string; model: string; makeDefault?: boolean };
type ProviderConfig = { id: string; providerId: ProviderId; apiKey: string; baseUrl: string; model: string; routingModel?: boolean };

const PROVIDERS: Record<ProviderId, { name: string; baseUrl: string }> = {
  deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  custom: { name: "Custom OpenAI-compatible", baseUrl: "" }
};
const ROUTE_TO_PRO = new Set<ModelTask>(["world_generation", "character_research", "personality_generation", "relationship_reasoning"]);

export class ProviderError extends Error {
  constructor(message: string, public code: string) { super(message); this.name = "ProviderError"; }
}
function hostIsPrivate(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") || value === "::1") return true;
  if (isIP(value) === 4) {
    const o = value.split(".").map(Number);
    return o[0] === 10 || o[0] === 127 || o[0] === 0 || (o[0] === 169 && o[1] === 254) ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
  }
  if (isIP(value) === 6) return value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80") || value === "::";
  return false;
}
export async function validateProviderUrl(raw: string, providerId: ProviderId): Promise<string> {
  const value = raw || PROVIDERS[providerId].baseUrl;
  let url: URL;
  try { url = new URL(value); } catch { throw new ProviderError("Enter a valid provider URL.", "INVALID_URL"); }
  if (url.protocol !== "https:") throw new ProviderError("Provider endpoints must use HTTPS.", "INSECURE_URL");
  if (url.username || url.password || url.search || url.hash) throw new ProviderError("Provider URL cannot contain credentials, query parameters or fragments.", "INVALID_URL");
  if (hostIsPrivate(url.hostname)) throw new ProviderError("Private and local network endpoints are not allowed.", "SSRF_BLOCKED");
  try {
    const addresses = await lookup(url.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(item => hostIsPrivate(item.address))) throw new ProviderError("Provider host resolves to a private address and was blocked.", "SSRF_BLOCKED");
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError("The provider hostname could not be resolved.", "DNS_FAILED");
  }
  return url.toString().replace(/\/$/, "");
}
function chatUrl(config: ProviderConfig): string {
  if (config.providerId === "deepseek") return config.baseUrl.replace(/\/$/, "") + "/chat/completions";
  return config.baseUrl.replace(/\/$/, "") + (config.baseUrl.endsWith("/v1") ? "/chat/completions" : "/v1/chat/completions");
}
function modelForTask(config: ProviderConfig, task: ModelTask, requiresVision = false): string {
  // DeepSeek Pro is text-only. Keep the chosen provider/task route, but switch to
  // the vision-capable Flash model whenever an actual image is attached.
  if (requiresVision && config.providerId === "deepseek") {
    return process.env.DEEPSEEK_FLASH_MODEL || "deepseek-flash";
  }
  if(config.routingModel) return config.model;
  if (config.providerId !== "deepseek") return config.model;
  if (ROUTE_TO_PRO.has(task)) return process.env.DEEPSEEK_PRO_MODEL || "deepseek-v4-pro";
  if (task === "image_verification") return process.env.DEEPSEEK_FLASH_MODEL || "deepseek-flash";
  return config.model || process.env.DEEPSEEK_FLASH_MODEL || "deepseek-flash";
}
async function resolveConfig(userId: string, task: ModelTask): Promise<ProviderConfig> {
  const route=db.prepare("SELECT provider_config_id AS providerConfigId,model FROM model_task_routing WHERE user_id=? AND task=?")
    .get(userId,task) as {providerConfigId:string|null;model:string|null}|undefined;
  const configRow=route?.providerConfigId
    ? db.prepare("SELECT id,provider_id,encrypted_api_key,base_url,model FROM ai_provider_configs WHERE id=? AND user_id=?")
        .get(route.providerConfigId,userId) as {id:string;provider_id:string;encrypted_api_key:string;base_url:string;model:string}|undefined
    : db.prepare("SELECT id,provider_id,encrypted_api_key,base_url,model FROM ai_provider_configs WHERE user_id=? AND is_default=1 ORDER BY updated_at DESC LIMIT 1")
        .get(userId) as {id:string;provider_id:string;encrypted_api_key:string;base_url:string;model:string}|undefined;
  if(configRow) {
    try {
      return {
        id:configRow.id,providerId:configRow.provider_id as ProviderId,
        apiKey:decryptSecret(configRow.encrypted_api_key),baseUrl:configRow.base_url,
        model:route?.model?.trim()||configRow.model,routingModel:Boolean(route?.model?.trim())
      };
    } catch {
      throw new ProviderError("The saved provider key could not be decrypted. Check PROVIDER_ENCRYPTION_KEY and re-save the key.","SECRET_DECRYPTION_FAILED");
    }
  }
  if(route?.providerConfigId) throw new ProviderError("The provider selected for this task no longer exists.","ROUTE_PROVIDER_MISSING");
  if(route?.model) throw new ProviderError("A task-specific model is set but no valid provider is configured.","ROUTE_PROVIDER_MISSING");
  if(process.env.DEEPSEEK_API_KEY) return {
    id:"environment-deepseek",providerId:"deepseek",apiKey:process.env.DEEPSEEK_API_KEY,
    baseUrl:process.env.DEEPSEEK_BASE_URL||PROVIDERS.deepseek.baseUrl,
    model:process.env.DEEPSEEK_FLASH_MODEL||"deepseek-flash"
  };
  throw new ProviderError("No AI provider is configured. Add a provider in Settings → AI & API or configure the server's DeepSeek environment fallback.","PROVIDER_NOT_CONFIGURED");
}

async function requestCompletion(config: ProviderConfig, task: ModelTask, messages: ChatMessage[], jsonMode = false, requiresVision = false) {
  const model = modelForTask(config, task, requiresVision);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(chatUrl(config), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.apiKey },
      body: JSON.stringify({
        model, messages,
        temperature: task === "world_generation" || task === "personality_generation" ? 0.7 : 0.5,
        max_tokens: task === "world_generation" ? 5000 : task === "character_research" ? 3000 : 1200,
        ...(jsonMode ? { response_format: { type: "json_object" } } : {})
      }),
      signal: controller.signal,
      redirect: "error"
    });
    const durationMs = Date.now() - started;
    const body = await response.json().catch(() => ({})) as { error?: { message?: string }; choices?: Array<{ finish_reason?: string; message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (!response.ok) {
      const code = response.status === 401 ? "INVALID_KEY" : response.status === 429 ? "RATE_LIMITED" : response.status === 404 ? "MODEL_UNAVAILABLE" : "PROVIDER_ERROR";
      throw new ProviderError(body.error?.message || "Provider request failed (" + response.status + ").", code);
    }
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new ProviderError("The provider returned an empty response.", "EMPTY_RESPONSE");
    return { content, model, durationMs, inputTokens: body.usage?.prompt_tokens ?? null, outputTokens: body.usage?.completion_tokens ?? null };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (controller.signal.aborted) throw new ProviderError("The provider request timed out.", "TIMEOUT");
    throw new ProviderError("Could not reach the AI provider.", "NETWORK_ERROR");
  } finally { clearTimeout(timer); }
}
export async function generateWithAI(userId: string, task: ModelTask, messages: ChatMessage[], jsonMode = false) {
  const config = await resolveConfig(userId, task);
  const requiresVision = messages.some(message =>
    Array.isArray(message.content) && message.content.some(part => part.type === "image_url")
  );
  const result = await requestCompletion(config, task, messages, jsonMode, requiresVision);
  db.prepare("INSERT INTO ai_usage_logs (id,user_id,provider_id,model,task,input_tokens,output_tokens,duration_ms,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(newId(), userId, config.providerId, result.model, task, result.inputTokens, result.outputTokens, result.durationMs, "success", now());
  return { ...result, providerId: config.providerId };
}

export type WebSearchResult={title:string;url:string;summary:string;content?:string};
export async function searchWeb(userId:string,query:string,originalQuestion=query):Promise<WebSearchResult[]> {
  const config=await resolveConfig(userId,"character_research");
  if(config.providerId!=="deepseek")throw new ProviderError("Public web search is available with a configured DeepSeek provider.","WEB_SEARCH_UNAVAILABLE");
  const base=config.baseUrl.replace(/\/v1$/,"");
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  const started=Date.now();
  try{
    const response=await fetch(base+"/v1/tools/search",{
      method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+config.apiKey},
      body:JSON.stringify({query:query.slice(0,500),ori_question:originalQuestion.slice(0,1200),count:4,need_content:true}),
      signal:controller.signal,redirect:"error"
    });
    const body=await response.json().catch(()=>({})) as {error?:{message?:string};results?:Array<{title?:string;url?:string;summary?:string;content?:string}>};
    if(!response.ok)throw new ProviderError(body.error?.message??"Web search request failed ("+response.status+").","WEB_SEARCH_FAILED");
    const results=(body.results??[]).filter(item=>typeof item.title==="string"&&typeof item.url==="string"&&typeof item.summary==="string")
      .slice(0,4).map(item=>({title:item.title!,url:item.url!,summary:(item.summary??"").slice(0,1000),content:item.content?.slice(0,3200)}));
    db.prepare("INSERT INTO ai_usage_logs (id,user_id,provider_id,model,task,input_tokens,output_tokens,duration_ms,status,created_at) VALUES(?,?,?,?,?,NULL,NULL,?,'success',?)")
      .run(newId(),userId,config.providerId,config.model,"character_research",Date.now()-started,now());
    return results;
  }catch(error){
    if(error instanceof ProviderError)throw error;
    if(controller.signal.aborted)throw new ProviderError("Web search timed out.","WEB_SEARCH_TIMEOUT");
    throw new ProviderError("Could not reach the configured web search service.","WEB_SEARCH_NETWORK");
  }finally{clearTimeout(timer);}
}
export async function testProvider(input: ProviderInput) {
  if (!input.apiKey.trim()) throw new ProviderError("Enter an API key before testing.", "MISSING_KEY");
  const baseUrl = await validateProviderUrl(input.baseUrl || PROVIDERS[input.providerId].baseUrl, input.providerId);
  const config: ProviderConfig = { id: "test", providerId: input.providerId, apiKey: input.apiKey, baseUrl, model: input.model.trim() };
  if (!config.model) throw new ProviderError("Choose a model before testing.", "MISSING_MODEL");
  const result = await requestCompletion(config, "chat", [
    { role: "system", content: "Reply with the single word CONNECTED." },
    { role: "user", content: "Test this model connection." }
  ]);
  return { ok: true, providerId: input.providerId, model: result.model, latencyMs: result.durationMs };
}
export async function saveProvider(userId: string, input: ProviderInput) {
  if (!["deepseek", "openai", "custom"].includes(input.providerId)) throw new ProviderError("That provider does not have an implemented adapter.", "UNSUPPORTED_PROVIDER");
  if (!input.apiKey.trim()) throw new ProviderError("Enter an API key.", "MISSING_KEY");
  const baseUrl = await validateProviderUrl(input.baseUrl || PROVIDERS[input.providerId].baseUrl, input.providerId);
  const id = newId();
  const stamp = now();
  const encrypted = encryptSecret(input.apiKey.trim());
  const makeDefault = input.makeDefault !== false;
  db.transaction(() => {
    if (makeDefault) db.prepare("UPDATE ai_provider_configs SET is_default=0 WHERE user_id=?").run(userId);
    db.prepare("INSERT INTO ai_provider_configs (id,user_id,provider_id,label,encrypted_api_key,masked_key,base_url,model,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, userId, input.providerId, input.label?.trim() || PROVIDERS[input.providerId].name, encrypted, maskSecret(input.apiKey.trim()), baseUrl, input.model.trim(), makeDefault ? 1 : 0, stamp, stamp);
  })();
  return listProviders(userId).find(item => item.id === id);
}
export function listProviders(userId: string) {
  return db.prepare("SELECT id,provider_id AS providerId,label,masked_key AS maskedKey,base_url AS baseUrl,model,is_default AS isDefault,created_at AS createdAt,updated_at AS updatedAt FROM ai_provider_configs WHERE user_id=? ORDER BY is_default DESC,updated_at DESC")
    .all(userId) as Array<{ id: string; providerId: string; label: string; maskedKey: string; baseUrl: string; model: string; isDefault: number; createdAt: string; updatedAt: string }>;
}
export function deleteProvider(userId: string, id: string) {
  return db.prepare("DELETE FROM ai_provider_configs WHERE id=? AND user_id=?").run(id, userId).changes > 0;
}
export const providerCatalog = Object.entries(PROVIDERS).map(([id, item]) => ({
  id, name: item.name, supported: true,
  models: id === "deepseek" ? [
    { id: "deepseek-flash", label: "DeepSeek Flash", supportsVision: true, supportsReasoning: false },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", supportsVision: false, supportsReasoning: true }
  ] : [],
  requiresBaseUrl: id === "custom"
}));
export function usageSummary(userId: string) {
  return db.prepare("SELECT provider_id AS providerId,model,task,COUNT(*) AS requests,SUM(COALESCE(input_tokens,0)) AS inputTokens,SUM(COALESCE(output_tokens,0)) AS outputTokens,SUM(duration_ms) AS durationMs,MAX(created_at) AS latest FROM ai_usage_logs WHERE user_id=? GROUP BY provider_id,model,task ORDER BY latest DESC LIMIT 50").all(userId);
}
export function shortFingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function modelRouting(userId:string) {
  const rows=db.prepare("SELECT task,provider_config_id AS providerConfigId,model,updated_at AS updatedAt FROM model_task_routing WHERE user_id=? ORDER BY task").all(userId);
  return {routes:rows,availableProviders:listProviders(userId)};
}

export function saveModelRouting(userId:string,routes:Array<{task:ModelTask;providerConfigId?:string|null;model?:string|null}>) {
  const validTasks:ModelTask[]=["chat","social_decision","comment","post","story","memory","world_generation","character_research","personality_generation","relationship_reasoning","image_verification","structured_output"];
  const upsert=db.prepare("INSERT INTO model_task_routing (user_id,task,provider_config_id,model,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id,task) DO UPDATE SET provider_config_id=excluded.provider_config_id,model=excluded.model,updated_at=excluded.updated_at");
  const remove=db.prepare("DELETE FROM model_task_routing WHERE user_id=? AND task=?");
  db.transaction(()=>{
    for(const route of routes) {
      if(!validTasks.includes(route.task)) throw new ProviderError("Unsupported model task.","INVALID_TASK");
      if(route.providerConfigId && !db.prepare("SELECT 1 FROM ai_provider_configs WHERE id=? AND user_id=?").get(route.providerConfigId,userId)) throw new ProviderError("Provider configuration not found.","PROVIDER_NOT_FOUND");
      if(!route.providerConfigId&&!route.model) remove.run(userId,route.task);
      else upsert.run(userId,route.task,route.providerConfigId??null,route.model?.trim()||null,now());
    }
  })();
  return modelRouting(userId);
}
