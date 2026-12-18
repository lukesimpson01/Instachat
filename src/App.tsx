import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, CSSProperties, ReactNode, ChangeEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Camera, Search, Globe2, MessagesSquare, Bell, Plus,
  UserRound, Heart, MessageCircle, Repeat2, Send, Bookmark,
  X, ArrowLeft, ArrowRight, Sparkles, ImagePlus, Image, Eye, BarChart3,
  Pause, Play, RefreshCw, Check, Circle, Settings as SettingsIcon,
  Users, MessageSquareText, ShieldCheck, KeyRound, LogOut, PlusCircle, Target,
  LoaderCircle, ArrowUpRight, SlidersHorizontal, CheckCircle2, AlertCircle
} from "lucide-react";
import { api, post } from "./api";

type User = { id: string; username: string; display_name: string; age?: number | null; bio: string; avatar_url: string | null };
type WorldProfile = { worldId: string; worldName: string; username: string; displayName: string; age: number | null; bio: string; avatarUrl: string | null; updatedAt: string };
type PostItem = {
  id: string; ownerId: string; worldId: string | null; content: string; createdAt: string;
  username: string; displayName: string; avatarUrl: string | null;
  likeCount: number; commentCount: number; liked: number; saved: number; hacked?: number | boolean; mediaUrl?:string|null; imagePrompt?:string|null; mediaKind?:string|null;
};
type StoryReplyTarget = { id:string; name:string; username:string };
type Story = { id: string; ownerId?:string; worldId?:string|null; content: string; background: string; username: string; displayName: string; avatarUrl: string | null; createdAt: string; myReaction?:string|null; replyTargets?:StoryReplyTarget[] };
type World = { id: string; name: string; description: string; dayNumber: number; currentDate: string; currentTime: string; paused: number; characterCount: number };
type Character = { id: string; name: string; username: string; bio: string; avatarUrl: string | null; kind: string; personality: { description?: string; traits?: string[] }; worldCount: number };
type Task = { id: string; label: string; weight: number; status: "pending" | "running" | "completed" | "failed"; progress: number; error?: string };
type GenerationJob = { id: string; worldId: string; status: string; stage: string; progress: number; tasks: Task[]; error: string | null };
type Conversation = { id: string; title: string; kind: string; lastMessage: string | null; lastMessageAt: string | null };
type Message = { id: string; senderType: string; senderId: string; content: string; createdAt: string; username: string | null; displayName: string | null; avatarUrl: string | null; sharedType?: string | null; sharedId?: string | null };
type Provider = { id: string; providerId: string; label: string; maskedKey: string; baseUrl: string; model: string; isDefault: number };
type ProviderOption = { id: string; name: string; supported: boolean; models: Array<{ id: string; label: string; supportsVision: boolean; supportsReasoning: boolean }>; requiresBaseUrl: boolean };
type Comment = { id: string; parentId: string | null; content: string; createdAt: string; username: string; displayName: string; avatarUrl?: string | null };
type ShareRecipient = { key: string; type: "conversation" | "character" | "user"; id: string; name: string; avatarUrl?: string | null; subtitle?: string };
type WorldTransitionState = { mode: "entering" | "leaving"; name: string; characters: Array<{id:string;name:string;username?:string;avatarUrl?:string|null}> };
type WorldManagerData={id:string;name:string;description:string;scenario:Record<string,unknown>;characters:Array<{id:string;name:string;username:string;bio:string;avatarUrl:string|null;personality:unknown;role:string}>};

type Page = "home" | "search" | "explore" | "worlds" | "messages" | "notifications" | "profile" | "characters" | "settings" | "world" | "groups" | "simulation" | "activities" | "investigations";

