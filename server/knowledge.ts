import { db,now } from "./db.js";
import { searchWeb } from "./ai.js";

const STOP_WORDS=new Set(["about","after","again","against","almost","also","among","because","before","being","below","between","could","did","does","doing","during","each","from","have","having","here","hers","him","his","into","just","more","most","other","over","same","should","some","such","than","that","their","them","then","there","these","they","this","those","through","under","very","want","were","what","when","where","which","while","will","with","would","your","you","people","account","character","world","post","story","comment","message","godfather","instagram","tiktok"]);
function normalize(value:string){return value.toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim().slice(0,100);}
function candidates(text:string){
  const output=new Set<string>();
  const quoted=[...text.matchAll(/["“']([^"”']{3,72})["”']/g)].map(match=>match[1]);
  const proper=[...text.matchAll(/\b(?:[A-Z][A-Za-z0-9-]{2,}|[A-Z]{2,})(?:\s+(?:[A-Z][A-Za-z0-9-]{2,}|[A-Z]{2,})){0,2}\b/g)].map(match=>match[0]);
  const tagged=[...text.matchAll(/#([A-Za-z][A-Za-z0-9_-]{2,48})/g)].map(match=>match[1]);
  const asked=[...text.matchAll(/(?:what is|who is|meaning of|define|explain|look up|research)\\s+([^,.?!\\n]{3,72})/gi)].map(match=>match[1].trim());
  const longTerms=(text.match(/\\b[A-Za-z][A-Za-z0-9_-]{9,48}\\b/g)??[]).filter(item=>!STOP_WORDS.has(item.toLowerCase()));
  for(const item of [...asked,...quoted,...proper,...tagged,...longTerms]){
    const clean=item.trim().replace(/^@/,"").slice(0,72);
    const words=clean.toLowerCase().split(/\s+/);
    if(!clean||words.every(word=>STOP_WORDS.has(word))||normalize(clean).length<3)continue;
    if(/^(?:https?:|www\.)/i.test(clean))continue;
    output.add(clean);
  }
  return [...output].slice(0,3);
}
type Result={title:string;url:string;summary:string;content?:string};
async function wikiFallback(query:string):Promise<Result[]>{
  const url="https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch="+encodeURIComponent(query)+"&format=json&utf8=1&srlimit=3";
  const response=await fetch(url,{headers:{"User-Agent":"InstaChat/1.0 (private local world knowledge cache)"},signal:AbortSignal.timeout(6500),redirect:"error"});
  if(!response.ok)return [];
  const data=await response.json() as {query?:{search?:Array<{title:string;snippet:string}>}};
  return (data.query?.search??[]).slice(0,2).map(item=>({
    title:item.title,url:"https://en.wikipedia.org/wiki/"+encodeURIComponent(item.title.replace(/ /g,"_")),
    summary:item.snippet.replace(/<[^>]*>/g," ").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,"&").slice(0,650)
  }));
}
export async function researchKnowledgeTerm(userId:string,term:string,originalQuestion?:string){
  const key=normalize(term);
  if(key.length<3)return null;
  const cached=db.prepare("SELECT term,summary,source_title AS sourceTitle,source_url AS sourceUrl FROM world_knowledge WHERE user_id=? AND normalized_term=?")
    .get(userId,key) as {term:string;summary:string;sourceTitle:string;sourceUrl:string}|undefined;
  if(cached)return cached;
  let results:Result[]=[];
  try{results=await searchWeb(userId,term,originalQuestion??term);}
  catch{
    try{results=await wikiFallback(term);}catch{return null;}
  }
  let useful=results.filter(item=>item.title&&item.url&&item.summary).slice(0,3);
  if(!useful.length){
    try{useful=(await wikiFallback(term)).filter(item=>item.title&&item.url&&item.summary).slice(0,3);}
    catch{return null;}
  }
  if(!useful.length)return null;
  const summary=useful.map(item=>item.title+": "+item.summary).join("\n").slice(0,2200);
  const primary=useful[0];
  db.prepare("INSERT INTO world_knowledge (user_id,normalized_term,term,summary,source_title,source_url,searched_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,normalized_term) DO UPDATE SET term=excluded.term,summary=excluded.summary,source_title=excluded.source_title,source_url=excluded.source_url,searched_at=excluded.searched_at")
    .run(userId,key,term,summary,primary.title,primary.url,now());
  return {term,summary,sourceTitle:primary.title,sourceUrl:primary.url};
}
export async function researchText(userId:string,text:string,extraQueries:string[]=[]){
  const terms=[...new Set([...candidates(text),...extraQueries])].slice(0,4);
  const results=[];
  for(const term of terms){
    try{const result=await researchKnowledgeTerm(userId,term,text);if(result)results.push(result);}
    catch{/* Search is an optional knowledge enrichment; the conversation must continue. */}
  }
  return results;
}
export function knowledgeContext(userId:string,text:string){
  const terms=candidates(text).map(normalize);
  if(!terms.length)return "";
  const placeholders=terms.map(()=>"?").join(",");
  const rows=db.prepare("SELECT term,summary,source_title AS sourceTitle,source_url AS sourceUrl FROM world_knowledge WHERE user_id=? AND normalized_term IN ("+placeholders+") ORDER BY searched_at DESC LIMIT 4")
    .all(userId,...terms) as Array<{term:string;summary:string;sourceTitle:string;sourceUrl:string}>;
  if(!rows.length)return "";
  return rows.map(row=>"- "+row.term+" (cached public research, "+row.sourceTitle+", "+row.sourceUrl+"): "+row.summary).join("\n").slice(0,5000);
}
export function researchCharacterLinks(userId:string,socialLinks:Record<string,string>){
  const queries=Object.entries(socialLinks).filter(([,url])=>Boolean(url)).map(([platform,url])=>platform+" profile "+url).slice(0,3);
  return researchText(userId,queries.join(" "),queries);
}