function readImageAsDataUrl(file:File):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>typeof reader.result==="string"?resolve(reader.result):reject(new Error("Could not read this image."));
    reader.onerror=()=>reject(new Error("Could not read this image."));
    reader.readAsDataURL(file);
  });
}
function initials(name?: string) {
  return (name || "?").trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
}
function timeAgo(value: string) {
  const ms = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h";
  return Math.floor(hours / 24) + "d";
}
function Avatar({ src, name, size = "md", ring = false }: { src?: string | null; name: string; size?: "sm" | "md" | "lg" | "xl"; ring?: boolean }) {
  return <span className={"avatar avatar-" + size + (ring ? " avatar-ring" : "")}>
    {src ? <img src={src} alt={name} loading="lazy" /> : <span>{initials(name)}</span>}
  </span>;
}
export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [splashVisible, setSplashVisible] = useState(true);
  const [page, setPage] = useState<Page>("worlds");
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [stories, setStories] = useState<Story[]>([]);
  const [worlds, setWorlds] = useState<World[]>([]);
  const [worldProfiles, setWorldProfiles] = useState<WorldProfile[]>([]);
  const [selectedProfileWorldId, setSelectedProfileWorldId] = useState("");
  const [characters, setCharacters] = useState<Character[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [jobWorld, setJobWorld] = useState<{ name: string; characters?: Character[] } | null>(null);
  const [worldDetail, setWorldDetail] = useState<World | null>(null);
  const [worldManager,setWorldManager]=useState<WorldManagerData|null>(null);
  const [worldManagerBusy,setWorldManagerBusy]=useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerCatalog, setProviderCatalog] = useState<ProviderOption[]>([]);
  const [usage, setUsage] = useState<Array<Record<string, unknown>>>([]);
  const [activeWorldId, setActiveWorldId] = useState<string | null>(null);
  const [activeWorldCast, setActiveWorldCast] = useState<Array<{id:string;name:string;username?:string;avatarUrl?:string|null}>>([]);
  const [worldTransition, setWorldTransition] = useState<WorldTransitionState | null>(null);
  const [, setNotificationCount] = useState(0);
  const [toast, setToast] = useState("");
  const [pageError, setPageError] = useState("");
  const [showCreateWorld, setShowCreateWorld] = useState(false);
  const [showPostForm, setShowPostForm] = useState(false);
  const [showCharacterForm, setShowCharacterForm] = useState(false);
  const [showStoryForm, setShowStoryForm] = useState(false);
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [storyIndex, setStoryIndex] = useState<number | null>(null);
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);
  const [, setShowMore] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Record<string, unknown[]>>({});
  const [feedTab, setFeedTab] = useState("For You");
  const [composer, setComposer] = useState("");
  const [composerImageMode,setComposerImageMode]=useState<"none"|"upload"|"prompt">("none");
  const [composerImageFile,setComposerImageFile]=useState<File|null>(null);
  const [composerImagePrompt,setComposerImagePrompt]=useState("");
  const [storyText, setStoryText] = useState("");
  const [commenting, setCommenting] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [comments, setComments] = useState<Record<string, Comment[]>>({});
  const [messageDraft, setMessageDraft] = useState("");
  const [shareTarget, setShareTarget] = useState<PostItem | null>(null);
  const [openedPostId, setOpenedPostId] = useState<string | null>(null);
  const [openedProfileId, setOpenedProfileId] = useState<string | null>(null);
  const [followerList, setFollowerList] = useState<{userId:string;kind:"followers"|"following"}|null>(null);
  const [postAnalytics,setPostAnalytics]=useState<{postId:string;tab:"likes"|"views"}|null>(null);
  const [storyAnalyticsId,setStoryAnalyticsId]=useState<string|null>(null);
  const [showProfileInsights,setShowProfileInsights]=useState(false);
  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 3200);
  }, []);
  async function openCreateWorld() {
    try {
      const result = await api<{ profiles: WorldProfile[] }>("/world-profiles");
      setWorldProfiles(result.profiles);
    } catch (error) {
      setWorldProfiles([]);
      notify(error instanceof Error ? error.message : "Could not load your saved world profiles.");
    }
    setSelectedProfileWorldId("");
    setShowCreateWorld(true);
  }
  function openPostAnalytics(postId:string,tab:"likes"|"views"){setPostAnalytics({postId,tab});}


  async function enterWorld(world:{id:string;name:string}) {
    setWorldTransition({mode:"entering",name:world.name,characters:characters.slice(0,10).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl}))});
    const started=Date.now();
    try{
      await post("/world-session/enter",{worldId:world.id});
      const [detail,profileResult]=await Promise.all([
        api<{world:World;characters:Array<{id:string;name:string;username:string;bio:string;avatarUrl:string|null;personality:string}>}>("/worlds/"+world.id),
        api<{profile:User}>("/worlds/"+world.id+"/profile")
      ]);
      setUser(profileResult.profile);
      const cast=detail.characters.map(ch=>({...ch,kind:"original",worldCount:1,personality:typeof ch.personality==="string"?JSON.parse(ch.personality):ch.personality})) as Character[];
      const selectedWorld={...world,...detail.world,characterCount:cast.length};
      setWorldTransition({mode:"entering",name:world.name,characters:cast.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl}))});
      setWorldDetail(selectedWorld);setActiveWorldId(world.id);setActiveWorldCast(cast.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl})));setCharacters(current=>{
        const byId=new Map(current.map(ch=>[ch.id,ch]));
        cast.forEach(ch=>byId.set(ch.id,ch));
        return [...byId.values()];
      });
      setFeedTab("World");setPage("home");setShowMore(false);
      const remaining=Math.max(0,850-(Date.now()-started));
      await new Promise<void>(resolve=>window.setTimeout(resolve,remaining));
      setWorldTransition(null);
      notify("Entered "+world.name+". Godfather is in your messages.");
      void loadSocial();
    }catch(err){
      setWorldTransition(null);
      notify(err instanceof Error?err.message:"Could not enter this world.");
    }
  }
  async function exitWorld() {
    if(!activeWorldId)return;
    const name=worldDetail?.name??worlds.find(world=>world.id===activeWorldId)?.name??"your world";
    const cast=activeWorldCast.length?activeWorldCast:characters.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl}));
    setWorldTransition({mode:"leaving",name,characters:cast});
    const started=Date.now();
    try{
      await post("/world-session/exit",{});
      const account=await api<{user:User}>("/auth/me");
      setUser(account.user);
      const remaining=Math.max(0,720-(Date.now()-started));
      await new Promise<void>(resolve=>window.setTimeout(resolve,remaining));
      setActiveWorldId(null);setActiveWorldCast([]);setWorldDetail(null);setPage("worlds");setFeedTab("For You");
      setWorldTransition(null);notify("World saved locally. You can resume it any time.");
      void loadSocial();
    }catch(err){
      setWorldTransition(null);
      notify(err instanceof Error?err.message:"Could not save and exit this world.");
    }
  }

  const loadSocial = useCallback(async () => {
    const [feed, storyData, worldData, characterData, conversationsData] = await Promise.all([
      api<{ posts: PostItem[] }>("/feed"),
      api<{ stories: Story[] }>("/stories"),
      api<{ worlds: World[] }>("/worlds"),
      api<{ characters: Character[] }>("/characters"),
      api<{ conversations: Conversation[] }>("/conversations")
    ]);
    setPosts(feed.posts); setStories(storyData.stories); setWorlds(worldData.worlds);
    setCharacters(characterData.characters); setConversations(conversationsData.conversations);
  }, []);

  async function openWorldManager(world:{id:string;name:string}) {
    try {
      const result=await api<{world:WorldManagerData;characters:WorldManagerData["characters"]}>("/worlds/"+world.id);
      setWorldManager({...result.world,characters:result.characters});
    } catch(error) { notify(error instanceof Error?error.message:"Could not open world settings."); }
  }
  async function refreshManagedWorld(id:string) {
    const result=await api<{world:WorldManagerData;characters:WorldManagerData["characters"]}>("/worlds/"+id);
    setWorldManager({...result.world,characters:result.characters});
    await loadSocial();
  }
  async function updateManagedWorld(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(!worldManager)return;
    const form=new FormData(event.currentTarget);setWorldManagerBusy(true);
    try {
      await api("/worlds/"+worldManager.id,{method:"PATCH",body:JSON.stringify({
        name:String(form.get("name")||""),description:String(form.get("description")||""),
        setting:String(form.get("setting")||""),genre:String(form.get("genre")||""),timePeriod:String(form.get("timePeriod")||"")
      })});
      await refreshManagedWorld(worldManager.id);notify("World details updated.");
    } catch(error) { notify(error instanceof Error?error.message:"Could not update world."); }
    finally {setWorldManagerBusy(false);}
  }
  async function resetManagedWorld() {
    if(!worldManager)return;setWorldManagerBusy(true);
    try {
      const cast=worldManager.characters.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl}));
      setWorldTransition({mode:"leaving",name:worldManager.name,characters:cast});
      await post("/worlds/"+worldManager.id+"/reset",{});
      const resumed=await post<{session:{worldId:string};characters:Array<{id:string;name:string;username:string;avatarUrl:string|null}>}>("/world-session/enter",{worldId:worldManager.id});
      setActiveWorldId(worldManager.id);setActiveWorldCast(resumed.characters.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl})));setWorldDetail(null);
      await refreshManagedWorld(worldManager.id);
      setWorldTransition(null);notify("World restarted from its original generation. Godfather has been reintroduced.");
    } catch(error) {setWorldTransition(null);notify(error instanceof Error?error.message:"Could not restart this world.");}
    finally {setWorldManagerBusy(false);}
  }
  async function deleteManagedWorld() {
    if(!worldManager)return;const id=worldManager.id;setWorldManagerBusy(true);
    try {
      await api("/worlds/"+id,{method:"DELETE"});
      if(activeWorldId===id){setActiveWorldId(null);setActiveWorldCast([]);setWorldDetail(null);}
      setWorldManager(null);await loadSocial();notify("World deleted.");
    } catch(error) {notify(error instanceof Error?error.message:"Could not delete world.");}
    finally {setWorldManagerBusy(false);}
  }
  async function removeManagedCharacter(id:string) {
    if(!worldManager)return;setWorldManagerBusy(true);
    try {await api("/worlds/"+worldManager.id+"/characters/"+id,{method:"DELETE"});await refreshManagedWorld(worldManager.id);notify("Character removed from this world.");}
    catch(error) {notify(error instanceof Error?error.message:"Could not remove character.");}
    finally {setWorldManagerBusy(false);}
  }
  async function addManagedCharacter(id:string) {
    if(!worldManager)return;setWorldManagerBusy(true);
    try {await post("/worlds/"+worldManager.id+"/characters",{characterId:id});await refreshManagedWorld(worldManager.id);notify("Character added to the world.");}
    catch(error) {notify(error instanceof Error?error.message:"Could not add character.");}
    finally {setWorldManagerBusy(false);}
  }
  async function generateManagedCharacter(prompt:string) {
    if(!worldManager)return;setWorldManagerBusy(true);
    try {await post("/worlds/"+worldManager.id+"/characters/generate",{prompt});await refreshManagedWorld(worldManager.id);notify("New character generated and added to the world.");}
    catch(error) {notify(error instanceof Error?error.message:"Could not generate character.");}
    finally {setWorldManagerBusy(false);}
  }

  useEffect(() => {
    let alive = true;
    let restoredTransition:WorldTransitionState|null=null;
    const boot = async () => {
      try {
        const result = await api<{ user: User }>("/auth/me");
        if (!alive) return;
        setUser(result.user);
        const [feed, storyData, worldData, characterData, conversationsData, latestGeneration, savedSession] = await Promise.all([
          api<{ posts: PostItem[] }>("/feed"), api<{ stories: Story[] }>("/stories"),
          api<{ worlds: World[] }>("/worlds"), api<{ characters: Character[] }>("/characters"),
          api<{ conversations: Conversation[] }>("/conversations"),
          api<{ job: GenerationJob | null; worldName: string | null }>("/generation/latest"),
          api<{session:{worldId:string|null}}>("/world-session")
        ]);
        if (!alive) return;
        setPosts(feed.posts);setStories(storyData.stories);setWorlds(worldData.worlds);
        setCharacters(characterData.characters);setConversations(conversationsData.conversations);
        if(latestGeneration.job){setJob(latestGeneration.job);setJobWorld({name:latestGeneration.worldName||"Your world"});}
        if(savedSession.session.worldId){
          try{
            const entered=await post<{world:World;characters:Array<{id:string;name:string;username:string;avatarUrl:string|null}>}>("/world-session/enter",{worldId:savedSession.session.worldId});
            if(!alive)return;
            const profileResult=await api<{profile:User}>("/worlds/"+savedSession.session.worldId+"/profile");
            if(!alive)return;
            setUser(profileResult.profile);
            const world=entered.world;
            setPage("home");
            setActiveWorldId(world.id);setActiveWorldCast(entered.characters.slice(0,12).map(ch=>({id:ch.id,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl})));setWorldDetail(world);setFeedTab("World");
            setJobWorld(current=>current?.name?current:{name:world.name});
            restoredTransition={mode:"entering",name:world.name,characters:entered.characters};
          }catch{
            setActiveWorldId(null);setActiveWorldCast([]);setWorldDetail(null);
          }
        }
      } catch (error) { setPageError(error instanceof Error ? error.message : "Could not connect to the local InstaChat server."); }
      finally {
        const delay=window.matchMedia("(prefers-reduced-motion: reduce)").matches?60:950;
        window.setTimeout(()=>{
          if(!alive)return;
          setSplashVisible(false);
          if(restoredTransition){
            setWorldTransition(restoredTransition);
            window.setTimeout(()=>{if(alive)setWorldTransition(null);},650);
          }
        },delay);
      }
    };
    void boot();
    return()=>{alive=false;};
  }, []);

  useEffect(() => {
    if (!user || page !== "settings") return;
    void Promise.all([
      api<{ providers: Provider[] }>("/settings/ai/providers"),
      api<{ providers: ProviderOption[] }>("/settings/ai/catalog"),
      api<{ usage: Array<Record<string, unknown>> }>("/settings/ai/usage")
    ]).then(([p, c, u]) => { setProviders(p.providers); setProviderCatalog(c.providers); setUsage(u.usage); })
      .catch(err => setPageError(err instanceof Error ? err.message : "Could not load settings."));
  }, [user, page]);

  useEffect(() => {
    if(!user)return;
    let alive=true;
    const refresh=()=>api<{count:number}>("/notifications/unread-count").then(result=>{if(alive)setNotificationCount(result.count);}).catch(()=>undefined);
    void refresh();
    const interval=window.setInterval(refresh,20000);
    return()=>{alive=false;window.clearInterval(interval);};
  },[user]);

  useEffect(() => {
    if (!user || page !== "home") return;
    let active = true;
    const query = new URLSearchParams({ tab: feedTab });
    if (activeWorldId) query.set("worldId", activeWorldId);
    void api<{ posts: PostItem[] }>("/feed?" + query.toString())
      .then(result => { if (active) setPosts(result.posts); })
      .catch(err => { if (active) setPageError(err instanceof Error ? err.message : "Could not update the feed."); });
    return () => { active = false; };
  }, [user, page, feedTab, activeWorldId]);

  useEffect(() => {
    if (!job?.id) return;
    const source = new EventSource("/api/generation/" + job.id + "/events");
    source.onmessage = event => {
      try {
        const payload = JSON.parse(event.data) as { job?: GenerationJob };
        if (payload.job) {
          setJob(payload.job);
          if (payload.job.status === "completed" && job.status !== "completed") {
            void loadSocial();
            notify("Your world is ready.");
            void enterWorld({id:payload.job.worldId,name:jobWorld?.name||"Your world"});
          }
        }
      } catch { /* Ignore malformed transient events; the snapshot endpoint remains authoritative. */ }
    };
    source.onerror = () => {
      void api<{ job: GenerationJob }>("/generation/" + job.id)
        .then(result => setJob(result.job)).catch(() => undefined);
    };
    return () => source.close();
  }, [job?.id, job?.status, jobWorld?.name, loadSocial, notify]);

  useEffect(() => {
    if (!activeConversation) return;
    let alive = true;
    const load = () => api<{ messages: Message[] }>("/conversations/" + activeConversation + "/messages")
      .then(result => { if (alive) setMessages(result.messages); })
      .catch(err => { if (alive) setPageError(err instanceof Error ? err.message : "Could not load messages."); });
    void load();
    const interval = window.setInterval(load, 5000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [activeConversation]);
  useEffect(() => {
    if (!user) return;
    const postId = new URLSearchParams(window.location.search).get("post");
    if (postId) setOpenedPostId(postId);
  }, [user]);


  async function publishPost(event: FormEvent) {
    event.preventDefault();
    if (!composer.trim()&&!composerImageFile&&!composerImagePrompt.trim()) return;
    try {
      const created=await post<{id:string}>("/posts",{
        content:composer.trim(),worldId:activeWorldId,mediaKind:composerImageMode,
        imagePrompt:composerImageMode==="prompt"?composerImagePrompt.trim():undefined
      });
      if(composerImageMode==="upload"&&composerImageFile){
        const dataBase64=await readImageAsDataUrl(composerImageFile);
        await post("/assets/upload",{mimeType:composerImageFile.type,dataBase64,targetType:"post",targetId:created.id,attribution:"User-uploaded post image"});
      }
      setComposer("");setComposerImageMode("none");setComposerImageFile(null);setComposerImagePrompt("");
      await loadSocial();notify("Post shared.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not publish post."); }
  }

  async function toggleLike(item: PostItem) {
    try {
      const result = await post<{ liked: boolean; likeCount: number }>("/posts/" + item.id + "/like");
      setPosts(current => current.map(p => p.id === item.id ? { ...p, liked: result.liked ? 1 : 0, likeCount: result.likeCount } : p));
    } catch (err) { notify(err instanceof Error ? err.message : "Could not update like."); }
  }
  async function toggleSave(item: PostItem) {
    try {
      const result = await post<{ saved: boolean }>("/posts/" + item.id + "/save");
      setPosts(current => current.map(p => p.id === item.id ? { ...p, saved: result.saved ? 1 : 0 } : p));
    } catch (err) { notify(err instanceof Error ? err.message : "Could not save post."); }
  }
  async function repostPost(item: PostItem) {
    try {
      await post("/posts/" + item.id + "/repost");
      await loadSocial();
      notify("Post reposted.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not repost."); }
  }
  function sharePost(item: PostItem) {
    setShareTarget(item);
  }
  async function sendPostToRecipient(recipient: ShareRecipient, note: string) {
    if (!shareTarget) throw new Error("Choose a post to share.");
    let conversationId = recipient.id;
    if (recipient.type !== "conversation") {
      const created = await post<{ id: string }>("/conversations", recipient.type === "character"
        ? { characterId: recipient.id, title: recipient.name }
        : { recipientUserId: recipient.id, title: recipient.name });
      conversationId = created.id;
    }
    await post("/conversations/" + conversationId + "/share-content", {
      contentType: "post", contentId: shareTarget.id, note: note.trim()
    });
  }
  async function copyPostLink(item: PostItem) {
    try {
      const result = await post<{ url: string }>("/posts/" + item.id + "/share");
      const fullUrl = new URL(result.url, window.location.origin).toString();
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl);
        notify("Post link copied.");
      } else notify(fullUrl);
    } catch (err) { notify(err instanceof Error ? err.message : "Could not copy post link."); }
  }
  function openPost(itemId: string) {
    setOpenedPostId(itemId);
    const url = new URL(window.location.href);
    url.searchParams.set("post", itemId);
    window.history.replaceState({}, "", url);
  }
  function closePostDetail() {
    setOpenedPostId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("post");
    window.history.replaceState({}, "", url);
  }
  function openSharedContent(type: string, itemId: string) {
    if (type === "post") openPost(itemId);
    else if (type === "profile") setOpenedProfileId(itemId);
    else if (type === "character") { const character = characters.find(item => item.id === itemId); if (character) void startConversation(character.id, character.name); else notify("This character is no longer in your library."); }
    else if (type === "world") setPage("worlds");
    else if (type === "story") { setPage("home"); notify("This story may have expired."); }
  }
  async function toggleFollow(userId: string) {
    try {
      const result = await post<{ following: boolean }>("/users/" + userId + "/follow");
      setSearchResults(current => ({
        ...current,
        users: (current.users ?? []).map(item => (item as Record<string, unknown>).id === userId
          ? { ...(item as Record<string, unknown>), following: result.following ? 1 : 0 }
          : item)
      }));
    } catch (err) { notify(err instanceof Error ? err.message : "Could not update follow."); }
  }
  async function uploadAvatar(file:File,targetType:"user"|"character"|"world-profile",targetId?:string) {
    if(!["image/jpeg","image/png","image/webp"].includes(file.type)){notify("Choose a JPEG, PNG or WebP image.");return;}
    if(file.size>700*1024){notify("Avatar images must be smaller than 700 KB.");return;}
    try{
      const dataUrl=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result));
        reader.onerror=()=>reject(new Error("Could not read the image."));
        reader.readAsDataURL(file);
      });
      const dataBase64=dataUrl.split(",")[1]??"";
      await post("/assets/upload",{mimeType:file.type,dataBase64,targetType,targetId});
      if(targetType==="user"){
        const updated=await api<{user:User}>("/auth/me");
        setUser(updated.user);
      } else if(targetType==="world-profile" && targetId) {
        const updated=await api<{profile:User}>("/worlds/"+targetId+"/profile");
        setUser(updated.profile);
      }
      await loadSocial();
      notify("Avatar uploaded.");
    }catch(err){notify(err instanceof Error?err.message:"Could not upload avatar.");}
  }

  async function uploadProfileAvatar(event:ChangeEvent<HTMLInputElement>) {
    const file=event.target.files?.[0];
    if(file) await uploadAvatar(file,activeWorldId?"world-profile":"user",activeWorldId??undefined);
    event.target.value="";
  }

  async function uploadCharacterAvatar(characterId:string,event:ChangeEvent<HTMLInputElement>) {
    const file=event.target.files?.[0];
    if(file) await uploadAvatar(file,"character",characterId);
    event.target.value="";
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const profileInput = {
        username: String(form.get("username") || ""),
        displayName: String(form.get("displayName") || ""),
        age: activeWorldId ? Number(form.get("age")) : undefined,
        bio: String(form.get("bio") || ""),
        avatarUrl: String(form.get("avatarUrl") || "").trim() || null
      };
      if (activeWorldId) {
        const result = await api<{ profile: User }>("/worlds/" + activeWorldId + "/profile", {
          method: "PATCH", body: JSON.stringify(profileInput)
        });
        setUser(result.profile);
      } else {
        const result = await api<{ user: User }>("/profile", {
          method: "PATCH", body: JSON.stringify({displayName:profileInput.displayName,bio:profileInput.bio,avatarUrl:profileInput.avatarUrl})
        });
        setUser(result.user);
      }
      setShowProfileEditor(false);
      notify("Profile updated.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not update profile."); }
  }

  async function openComments(item: PostItem) {
    setCommenting(commenting === item.id ? null : item.id);
    if (!comments[item.id]) {
      try {
        const result = await api<{ comments: Comment[] }>("/posts/" + item.id + "/comments");
        setComments(current => ({ ...current, [item.id]: result.comments }));
      } catch (err) { notify(err instanceof Error ? err.message : "Could not load comments."); }
    }
  }
  async function submitComment(postId: string, event: FormEvent) {
    event.preventDefault();
    if (!commentDraft.trim()) return;
    try {
      await post("/posts/" + postId + "/comments", { content: commentDraft.trim() });
      setCommentDraft("");
      const result = await api<{ comments: Comment[] }>("/posts/" + postId + "/comments");
      setComments(current => ({ ...current, [postId]: result.comments }));
      setPosts(current => current.map(p => p.id === postId ? { ...p, commentCount: p.commentCount + 1 } : p));
    } catch (err) { notify(err instanceof Error ? err.message : "Could not add comment."); }
  }

  async function createStory(event: FormEvent) {
    event.preventDefault();
    try {
      await post("/stories", { content: storyText.trim(), background: "#1877F2", worldId:activeWorldId });
      setStoryText(""); setShowStoryForm(false); await loadSocial(); notify("Story posted.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not publish story."); }
  }

  async function createWorld(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await post<{ worldId: string; generation: GenerationJob; profile: User }>("/worlds", {
        name: String(form.get("name") || ""),
        description: String(form.get("description") || ""),
        setting: String(form.get("setting") || ""),
        genre: String(form.get("genre") || ""),
        timePeriod: String(form.get("period") || ""),
        selectedCharacterIds: form.getAll("characterIds").map(String),
        requestedCharacterNames: String(form.get("requestedCharacterNames") || "").split(/[\n,;]+/).map(name=>name.trim()).filter(Boolean).slice(0,12),
        playerPersona: { name: String(form.get("profileName") || user?.display_name || ""), age: Number(form.get("profileAge")) },
        profile: {
          username: String(form.get("profileUsername") || ""),
          displayName: String(form.get("profileName") || ""),
          age: Number(form.get("profileAge")),
          bio: String(form.get("profileBio") || ""),
          avatarUrl: String(form.get("profileAvatarUrl") || "").trim() || null
        }
      });
      setUser(result.profile);
      const profileAvatarFile = form.get("profileAvatarFile");
      if (profileAvatarFile instanceof File && profileAvatarFile.size > 0) await uploadAvatar(profileAvatarFile, "world-profile", result.worldId);
      setJob(result.generation);
      setJobWorld({ name: String(form.get("name") || "") });
      setShowCreateWorld(false); setPage("worlds"); setActiveWorldId(result.worldId); setFeedTab("World"); notify("World saved. Generation has started.");
      void loadSocial();
    } catch (err) { notify(err instanceof Error ? err.message : "Could not create world."); }
  }

  async function loadJob(jobId: string, worldName: string) {
    try {
      const result = await api<{ job: GenerationJob }>("/generation/" + jobId);
      setJob(result.job); setJobWorld({ name: worldName });
      setPage("worlds");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not load generation."); }
  }

  async function createCharacter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await post("/characters", {
        name: String(form.get("name") || ""), username: String(form.get("username") || ""),
        bio: String(form.get("bio") || ""), personality: String(form.get("personality") || ""),
        socialLinks:{instagram:String(form.get("instagram")||""),tiktok:String(form.get("tiktok")||"")}
      });
      setShowCharacterForm(false); await loadSocial(); notify("Character saved to your library.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not save character."); }
  }

  async function searchNow(event?: FormEvent) {
    event?.preventDefault();
    if (search.trim().length < 2) { setSearchResults({}); return; }
    try {
      const result = await api<Record<string, unknown[]>>("/search?q=" + encodeURIComponent(search.trim()));
      setSearchResults(result);
    } catch (err) { notify(err instanceof Error ? err.message : "Search failed."); }
  }

  async function startConversation(characterId: string, title: string) {
    try {
      const result = await post<{ id: string }>("/conversations", { characterId, worldId: activeWorldId ?? undefined, title });
      await loadSocial(); setActiveConversation(result.id); setPage("messages");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not start conversation."); }
  }
  async function startUserConversation(userId: string, title: string) {
    try {
      const result = await post<{ id: string }>("/conversations", { recipientUserId: userId, title });
      await loadSocial(); setActiveConversation(result.id); setPage("messages");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not start conversation."); }
  }
  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (!activeConversation || !messageDraft.trim()) return;
    try {
      await post("/conversations/" + activeConversation + "/messages", { content: messageDraft.trim() });
      setMessageDraft("");
      const result = await api<{ messages: Message[] }>("/conversations/" + activeConversation + "/messages");
      setMessages(result.messages);
      void loadSocial();
    } catch (err) { notify(err instanceof Error ? err.message : "Could not send message."); }
  }
  async function sendSharedAccount(type:"profile"|"character",id:string,note:string) {
    if(!activeConversation)throw new Error("Choose a conversation first.");
    const conversation=conversations.find(item=>item.id===activeConversation);
    const isGodfather=Boolean(conversation?.title.toLowerCase().includes("godfather"));
    if(isGodfather&&type==="character"){
      const target=characters.find(item=>item.id===id);
      await post("/conversations/"+activeConversation+"/messages",{
        content:note.trim()||("Focus on this character: @"+(target?.username??id)),
        targetType:"character",targetId:id
      });
    }else{
      await post("/conversations/"+activeConversation+"/share-content",{contentType:type,contentId:id,note:note.trim()||"Shared an account with you."});
    }
    const result=await api<{messages:Message[]}>("/conversations/"+activeConversation+"/messages");
    setMessages(result.messages);
    void loadSocial();
  }
  async function openNotification(item:Record<string,unknown>) {
    const conversationId=typeof item.conversationId==="string"?item.conversationId:null;
    if(conversationId){setActiveConversation(conversationId);setPage("messages");return;}
    const kind=String(item.kind??"");
    const id=String(item.entityId??"");
    if(kind==="shared_content"||kind==="character_dm"||kind==="dm_received"){
      if(id){setActiveConversation(id);setPage("messages");return;}
    }
    const linkedPostId=typeof item.postId==="string"?item.postId:null;
    if(linkedPostId){openPost(linkedPostId);return;}
    if(item.actorType==="user"&&typeof item.actorId==="string"){setOpenedProfileId(item.actorId);return;}
    if(id&&kind.includes("post")){openPost(id);return;}
    if(typeof item.worldId==="string"){setActiveWorldId(item.worldId);setPage("home");}
  }

  async function updateWorldClock(action: "pause" | "resume" | "advance") {
    if (!activeWorldId) return;
    try {
      await post("/worlds/" + activeWorldId + "/clock/" + action);
      await loadSocial();
    } catch (err) { notify(err instanceof Error ? err.message : "Could not update world clock."); }
  }


  if (!user) return <div className="root-shell">
    {splashVisible ? <AnimatePresence>
      <motion.div key="splash" className="splash-screen" initial={{ opacity: 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.42, ease: [0.4, 0, 1, 1] }}>
        <motion.div className="splash-logo" initial={{ opacity: 0, scale: 0.82 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: [0.2, 0, 0, 1] }}>
          <Camera size={46} strokeWidth={1.8} />
        </motion.div>
      </motion.div>
    </AnimatePresence> : <div className="startup-error"><strong>InstaChat could not connect.</strong><p>Check that the local development server is running, then refresh this page.</p><button className="primary-button" onClick={()=>window.location.reload()}>Retry</button></div>}
  </div>;

  const selectedWorldProfile = worldProfiles.find(profile => profile.worldId === selectedProfileWorldId) ?? null;
  const profileDefaults = selectedWorldProfile
    ? { username: selectedWorldProfile.username, displayName: selectedWorldProfile.displayName, age: selectedWorldProfile.age, bio: selectedWorldProfile.bio, avatarUrl: selectedWorldProfile.avatarUrl }
    : (activeWorldId && user ? { username: user.username, displayName: user.display_name, age: user.age ?? null, bio: user.bio, avatarUrl: user.avatar_url } : null);

  return <div className="root-shell"><div className="app-frame app-frame-worlds">
    <main className={"page-area page-" + page}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={page} className="page-transition-shell" initial={{opacity:0,y:7}} animate={{opacity:1,y:0}} exit={{opacity:0,y:-5}} transition={{duration:.17,ease:[.2,.7,.2,1]}}>
      {page === "home" && activeWorldId && <HomePage user={user} posts={posts} stories={stories} feedTab={feedTab} setFeedTab={setFeedTab}
        composer={composer} setComposer={setComposer} publishPost={publishPost} toggleLike={toggleLike} toggleSave={toggleSave} repostPost={repostPost} sharePost={sharePost}
        openComments={openComments} commenting={commenting} comments={comments} commentDraft={commentDraft}
        setCommentDraft={setCommentDraft} submitComment={submitComment} setStoryIndex={setStoryIndex}
        setShowStoryForm={setShowStoryForm} activeWorld={worlds.find(w => w.id === activeWorldId) ?? null} worlds={worlds}
        setActiveWorldId={setActiveWorldId} updateClock={updateWorldClock} job={job} jobWorld={jobWorld}
        onCreateWorld={openCreateWorld} onViewWorlds={()=>setPage("worlds")} onEnterWorld={enterWorld} onExitWorld={exitWorld} onResumeWorld={loadJob} onManageWorld={openWorldManager} onPostAnalytics={openPostAnalytics}
        composerImageMode={composerImageMode} setComposerImageMode={setComposerImageMode} composerImageFile={composerImageFile} setComposerImageFile={setComposerImageFile} composerImagePrompt={composerImagePrompt} setComposerImagePrompt={setComposerImagePrompt} />}
      {(page === "worlds" || (page === "home" && !activeWorldId)) && <WorldsPage worlds={worlds} onCreate={openCreateWorld} onOpen={world=>void enterWorld(world)} onManage={openWorldManager} onResume={loadJob} onRefresh={loadSocial} job={job} jobWorld={jobWorld}
        onRetry={async () => {
          if (!job) return;
          try { const result = await post<{ job: GenerationJob }>("/generation/" + job.id + "/retry"); setJob(result.job); }
          catch (err) { notify(err instanceof Error ? err.message : "Could not retry generation."); }
        }} onOpenSettings={() => setPage("settings")} worldDetail={worldDetail} updateClock={updateWorldClock} />}
      {page === "characters" && <CharactersPage characters={characters} onAdd={() => setShowCharacterForm(true)} onMessage={startConversation} onAvatar={uploadCharacterAvatar} />}
      {page === "messages" && <MessagesPage conversations={conversations} activeId={activeConversation} onSelect={setActiveConversation}
        messages={messages} draft={messageDraft} setDraft={setMessageDraft} onSend={sendMessage} onShareAccount={sendSharedAccount} onError={notify}
        isGodfatherConversation={Boolean(conversations.find(item=>item.id===activeConversation)?.title.toLowerCase().includes("godfather"))}
        characters={characters} onStart={startConversation} onOpenShared={openSharedContent} />}
      {page === "groups" && <GroupChatsPage worlds={worlds} characters={characters} onOpen={id => { setActiveConversation(id); setPage("messages"); }} notify={notify} />}
      {page === "simulation" && <SimulationSettingsPage worlds={worlds} notify={notify} />}
      {page === "activities" && <ActivitiesPage worlds={worlds} characters={characters} notify={notify} />}
      {page === "investigations" && <InvestigationsPage worlds={worlds} notify={notify} />}
      {page === "search" && <SearchPage value={search} setValue={setSearch} onSearch={searchNow} results={searchResults} onMessage={startConversation} onFollow={toggleFollow} onOpenPost={openPost} onOpenProfile={id => setOpenedProfileId(id)} />}
      {page === "explore" && <ExplorePage onSearch={() => setPage("search")} onWorlds={() => setPage("worlds")} onCharacters={() => setPage("characters")} />}
      {page === "notifications" && <NotificationsPage onOpen={openNotification} notify={notify} />}
      {page === "profile" && <ProfilePage user={user} posts={posts} onEdit={() => setShowProfileEditor(true)} onOpenPost={openPost} onOpenList={kind=>setFollowerList({userId:user.id,kind})} onInsights={()=>setShowProfileInsights(true)} />}
      {page === "settings" && <SettingsPage providers={providers} catalog={providerCatalog} usage={usage}
        onSaved={async () => {
          const [p, u] = await Promise.all([api<{ providers: Provider[] }>("/settings/ai/providers"), api<{ usage: Array<Record<string, unknown>> }>("/settings/ai/usage")]);
          setProviders(p.providers); setUsage(u.usage); notify("Provider configuration saved.");
        }} onDeleted={async () => {
          const p = await api<{ providers: Provider[] }>("/settings/ai/providers"); setProviders(p.providers); notify("Provider removed.");
        }} />}
      {page === "world" && <WorldsPage worlds={worlds} onCreate={openCreateWorld} onOpen={w => { setWorldDetail(w); setActiveWorldId(w.id); setPage("home"); }} onManage={openWorldManager} onResume={loadJob} onRefresh={loadSocial} job={job} jobWorld={jobWorld} onRetry={() => undefined} onOpenSettings={() => setPage("settings")} worldDetail={worldDetail} updateClock={updateWorldClock} />}
        </motion.div>
      </AnimatePresence>
    </main>

    {pageError && <div className="inline-error" role="alert">{pageError}<button onClick={() => setPageError("")}><X size={14} /></button></div>}
    {toast && <motion.div className="toast" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{toast}</motion.div>}

    {showPostForm && <Modal title="Create post" onClose={() => setShowPostForm(false)}>
      <form className="stack-form" onSubmit={event=>{void publishPost(event);setShowPostForm(false);}}>
        <div className="create-post-author"><Avatar src={user.avatar_url} name={user.display_name}/><div><strong>{user.display_name}</strong><small>@{user.username} · {activeWorldId?worldDetail?.name??"Current world":"Personal feed"}</small></div></div>
        <label><textarea value={composer} onChange={event=>setComposer(event.target.value)} rows={5} maxLength={400} placeholder="What's happening?" autoFocus/></label>
        <ComposerMediaControls mode={composerImageMode} setMode={setComposerImageMode} file={composerImageFile} setFile={setComposerImageFile} prompt={composerImagePrompt} setPrompt={setComposerImagePrompt}/>
        <div className="create-post-footer"><span>{composer.length}/400</span><button className="primary-button" disabled={!composer.trim()&&!composerImageFile&&!composerImagePrompt.trim()}>Share</button></div>
      </form>
    </Modal>}
    {worldManager&&<WorldManagerModal world={worldManager} busy={worldManagerBusy} characters={characters}
      onClose={()=>setWorldManager(null)} onSave={updateManagedWorld} onReset={()=>void resetManagedWorld()}
      onDelete={()=>void deleteManagedWorld()} onRemoveCharacter={id=>void removeManagedCharacter(id)}
      onAddCharacter={id=>void addManagedCharacter(id)} onGenerateCharacter={prompt=>void generateManagedCharacter(prompt)} />}
    {showCreateWorld && <Modal title="Create a world" onClose={() => setShowCreateWorld(false)}>
      <form className="stack-form" onSubmit={createWorld}>
        <div key={selectedProfileWorldId || "new-world-profile"}>
          <div className="form-section-heading"><strong>Your profile in this world</strong><span>Every world has its own identity. You can reuse a profile you have already made.</span></div>
          {worldProfiles.length > 0 && <label>Use an existing profile (optional)
            <select name="profileTemplate" value={selectedProfileWorldId} onChange={event => setSelectedProfileWorldId(event.target.value)}>
              <option value="">Create a new profile</option>
              {worldProfiles.map(profile => <option key={profile.worldId} value={profile.worldId}>{profile.displayName} (@{profile.username}) · {profile.worldName}</option>)}
            </select>
          </label>}
          <div className="form-row"><label>Username<input name="profileUsername" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_.]+" defaultValue={profileDefaults?.username || ""} placeholder="your_username" /></label><label>Name<input name="profileName" required maxLength={60} defaultValue={profileDefaults?.displayName || ""} placeholder="Your name" /></label></div>
          <label>Age<input name="profileAge" type="number" required min={13} max={120} step={1} defaultValue={profileDefaults?.age ?? ""} placeholder="Your age" /></label>
          <label>Bio (optional)<textarea name="profileBio" rows={2} maxLength={160} defaultValue={profileDefaults?.bio || ""} placeholder="A little about you in this world..." /></label>
          <label>Profile image URL (optional)<input name="profileAvatarUrl" type="url" maxLength={1000} defaultValue={profileDefaults?.avatarUrl || ""} placeholder="https://..." /></label>
          <label>Upload profile picture (optional)<input name="profileAvatarFile" type="file" accept="image/jpeg,image/png,image/webp" /></label>
          <p className="form-hint">JPEG, PNG or WebP · maximum 700 KB. Each world saves its own profile image.</p>
        </div>
        <label>World name<input name="name" required minLength={2} maxLength={80} placeholder="Northwood University" /></label>
        <section className="world-setup-section">
          <div className="form-section-heading"><strong>Characters</strong><span>Choose from your character library or enter names to generate.</span></div>
          <label>Existing characters<select name="characterIds" multiple size={5} className="world-character-select">{characters.map(character=><option key={character.id} value={character.id}>{character.name} · @{character.username}</option>)}</select></label>
          <label>Generate characters by name<textarea name="requestedCharacterNames" rows={2} maxLength={1000} placeholder="Enter character names, separated by commas or new lines..." /></label>
          <p className="form-hint">Existing characters retain their profiles. New names are passed to the research and character-generation pipeline.</p>
        </section>
        <section className="world-setup-section">
          <div className="form-section-heading"><strong>Scenario</strong><span>Define the setting and starting situation separately from the cast.</span></div>
          <label>Scenario<textarea name="description" required minLength={10} maxLength={5000} rows={5} placeholder="Describe the world, relationships, daily life, social dynamics and starting situation..." /></label>
          <div className="form-row"><label>Setting<input name="setting" placeholder="Sydney, Australia" /></label><label>Genre<input name="genre" placeholder="Contemporary social drama" /></label></div>
          <label>Time period<input name="period" placeholder="Present day" /></label>
        </section>
        <p className="form-hint"><Sparkles size={14} /> World generation uses your configured AI provider. If one is not set up, the world is saved and generation pauses until you connect a provider.</p>
        <button className="primary-button full-width">Create and generate</button>
      </form>
    </Modal>}

    {showCharacterForm && <Modal title="Create a character" onClose={() => setShowCharacterForm(false)}>
      <form className="stack-form" onSubmit={createCharacter}>
        <label>Character name<input name="name" required maxLength={80} /></label>
        <label>Username<input name="username" required maxLength={30} pattern="[A-Za-z0-9_.]+" placeholder="character_name" /></label>
        <label>Bio<input name="bio" maxLength={280} /></label>
        <label>Personality<textarea name="personality" rows={4} maxLength={1800} placeholder="Traits, motivations, communication style and background..." /></label>
        <div className="form-row"><label>Public Instagram URL<input name="instagram" type="url" maxLength={500} placeholder="https://www.instagram.com/username/"/></label><label>Public TikTok URL<input name="tiktok" type="url" maxLength={500} placeholder="https://www.tiktok.com/@username"/></label></div>
        <p className="form-hint">Public profile links help the hidden research system understand public references. Never add passwords or private account data.</p>
        <button className="primary-button full-width">Save to library</button>
      </form>
    </Modal>}

    {showProfileEditor && <Modal title="Edit profile" onClose={() => setShowProfileEditor(false)}>
      <form className="stack-form" onSubmit={saveProfile}>
        <label>Username<input name="username" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_.]+" defaultValue={user.username} /></label>
        <label>Name<input name="displayName" required maxLength={60} defaultValue={user.display_name} /></label>
        {activeWorldId && <label>Age<input name="age" type="number" required min={13} max={120} step={1} defaultValue={user.age ?? ""} /></label>}
        <label>Bio<textarea name="bio" rows={3} maxLength={160} defaultValue={user.bio} /></label>
        <label>Avatar image URL<input name="avatarUrl" type="url" maxLength={1000} defaultValue={user.avatar_url || ""} placeholder="https://..." /></label>
        <label>Upload profile picture<input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadProfileAvatar} /></label>
        <p className="form-hint">JPEG, PNG or WebP · maximum 700 KB. Uploaded images are stored by the server.</p>
        <button className="primary-button full-width">Save profile</button>
      </form>
    </Modal>}

    {showStoryForm && <Modal title="Create a story" onClose={() => setShowStoryForm(false)}>
      <form className="stack-form" onSubmit={createStory}>
        <label>Text story<textarea rows={5} maxLength={500} value={storyText} onChange={e => setStoryText(e.target.value)} placeholder="Share a moment..." required /></label>
        <div className="story-preview" style={{ background: "#1877F2" }}>{storyText || "Your story preview"}</div>
        <button className="primary-button full-width">Share story</button>
      </form>
    </Modal>}

    {storyIndex !== null && stories[storyIndex] && <StoryViewer story={stories[storyIndex]} onClose={() => setStoryIndex(null)}
      onPrevious={() => setStoryIndex(Math.max(0, storyIndex - 1))} onNext={() => setStoryIndex(storyIndex >= stories.length - 1 ? null : storyIndex + 1)}
      onReact={async reaction=>{
        try {
          const result=await post<{reacted:boolean}>("/stories/"+stories[storyIndex].id+"/react",{reaction});
          notify(result.reacted?"Story liked.":"Story like removed.");
          return result;
        } catch(err) { notify(err instanceof Error?err.message:"Could not react to story."); throw err; }
      }}
      onReply={async(content,characterId)=>{
        try {
          const result=await post<{conversationId:string}>("/stories/"+stories[storyIndex].id+"/reply",{content,characterId});
          void loadSocial();
          setActiveConversation(result.conversationId);
          setStoryIndex(null);
          setPage("messages");
          notify("Story reply sent. Your character can respond in Messages.");
        } catch(err) { notify(err instanceof Error?err.message:"Could not reply to story."); throw err; }
      }}
      onAnalytics={stories[storyIndex].ownerId===user.id?()=>setStoryAnalyticsId(stories[storyIndex].id):undefined} />}

    {showAccountSwitcher && <Modal title="Your world profile" onClose={() => setShowAccountSwitcher(false)}>
      <div className="account-row"><Avatar src={user.avatar_url} name={user.display_name} /><div><strong>{user.display_name}</strong><span>@{user.username}</span></div><CheckCircle2 className="brand-icon" size={18} /></div>
      <button className="secondary-button full-width" onClick={() => { setShowAccountSwitcher(false); setShowProfileEditor(true); }}>Edit this world's profile</button>
      <p className="form-hint">Each world has its own name, username, bio and optional profile image. Your profiles stay separate between worlds.</p>
    </Modal>}
    {openedPostId && <PostDetailModal postId={openedPostId} onClose={closePostDetail} onShare={sharePost} notify={notify} onAnalytics={openPostAnalytics} />}
    {postAnalytics&&<PostAnalyticsModal postId={postAnalytics.postId} tab={postAnalytics.tab} onTab={tab=>setPostAnalytics(current=>current?{...current,tab}:current)} onClose={()=>setPostAnalytics(null)}/>}
    {storyAnalyticsId&&<StoryAnalyticsModal storyId={storyAnalyticsId} onClose={()=>setStoryAnalyticsId(null)}/>}
    {showProfileInsights&&<ProfileInsightsModal userId={user.id} onClose={()=>setShowProfileInsights(false)}/>}

    {openedProfileId && <ProfileDetailModal userId={openedProfileId} onClose={() => setOpenedProfileId(null)} onOpenPost={id => { setOpenedProfileId(null); openPost(id); }} onMessage={startUserConversation} />}
    {followerList && <FollowerListModal userId={followerList.userId} kind={followerList.kind} onClose={()=>setFollowerList(null)} onOpenProfile={id=>{setFollowerList(null);setOpenedProfileId(id);}} onFollow={toggleFollow} />}
    <AnimatePresence>{worldTransition && <WorldTransition transition={worldTransition} />}</AnimatePresence>
    {shareTarget && <SharePostModal item={shareTarget} conversations={conversations} characters={characters}
      onClose={() => setShareTarget(null)} onSend={sendPostToRecipient} onSent={loadSocial} onCopyLink={() => copyPostLink(shareTarget)} />}

  </div>
  <AnimatePresence>
    {splashVisible && <motion.div key="splash" className="splash-screen" initial={{ opacity: 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.42, ease: [0.4, 0, 1, 1] }}>
      <motion.div className="splash-logo" initial={{ opacity: 0, scale: 0.82 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: [0.2, 0, 0, 1] }}>
        <Camera size={46} strokeWidth={1.8} />
      </motion.div>
    </motion.div>}
  </AnimatePresence>
  </div>;
}

function WorldHub({worlds,activeWorld,job,jobWorld,onCreate,onView,onEnter,onExit,onResume,onManage}:{
  worlds:World[];activeWorld:World|null;job:GenerationJob|null;jobWorld:{name:string;characters?:Character[]}|null;
  onCreate:()=>void;onView:()=>void;onEnter:(world:{id:string;name:string})=>void;onExit:()=>void;onResume:(id:string,name:string)=>void;onManage:(world:{id:string;name:string})=>void;
}) {
  return <section className={"world-hub"+(activeWorld?" is-active":"")}>
    <div className="world-hub-heading">
      <div><span className="eyebrow">{activeWorld?"CURRENT WORLD":"YOUR WORLDS"}</span>
        <h2>{activeWorld?activeWorld.name:"Choose a world to enter"}</h2>
        <p>{activeWorld?"Your characters, relationships and social timeline are active.":"Create a new world or resume one you have already built."}</p>
      </div>
      <div className="world-hub-actions">
        {activeWorld&&<button className="secondary-button" onClick={onExit}><LogOut size={15}/> Exit world</button>}
        <button className="primary-button" onClick={onCreate}><Plus size={15}/> Create world</button>
      </div>
    </div>
    {job&&job.status!=="completed"&&<GenerationPanel job={job} worldName={jobWorld?.name??"Your world"} onRetry={()=>onResume(job.id,jobWorld?.name??"Your world")} onOpenSettings={onView}/>}
    {activeWorld?<div className="world-active-summary">
      <div className="world-active-meta"><span className="world-live-dot"/><strong>World session active</strong><small>Day {activeWorld.dayNumber} · {activeWorld.currentDate} · {activeWorld.currentTime}</small></div>
      <div className="world-hub-row-actions"><button className="text-button" onClick={()=>onManage(activeWorld)}>Manage <SettingsIcon size={14}/></button><button className="text-button" onClick={onView}>Switch world <ArrowUpRight size={14}/></button></div>
    </div>:<div className="world-hub-list">
      {worlds.slice(0,4).map(world=><div className="world-hub-row" key={world.id}>
        <span className="world-hub-icon"><Globe2 size={18}/></span>
        <div><strong>{world.name}</strong><small>{world.characterCount} characters · Day {world.dayNumber} · {world.currentTime}</small></div>
        <div className="world-hub-row-actions"><button className="text-button" onClick={()=>onManage(world)}>Manage</button><button className="text-button" onClick={()=>onEnter(world)}>Enter <ArrowRight size={14}/></button></div>
      </div>)}
      {!worlds.length&&<p className="world-hub-empty">Your worlds will appear here after you create one.</p>}
      <button className="world-hub-view" onClick={onView}>View all worlds <ArrowUpRight size={14}/></button>
    </div>}
  </section>;
}

function PostMedia({item}:{item:PostItem}) {
  if(item.mediaUrl)return <div className="post-media"><img src={item.mediaUrl} alt="Post attachment" loading="lazy"/></div>;
  if(item.mediaKind==="prompt"&&item.imagePrompt)return <div className="post-media-mock">
    <div className="post-media-mock-icon"><Image size={25}/></div>
    <span className="eyebrow">SIMULATED VISUAL ATTACHMENT</span>
    <p>{item.imagePrompt}</p>
  </div>;
  return null;
}

function ComposerMediaControls({mode,setMode,file,setFile,prompt,setPrompt}:{
  mode:"none"|"upload"|"prompt";setMode:(v:"none"|"upload"|"prompt")=>void;
  file:File|null;setFile:(v:File|null)=>void;prompt:string;setPrompt:(v:string)=>void;
}) {
  return <div className="composer-media-tools">
    <label className={"composer-media-choice"+(mode==="upload"?" active":"")}>
      <ImagePlus size={16}/><span>Upload real image</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>{const next=event.target.files?.[0]??null;setFile(next);setMode(next?"upload":"none");}}/>
    </label>
    <button type="button" className={"composer-media-choice"+(mode==="prompt"?" active":"")} onClick={()=>{setMode(mode==="prompt"?"none":"prompt");setFile(null);}}>
      <Sparkles size={15}/> Mock image prompt
    </button>
    {mode==="upload"&&file&&<div className="composer-media-selected"><Image size={14}/><span>{file.name}</span><button type="button" onClick={()=>{setFile(null);setMode("none");}}><X size={13}/></button></div>}
    {mode==="prompt"&&<label className="composer-mock-prompt"><span>Describe the mock image</span><textarea rows={2} maxLength={1200} value={prompt} onChange={event=>setPrompt(event.target.value)} placeholder="A candid photo of the harbour at blue hour…"/></label>}
    <span className="composer-media-hint">Uploaded photos are inspected by vision-capable AI. Mock visuals are treated as imagined scenes described separately from your caption.</span>
  </div>;
}

function HomePage(props: {
  user: User; posts: PostItem[]; stories: Story[]; feedTab: string; setFeedTab: (v: string) => void;
  composer: string; setComposer: (v: string) => void; publishPost: (e: FormEvent) => void;
  composerImageMode:"none"|"upload"|"prompt";setComposerImageMode:(v:"none"|"upload"|"prompt")=>void;
  composerImageFile:File|null;setComposerImageFile:(v:File|null)=>void;
  composerImagePrompt:string;setComposerImagePrompt:(v:string)=>void;
  toggleLike: (p: PostItem) => void; toggleSave: (p: PostItem) => void; repostPost: (p: PostItem) => void; sharePost: (p: PostItem) => void; openComments: (p: PostItem) => void;
  commenting: string | null; comments: Record<string, Comment[]>; commentDraft: string; setCommentDraft: (v: string) => void;
  submitComment: (id: string, e: FormEvent) => void; setStoryIndex: (v: number) => void; setShowStoryForm: (v: boolean) => void;
  activeWorld: World | null; worlds: World[]; setActiveWorldId: (v: string | null) => void;
  updateClock: (v: "pause" | "resume" | "advance") => void;
  job:GenerationJob|null;jobWorld:{name:string;characters?:Character[]}|null;
  onCreateWorld:()=>void;onViewWorlds:()=>void;onEnterWorld:(world:{id:string;name:string})=>void;onExitWorld:()=>void;onResumeWorld:(id:string,name:string)=>void;onManageWorld:(world:{id:string;name:string})=>void;onPostAnalytics:(id:string,tab:"likes"|"views")=>void;
}) {
  return <div className="content-grid">
    <section className="feed-column">
      <WorldHub worlds={props.worlds} activeWorld={props.activeWorld} job={props.job} jobWorld={props.jobWorld}
        onCreate={props.onCreateWorld} onView={props.onViewWorlds} onEnter={props.onEnterWorld} onExit={props.onExitWorld} onResume={props.onResumeWorld} onManage={props.onManageWorld}/>
      <div className="story-rail">
        <button className="story-item" onClick={() => props.setShowStoryForm(true)}>
          <span className="story-add-wrap"><Avatar src={props.user.avatar_url} name={props.user.display_name} size="lg" /><span className="add-bubble"><Plus size={13} /></span></span>
          <span>Your story</span>
        </button>
        {props.stories.map((story, index) => <button className="story-item" key={story.id} onClick={() => props.setStoryIndex(index)}>
          <span className="story-avatar"><Avatar src={story.avatarUrl} name={story.displayName} size="lg" ring /></span>
          <span>{story.username}</span>
        </button>)}
        {props.stories.length === 0 && <div className="story-empty">Stories disappear after 24 hours.</div>}
      </div>
      <div className="feed-tabs">
        {["For You", "Following", "World", "Latest", "Trending"].map(tab =>
          <button key={tab} className={props.feedTab === tab ? "selected" : ""} onClick={() => props.setFeedTab(tab)}>{tab}</button>
        )}
      </div>
      <form className="inline-composer" onSubmit={props.publishPost}>
        <Avatar src={props.user.avatar_url} name={props.user.display_name} />
        <div className="composer-main">
          <textarea value={props.composer} onChange={e => props.setComposer(e.target.value)} maxLength={400}
            placeholder={"Share a thought as @" + props.user.username + "..."} rows={2} />
          <div className="composer-footer">
            <div className="composer-options">
              <span>{props.composer.length}/400</span>
              <span className="composer-destination">{props.activeWorld ? <><Globe2 size={13}/>{props.activeWorld.name}</> : "Personal feed"}</span>
            </div>
            <button className="primary-button post-button" disabled={!props.composer.trim()&&!props.composerImageFile&&!props.composerImagePrompt.trim()}>Post</button>
          </div>
          <ComposerMediaControls mode={props.composerImageMode} setMode={props.setComposerImageMode}
            file={props.composerImageFile} setFile={props.setComposerImageFile}
            prompt={props.composerImagePrompt} setPrompt={props.setComposerImagePrompt}/>

        </div>
      </form>
      <div className="post-list">
        {props.posts.length === 0 && <div className="empty-feed">
          <div className="empty-icon"><MessageSquareText size={25} /></div>
          <h3>Your feed starts here</h3>
          <p>Share a thought, create a world, or follow people to build your timeline.</p>
        </div>}
        {props.posts.map(item => <article className="post" key={item.id}>
          <div className="post-head">
            <Avatar src={item.avatarUrl} name={item.displayName} />
            <div className="post-author"><strong>{item.username}{Boolean(item.hacked)&&<span className="hacked-badge"><ShieldCheck size={11}/> HACKED</span>}</strong><span>{item.displayName} · {timeAgo(item.createdAt)}</span></div>
  
          </div>
          {item.content&&<p className="post-copy" onDoubleClick={() => props.toggleLike(item)}>{item.content}</p>}
          <PostMedia item={item}/>
          <div className="post-actions">
            <button className={item.liked ? "action-button liked" : "action-button"} onClick={() => props.toggleLike(item)}><Heart size={20} fill={item.liked ? "currentColor" : "none"} /></button><button className="action-count-link" onClick={()=>props.onPostAnalytics(item.id,"likes")}>{item.likeCount} likes</button>
            <button className="action-button" onClick={() => props.openComments(item)}><MessageCircle size={20} /><span>{item.commentCount}</span></button>
            <button className="action-button" onClick={() => props.repostPost(item)} title="Repost"><Repeat2 size={19} /></button>
            <button className="action-button" onClick={() => props.sharePost(item)} title="Share"><Send size={19} /></button>
            {item.ownerId===props.user.id&&<button className="action-button" onClick={()=>props.onPostAnalytics(item.id,"views")} title="Post insights"><Eye size={19}/></button>}
            <button className={"action-button save-action" + (item.saved ? " saved" : "")} onClick={() => props.toggleSave(item)}><Bookmark size={20} fill={item.saved ? "currentColor" : "none"} /></button>
          </div>
          {props.commenting === item.id && <div className="comments-area">
            {(props.comments[item.id] ?? []).map(comment => <div className="comment-row" key={comment.id}><strong>{comment.username}</strong><span>{comment.content}</span></div>)}
            <form onSubmit={e => props.submitComment(item.id, e)} className="comment-form">
              <input value={props.commentDraft} onChange={e => props.setCommentDraft(e.target.value)} placeholder="Add a comment..." maxLength={1000} />
              <button className="link-button" disabled={!props.commentDraft.trim()}>Post</button>
            </form>
          </div>}
        </article>)}
      </div>
    </section>
    <aside className="inline-context">
      <div className="account-overview"><Avatar src={props.user.avatar_url} name={props.user.display_name} size="lg" /><div><strong>{props.user.username}</strong><span>{props.user.display_name}</span></div></div>
      <div className="context-heading"><strong>World clock</strong>{props.activeWorld && <span>{props.activeWorld.name}</span>}</div>
      {props.activeWorld ? <div className="clock-panel">
        <strong>Day {props.activeWorld.dayNumber}</strong><div className="clock-time">{props.activeWorld.currentTime}</div><span>{props.activeWorld.currentDate}</span>
        <div className="clock-actions">
          <button className="icon-button" onClick={() => props.updateClock(props.activeWorld?.paused ? "resume" : "pause")} title={props.activeWorld.paused ? "Resume" : "Pause"}>{props.activeWorld.paused ? <Play size={16} /> : <Pause size={16} />}</button>
          <button className="icon-button" onClick={() => props.updateClock("advance")} title="Advance one hour"><ArrowRight size={16} /></button>
        </div>
      </div> : <p className="muted small">Choose a world while composing to see its simulated clock here.</p>}
      <div className="context-separator" />
      <div className="context-heading"><strong>Suggested next steps</strong></div>
      <p className="muted small">Create a world and invite original characters into a shared social timeline.</p>
    </aside>
  </div>;
}

function WorldsPage(props: {
  worlds: World[]; onCreate: () => void; onOpen: (w: World) => void; onManage:(w:World)=>void; onResume: (id: string, name: string) => void;
  onRefresh: () => Promise<void>; job: GenerationJob | null; jobWorld: { name: string; characters?: Character[] } | null;
  onRetry: () => void; onOpenSettings: () => void; worldDetail: World | null;
  updateClock: (v: "pause" | "resume" | "advance") => void;
}) {
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">YOUR SOCIAL UNIVERSES</span><h1>Worlds</h1><p>Persistent places where characters build their own social lives.</p></div><button className="primary-button" onClick={props.onCreate}><Plus size={16} /> Create world</button></div>
    {props.job && props.job.status !== "completed" && <GenerationPanel job={props.job} worldName={props.jobWorld?.name ?? "New world"} onRetry={props.onRetry} onOpenSettings={props.onOpenSettings} />}
    {props.job && props.job.status === "completed" && <div className="generation-complete"><CheckCircle2 size={19} /><div><strong>{props.jobWorld?.name ?? "Your world"} is ready</strong><span>Generation finished and the world is saved.</span></div><span className="complete-percent">100%</span></div>}
    {props.worlds.length === 0 ? <div className="empty-state"><Globe2 size={28} /><h3>No worlds yet</h3><p>Describe a setting and InstaChat will build its first cast of characters.</p><button className="secondary-button" onClick={props.onCreate}>Create your first world</button></div> :
      <div className="world-list">{props.worlds.map(world => <div className="world-row" key={world.id}>
        <div className="world-symbol"><Globe2 size={20} /></div>
        <div className="world-info"><strong>{world.name}</strong><p>{world.description}</p><span>{world.characterCount} characters · Day {world.dayNumber} · {world.currentTime}</span></div>
        <div className="world-row-actions"><button className="text-button" onClick={() => props.onManage(world)}>Manage <SettingsIcon size={14}/></button><button className="text-button" onClick={() => props.onOpen(world)}>Open <ArrowUpRight size={15} /></button></div>
      </div>)}</div>}
    {props.worldDetail && <div className="world-detail-strip"><div><span className="eyebrow">SELECTED WORLD</span><h2>{props.worldDetail.name}</h2><p>Day {props.worldDetail.dayNumber} · {props.worldDetail.currentDate} · {props.worldDetail.currentTime}</p></div>
      <div className="clock-actions"><button className="secondary-button" onClick={() => props.updateClock(props.worldDetail?.paused ? "resume" : "pause")}>{props.worldDetail.paused ? <Play size={15} /> : <Pause size={15} />}{props.worldDetail.paused ? "Resume clock" : "Pause clock"}</button><button className="secondary-button" onClick={() => props.updateClock("advance")}>Advance time</button></div>
    </div>}
  </div>;
}

function GenerationPanel({ job, worldName, onRetry, onOpenSettings }: { job: GenerationJob; worldName: string; onRetry: () => void; onOpenSettings: () => void }) {
  const [worldChars, setWorldChars] = useState<Character[]>([]);
  useEffect(() => {
    if (!job.worldId) return;
    void api<{ characters: Character[] }>("/worlds/" + job.worldId).then(v => setWorldChars(v.characters)).catch(() => undefined);
  }, [job.worldId, job.status]);
  const visible = worldChars.length ? worldChars.slice(0,5) : Array.from({length:4},(_,i)=>({id:"pending-"+i,name:"Creating character",avatarUrl:null} as Character));
  return <section className="generation-fullscreen" aria-live="polite">
    <div className="generation-focus">
      <div className="generation-image-stage">
        <AnimatePresence mode="wait">
          {visible.map((character,index)=><motion.div className="generation-character-image" key={character.id}
            initial={{opacity:0,scale:.92,y:10}} animate={{opacity:1,scale:1,y:0}} exit={{opacity:0,scale:.95,y:-8}}
            transition={{duration:.45,delay:index*.07}}>
            <Avatar src={character.avatarUrl} name={character.name} size="xl"/><span>{character.name}</span>
          </motion.div>)}
        </AnimatePresence>
      </div>
      <div className="generation-tool-feed">
        <span className="eyebrow">WORLD GENERATION</span><h2>{worldName}</h2>
        <p>{job.status==="blocked"?"Your world is saved. Connect an AI provider to continue.":job.status==="failed"?"Generation stopped. Your saved world data is safe.":job.status==="completed"?"Your world is ready.":"Researching, creating characters and establishing the world."}</p>
        <div className="generation-tasks">{job.tasks.map(task=><div className={"generation-task "+task.status} key={task.id}>
          {task.status==="completed"?<Check size={15}/>:task.status==="running"?<LoaderCircle size={15} className="spin"/>:task.status==="failed"?<AlertCircle size={15}/>:<Circle size={13}/>}
          <span>{task.label}</span>{task.status==="failed"&&<small>{task.error}</small>}
        </div>)}</div>
        <div className="progress-track"><span style={{width:job.progress+"%"}}/></div>
        <div className="progress-meta"><strong>{job.progress}%</strong><span>{job.status==="running"?"Working":job.status==="queued"?"Queued":job.status}</span></div>
        {job.error&&<div className="job-error">{job.error}</div>}
        {job.status==="blocked"&&<button className="primary-button" onClick={onOpenSettings}><KeyRound size={15}/> Configure AI provider</button>}
        {["blocked","failed"].includes(job.status)&&<button className="secondary-button" onClick={onRetry}><RefreshCw size={15}/> Retry generation</button>}
      </div>
    </div>
  </section>;
}

function CharactersPage({ characters, onAdd, onMessage, onAvatar }: {
  characters:Character[];onAdd:()=>void;onMessage:(id:string,title:string)=>void;
  onAvatar:(id:string,event:ChangeEvent<HTMLInputElement>)=>void;
}) {
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">YOUR CAST</span><h1>Character library</h1><p>Reusable identities with their own profiles and personality foundations.</p></div><button className="primary-button" onClick={onAdd}><Plus size={16} /> Create character</button></div>
    {characters.length === 0 ? <div className="empty-state"><Users size={28} /><h3>Your library is empty</h3><p>Generate characters as part of a world or add one yourself.</p><button className="secondary-button" onClick={onAdd}>Create a character</button></div> :
      <div className="character-list">{characters.map(c => <div className="character-row" key={c.id}>
        <Avatar src={c.avatarUrl} name={c.name} size="lg" />
        <div className="character-info"><strong>{c.name}</strong><span>@{c.username} · {c.worldCount} worlds</span><p>{c.bio || c.personality.description || "No biography added yet."}</p>
          {c.personality.traits?.length ? <div className="trait-list">{c.personality.traits.slice(0, 4).map(t => <span key={t}>{t}</span>)}</div> : null}</div>
        <div className="character-row-actions"><label className="secondary-button upload-action">Upload avatar<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event=>onAvatar(c.id,event)}/></label><button className="secondary-button" onClick={() => onMessage(c.id, c.name)}><MessageCircle size={15} /> Message</button></div>
      </div>)}</div>}
  </div>;
}

function MessagesPage({ conversations, activeId, onSelect, messages, draft, setDraft, onSend, onShareAccount, onError, isGodfatherConversation, characters, onStart, onOpenShared }: {
  conversations: Conversation[]; activeId: string | null; onSelect: (id: string) => void; messages: Message[];
  draft: string; setDraft: (v: string) => void; onSend: (e: FormEvent) => void;
  onShareAccount:(type:"profile"|"character",id:string,note:string)=>Promise<void>;onError:(message:string)=>void;isGodfatherConversation:boolean;
  characters: Character[]; onStart: (id: string, title: string) => void; onOpenShared: (type: string, id: string) => void;
}) {
  const [mentionResults,setMentionResults]=useState<Array<{id:string;type:"profile"|"character";name:string;username:string;avatarUrl:string|null;subtitle:string}>>([]);
  const [mentionQuery,setMentionQuery]=useState<string|null>(null);
  const [selectedMention,setSelectedMention]=useState<{id:string;type:"profile"|"character";username:string;name:string}|null>(null);
  const [searching,setSearching]=useState(false);
  const composerRef=useRef<HTMLInputElement|null>(null);
  useEffect(()=>{
    const match=draft.match(/(?:^|\s)@([a-zA-Z0-9_.]{0,30})$/);
    if(!match||selectedMention){setMentionQuery(null);setMentionResults([]);return;}
    const query=match[1]??"";
    setMentionQuery(query);
    if(query.length<1){setMentionResults(characters.slice(0,6).map(ch=>({id:ch.id,type:"character" as const,name:ch.name,username:ch.username,avatarUrl:ch.avatarUrl,subtitle:"Character"})));return;}
    let alive=true;
    const timeout=window.setTimeout(()=>{
      setSearching(true);
      void api<{users:Array<Record<string,unknown>>;characters:Array<Record<string,unknown>>}>("/search?q="+encodeURIComponent(query))
        .then(result=>{
          if(!alive)return;
          const values=[
            ...(!isGodfatherConversation?result.users.map(item=>({id:String(item.id),type:"profile" as const,name:String(item.displayName||item.username),username:String(item.username),avatarUrl:item.avatarUrl?String(item.avatarUrl):null,subtitle:"Account"})):[]),
            ...result.characters.map(item=>({id:String(item.id),type:"character" as const,name:String(item.name||item.username),username:String(item.username),avatarUrl:item.avatarUrl?String(item.avatarUrl):null,subtitle:String(item.role==="stranger"?"Stranger":"Character")}))
          ];
          setMentionResults(values.slice(0,8));
        }).catch(()=>{if(alive)setMentionResults([]);})
        .finally(()=>{if(alive)setSearching(false);});
    },170);
    return()=>{alive=false;window.clearTimeout(timeout);};
  },[draft,selectedMention,characters,isGodfatherConversation]);
  function chooseMention(item:{id:string;type:"profile"|"character";name:string;username:string}) {
    const next=draft.replace(/(?:^|\s)@([a-zA-Z0-9_.]{0,30})$/,(match)=>match.slice(0,match.lastIndexOf("@"))+"@"+item.username+" ");
    setDraft(next);
    setSelectedMention(item);
    setMentionQuery(null);setMentionResults([]);
    window.setTimeout(()=>composerRef.current?.focus(),0);
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(!draft.trim())return;
    if(selectedMention){
      try{
        await onShareAccount(selectedMention.type,selectedMention.id,draft.trim());
        setDraft("");setSelectedMention(null);
      }catch(error){onError(error instanceof Error?error.message:"Could not share this account.");}
      return;
    }
    onSend(event);
  }
  const active=conversations.find(c=>c.id===activeId);
  return <div className="messages-layout">
    <aside className="conversation-sidebar">
      <div className="messages-title"><h1>Messages</h1><button className="icon-button" title="New message" onClick={()=>{const first=characters[0];if(first)onStart(first.id,first.name);}}><PlusCircle size={20}/></button></div>
      <div className="conversation-search"><Search size={16}/><span>Search messages</span></div>
      {conversations.map(conversation=><button className={"conversation-row"+(activeId===conversation.id?" active":"")} key={conversation.id} onClick={()=>onSelect(conversation.id)}>
        <Avatar name={conversation.title||conversation.lastMessage||"Conversation"}/>
        <span className="conversation-copy"><strong>{conversation.title||"Conversation"}</strong><small>{conversation.lastMessage||"No messages yet"}</small></span>
        <span className="conversation-time">{conversation.lastMessageAt?timeAgo(conversation.lastMessageAt):""}</span>
      </button>)}
      {characters.length>0&&<div className="start-message"><span className="eyebrow">START A CHAT</span>{characters.slice(0,7).map(character=><button key={character.id} onClick={()=>onStart(character.id,character.name)}><Avatar name={character.name} src={character.avatarUrl} size="sm"/><span>{character.name}</span><Plus size={15}/></button>)}</div>}
    </aside>
    <section className="conversation-view">
      {activeId?<>
        <header className="conversation-header">
          <Avatar name={active?.title||"Conversation"}/>
          <div><strong>{active?.title||"Conversation"}</strong><span>{active?.kind==="group"?"Group conversation":"Direct conversation"}</span></div>
          <div className="conversation-header-actions"><button className="icon-button" title="Conversation details"><UserRound size={19}/></button></div>
        </header>
        <div className="message-history">
          {messages.length===0&&<div className="empty-messages"><MessagesSquare size={32}/><strong>Start a conversation</strong><span>Send a message or share an account with @.</span></div>}
          {messages.map(message=><div className={"message-line "+(message.senderType==="user"?"outgoing":"incoming")} key={message.id}>
            {message.senderType!=="user"&&<Avatar name={message.displayName||message.username||"Character"} src={message.avatarUrl} size="sm"/>}
            <div className="message-bubble">
              {message.sharedType==="profile"&&<button className="shared-message-card" onClick={()=>onOpenShared("profile",message.sharedId!)}>
                <span className="shared-message-icon"><UserRound size={17}/></span>
                <span><strong>Shared account</strong><small>Open the original profile</small></span><ArrowUpRight size={16}/>
              </button>}
              {message.sharedType==="character"&&<button className="shared-message-card" onClick={()=>onOpenShared("character",message.sharedId!)}>
                <span className="shared-message-icon"><Users size={17}/></span>
                <span><strong>Shared character</strong><small>Open character conversation</small></span><ArrowUpRight size={16}/>
              </button>}
              {message.sharedType==="character_target"&&<button className="shared-message-card character-target-card" onClick={()=>onOpenShared("character",message.sharedId!)}>
                <span className="shared-message-icon"><Target size={17}/></span>
                <span><strong>Godfather target</strong><small>Selected fictional account · @{message.sharedId}</small></span><ArrowUpRight size={16}/>
              </button>}
              {message.sharedType==="post"&&<button className="shared-message-card" onClick={()=>onOpenShared("post",message.sharedId!)}>
                <span className="shared-message-icon"><MessageSquareText size={17}/></span>
                <span><strong>Shared post</strong><small>Open the original post and comments</small></span><ArrowUpRight size={16}/>
              </button>}
              {message.content&&<p>{message.content}</p>}
              <span>{timeAgo(message.createdAt)}</span>
            </div>
          </div>)}
        </div>
        <form className="message-composer-wrap" onSubmit={submit}>
          {selectedMention&&<div className="mention-attachment"><Avatar name={selectedMention.name} size="sm"/><span>{isGodfatherConversation?"Targeting":"Sharing"} <strong>@{selectedMention.username}</strong></span><button type="button" onClick={()=>setSelectedMention(null)} aria-label="Remove account"><X size={14}/></button></div>}
          {mentionQuery!==null&&<div className="mention-suggestions">
            <div className="mention-suggestions-title">{mentionQuery?"Matching accounts":"Suggested characters"}</div>
            {mentionResults.map(item=><button type="button" key={item.type+":"+item.id} onClick={()=>chooseMention(item)}>
              <Avatar name={item.name} src={item.avatarUrl} size="sm"/><span><strong>{item.name}</strong><small>@{item.username} · {item.subtitle}</small></span><ArrowUpRight size={14}/>
            </button>)}
            {searching&&<p>Searching accounts…</p>}
            {!searching&&!mentionResults.length&&<p>No matching accounts or characters.</p>}
          </div>}
          <div className="message-composer">
            <button type="button" className="composer-mention-button" title="Mention an account" onClick={()=>{setDraft(draft+(draft.endsWith(" ")||!draft?"":" ")+"@");composerRef.current?.focus();}}>@</button>
            <input ref={composerRef} value={draft} onChange={event=>{setDraft(event.target.value);if(selectedMention&&!event.target.value.includes("@"+selectedMention.username))setSelectedMention(null);}} maxLength={4000} placeholder={isGodfatherConversation?"Message Godfather… Use @ to target a character":"Message… Use @ to share an account"}/>
            <button className="primary-button" disabled={!draft.trim()}><Send size={17}/></button>
          </div>
        </form>
      </>:<div className="message-placeholder"><MessagesSquare size={34}/><h3>Your messages</h3><p>Choose a conversation or start a new one with a character.</p><div className="message-placeholder-tip">Tip: type <strong>@</strong> in any message to share an account.</div></div>}
    </section>
  </div>;
}

function SearchPage({ value, setValue, onSearch, results, onMessage, onFollow, onOpenPost, onOpenProfile }: {
  value: string; setValue: (v: string) => void; onSearch: (e?: FormEvent) => void;
  results: Record<string, unknown[]>; onMessage: (id: string, name: string) => void; onFollow: (id: string) => void;
  onOpenPost: (id: string) => void; onOpenProfile: (id: string) => void;
}) {
  return <div className="narrow-page"><span className="eyebrow">DISCOVER</span><h1>Search</h1>
    <form className="search-form" onSubmit={onSearch}><Search size={18} /><input value={value} onChange={e => setValue(e.target.value)} placeholder="Search people, characters, worlds or posts" autoFocus /><button className="primary-button">Search</button></form>
    {Object.entries(results).map(([kind, list]) => <section className="search-results" key={kind}><h3>{kind}</h3>
      {list.map((item, index) => {
        const row = item as Record<string, unknown>;
        return <div className="search-result" key={String(row.id ?? index)}>
          <div><strong>{String(row.displayName ?? row.name ?? row.username ?? row.content ?? "Result")}</strong><span>{String(row.description ?? row.bio ?? row.username ?? "")}</span></div>
          {kind === "characters" && <button className="text-button" onClick={() => onMessage(String(row.id), String(row.name))}>Message</button>}
          {kind === "users" && <div className="search-result-actions"><button className="text-button" onClick={() => onOpenProfile(String(row.id))}>View profile</button><button className="secondary-button" onClick={() => onFollow(String(row.id))}>{row.following ? "Following" : "Follow"}</button></div>}
          {kind === "posts" && <button className="secondary-button" onClick={() => onOpenPost(String(row.id))}>Open post <ArrowUpRight size={14}/></button>}
        </div>;
      })}
      {list.length === 0 && <p className="muted small">No matches yet.</p>}
    </section>)}
  </div>;
}

function ExplorePage({ onSearch, onWorlds, onCharacters }: { onSearch: () => void; onWorlds: () => void; onCharacters: () => void }) {
  return <div className="wide-page"><span className="eyebrow">DISCOVER SOMETHING NEW</span><h1>Explore</h1><p className="muted">Find people, characters and worlds to bring into your social universe.</p>
    <div className="explore-links"><button onClick={onSearch}><Search size={22} /><strong>Search the network</strong><span>Look up accounts, posts and saved characters.</span></button>
      <button onClick={onWorlds}><Globe2 size={22} /><strong>Discover your worlds</strong><span>Open your persistent social settings.</span></button>
      <button onClick={onCharacters}><Users size={22} /><strong>Character library</strong><span>Browse and reuse your cast.</span></button></div>
  </div>;
}

function NotificationsPage({onOpen,notify}:{
  onOpen:(item:Record<string,unknown>)=>void;notify:(message:string)=>void;
}) {
  const [items,setItems]=useState<Array<Record<string,unknown>>>([]);
  const [invites,setInvites]=useState<Array<Record<string,unknown>>>([]);
  const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{
    const [n,i]=await Promise.all([api<{notifications:Array<Record<string,unknown>>}>("/notifications"),api<{invites:Array<Record<string,unknown>>}>("/world-invites")]);
    setItems(n.notifications);setInvites(i.invites);
  },[]);
  useEffect(()=>{void load().catch(error=>notify(error instanceof Error?error.message:"Could not load notifications."));},[load,notify]);
  async function respond(id:string,accept:boolean){
    setBusy(true);
    try{await post("/world-invites/"+id+"/respond",{accept});await load();notify(accept?"World invitation accepted.":"Invitation declined.");}
    catch(err){notify(err instanceof Error?err.message:"Could not update invitation.");}
    finally{setBusy(false);}
  }
  async function markRead(){
    try{await post("/notifications/read",{});await load();}
    catch(err){notify(err instanceof Error?err.message:"Could not mark notifications as read.");}
  }
  return <div className="narrow-page notifications-page">
    <div className="page-heading"><div><span className="eyebrow">YOUR ACTIVITY</span><h1>Notifications</h1><p>Likes, comments, follows and messages from your social world.</p></div><button className="text-button" onClick={()=>void markRead()}>Mark all as read</button></div>
    {invites.length>0&&<section className="invite-list"><h3>World invitations</h3>{invites.map(invite=><div className="invite-row" key={String(invite.id)}>
      <span className="notification-avatar"><Globe2 size={18}/></span><div><strong>{String(invite.worldName)}</strong><span>Invited by @{String(invite.invitedBy)}</span></div>
      <button className="secondary-button" disabled={busy} onClick={()=>void respond(String(invite.id),false)}>Decline</button><button className="primary-button" disabled={busy} onClick={()=>void respond(String(invite.id),true)}>Accept</button>
    </div>)}</section>}
    {items.length===0&&invites.length===0?<div className="empty-state"><Bell size={26}/><h3>You're all caught up</h3><p>When people follow, like, comment or message you, you'll see it here.</p></div>:
      <div className="notification-list">{items.map(item=><button className={"notification-row"+(item.readAt?" read":" unread")} key={String(item.id)} onClick={()=>onOpen(item)}>
        {item.avatarUrl?<Avatar src={String(item.avatarUrl)} name={String(item.displayName||item.username||"User")} size="md"/>:<span className="notification-avatar"><Bell size={17}/></span>}
        <span className="notification-copy"><strong>{String(item.message)}</strong><small>{item.username?"@"+String(item.username)+" · ":""}{timeAgo(String(item.createdAt))}</small></span>
        {item.kind==="post_like"||item.kind==="post_comment"?<span className="notification-type"><Heart size={17}/></span>:item.kind==="character_dm"?<span className="notification-type"><MessageCircle size={17}/></span>:<ArrowUpRight size={16}/>}
        {!item.readAt&&<span className="notification-unread-dot"/>}
      </button>)}</div>}
  </div>;
}

function ProfilePage({user,posts,onEdit,onOpenPost,onOpenList,onInsights}:{
  user:User;posts:PostItem[];onEdit:()=>void;onOpenPost:(id:string)=>void;onOpenList:(kind:"followers"|"following")=>void;onInsights:()=>void;
}) {
  const [profilePosts,setProfilePosts]=useState<PostItem[]>(posts.filter(item=>item.ownerId===user.id));
  const [counts,setCounts]=useState({followerCount:0,followingCount:0,postCount:0});
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;
    void api<{user:{followerCount:number;followingCount:number;postCount:number};posts:PostItem[]}>("/users/"+user.id)
      .then(result=>{
        if(!alive)return;
        setCounts({followerCount:result.user.followerCount??0,followingCount:result.user.followingCount??0,postCount:result.user.postCount??result.posts.length});
        setProfilePosts(result.posts);
      })
      .catch(()=>{if(alive)setProfilePosts(posts.filter(item=>item.ownerId===user.id));})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[user.id,posts]);
  return <div className="profile-page">
    <div className="profile-header"><Avatar src={user.avatar_url} name={user.display_name} size="xl"/>
      <div className="profile-main">
        <div className="profile-name-row"><h1>{user.username}</h1><button className="secondary-button" onClick={onEdit}>Edit profile</button><button className="secondary-button" onClick={onInsights}><BarChart3 size={14}/> Insights</button></div>
        <div className="profile-stats"><span><strong>{counts.postCount}</strong> posts</span>
          <button onClick={()=>onOpenList("followers")}><strong>{counts.followerCount}</strong> followers</button>
          <button onClick={()=>onOpenList("following")}><strong>{counts.followingCount}</strong> following</button>
        </div>
        <strong>{user.display_name}</strong><p>{user.bio||"Share a little about yourself."}</p>
      </div>
    </div>
    <div className="profile-tabs"><span className="selected"><span className="profile-grid-icon">▦</span> POSTS</span><span>REPLIES</span></div>
    {loading?<div className="post-detail-loading"><LoaderCircle size={20} className="spin"/> Loading your posts…</div>:
      profilePosts.length===0?<div className="empty-state"><MessageSquareText size={25}/><h3>No posts yet</h3><p>Your posts will be collected here.</p></div>:
      <div className="profile-post-grid">{profilePosts.map(item=><button className="profile-post-tile" key={item.id} onClick={()=>onOpenPost(item.id)}>
        <span>{item.content}</span><small>{Boolean(item.hacked)&&<span className="hacked-badge">HACKED</span>}<Heart size={13}/>{item.likeCount}<MessageCircle size={13}/>{item.commentCount}</small>
      </button>)}</div>}
  </div>;
}

function FollowerListModal({userId,kind,onClose,onOpenProfile,onFollow}:{
  userId:string;kind:"followers"|"following";onClose:()=>void;onOpenProfile:(id:string)=>void;onFollow:(id:string)=>void;
}) {
  const [users,setUsers]=useState<Array<Record<string,unknown>>>([]);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;
    void api<{users:Array<Record<string,unknown>>}>("/users/"+userId+"/"+kind)
      .then(result=>{if(alive)setUsers(result.users);})
      .catch(()=>{if(alive)setUsers([]);})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[userId,kind]);
  return <Modal title={kind==="followers"?"Followers":"Following"} onClose={onClose}>
    <div className="follower-modal-list">
      {loading?<div className="post-detail-loading"><LoaderCircle size={20} className="spin"/> Loading people…</div>:
        users.length?users.map(person=><div className="follower-modal-row" key={String(person.id)}>
          <button className="follower-person" onClick={()=>onOpenProfile(String(person.id))}><Avatar name={String(person.displayName||person.username)} src={person.avatarUrl?String(person.avatarUrl):null}/><span><strong>{String(person.username)}</strong><small>{String(person.displayName||"")}</small></span></button>
          <button className="secondary-button" onClick={()=>onFollow(String(person.id))}>{person.following?"Following":"Follow"}</button>
        </div>):<p className="muted small">No {kind} yet.</p>}
    </div>
  </Modal>;
}

function PostAnalyticsModal({postId,tab,onTab,onClose}:{
  postId:string;tab:"likes"|"views";onTab:(tab:"likes"|"views")=>void;onClose:()=>void;
}) {
  const [rows,setRows]=useState<Array<Record<string,unknown>>>([]);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;setLoading(true);
    void api<{likes?:Array<Record<string,unknown>>;views?:Array<Record<string,unknown>>}>("/posts/"+postId+"/"+tab)
      .then(result=>{if(alive)setRows(tab==="likes"?(result.likes??[]):(result.views??[]));})
      .catch(()=>{if(alive)setRows([]);})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[postId,tab]);
  return <Modal title="Post insights" onClose={onClose}>
    <div className="analytics-modal">
      <div className="analytics-tabs"><button className={tab==="likes"?"active":""} onClick={()=>onTab("likes")}>Likes</button><button className={tab==="views"?"active":""} onClick={()=>onTab("views")}>Viewed by</button></div>
      {loading?<div className="post-detail-loading"><LoaderCircle size={20} className="spin"/> Loading activity…</div>:
        rows.length?<div className="analytics-people">{rows.map((person,index)=><div className="analytics-person" key={String(person.actorType??person.viewerType)+":"+String(person.id)+":"+index}>
          <Avatar name={String(person.displayName||person.username||"Account")} src={person.avatarUrl?String(person.avatarUrl):null} size="sm"/>
          <span><strong>@{String(person.username??"unknown")}</strong><small>{String(person.displayName??"")}{person.role==="main"?" · Main character":person.role==="stranger"?" · Stranger":""}</small></span>
          <small className="analytics-person-kind">{person.actorType==="character"||person.viewerType==="character"?"Character":"Account"}</small>
        </div>)}</div>:<div className="empty-state"><Eye size={23}/><h3>No {tab==="likes"?"likes":"views"} yet</h3><p>When someone interacts with this post, they will appear here.</p></div>}
    </div>
  </Modal>;
}

function StoryAnalyticsModal({storyId,onClose}: {storyId:string;onClose:()=>void}) {
  const [data,setData]=useState<{views:Array<Record<string,unknown>>;reactions:Array<Record<string,unknown>>}|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;
    void api<{views:Array<Record<string,unknown>>;reactions:Array<Record<string,unknown>>}>("/stories/"+storyId+"/analytics")
      .then(result=>{if(alive)setData(result);})
      .catch(()=>{if(alive)setData({views:[],reactions:[]});})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[storyId]);
  return <Modal title="Story insights" onClose={onClose}>
    {loading?<div className="post-detail-loading"><LoaderCircle size={20} className="spin"/> Loading story insights…</div>:<div className="analytics-modal">
      <div className="analytics-summary-row"><div><strong>{data?.views.length??0}</strong><small>Views</small></div><div><strong>{data?.reactions.length??0}</strong><small>Reactions</small></div></div>
      <h3>Viewers</h3>
      {data?.views.length?data.views.map((person,index)=><div className="analytics-person" key={String(person.viewerType)+":"+String(person.id)+":"+index}>
        <Avatar name={String(person.displayName||person.username||"Account")} src={person.avatarUrl?String(person.avatarUrl):null} size="sm"/>
        <span><strong>@{String(person.username??"unknown")}</strong><small>{String(person.displayName??"")}{person.role==="main"?" · Main character":person.role==="stranger"?" · Stranger":""}</small></span>
      </div>):<p className="muted small">No viewers recorded yet.</p>}
      <h3>Reactions</h3>
      {data?.reactions.length?data.reactions.map((item,index)=><div className="analytics-person" key={String(item.username)+":"+index}>
        <span className="notification-avatar"><Heart size={16}/></span><span><strong>@{String(item.username??"unknown")} · {String(item.reaction)}</strong><small>{String(item.displayName??"")}</small></span>
      </div>):<p className="muted small">No reactions yet.</p>}
    </div>}
  </Modal>;
}

function ProfileInsightsModal({userId,onClose}:{userId:string;onClose:()=>void}) {
  const [data,setData]=useState<{summary:Record<string,number>;posts:Array<Record<string,unknown>>;stories:Array<Record<string,unknown>>;profileVisitors:Array<Record<string,unknown>>}|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;
    void api<{summary:Record<string,number>;posts:Array<Record<string,unknown>>;stories:Array<Record<string,unknown>>;profileVisitors:Array<Record<string,unknown>>}>("/users/"+userId+"/insights")
      .then(result=>{if(alive)setData(result);})
      .catch(()=>{if(alive)setData(null);})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[userId]);
  return <Modal title="Your insights" onClose={onClose}>
    {loading?<div className="post-detail-loading"><LoaderCircle size={20} className="spin"/> Preparing analytics…</div>:!data?<p className="muted small">Insights are unavailable.</p>:<div className="analytics-modal">
      <div className="analytics-summary-grid">
        <div><strong>{data.summary.posts??0}</strong><small>Posts</small></div>
        <div><strong>{data.summary.likes??0}</strong><small>Likes</small></div>
        <div><strong>{data.summary.comments??0}</strong><small>Comments</small></div>
        <div><strong>{data.summary.postViews??0}</strong><small>Post views</small></div>
        <div><strong>{data.summary.profileVisits??0}</strong><small>Profile visits</small></div>
      </div>
      <h3>Profile visitors</h3>
      {data.profileVisitors?.length?data.profileVisitors.slice(0,30).map((person,index)=><div className="analytics-person" key={String(person.viewerType)+":"+String(person.id)+":"+index}>
        <Avatar name={String(person.displayName??person.username??"Account")} src={person.avatarUrl?String(person.avatarUrl):null} size="sm"/>
        <span><strong>@{String(person.username??"unknown")}</strong><small>{String(person.displayName??"")}{person.role==="main"?" · Main character":person.role==="stranger"?" · Stranger":""}{person.worldName?" · "+String(person.worldName):""}</small></span>
        <small className="analytics-person-kind">{person.viewerType==="character"?"Character":"Account"}</small>
      </div>):<p className="muted small">No profile visitors recorded yet.</p>}
      <h3>Post performance</h3>
      {data.posts.length?data.posts.slice(0,12).map(item=><div className="insight-list-row" key={String(item.id)}>
        <span>{String(item.content??"").slice(0,88)||"Image post"}</span>
        <small><Heart size={13}/>{String(item.likes??0)} <MessageCircle size={13}/>{String(item.comments??0)} <Eye size={13}/>{String(item.views??0)}</small>
      </div>):<p className="muted small">No posts to analyse yet.</p>}
      <h3>Story performance</h3>
      {data.stories.length?data.stories.slice(0,12).map(item=><div className="insight-list-row" key={String(item.id)}>
        <span>{String(item.content??"").slice(0,88)}</span><small><Eye size={13}/>{String(item.views??0)} <Heart size={13}/>{String(item.reactions??0)}</small>
      </div>):<p className="muted small">No stories to analyse yet.</p>}
      <p className="analytics-disclaimer">Analytics reflect activity recorded by InstaChat, including simulated character activity in your active worlds.</p>
    </div>}
  </Modal>;
}

function SettingsPage({ providers, catalog, usage, onSaved, onDeleted }: {
  providers: Provider[]; catalog: ProviderOption[]; usage: Array<Record<string, unknown>>;
  onSaved: () => Promise<void>; onDeleted: () => Promise<void>;
}) {
  const [providerId, setProviderId] = useState("deepseek");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("deepseek-flash");
  const [label, setLabel] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<"ok" | "error" | "neutral">("neutral");
  const [routing,setRouting] = useState<Record<string,{providerConfigId:string;model:string}>>({});
  const [routingLoading,setRoutingLoading] = useState(false);
  const [routingStatus,setRoutingStatus] = useState("");
  const routingTasks=[
    {id:"chat",label:"Character messages"},
    {id:"social_decision",label:"Social decisions"},
    {id:"comment",label:"Comments and replies"},
    {id:"post",label:"Character posts"},
    {id:"story",label:"Stories"},
    {id:"memory",label:"Memory summaries"},
    {id:"world_generation",label:"World generation"},
    {id:"character_research",label:"Character research"},
    {id:"personality_generation",label:"Personality creation"},
    {id:"relationship_reasoning",label:"Relationship reasoning"},
    {id:"image_verification",label:"Image verification"},
    {id:"structured_output",label:"Structured output"}
  ];
  const selected = catalog.find(item => item.id === providerId);
  const supportedModels = selected?.models ?? [];
  useEffect(()=>{
    let alive=true;
    setRoutingLoading(true);
    void api<{routes:Array<{task:string;providerConfigId:string|null;model:string|null}>}>("/settings/ai/routing")
      .then(result=>{
        if(!alive)return;
        const next:Record<string,{providerConfigId:string;model:string}>={};
        for(const route of result.routes) next[route.task]={providerConfigId:route.providerConfigId??"",model:route.model??""};
        setRouting(next);
      }).catch(err=>{if(alive)setRoutingStatus(err instanceof Error?err.message:"Could not load model routing.");})
      .finally(()=>{if(alive)setRoutingLoading(false);});
    return()=>{alive=false;};
  },[]);
  async function saveRouting(){
    setRoutingLoading(true);setRoutingStatus("");
    try{
      const routes=routingTasks.map(task=>({
        task:task.id,
        providerConfigId:routing[task.id]?.providerConfigId||null,
        model:routing[task.id]?.model.trim()||null
      })).filter(route=>route.providerConfigId||route.model);
      await post("/settings/ai/routing",{routes});
      setRoutingStatus("Task routing saved. New AI requests will use these provider and model overrides.");
    }catch(err){setRoutingStatus(err instanceof Error?err.message:"Could not save model routing.");}
    finally{setRoutingLoading(false);}
  }
  useEffect(() => {
    if (providerId === "deepseek") setModel("deepseek-flash");
    else if (providerId === "openai") setModel("gpt-4o-mini");
    else setModel("");
    setStatus("");
  }, [providerId]);
  async function test(event: FormEvent) {
    event.preventDefault(); setTesting(true); setStatus("Testing a real request to the selected provider..."); setStatusKind("neutral");
    try {
      const result = await post<{ latencyMs: number; model: string }>("/settings/ai/providers/test", {
        providerId, apiKey, baseUrl: baseUrl || undefined, model, label: label || undefined
      });
      setStatus("Connected to " + result.model + " in " + result.latencyMs + " ms.");
      setStatusKind("ok");
    } catch (err) { setStatus(err instanceof Error ? err.message : "Connection test failed."); setStatusKind("error"); }
    finally { setTesting(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setSaving(true); setStatus("");
    try {
      await post("/settings/ai/providers", { providerId, apiKey, baseUrl: baseUrl || undefined, model, label: label || undefined, makeDefault: true });
      setApiKey(""); await onSaved(); setStatus("Provider saved and selected as the default."); setStatusKind("ok");
    } catch (err) { setStatus(err instanceof Error ? err.message : "Could not save provider."); setStatusKind("error"); }
    finally { setSaving(false); }
  }
  async function remove(id: string) {
    try { await api("/settings/ai/providers/" + id, { method: "DELETE" }); await onDeleted(); }
    catch (err) { setStatus(err instanceof Error ? err.message : "Could not remove provider."); setStatusKind("error"); }
  }
  return <div className="settings-page">
    <div className="settings-heading"><span className="eyebrow">PREFERENCES</span><h1>Settings</h1><p>Configure your account and the intelligence behind your worlds.</p></div>
    <div className="settings-body">
      <aside className="settings-nav"><button className="active"><Sparkles size={16} /> AI & API</button><button disabled><ShieldCheck size={16} /> Privacy</button><button disabled><Bell size={16} /> Notifications</button><button disabled><SlidersHorizontal size={16} /> Simulation</button></aside>
      <section className="settings-content">
        <div className="settings-section-title"><div className="settings-icon"><KeyRound size={18} /></div><div><h2>AI provider</h2><p>Bring your own key. Credentials are encrypted on the server and never returned to this screen.</p></div></div>
        <form className="provider-form" onSubmit={save}>
          <label>Provider<select value={providerId} onChange={e => setProviderId(e.target.value)}>{catalog.filter(item => item.supported).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Configuration name<input value={label} onChange={e => setLabel(e.target.value)} placeholder="My DeepSeek key" maxLength={80} /></label>
          {selected?.requiresBaseUrl && <label>HTTPS base URL<input type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" required /></label>}
          <label>API key<input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} autoComplete="off" placeholder="Paste your API key" required minLength={8} /></label>
          <label>Model<select value={model} onChange={e => setModel(e.target.value)} required>
            {supportedModels.length ? supportedModels.map(item => <option key={item.id} value={item.id}>{item.label}{item.supportsVision ? " · vision" : ""}</option>) :
              providerId === "openai" ? <><option value="gpt-4o-mini">gpt-4o-mini</option><option value="gpt-4o">gpt-4o</option></> : <option value={model}>Enter a model ID below</option>}
          </select></label>
          {providerId !== "deepseek" && <label>Model ID<input value={model} onChange={e => setModel(e.target.value)} placeholder="Provider model identifier" required /></label>}
          <div className="provider-actions"><button className="secondary-button" type="button" disabled={testing || !apiKey || !model} onClick={test}>{testing ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />} Test connection</button><button className="primary-button" disabled={saving || !apiKey || !model}>{saving ? <LoaderCircle size={15} className="spin" /> : null} Save and use</button></div>
          {status && <p className={"provider-status " + statusKind}>{status}</p>}
        </form>
        <div className="settings-divider" />
        <div className="section-subheading"><h3>Saved providers</h3><span>{providers.length} configured</span></div>
        {providers.length === 0 ? <p className="muted small">No personal provider is saved. The server-side DeepSeek environment key can still be used as a fallback.</p> :
          providers.map(item => <div className="saved-provider" key={item.id}><div className="provider-status-icon"><KeyRound size={17} /></div><div className="saved-provider-copy"><strong>{item.label}{item.isDefault ? <span className="default-chip">Default</span> : null}</strong><span>{item.providerId} · {item.model} · {item.maskedKey}</span></div><button className="icon-button danger-hover" title="Remove provider" onClick={() => void remove(item.id)}><X size={17} /></button></div>)}
        <div className="settings-divider" />
        <div className="section-subheading"><h3>Per-task model routing</h3><span>Optional overrides</span></div>
        <p className="muted small">Leave a row empty to use your default provider. Choose a saved provider to route only that task through it; a model override is optional.</p>
        <div className="routing-list">
          {routingTasks.map(task=><div className="routing-row" key={task.id}>
            <strong>{task.label}</strong>
            <select value={routing[task.id]?.providerConfigId??""} onChange={e=>setRouting(current=>({...current,[task.id]:{providerConfigId:e.target.value,model:current[task.id]?.model??""}}))}>
              <option value="">Default provider</option>
              {providers.map(item=><option key={item.id} value={item.id}>{item.label} · {item.model}</option>)}
            </select>
            <input value={routing[task.id]?.model??""} onChange={e=>setRouting(current=>({...current,[task.id]:{providerConfigId:current[task.id]?.providerConfigId??"",model:e.target.value}}))} placeholder="Model override (optional)"/>
          </div>)}
        </div>
        <button className="secondary-button" disabled={routingLoading} onClick={()=>void saveRouting()}>{routingLoading?"Saving…":"Save task routing"}</button>
        {routingStatus&&<p className="provider-status neutral">{routingStatus}</p>}
        <div className="settings-divider" />
        <div className="section-subheading"><h3>Recent model usage</h3><span>Successful requests</span></div>
        {usage.length === 0 ? <p className="muted small">Usage appears after the application makes an AI request.</p> :
          <div className="usage-list">{usage.map((item, i) => <div className="usage-row" key={i}><span>{String(item.task)}</span><strong>{String(item.model)}</strong><small>{String(item.requests)} requests · {String(item.durationMs)} ms</small></div>)}</div>}
        <p className="security-note"><ShieldCheck size={16} /> API keys are encrypted with AES-256-GCM using PROVIDER_ENCRYPTION_KEY. Set this server secret before saving a personal key. Never expose it in frontend configuration.</p>
      </section>
    </div>
  </div>;
}

type SharePostModalProps = {
  item:PostItem;conversations:Conversation[];characters:Character[];
  onClose:()=>void;onSend:(recipient:ShareRecipient,note:string)=>Promise<void>;onSent:()=>Promise<void>;onCopyLink:()=>Promise<void>;
};
function SharePostModal({item,conversations,characters,onClose,onSend,onSent,onCopyLink}:SharePostModalProps) {
  const [selected,setSelected]=useState<ShareRecipient[]>([]);
  const [note,setNote]=useState("");
  const [query,setQuery]=useState("");
  const [results,setResults]=useState<ShareRecipient[]>([]);
  const [searching,setSearching]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const recent:ShareRecipient[]=conversations.slice(0,8).map(c=>({
    key:"conversation:"+c.id,type:"conversation",id:c.id,name:c.title||"Conversation",
    subtitle:c.lastMessage||"Direct message"
  }));
  const cast:ShareRecipient[]=characters.map(ch=>({
    key:"character:"+ch.id,type:"character",id:ch.id,name:ch.name,avatarUrl:ch.avatarUrl,
    subtitle:"@"+ch.username+" · Character"
  }));
  async function searchPeople(event:FormEvent) {
    event.preventDefault();
    if(!query.trim()){setResults([]);return;}
    setSearching(true);setError("");
    try{
      const found=await api<{users:Array<Record<string,unknown>>;characters:Array<Record<string,unknown>>}>("/search?q="+encodeURIComponent(query.trim()));
      const mapped:ShareRecipient[]=[
        ...found.users.map(value=>({key:"user:"+String(value.id),type:"user" as const,id:String(value.id),name:String(value.displayName||value.username||"Account"),avatarUrl:value.avatarUrl?String(value.avatarUrl):null,subtitle:"@"+String(value.username||"") })),
        ...found.characters.map(value=>({key:"character:"+String(value.id),type:"character" as const,id:String(value.id),name:String(value.name||value.username||"Character"),avatarUrl:value.avatarUrl?String(value.avatarUrl):null,subtitle:"@"+String(value.username||"")+" · Character"}))
      ];
      setResults(mapped);
      if(!mapped.length)setError("No matching accounts or characters.");
    }catch(err){setError(err instanceof Error?err.message:"Could not search recipients.");}
    finally{setSearching(false);}
  }
  function toggle(recipient:ShareRecipient) {
    setSelected(current=>current.some(item=>item.key===recipient.key)
      ?current.filter(item=>item.key!==recipient.key):[...current,recipient]);
  }
  async function send() {
    if(!selected.length){setError("Choose at least one recipient.");return;}
    setBusy(true);setError("");
    try{
      for(const recipient of selected) await onSend(recipient,note);
      await onSent();
      onClose();
    }catch(err){setError(err instanceof Error?err.message:"One or more messages could not be sent.");}
    finally{setBusy(false);}
  }
  const visible=query.trim()?results:recent;
  return <Modal title="Share" onClose={busy?()=>undefined:onClose}>
    <div className="share-post-preview">
      <Avatar name={item.displayName} src={item.avatarUrl} size="md"/>
      <div><strong>@{item.username}</strong><p>{item.content}</p></div>
    </div>
    <form className="share-search" onSubmit={searchPeople}>
      <Search size={17}/><input value={query} onChange={event=>{setQuery(event.target.value);setResults([]);setError("");}} placeholder="Search people or characters"/>
      <button type="submit" disabled={searching} aria-label="Search recipients">{searching?<LoaderCircle size={16} className="spin"/>:<ArrowUpRight size={16}/>}</button>
    </form>
    <label className="share-note-label">Write a message <textarea value={note} onChange={event=>setNote(event.target.value)} rows={2} maxLength={1000} placeholder="Say something about this post..."/></label>
    <div className="share-recipient-heading"><strong>{query.trim()?"Search results":"Send to"}</strong><span>{selected.length} selected</span></div>
    <div className="share-recipient-list">
      {visible.map(recipient=><button type="button" className={"share-recipient"+(selected.some(value=>value.key===recipient.key)?" selected":"")} key={recipient.key} onClick={()=>toggle(recipient)}>
        <Avatar name={recipient.name} src={recipient.avatarUrl} size="md"/>
        <span className="share-recipient-copy"><strong>{recipient.name}</strong><small>{recipient.subtitle}</small></span>
        <span className="share-recipient-check">{selected.some(value=>value.key===recipient.key)?<Check size={15}/>:<Circle size={17}/>}</span>
      </button>)}
      {query.trim()&&visible.length===0&&!searching&&<p className="share-empty">Search for an account or a character to send this post.</p>}
      {!query.trim()&&visible.length===0&&cast.length===0&&<p className="share-empty">Your recent conversations and characters will appear here.</p>}
      {!query.trim()&&cast.length>0&&<div className="share-cast">
        <span className="eyebrow">YOUR CHARACTERS</span>
        {cast.slice(0,10).map(recipient=><button type="button" className={"share-recipient"+(selected.some(value=>value.key===recipient.key)?" selected":"")} key={recipient.key} onClick={()=>toggle(recipient)}>
          <Avatar name={recipient.name} src={recipient.avatarUrl} size="md"/>
          <span className="share-recipient-copy"><strong>{recipient.name}</strong><small>{recipient.subtitle}</small></span>
          <span className="share-recipient-check">{selected.some(value=>value.key===recipient.key)?<Check size={15}/>:<Circle size={17}/>}</span>
        </button>)}
      </div>}
    </div>
    {error&&<p className="share-error">{error}</p>}
    <div className="share-footer">
      <button type="button" className="secondary-button" disabled={busy} onClick={()=>void onCopyLink()}><ArrowUpRight size={15}/> Copy link</button>
      <button type="button" className="primary-button" disabled={busy||!selected.length} onClick={()=>void send()}>{busy?<LoaderCircle size={15} className="spin"/>:<Send size={15}/>} Send{selected.length>1?" ("+selected.length+")":""}</button>
    </div>
  </Modal>;
}

function PostDetailModal({postId,onClose,onShare,notify,onAnalytics}:{
  postId:string;onClose:()=>void;onShare:(item:PostItem)=>void;notify:(message:string)=>void;onAnalytics:(id:string,tab:"likes"|"views")=>void;
}) {
  const [detail,setDetail]=useState<{post:PostItem;comments:Comment[]}|null>(null);
  const [loading,setLoading]=useState(true);
  const [draft,setDraft]=useState("");
  const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{
    setLoading(true);
    try{const result=await api<{post:PostItem;comments:Comment[]}>("/posts/"+postId);setDetail(result);}
    catch(err){notify(err instanceof Error?err.message:"This post is unavailable.");setDetail(null);}
    finally{setLoading(false);}
  },[postId,notify]);
  useEffect(()=>{void load();},[load]);
  async function like() {
    if(!detail)return;
    try{
      const result=await post<{liked:boolean;likeCount:number}>("/posts/"+postId+"/like");
      setDetail(current=>current?{...current,post:{...current.post,liked:result.liked?1:0,likeCount:result.likeCount}}:current);
    }catch(err){notify(err instanceof Error?err.message:"Could not like this post.");}
  }
  async function comment(event:FormEvent) {
    event.preventDefault();if(!draft.trim())return;
    setBusy(true);
    try{await post("/posts/"+postId+"/comments",{content:draft.trim()});setDraft("");await load();}
    catch(err){notify(err instanceof Error?err.message:"Could not publish comment.");}
    finally{setBusy(false);}
  }
  return <Modal title="Post" onClose={onClose}>
    {loading&&!detail?<div className="post-detail-loading"><LoaderCircle size={22} className="spin"/> Loading post…</div>:detail&&<>
      <div className="post-detail-author"><Avatar src={detail.post.avatarUrl} name={detail.post.displayName}/><div><strong>@{detail.post.username}{Boolean(detail.post.hacked)&&<span className="hacked-badge"><ShieldCheck size={11}/> HACKED</span>}</strong><span>{detail.post.displayName} · {timeAgo(detail.post.createdAt)}</span></div></div>
      <p className="post-detail-copy">{detail.post.content}</p><PostMedia item={detail.post}/>
      <div className="post-detail-actions">
        <button className={detail.post.liked?"liked":""} onClick={()=>void like()}><Heart size={18} fill={detail.post.liked?"currentColor":"none"}/>{detail.post.likeCount}</button>
        <button onClick={()=>onAnalytics(detail.post.id,"likes")}>{detail.post.likeCount} likes</button>
        <button onClick={()=>onAnalytics(detail.post.id,"views")}><Eye size={17}/> Insights</button>
        <span><MessageCircle size={17}/>{detail.post.commentCount} comments</span>
        <button onClick={()=>onShare(detail.post)}><Send size={17}/> Share</button>
      </div>
      <div className="post-detail-comments">
        <strong>Comments</strong>
        {detail.comments.length?detail.comments.map(comment=><div className="post-detail-comment" key={comment.id}><b>@{comment.username}</b><span>{comment.content}</span></div>):<p className="muted small">No comments yet. Start the conversation.</p>}
      </div>
      <form className="post-detail-comment-form" onSubmit={comment}><input value={draft} onChange={event=>setDraft(event.target.value)} placeholder="Add a comment…" maxLength={1000}/><button className="primary-button" disabled={busy||!draft.trim()}>{busy?"Posting…":"Post"}</button></form>
    </>}
  </Modal>;
}

function ProfileDetailModal({userId,onClose,onOpenPost,onMessage}:{
  userId:string;onClose:()=>void;onOpenPost:(id:string)=>void;onMessage:(id:string,name:string)=>void;
}) {
  const [detail,setDetail]=useState<{user:{id:string;username:string;displayName:string;bio:string;avatarUrl:string|null;following:boolean;postCount:number};posts:PostItem[]}|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let alive=true;
    void api<{user:{id:string;username:string;displayName:string;bio:string;avatarUrl:string|null;following:boolean;postCount:number};posts:PostItem[]}>("/users/"+userId)
      .then(result=>{if(alive)setDetail(result as unknown as typeof detail);})
      .catch(()=>{if(alive)setDetail(null);})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[userId]);
  return <Modal title="Profile" onClose={onClose}>
    {loading?<div className="post-detail-loading"><LoaderCircle size={22} className="spin"/> Loading profile…</div>:!detail?<p className="muted small">This account could not be opened.</p>:<>
      <div className="profile-detail-head"><Avatar src={detail.user.avatarUrl} name={detail.user.displayName} size="xl"/><div><h2>{detail.user.username}</h2><strong>{detail.user.displayName}</strong><p>{detail.user.bio||"No bio added yet."}</p><span>{detail.user.postCount} posts</span><button className="primary-button" onClick={()=>{onClose();onMessage(detail.user.id,detail.user.displayName);}}><MessageCircle size={15}/> Message</button></div></div>
      <div className="profile-detail-posts"><strong>Posts</strong>{detail.posts.length?detail.posts.map(item=><button key={item.id} onClick={()=>onOpenPost(item.id)}><span>{item.content}</span><small>{Boolean(item.hacked)&&<span className="hacked-badge"><ShieldCheck size={10}/> HACKED · </span>}{item.likeCount} likes · {item.commentCount} comments</small><ArrowUpRight size={15}/></button>):<p className="muted small">No posts available.</p>}</div>
    </>}
  </Modal>;
}

function WorldManagerModal({world,busy,characters,onClose,onSave,onReset,onDelete,onRemoveCharacter,onAddCharacter,onGenerateCharacter}:{
  world:WorldManagerData;busy:boolean;characters:Character[];
  onClose:()=>void;onSave:(event:FormEvent<HTMLFormElement>)=>void;
  onReset:()=>void;onDelete:()=>void;onRemoveCharacter:(id:string)=>void;onAddCharacter:(id:string)=>void;onGenerateCharacter:(prompt:string)=>void;
}) {
  const [libraryId,setLibraryId]=useState("");
  const [newCharacterPrompt,setNewCharacterPrompt]=useState("");
  const used=new Set(world.characters.map(item=>item.id));
  const available=characters.filter(item=>!used.has(item.id));
  const scenario=world.scenario??{};
  return <Modal title="Manage world" onClose={onClose}>
    <div className="world-manager-modal">
      <form className="stack-form" onSubmit={onSave}>
        <span className="eyebrow">WORLD SETTINGS</span>
        <label>World name<input name="name" defaultValue={world.name} required maxLength={80}/></label>
        <label>Scenario<textarea name="description" defaultValue={world.description} rows={5} maxLength={5000}/></label>
        <div className="form-row">
          <label>Setting<input name="setting" defaultValue={String(scenario.setting??"")}/></label>
          <label>Genre<input name="genre" defaultValue={String(scenario.genre??"")}/></label>
        </div>
        <label>Time period<input name="timePeriod" defaultValue={String(scenario.timePeriod??"")}/></label>
        <button className="primary-button full-width" disabled={busy}>Save world details</button>
      </form>
      <section className="world-manager-section">
        <div className="section-subheading"><h3>Characters in this world</h3><span>{world.characters.length}</span></div>
        <div className="world-manager-character-list">
          {world.characters.map(character=><div className="world-manager-character" key={character.id}>
            <Avatar name={character.name} src={character.avatarUrl} size="sm"/>
            <span><strong>{character.name}</strong><small>@{character.username} · {character.role}</small></span>
            {character.username.toLowerCase()!=="godfather"&&<button className="icon-button danger-hover" disabled={busy} title="Remove from this world" onClick={()=>{if(window.confirm("Remove "+character.name+" from this world?"))onRemoveCharacter(character.id);}}><X size={16}/></button>}
          </div>)}
        </div>
        {available.length>0&&<div className="world-manager-add-row">
          <select value={libraryId} onChange={event=>setLibraryId(event.target.value)}>
            <option value="">Add from character library…</option>
            {available.map(character=><option key={character.id} value={character.id}>{character.name} · @{character.username}</option>)}
          </select>
          <button className="secondary-button" disabled={busy||!libraryId} onClick={()=>onAddCharacter(libraryId)}>Add</button>
        </div>}
        <div className="world-manager-generate">
          <label>Generate a new character from a prompt<textarea value={newCharacterPrompt} onChange={event=>setNewCharacterPrompt(event.target.value)} maxLength={1200} rows={3} placeholder="A stranger who goes viral after posting about…"/></label>
          <button className="secondary-button" disabled={busy||newCharacterPrompt.trim().length<4} onClick={()=>{onGenerateCharacter(newCharacterPrompt.trim());setNewCharacterPrompt("");}}><Sparkles size={14}/> Generate and add</button>
        </div>
      </section>
      <div className="world-manager-danger">
        <div><strong>Restart world</strong><small>Restore the original setting, cast, relationships and day one. All progress is removed.</small></div>
        <button className="secondary-button danger-button" disabled={busy} onClick={()=>{if(window.confirm("Restart this entire world from its original generation? Posts, reactions, DMs, memories and progress will be reset."))onReset();}}>Restart progress</button>
      </div>
      <div className="world-manager-danger">
        <div><strong>Delete world</strong><small>Permanently remove this world and its saved social history.</small></div>
        <button className="secondary-button danger-button" disabled={busy} onClick={()=>{if(window.confirm("Permanently delete "+world.name+"? This cannot be undone."))onDelete();}}>Delete world</button>
      </div>
      {busy&&<p className="muted small"><LoaderCircle size={14} className="spin"/> Saving changes…</p>}
    </div>
  </Modal>;
}

function WorldTransition({transition}: {transition:WorldTransitionState}) {
  const fallback=Array.from({length:5},(_,index)=>({id:"placeholder-"+index,name:"Character "+(index+1),username:"character",avatarUrl:null}));
  const cast=transition.characters.length?transition.characters.slice(0,8):fallback;
  const leaving=transition.mode==="leaving";
  return <motion.div className="world-transition-overlay" role="status" aria-live="polite"
    initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} transition={{duration:.22}}>
    <motion.section className="world-transition-panel" initial={{opacity:0,y:10,scale:.985}} animate={{opacity:1,y:0,scale:1}} exit={{opacity:0,y:-6,scale:.99}} transition={{duration:.28,ease:[.2,.7,.2,1]}}>
      <div className="world-transition-visual">
        <div className="world-transition-ring ring-outer"/><div className="world-transition-ring ring-inner"/>
        <div className="world-transition-center"><Camera size={22}/><span>{leaving?"SAVING WORLD":"ENTERING WORLD"}</span><strong>{transition.name}</strong><small>{leaving?"Preserving your world state":"Bringing your characters together"}</small></div>
        <div className="world-transition-orbit">
          {cast.map((character,index)=><div className="world-transition-avatar" key={character.id} style={{"--orbit-index":index,"--orbit-total":cast.length} as CSSProperties}>
            <Avatar name={character.name} src={character.avatarUrl} size="md"/>
          </div>)}
        </div>
      </div>
      <div className="world-transition-copy">
        <span className="eyebrow">{leaving?"WORLD SAVEPOINT":"SOCIAL WORLD"}</span>
        <h2>{leaving?"Saving your world":"Your world is coming to life"}</h2>
        <p>{leaving?"Posts, reactions, messages, relationships and character memories are being kept in your local database.":"Restoring the social timeline, character cast and their ongoing relationships."}</p>
        <div className="world-transition-progress"><span/></div>
      </div>
    </motion.section>
  </motion.div>;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <motion.section className="modal-sheet" initial={{ opacity: 0, scale: 0.97, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.2 }}>
      <div className="modal-header"><h2>{title}</h2><button className="icon-button" onClick={onClose}><X size={19} /></button></div>{children}
    </motion.section>
  </div>;
}

function StoryViewer({ story, onClose, onPrevious, onNext, onReact, onReply, onAnalytics }: {
  story:Story;
  onClose:()=>void;
  onPrevious:()=>void;
  onNext:()=>void;
  onReact:(reaction:string)=>Promise<{reacted:boolean}>;
  onReply:(content:string,characterId:string)=>Promise<void>;
  onAnalytics?:()=>void;
}) {
  const advanceRef=useRef(onNext);
  const [reply,setReply]=useState("");
  const [characterId,setCharacterId]=useState(story.replyTargets?.[0]?.id??"");
  const [liked,setLiked]=useState(story.myReaction==="like");
  const [reacting,setReacting]=useState(false);
  const [replying,setReplying]=useState(false);
  const [composing,setComposing]=useState(false);
  useEffect(()=>{advanceRef.current=onNext;},[onNext]);
  useEffect(()=>{
    setReply("");
    setCharacterId(story.replyTargets?.[0]?.id??"");
    setLiked(story.myReaction==="like");
    setComposing(false);
    void post("/stories/"+story.id+"/view",{}).catch(()=>undefined);
  },[story.id,story.replyTargets]);
  useEffect(()=>{
    if(composing)return;
    const timer=window.setTimeout(()=>advanceRef.current(),6500);
    return()=>window.clearTimeout(timer);
  },[story.id,composing]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target=e.target;
      const typing=target instanceof HTMLElement && (target.isContentEditable || ["INPUT","TEXTAREA","SELECT"].includes(target.tagName));
      if(typing)return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") onPrevious();
      if (e.key === "ArrowRight") onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrevious, onNext]);
  async function reactToStory() {
    if(reacting)return;
    setReacting(true);
    try {
      const result=await onReact("like");
      setLiked(result.reacted);
    } catch { /* The parent displays the request error. */ }
    finally {setReacting(false);}
  }
  async function sendReply(event:FormEvent) {
    event.preventDefault();
    if(!reply.trim()||!characterId||replying)return;
    setReplying(true);
    try {
      await onReply(reply.trim(),characterId);
      setReply("");
    } catch { /* The parent displays the request error. */ }
    finally {setReplying(false);}
  }
  const targets=story.replyTargets??[];
  return <motion.div className="story-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <button className="story-close" onClick={onClose}><X size={25} /></button>
    <button className="story-arrow prev" onClick={onPrevious}><ArrowLeft size={24} /></button>
    <div className="story-canvas" style={{ background: story.background || "#1877F2" }}>
      <div className="story-progress"><span /></div>
      <div className="story-viewer-head"><Avatar src={story.avatarUrl} name={story.displayName} size="sm" /><strong>{story.username}</strong><span>{timeAgo(story.createdAt)}</span>{onAnalytics&&<button onClick={onAnalytics} title="Story insights"><BarChart3 size={16}/></button>}<button onClick={onClose}><X size={17} /></button></div>
      <div className="story-viewer-copy">{story.content}</div>
      <div className="story-viewer-actions">
        <button type="button" className={"story-react-button"+(liked?" liked":"")} aria-pressed={liked} disabled={reacting} onClick={()=>void reactToStory()}>
          <Heart size={19} fill={liked?"currentColor":"none"}/> {liked?"Liked":"Like"}
        </button>
      </div>
      {targets.length>0 ? <form className="story-reply-form" onSubmit={sendReply} onFocus={()=>setComposing(true)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setComposing(false);}}>
        <label className="story-reply-target"><span>Reply privately to</span>
          <select value={characterId} onChange={event=>setCharacterId(event.target.value)} aria-label="Choose a character to reply to">
            {targets.map(target=><option key={target.id} value={target.id}>{target.name} · @{target.username}</option>)}
          </select>
        </label>
        <div className="story-reply-entry">
          <input value={reply} onChange={event=>setReply(event.target.value)} maxLength={1000} placeholder="Reply to this story…" aria-label="Story reply"/>
          <button type="submit" disabled={!reply.trim()||!characterId||replying}>{replying?<LoaderCircle size={15} className="spin"/>:<Send size={15}/>}<span>Send</span></button>
        </div>
      </form> : <p className="story-reply-empty">Create or add a character to this world to reply privately to this story.</p>}
    </div>
    <button className="story-arrow next" onClick={onNext}><ArrowRight size={24} /></button>
  </motion.div>;
}


type GroupSummary = {
  id:string; worldId:string; title:string; context:string; autonomous:number; pace:string;
  maxMessages:number; participationMode:string; paused:number; characterCount:number; lastMessage:string|null;
};

function GroupChatsPage({worlds,characters,onOpen,notify}:{
  worlds:World[];characters:Character[];onOpen:(id:string)=>void;notify:(message:string)=>void;
}) {
  const [groups,setGroups]=useState<GroupSummary[]>([]);
  const [worldId,setWorldId]=useState("");
  const [selected,setSelected]=useState<string[]>([]);
  const [title,setTitle]=useState("");
  const [context,setContext]=useState("");
  const [autonomous,setAutonomous]=useState(true);
  const [pace,setPace]=useState("balanced");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [worldCharacters,setWorldCharacters]=useState<Character[]>([]);
  useEffect(()=>{
    if(!worldId){setWorldCharacters([]);return;}
    let alive=true;
    void api<{characters:Character[]}>("/worlds/"+worldId).then(r=>{if(alive)setWorldCharacters(r.characters);}).catch(()=>{if(alive)setWorldCharacters(characters);});
    return()=>{alive=false;};
  },[worldId,characters]);
  const load=useCallback(async()=>{
    try { const result=await api<{groups:GroupSummary[]}>("/group-chats");setGroups(result.groups); }
    catch(err){setError(err instanceof Error?err.message:"Could not load group chats.");}
  },[]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{if(!worldId&&worlds.length)setWorldId(worlds[0].id);},[worldId,worlds]);
  async function create(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");
    try{
      const result=await post<{id:string}>("/group-chats",{
        worldId,title,context,characterIds:selected,autonomous,pace,maxMessages:5,participationMode:"participant"
      });
      await load();setTitle("");setContext("");setSelected([]);notify("Group chat created.");onOpen(result.id);
    }catch(err){setError(err instanceof Error?err.message:"Could not create group chat.");}
    finally{setBusy(false);}
  }
  async function toggle(group:GroupSummary,field:"paused"|"autonomous",value:boolean){
    try{
      await api("/group-chats/"+group.id,{method:"PATCH",body:JSON.stringify({[field]:value})});
      await load();
    }catch(err){notify(err instanceof Error?err.message:"Could not update group chat.");}
  }
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">CHARACTERS TALK TO EACH OTHER</span><h1>Group chats</h1><p>Create private rooms where a cast of characters can talk, pause naturally and remember the conversation.</p></div></div>
    <div className="feature-split">
      <section className="feature-panel">
        <h2>Create a group</h2><p className="muted small">Add at least two characters from one of your worlds.</p>
        <form className="stack-form" onSubmit={create}>
          <label>World<select value={worldId} onChange={e=>{setWorldId(e.target.value);setSelected([]);}} required>
            <option value="">Choose a world</option>{worlds.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
          </select></label>
          <label>Group name<input value={title} onChange={e=>setTitle(e.target.value)} required maxLength={80} placeholder="The after-class group" /></label>
          <label>Group context<textarea rows={3} value={context} onChange={e=>setContext(e.target.value)} maxLength={2000} placeholder="How the people know each other, what they usually talk about and the group dynamic..." /></label>
          <label>Participants<select multiple size={Math.min(6,Math.max(3,worldCharacters.length))} value={selected} onChange={e=>setSelected(Array.from(e.target.selectedOptions).map(o=>o.value))}>
            {worldCharacters.map(ch=><option key={ch.id} value={ch.id}>{ch.name} · @{ch.username}</option>)}
          </select></label>
          <label className="inline-check"><input type="checkbox" checked={autonomous} onChange={e=>setAutonomous(e.target.checked)}/> Allow autonomous conversation bursts</label>
          <label>Conversation pace<select value={pace} onChange={e=>setPace(e.target.value)}><option value="slow">Slow</option><option value="balanced">Balanced</option><option value="active">Active</option></select></label>
          {error&&<p className="form-error">{error}</p>}
          <button className="primary-button" disabled={busy||selected.length<2||!worldId}>{busy?"Creating…":"Create group chat"}</button>
        </form>
      </section>
      <section className="feature-panel">
        <div className="section-subheading"><h2>Your groups</h2><span>{groups.length} conversations</span></div>
        {groups.length===0?<div className="empty-state compact"><Users size={24}/><h3>No groups yet</h3><p>Groups you create appear here.</p></div>:
          <div className="group-list">{groups.map(group=><article className="group-row" key={group.id}>
            <span className="world-symbol"><Users size={19}/></span>
            <div className="group-row-main"><strong>{group.title}</strong><span>{group.characterCount} characters · {group.pace} pace</span><small>{group.lastMessage||group.context||"No messages yet"}</small>
              <div className="group-row-controls"><label><input type="checkbox" checked={Boolean(group.autonomous)} onChange={e=>void toggle(group,"autonomous",e.target.checked)}/> Autonomous</label><label><input type="checkbox" checked={Boolean(group.paused)} onChange={e=>void toggle(group,"paused",e.target.checked)}/> Paused</label></div>
            </div>
            <button className="secondary-button" onClick={()=>onOpen(group.id)}>Open</button>
          </article>)}</div>}
      </section>
    </div>
    <p className="security-note"><ShieldCheck size={16}/> Group conversations and their memories are scoped to the world and the members of that conversation.</p>
  </div>;
}

type SimulationSettings = {
  autonomyEnabled:boolean;socialFrequency:string;proactiveDMs:boolean;proactiveDMFrequency:string;
  quietHoursStart:string|null;quietHoursEnd:string|null;groupChatsEnabled:boolean;notificationsEnabled:boolean;characterToCharacterActivity:boolean;
};
type AutonomySettings = {
  sociability:number;initiative:number;postingFrequency:number;commentFrequency:number;messagingFrequency:number;
  groupParticipation:number;preferredTopics:string[];quietStart:string|null;quietEnd:string|null;enabled:number;
};

function SimulationSettingsPage({worlds,notify}:{
  worlds:World[];notify:(message:string)=>void;
}) {
  const [settings,setSettings]=useState<SimulationSettings>({
    autonomyEnabled:true,socialFrequency:"balanced",proactiveDMs:true,proactiveDMFrequency:"balanced",
    quietHoursStart:"23:00",quietHoursEnd:"08:00",groupChatsEnabled:true,notificationsEnabled:true,characterToCharacterActivity:true
  });
  const [worldId,setWorldId]=useState("");
  const [worldSettings,setWorldSettings]=useState<Record<string,unknown>>({});
  const [characterId,setCharacterId]=useState("");
  const [worldCharacters,setWorldCharacters]=useState<Character[]>([]);
  const [autonomy,setAutonomy]=useState<AutonomySettings|null>(null);
  const [topics,setTopics]=useState("");
  const [loading,setLoading]=useState(false);
  useEffect(()=>{void api<{settings:SimulationSettings}>("/settings/simulation").then(r=>setSettings(r.settings)).catch(e=>notify(e.message));},[notify]);
  useEffect(()=>{if(!worldId&&worlds.length)setWorldId(worlds[0].id);},[worldId,worlds]);
  useEffect(()=>{
    if(!worldId){setWorldCharacters([]);setCharacterId("");return;}
    let alive=true;
    void api<{characters:Character[]}>("/worlds/"+worldId).then(r=>{if(alive){setWorldCharacters(r.characters);setCharacterId("");}}).catch(()=>undefined);
    return()=>{alive=false;};
  },[worldId]);
  useEffect(()=>{
    if(!worldId)return;
    let alive=true;
    void api<{settings:Record<string,unknown>}>("/worlds/"+worldId+"/settings").then(r=>{if(alive)setWorldSettings(r.settings);}).catch(()=>undefined);
    return()=>{alive=false;};
  },[worldId]);
  useEffect(()=>{
    if(!worldId||!characterId){setAutonomy(null);return;}
    let alive=true;
    void api<{autonomy:AutonomySettings}>("/worlds/"+worldId+"/characters/"+characterId+"/autonomy")
      .then(r=>{if(alive){const value={...r.autonomy,preferredTopics:Array.isArray(r.autonomy.preferredTopics)?r.autonomy.preferredTopics:JSON.parse(String(r.autonomy.preferredTopics||"[]"))};setAutonomy(value);setTopics(value.preferredTopics.join(", "));}})
      .catch(()=>undefined);
    return()=>{alive=false;};
  },[worldId,characterId]);
  async function saveGlobal(){
    setLoading(true);
    try{const r=await api<{settings:SimulationSettings}>("/settings/simulation",{method:"PATCH",body:JSON.stringify(settings)});setSettings(r.settings);notify("Simulation settings saved.");}
    catch(e){notify(e instanceof Error?e.message:"Could not save settings.");}
    finally{setLoading(false);}
  }
  async function saveWorld(){
    if(!worldId)return;
    setLoading(true);
    try{const r=await api<{settings:Record<string,unknown>}>("/worlds/"+worldId+"/settings",{method:"PATCH",body:JSON.stringify(worldSettings)});setWorldSettings(r.settings);notify("World simulation settings saved.");}
    catch(e){notify(e instanceof Error?e.message:"Could not save world settings.");}
    finally{setLoading(false);}
  }
  async function saveAutonomy(){
    if(!worldId||!characterId||!autonomy)return;
    setLoading(true);
    try{
      await api("/worlds/"+worldId+"/characters/"+characterId+"/autonomy",{method:"PATCH",body:JSON.stringify({...autonomy,preferredTopics:topics.split(",").map(v=>v.trim()).filter(Boolean)})});
      notify("Character behaviour saved.");
    }catch(e){notify(e instanceof Error?e.message:"Could not save character settings.");}
    finally{setLoading(false);}
  }
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">HOW THE SOCIAL WORLD BEHAVES</span><h1>Simulation settings</h1><p>Control character initiative, proactive messages, world clocks and background activity.</p></div></div>
    <div className="settings-body simulation-settings">
      <aside className="settings-nav"><span className="active"><SlidersHorizontal size={16}/> Global</span><span><Globe2 size={16}/> World</span><span><Users size={16}/> Character</span></aside>
      <section className="settings-content">
        <div className="settings-section-title"><div className="settings-icon"><Sparkles size={18}/></div><div><h2>Global behaviour</h2><p>Balanced defaults avoid constant notifications or repetitive character activity.</p></div></div>
        <div className="setting-row"><div><strong>Autonomous simulation</strong><span>Allow characters to notice and interact with eligible public activity.</span></div><input type="checkbox" checked={settings.autonomyEnabled} onChange={e=>setSettings({...settings,autonomyEnabled:e.target.checked})}/></div>
        <label className="setting-row"><div><strong>Social activity frequency</strong><span>Controls how often characters consider posting or reacting.</span></div><select value={settings.socialFrequency} onChange={e=>setSettings({...settings,socialFrequency:e.target.value})}><option value="rare">Rare</option><option value="low">Low</option><option value="balanced">Balanced</option><option value="high">High</option></select></label>
        <div className="setting-row"><div><strong>Proactive direct messages</strong><span>Characters can contact you first when their initiative and cooldown permit it.</span></div><input type="checkbox" checked={settings.proactiveDMs} onChange={e=>setSettings({...settings,proactiveDMs:e.target.checked})}/></div>
        <label className="setting-row"><div><strong>Message frequency</strong><span>Controls the minimum time between proactive messages.</span></div><select value={settings.proactiveDMFrequency} onChange={e=>setSettings({...settings,proactiveDMFrequency:e.target.value})}><option value="rare">Rare</option><option value="low">Low</option><option value="balanced">Balanced</option><option value="high">High</option></select></label>
        <div className="setting-row"><div><strong>Autonomous group chats</strong><span>Allow group members to talk in bounded bursts.</span></div><input type="checkbox" checked={settings.groupChatsEnabled} onChange={e=>setSettings({...settings,groupChatsEnabled:e.target.checked})}/></div>
        <div className="setting-row"><div><strong>Character-to-character activity</strong><span>Characters can respond selectively to other characters in their world.</span></div><input type="checkbox" checked={settings.characterToCharacterActivity} onChange={e=>setSettings({...settings,characterToCharacterActivity:e.target.checked})}/></div>
        <div className="setting-row"><div><strong>Activity notifications</strong><span>Show messages and social activity in your notification list.</span></div><input type="checkbox" checked={settings.notificationsEnabled} onChange={e=>setSettings({...settings,notificationsEnabled:e.target.checked})}/></div>
        <div className="settings-divider"/>
        <div className="section-subheading"><h3>Quiet hours</h3><span>UTC server time</span></div>
        <div className="form-row"><label>Start<input type="time" value={settings.quietHoursStart??""} onChange={e=>setSettings({...settings,quietHoursStart:e.target.value||null})}/></label><label>End<input type="time" value={settings.quietHoursEnd??""} onChange={e=>setSettings({...settings,quietHoursEnd:e.target.value||null})}/></label></div>
        <button className="primary-button" disabled={loading} onClick={()=>void saveGlobal()}>Save global settings</button>
        <div className="settings-divider"/>
        <div className="settings-section-title"><div className="settings-icon"><Globe2 size={18}/></div><div><h2>World settings</h2><p>Override the default autonomy and clock behaviour for an individual world.</p></div></div>
        <label>World<select value={worldId} onChange={e=>setWorldId(e.target.value)}><option value="">Choose world</option>{worlds.map(w=><option value={w.id} key={w.id}>{w.name}</option>)}</select></label>
        {worldId&&<>
          <div className="setting-row"><div><strong>World autonomy</strong><span>Enable independent social actions in this world.</span></div><input type="checkbox" checked={worldSettings.autonomyEnabled!==false} onChange={e=>setWorldSettings({...worldSettings,autonomyEnabled:e.target.checked})}/></div>
          <div className="setting-row"><div><strong>World clock</strong><span>Advance simulated time in the background.</span></div><input type="checkbox" checked={worldSettings.clockEnabled!==false} onChange={e=>setWorldSettings({...worldSettings,clockEnabled:e.target.checked})}/></div>
          <label>Real minutes per game hour<input type="number" min={1} max={1440} value={Number(worldSettings.realMinutesPerGameHour??60)} onChange={e=>setWorldSettings({...worldSettings,realMinutesPerGameHour:Number(e.target.value)})}/></label>
          <button className="primary-button" disabled={loading} onClick={()=>void saveWorld()}>Save world settings</button>
        </>}
        <div className="settings-divider"/>
        <div className="settings-section-title"><div className="settings-icon"><UserRound size={18}/></div><div><h2>Character behaviour</h2><p>Personalities affect initiative; these controls tune each character's level of activity.</p></div></div>
        <label>Character<select value={characterId} onChange={e=>setCharacterId(e.target.value)}><option value="">Choose character</option>{worldCharacters.map(ch=><option key={ch.id} value={ch.id}>{ch.name}</option>)}</select></label>
        {autonomy&&<>
          {(["sociability","initiative","postingFrequency","commentFrequency","messagingFrequency","groupParticipation"] as const).map(field=><label className="range-setting" key={field}><span>{field.replace(/[A-Z]/g,m=>" "+m).toLowerCase()} <strong>{autonomy[field]}</strong></span><input type="range" min={0} max={100} value={autonomy[field]} onChange={e=>setAutonomy({...autonomy,[field]:Number(e.target.value)})}/></label>)}
          <label>Preferred topics (comma separated)<input value={topics} onChange={e=>setTopics(e.target.value)} placeholder="music, university, sport"/></label>
          <label className="setting-row"><div><strong>Enable this character</strong><span>Allow social activity and proactive decisions.</span></div><input type="checkbox" checked={Boolean(autonomy.enabled)} onChange={e=>setAutonomy({...autonomy,enabled:e.target.checked?1:0})}/></label>
          <button className="primary-button" disabled={loading} onClick={()=>void saveAutonomy()}>Save character behaviour</button>
        </>}
      </section>
    </div>
  </div>;
}

function ActivitiesPage({worlds,characters,notify}:{
  worlds:World[];characters:Character[];notify:(message:string)=>void;
}) {
  const [worldId,setWorldId]=useState("");
  const [activities,setActivities]=useState<Array<Record<string,unknown>>>([]);
  const [title,setTitle]=useState("");
  const [description,setDescription]=useState("");
  const [location,setLocation]=useState("");
  const [selected,setSelected]=useState<string[]>([]);
  const load=useCallback(async(id:string)=>{
    if(!id){setActivities([]);return;}
    try{const r=await api<{activities:Array<Record<string,unknown>>}>("/worlds/"+id+"/activities");setActivities(r.activities);}
    catch(e){notify(e instanceof Error?e.message:"Could not load activities.");}
  },[notify]);
  useEffect(()=>{if(!worldId&&worlds.length)setWorldId(worlds[0].id);},[worldId,worlds]);
  useEffect(()=>{void load(worldId);},[worldId,load]);
  async function create(event:FormEvent){
    event.preventDefault();
    try{
      await post("/worlds/"+worldId+"/activities",{title,description,location,characterIds:selected});
      setTitle("");setDescription("");setLocation("");setSelected([]);await load(worldId);notify("Activity created.");
    }catch(e){notify(e instanceof Error?e.message:"Could not create activity.");}
  }
  async function complete(id:string){
    try{await post("/activities/"+id+"/complete",{outcome:"Activity completed in the world."});await load(worldId);notify("Activity completed and XP awarded.");}
    catch(e){notify(e instanceof Error?e.message:"Could not complete activity.");}
  }
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">WORLD EVENTS AND PLANS</span><h1>Activities</h1><p>Create meetups and shared experiences for your characters.</p></div></div>
    <div className="feature-split">
      <section className="feature-panel"><h2>Plan something</h2><form className="stack-form" onSubmit={create}>
        <label>World<select required value={worldId} onChange={e=>setWorldId(e.target.value)}><option value="">Choose world</option>{worlds.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <label>Activity title<input required minLength={2} maxLength={100} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Coffee after class"/></label>
        <label>Description<textarea rows={3} maxLength={1200} value={description} onChange={e=>setDescription(e.target.value)} placeholder="What is happening?"/></label>
        <label>Location<input value={location} onChange={e=>setLocation(e.target.value)} maxLength={120}/></label>
        <label>Invite characters<select multiple size={4} value={selected} onChange={e=>setSelected(Array.from(e.target.selectedOptions).map(o=>o.value))}>{characters.map(ch=><option value={ch.id} key={ch.id}>{ch.name}</option>)}</select></label>
        <button className="primary-button" disabled={!worldId}>Create activity</button>
      </form></section>
      <section className="feature-panel"><h2>World activities</h2>{activities.length===0?<p className="muted small">No activities in this world yet.</p>:activities.map(a=><div className="activity-row" key={String(a.id)}><div><strong>{String(a.title)}</strong><p>{String(a.description||"")}</p><span>{String(a.status)} · {String(a.participantCount)} participants</span></div>{a.status!=="completed"&&<button className="secondary-button" onClick={()=>void complete(String(a.id))}>Complete</button>}</div>)}</section>
    </div>
  </div>;
}

function InvestigationsPage({worlds,notify}:{
  worlds:World[];notify:(message:string)=>void;
}) {
  const [worldId,setWorldId]=useState("");
  const [investigations,setInvestigations]=useState<Array<Record<string,unknown>>>([]);
  const [title,setTitle]=useState("");
  const [target,setTarget]=useState("");
  const [selected,setSelected]=useState<Record<string,unknown>|null>(null);
  const [answer,setAnswer]=useState("");
  const load=useCallback(async(id:string)=>{
    if(!id){setInvestigations([]);return;}
    try{const r=await api<{investigations:Array<Record<string,unknown>>}>("/worlds/"+id+"/investigations");setInvestigations(r.investigations);}
    catch(e){notify(e instanceof Error?e.message:"Could not load investigations.");}
  },[notify]);
  useEffect(()=>{if(!worldId&&worlds.length)setWorldId(worlds[0].id);},[worldId,worlds]);
  useEffect(()=>{void load(worldId);setSelected(null);},[worldId,load]);
  async function create(event:FormEvent){
    event.preventDefault();
    try{await post("/worlds/"+worldId+"/investigations",{title,targetName:target,targetProfile:"Fictional investigation target"});setTitle("");setTarget("");await load(worldId);notify("Investigation created.");}
    catch(e){notify(e instanceof Error?e.message:"Could not create investigation.");}
  }
  async function open(id:string){
    try{const r=await api<{investigation:Record<string,unknown>;clues:Array<Record<string,unknown>>}>("/investigations/"+id);setSelected({...r.investigation,clues:r.clues});}
    catch(e){notify(e instanceof Error?e.message:"Could not open investigation.");}
  }
  async function solve(clueId:string){
    if(!selected)return;
    try{await post("/investigations/"+String(selected.id)+"/clues/"+clueId+"/solve",{answer});setAnswer("");await open(String(selected.id));await load(worldId);notify("Clue solved.");}
    catch(e){notify(e instanceof Error?e.message:"That answer was not accepted.");}
  }
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">FICTIONAL WORLD GAMEPLAY</span><h1>Investigations</h1><p>Follow clues and solve fictional puzzles contained entirely inside your world.</p></div></div>
    <div className="feature-split">
      <section className="feature-panel"><label>World<select value={worldId} onChange={e=>setWorldId(e.target.value)}><option value="">Choose world</option>{worlds.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <form className="stack-form" onSubmit={create}><label>Investigation title<input value={title} onChange={e=>setTitle(e.target.value)} required maxLength={100}/></label><label>Fictional target name<input value={target} onChange={e=>setTarget(e.target.value)} required maxLength={80}/></label><button className="primary-button" disabled={!worldId}>Start investigation</button></form>
        <div className="settings-divider"/><h3>Saved investigations</h3>{investigations.map(inv=><button className="investigation-row" key={String(inv.id)} onClick={()=>void open(String(inv.id))}><strong>{String(inv.title)}</strong><span>{String(inv.targetName)} · Level {String(inv.accessLevel)}</span></button>)}
      </section>
      <section className="feature-panel"><h2>{selected?String(selected.title):"Clue board"}</h2>{!selected?<p className="muted small">Choose an investigation to see its unlocked clues and enter solutions.</p>:
        <>
          <p className="muted small">Target: {String(selected.targetName)} · Access level {String(selected.accessLevel)} · Suspicion {String(selected.suspicion)}</p>
          {(selected.clues as Array<Record<string,unknown>>??[]).map(clue=><article className="clue-card" key={String(clue.id)}><span className="eyebrow">CLUE {String(clue.unlockLevel)}</span><strong>{String(clue.title)}</strong><p>{String(clue.body)}</p><small>{String(clue.hint)}</small>{clue.status!=="discovered"&&<form onSubmit={e=>{e.preventDefault();void solve(String(clue.id));}}><input value={answer} onChange={e=>setAnswer(e.target.value)} placeholder="Enter clue solution"/><button className="secondary-button">Submit answer</button></form>}<span className="clue-status">{String(clue.status)}</span></article>)}
        </>}
      </section>
    </div>
  </div>;
}
