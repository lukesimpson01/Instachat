import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, CSSProperties, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Camera, House, Search, Compass, Globe2, MessagesSquare, Bell, Plus,
  UserRound, Menu, Heart, MessageCircle, Repeat2, Send, Bookmark,
  X, ArrowLeft, ArrowRight, Sparkles,
  Clock3, Pause, Play, RefreshCw, Check, Circle, Settings as SettingsIcon,
  Users, MessageSquareText, ShieldCheck, KeyRound, LogOut, PlusCircle,
  LoaderCircle, ArrowUpRight, SlidersHorizontal, CheckCircle2, AlertCircle
} from "lucide-react";
import { api, post } from "./api";

type User = { id: string; username: string; display_name: string; bio: string; avatar_url: string | null };
type PostItem = {
  id: string; ownerId: string; worldId: string | null; content: string; createdAt: string;
  username: string; displayName: string; avatarUrl: string | null;
  likeCount: number; commentCount: number; liked: number; saved: number;
};
type Story = { id: string; content: string; background: string; username: string; displayName: string; avatarUrl: string | null; createdAt: string };
type World = { id: string; name: string; description: string; dayNumber: number; currentDate: string; currentTime: string; paused: number; characterCount: number };
type Character = { id: string; name: string; username: string; bio: string; avatarUrl: string | null; kind: string; personality: { description?: string; traits?: string[] }; worldCount: number };
type Task = { id: string; label: string; weight: number; status: "pending" | "running" | "completed" | "failed"; progress: number; error?: string };
type GenerationJob = { id: string; worldId: string; status: string; stage: string; progress: number; tasks: Task[]; error: string | null };
type Conversation = { id: string; title: string; kind: string; lastMessage: string | null; lastMessageAt: string | null };
type Message = { id: string; senderType: string; senderId: string; content: string; createdAt: string; username: string | null; displayName: string | null; avatarUrl: string | null };
type Provider = { id: string; providerId: string; label: string; maskedKey: string; baseUrl: string; model: string; isDefault: number };
type ProviderOption = { id: string; name: string; supported: boolean; models: Array<{ id: string; label: string; supportsVision: boolean; supportsReasoning: boolean }>; requiresBaseUrl: boolean };
type Comment = { id: string; parentId: string | null; content: string; createdAt: string; username: string; displayName: string };

type Page = "home" | "search" | "explore" | "worlds" | "messages" | "notifications" | "profile" | "characters" | "settings" | "world";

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
function AuthView({ onAuth }: { onAuth: (user: User) => void }) {
  const [registering, setRegistering] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = registering
        ? await post<{ user: User }>("/auth/register", { username, displayName: displayName || username, password })
        : await post<{ user: User }>("/auth/login", { username, password });
      onAuth(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally { setBusy(false); }
  }
  return <main className="auth-screen">
    <div className="auth-panel">
      <div className="brand-lockup"><span className="brand-mark"><Camera size={22} strokeWidth={2.2} /></span><span>instachat</span></div>
      <h1>{registering ? "Create your account" : "Welcome back"}</h1>
      <p className="muted">{registering ? "Start building your own social universe." : "Sign in to return to your worlds."}</p>
      <form onSubmit={submit} className="stack-form">
        <label>Username<input autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required minLength={registering ? 3 : 1} maxLength={24} placeholder="your_username" /></label>
        {registering && <label>Display name<input value={displayName} onChange={e => setDisplayName(e.target.value)} maxLength={60} placeholder="Your name" /></label>}
        <label>Password<input autoComplete={registering ? "new-password" : "current-password"} type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={registering ? 10 : 1} placeholder={registering ? "At least 10 characters" : "Your password"} /></label>
        {error && <p className="form-error">{error}</p>}
        <button className="primary-button full-width" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : null}{registering ? "Create account" : "Log in"}</button>
      </form>
      <p className="auth-switch">{registering ? "Already have an account?" : "New to InstaChat?"} <button className="link-button" onClick={() => { setRegistering(!registering); setError(""); }}> {registering ? "Log in" : "Create an account"}</button></p>
      <p className="fine-print">Your account and social content are stored on the server you run.</p>
    </div>
  </main>;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [splashVisible, setSplashVisible] = useState(true);
  const [page, setPage] = useState<Page>("home");
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [stories, setStories] = useState<Story[]>([]);
  const [worlds, setWorlds] = useState<World[]>([]);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [jobWorld, setJobWorld] = useState<{ name: string; characters?: Character[] } | null>(null);
  const [worldDetail, setWorldDetail] = useState<World | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerCatalog, setProviderCatalog] = useState<ProviderOption[]>([]);
  const [usage, setUsage] = useState<Array<Record<string, unknown>>>([]);
  const [activeWorldId, setActiveWorldId] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [pageError, setPageError] = useState("");
  const [showCreateWorld, setShowCreateWorld] = useState(false);
  const [showCharacterForm, setShowCharacterForm] = useState(false);
  const [showStoryForm, setShowStoryForm] = useState(false);
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [storyIndex, setStoryIndex] = useState<number | null>(null);
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Record<string, unknown[]>>({});
  const [feedTab, setFeedTab] = useState("For You");
  const [composer, setComposer] = useState("");
  const [storyText, setStoryText] = useState("");
  const [commenting, setCommenting] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [comments, setComments] = useState<Record<string, Comment[]>>({});
  const [messageDraft, setMessageDraft] = useState("");
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 3200);
  }, []);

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

  useEffect(() => {
    let alive = true;
    const boot = async () => {
      try {
        const result = await api<{ user: User }>("/auth/me");
        if (alive) {
          setUser(result.user);
          const [feed, storyData, worldData, characterData, conversationsData, latestGeneration] = await Promise.all([
            api<{ posts: PostItem[] }>("/feed"), api<{ stories: Story[] }>("/stories"),
            api<{ worlds: World[] }>("/worlds"), api<{ characters: Character[] }>("/characters"),
            api<{ conversations: Conversation[] }>("/conversations"),
            api<{ job: GenerationJob | null; worldName: string | null }>("/generation/latest")
          ]);
          if (alive) {
            setPosts(feed.posts); setStories(storyData.stories); setWorlds(worldData.worlds);
            setCharacters(characterData.characters); setConversations(conversationsData.conversations);
            if (latestGeneration.job) {
              setJob(latestGeneration.job);
              setJobWorld({ name: latestGeneration.worldName || "Your world" });
            }
          }
        }
      } catch { /* An unauthenticated visitor is shown the sign-in screen. */ }
      finally {
        const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 60 : 1650;
        window.setTimeout(() => { if (alive) setSplashVisible(false); }, delay);
      }
    };
    void boot();
    return () => { alive = false; };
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
          if (payload.job.status === "completed") {
            void loadSocial();
            notify("Your world is ready.");
          }
        }
      } catch { /* Ignore malformed transient events; the snapshot endpoint remains authoritative. */ }
    };
    source.onerror = () => {
      void api<{ job: GenerationJob }>("/generation/" + job.id)
        .then(result => setJob(result.job)).catch(() => undefined);
    };
    return () => source.close();
  }, [job?.id, loadSocial, notify]);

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

  async function authenticated(userValue: User) {
    setUser(userValue);
    try {
      await loadSocial();
      const latest = await api<{ job: GenerationJob | null; worldName: string | null }>("/generation/latest");
      if (latest.job) {
        setJob(latest.job);
        setJobWorld({ name: latest.worldName || "Your world" });
      }
    } catch { /* Page-level empty states can recover on refresh. */ }
    setPage("home");
  }

  async function signOut() {
    await post("/auth/logout");
    setUser(null); setPosts([]); setStories([]); setWorlds([]); setCharacters([]);
    setConversations([]); setJob(null); setPage("home");
  }

  async function publishPost(event: FormEvent) {
    event.preventDefault();
    if (!composer.trim()) return;
    try {
      await post("/posts", { content: composer.trim(), worldId: activeWorldId });
      setComposer(""); await loadSocial(); notify("Post shared.");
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
  async function sharePost(item: PostItem) {
    try {
      const result = await post<{ url: string }>("/posts/" + item.id + "/share");
      const fullUrl = window.location.origin + result.url;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl);
        notify("Post link copied.");
      } else {
        notify(fullUrl);
      }
    } catch (err) { notify(err instanceof Error ? err.message : "Could not share post."); }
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
  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await api<{ user: User }>("/profile", {
        method: "PATCH",
        body: JSON.stringify({
          displayName: String(form.get("displayName") || ""),
          bio: String(form.get("bio") || ""),
          avatarUrl: String(form.get("avatarUrl") || "").trim() || null
        })
      });
      setUser(result.user);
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
      await post("/stories", { content: storyText.trim(), background: "#1877F2" });
      setStoryText(""); setShowStoryForm(false); await loadSocial(); notify("Story posted.");
    } catch (err) { notify(err instanceof Error ? err.message : "Could not publish story."); }
  }

  async function createWorld(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await post<{ worldId: string; generation: GenerationJob }>("/worlds", {
        name: String(form.get("name") || ""),
        description: String(form.get("description") || ""),
        setting: String(form.get("setting") || ""),
        genre: String(form.get("genre") || ""),
        timePeriod: String(form.get("period") || ""),
        playerPersona: { name: user?.display_name }
      });
      setJob(result.generation);
      setJobWorld({ name: String(form.get("name") || "") });
      setShowCreateWorld(false); setPage("worlds"); notify("World saved. Generation has started.");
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
        bio: String(form.get("bio") || ""), personality: String(form.get("personality") || "")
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

  async function updateWorldClock(action: "pause" | "resume" | "advance") {
    if (!activeWorldId) return;
    try {
      await post("/worlds/" + activeWorldId + "/clock/" + action);
      await loadSocial();
    } catch (err) { notify(err instanceof Error ? err.message : "Could not update world clock."); }
  }

  function profilePressStart() {
    longPressed.current = false;
    if (longTimer.current) clearTimeout(longTimer.current);
    longTimer.current = setTimeout(() => {
      longPressed.current = true; setShowAccountSwitcher(true);
    }, 600);
  }
  function profilePressEnd() {
    if (longTimer.current) clearTimeout(longTimer.current);
  }
  function profileClick() {
    if (longPressed.current) { longPressed.current = false; return; }
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => { setPage("profile"); clickTimer.current = null; }, 430);
  }
  function profileDoubleClick() {
    if (clickTimer.current) clearTimeout(clickTimer.current);
    if (longTimer.current) clearTimeout(longTimer.current);
    setShowAccountSwitcher(true);
  }

  if (!user) return <div className="root-shell">
    <AuthView onAuth={authenticated} />
    <AnimatePresence>
      {splashVisible && <motion.div key="splash" className="splash-screen" initial={{ opacity: 1 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.42, ease: [0.4, 0, 1, 1] }}>
        <motion.div className="splash-logo" initial={{ opacity: 0, scale: 0.82 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: [0.2, 0, 0, 1] }}>
          <Camera size={46} strokeWidth={1.8} />
        </motion.div>
      </motion.div>}
    </AnimatePresence>
  </div>;


  const navItems: Array<{ id: Page; label: string; icon: typeof House }> = [
    { id: "home", label: "Home", icon: House }, { id: "search", label: "Search", icon: Search },
    { id: "explore", label: "Explore", icon: Compass }, { id: "worlds", label: "Worlds", icon: Globe2 },
    { id: "messages", label: "Messages", icon: MessagesSquare }, { id: "notifications", label: "Notifications", icon: Bell }
  ];

  return <div className="root-shell"><div className="app-frame">
    <aside className="left-rail">
      <button className="rail-brand" title="InstaChat" onClick={() => setPage("home")}><Camera size={23} /></button>
      <nav className="rail-nav">
        {navItems.map(item => <button key={item.id} className={"rail-button" + (page === item.id ? " active" : "")} title={item.label} aria-label={item.label} onClick={() => { setPage(item.id); setShowMore(false); }}>
          <item.icon size={24} strokeWidth={page === item.id ? 2.35 : 1.8} />
        </button>)}
        <button className="rail-button" title="Create story" aria-label="Create story" onClick={() => setShowStoryForm(true)}><Plus size={25} /></button>
        <button className={"rail-button profile-rail" + (page === "profile" ? " active" : "")} title="Profile"
          onPointerDown={profilePressStart} onPointerUp={profilePressEnd} onPointerLeave={profilePressEnd}
          onClick={profileClick} onDoubleClick={profileDoubleClick}>
          <Avatar src={user.avatar_url} name={user.display_name} size="sm" />
        </button>
      </nav>
      <div className="rail-bottom">
        <button className={"rail-button" + (showMore ? " active" : "")} title="More" onClick={() => setShowMore(!showMore)}><Menu size={24} /></button>
        {showMore && <div className="more-popover">
          <button onClick={() => { setPage("settings"); setShowMore(false); }}><SettingsIcon size={17} /> Settings</button>
          <button onClick={() => { setPage("profile"); setShowMore(false); }}><UserRound size={17} /> Your profile</button>
          <button onClick={() => { void signOut(); }}><LogOut size={17} /> Log out</button>
        </div>}
      </div>
    </aside>

    <main className={"page-area page-" + page}>
      {page === "home" && <HomePage user={user} posts={posts} stories={stories} feedTab={feedTab} setFeedTab={setFeedTab}
        composer={composer} setComposer={setComposer} publishPost={publishPost} toggleLike={toggleLike} toggleSave={toggleSave} repostPost={repostPost} sharePost={sharePost}
        openComments={openComments} commenting={commenting} comments={comments} commentDraft={commentDraft}
        setCommentDraft={setCommentDraft} submitComment={submitComment} setStoryIndex={setStoryIndex}
        setShowStoryForm={setShowStoryForm} activeWorld={worlds.find(w => w.id === activeWorldId) ?? null} worlds={worlds}
        setActiveWorldId={setActiveWorldId} updateClock={updateWorldClock} />}
      {page === "worlds" && <WorldsPage worlds={worlds} onCreate={() => setShowCreateWorld(true)} onOpen={async w => {
        setActiveWorldId(w.id); setWorldDetail(w);
        try {
          const result = await api<{ world: World; characters: Character[] }>("/worlds/" + w.id);
          setWorldDetail({ ...w, ...result.world });
          setJobWorld({ name: w.name, characters: result.characters });
        } catch { /* Show the saved world summary if detail loading fails. */ }
      }} onResume={loadJob} onRefresh={loadSocial} job={job} jobWorld={jobWorld}
        onRetry={async () => {
          if (!job) return;
          try { const result = await post<{ job: GenerationJob }>("/generation/" + job.id + "/retry"); setJob(result.job); }
          catch (err) { notify(err instanceof Error ? err.message : "Could not retry generation."); }
        }} onOpenSettings={() => setPage("settings")} worldDetail={worldDetail} updateClock={updateWorldClock} />}
      {page === "characters" && <CharactersPage characters={characters} onAdd={() => setShowCharacterForm(true)} onMessage={startConversation} />}
      {page === "messages" && <MessagesPage conversations={conversations} activeId={activeConversation} onSelect={setActiveConversation}
        messages={messages} draft={messageDraft} setDraft={setMessageDraft} onSend={sendMessage} characters={characters} onStart={startConversation} />}
      {page === "search" && <SearchPage value={search} setValue={setSearch} onSearch={searchNow} results={searchResults} onMessage={startConversation} onFollow={toggleFollow} />}
      {page === "explore" && <ExplorePage onSearch={() => setPage("search")} onWorlds={() => setPage("worlds")} onCharacters={() => setPage("characters")} />}
      {page === "notifications" && <NotificationsPage />}
      {page === "profile" && <ProfilePage user={user} posts={posts} onEdit={() => setShowProfileEditor(true)} />}
      {page === "settings" && <SettingsPage providers={providers} catalog={providerCatalog} usage={usage}
        onSaved={async () => {
          const [p, u] = await Promise.all([api<{ providers: Provider[] }>("/settings/ai/providers"), api<{ usage: Array<Record<string, unknown>> }>("/settings/ai/usage")]);
          setProviders(p.providers); setUsage(u.usage); notify("Provider configuration saved.");
        }} onDeleted={async () => {
          const p = await api<{ providers: Provider[] }>("/settings/ai/providers"); setProviders(p.providers); notify("Provider removed.");
        }} />}
      {page === "world" && <WorldsPage worlds={worlds} onCreate={() => setShowCreateWorld(true)} onOpen={w => { setWorldDetail(w); setActiveWorldId(w.id); setPage("home"); }} onResume={loadJob} onRefresh={loadSocial} job={job} jobWorld={jobWorld} onRetry={() => undefined} onOpenSettings={() => setPage("settings")} worldDetail={worldDetail} updateClock={updateWorldClock} />}
    </main>

    {page !== "messages" && page !== "settings" && <ContextColumn user={user} worlds={worlds} characters={characters} activeWorldId={activeWorldId}
      onSwitch={() => setShowAccountSwitcher(true)} onWorlds={() => setPage("worlds")} onCharacters={() => setPage("characters")} />}
    {pageError && <div className="inline-error" role="alert">{pageError}<button onClick={() => setPageError("")}><X size={14} /></button></div>}
    {toast && <motion.div className="toast" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{toast}</motion.div>}

    {showCreateWorld && <Modal title="Create a world" onClose={() => setShowCreateWorld(false)}>
      <form className="stack-form" onSubmit={createWorld}>
        <label>World name<input name="name" required minLength={2} maxLength={80} placeholder="Northwood University" /></label>
        <label>Scenario<textarea name="description" required minLength={10} maxLength={5000} rows={5} placeholder="Describe the setting, characters, their relationships, daily life and the kind of social world you want..." /></label>
        <div className="form-row"><label>Setting<input name="setting" placeholder="Sydney, Australia" /></label><label>Genre<input name="genre" placeholder="Contemporary social drama" /></label></div>
        <label>Time period<input name="period" placeholder="Present day" /></label>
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
        <button className="primary-button full-width">Save to library</button>
      </form>
    </Modal>}

    {showProfileEditor && <Modal title="Edit profile" onClose={() => setShowProfileEditor(false)}>
      <form className="stack-form" onSubmit={saveProfile}>
        <label>Display name<input name="displayName" required maxLength={60} defaultValue={user.display_name} /></label>
        <label>Bio<textarea name="bio" rows={3} maxLength={160} defaultValue={user.bio} /></label>
        <label>Avatar image URL<input name="avatarUrl" type="url" maxLength={1000} defaultValue={user.avatar_url || ""} placeholder="https://..." /></label>
        <p className="form-hint">This updates your account profile. Uploaded-avatar storage will be added with the asset service.</p>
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
      onPrevious={() => setStoryIndex(Math.max(0, storyIndex - 1))} onNext={() => setStoryIndex(Math.min(stories.length - 1, storyIndex + 1))} />}

    {showAccountSwitcher && <Modal title="Switch account" onClose={() => setShowAccountSwitcher(false)}>
      <div className="account-row"><Avatar src={user.avatar_url} name={user.display_name} /><div><strong>{user.display_name}</strong><span>@{user.username}</span></div><CheckCircle2 className="brand-icon" size={18} /></div>
      <button className="secondary-button full-width" onClick={() => { setShowAccountSwitcher(false); void signOut(); }}>Sign in to another account</button>
      <p className="form-hint">Account switching keeps your saved sessions separate. Sign out to use another account on this browser.</p>
    </Modal>}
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

function HomePage(props: {
  user: User; posts: PostItem[]; stories: Story[]; feedTab: string; setFeedTab: (v: string) => void;
  composer: string; setComposer: (v: string) => void; publishPost: (e: FormEvent) => void;
  toggleLike: (p: PostItem) => void; toggleSave: (p: PostItem) => void; repostPost: (p: PostItem) => void; sharePost: (p: PostItem) => void; openComments: (p: PostItem) => void;
  commenting: string | null; comments: Record<string, Comment[]>; commentDraft: string; setCommentDraft: (v: string) => void;
  submitComment: (id: string, e: FormEvent) => void; setStoryIndex: (v: number) => void; setShowStoryForm: (v: boolean) => void;
  activeWorld: World | null; worlds: World[]; setActiveWorldId: (v: string | null) => void;
  updateClock: (v: "pause" | "resume" | "advance") => void;
}) {
  return <div className="content-grid">
    <section className="feed-column">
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
              <select aria-label="Post world" value={props.activeWorld?.id ?? ""} onChange={e => props.setActiveWorldId(e.target.value || null)}>
                <option value="">Personal feed</option>
                {props.worlds.map(world => <option key={world.id} value={world.id}>{world.name}</option>)}
              </select>
            </div>
            <button className="primary-button post-button" disabled={!props.composer.trim()}>Post</button>
          </div>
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
            <div className="post-author"><strong>{item.username}</strong><span>{item.displayName} · {timeAgo(item.createdAt)}</span></div>
  
          </div>
          <p className="post-copy" onDoubleClick={() => props.toggleLike(item)}>{item.content}</p>
          <div className="post-actions">
            <button className={item.liked ? "action-button liked" : "action-button"} onClick={() => props.toggleLike(item)}><Heart size={20} fill={item.liked ? "currentColor" : "none"} /><span>{item.likeCount}</span></button>
            <button className="action-button" onClick={() => props.openComments(item)}><MessageCircle size={20} /><span>{item.commentCount}</span></button>
            <button className="action-button" onClick={() => props.repostPost(item)} title="Repost"><Repeat2 size={19} /></button>
            <button className="action-button" onClick={() => props.sharePost(item)} title="Share"><Send size={19} /></button>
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
  worlds: World[]; onCreate: () => void; onOpen: (w: World) => void; onResume: (id: string, name: string) => void;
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
        <button className="text-button" onClick={() => props.onOpen(world)}>Open <ArrowUpRight size={15} /></button>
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
  return <section className="generation-panel">
    <div className="generation-visual">
      <div className="orbit-ring orbit-ring-one" /><div className="orbit-ring orbit-ring-two" />
      <div className="orbit-centre"><Sparkles size={19} /><strong>{Math.round(job.progress)}%</strong><span>BUILDING WORLD</span></div>
      <div className="orbit-items">
        {(worldChars.length ? worldChars : Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: "Character " + (i + 1), avatarUrl: null } as Character))).map((character, index) =>
          <motion.div className="orbit-avatar" key={character.id} style={{ "--orbit-index": index, "--orbit-total": Math.max(1, worldChars.length || 5) } as CSSProperties}
            initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: index * 0.1 }}>
            <Avatar src={character.avatarUrl} name={character.name} size="md" />
          </motion.div>)}
      </div>
    </div>
    <div className="generation-info">
      <span className="eyebrow">WORLD GENERATION</span><h2>{worldName}</h2>
      <p>{job.status === "blocked" ? "Your world is saved. Connect an AI provider to continue generating its characters." :
        job.status === "failed" ? "An operation could not be completed. Your saved world data has been kept." :
        job.status === "completed" ? "Your characters and initial relationships have been saved." : "Creating the world structure and bringing its first characters together."}</p>
      <div className="progress-track"><span style={{ width: job.progress + "%" }} /></div>
      <div className="progress-meta"><strong>{job.progress}%</strong><span>{job.status === "running" ? "Working" : job.status === "queued" ? "Queued" : job.status === "blocked" ? "Needs setup" : job.status}</span></div>
      <div className="generation-tasks">
        {job.tasks.map(task => <div className={"generation-task " + task.status} key={task.id}>
          {task.status === "completed" ? <Check size={15} /> : task.status === "running" ? <LoaderCircle size={15} className="spin" /> : task.status === "failed" ? <AlertCircle size={15} /> : <Circle size={13} />}
          <span>{task.label}</span>
          {task.status === "failed" && <small>{task.error}</small>}
        </div>)}
      </div>
      {job.error && <div className="job-error">{job.error}</div>}
      {job.status === "blocked" && <button className="primary-button" onClick={onOpenSettings}><KeyRound size={15} /> Configure AI provider</button>}
      {["blocked", "failed"].includes(job.status) && <button className="secondary-button" onClick={onRetry}><RefreshCw size={15} /> Retry generation</button>}
    </div>
  </section>;
}

function CharactersPage({ characters, onAdd, onMessage }: { characters: Character[]; onAdd: () => void; onMessage: (id: string, title: string) => void }) {
  return <div className="wide-page">
    <div className="page-heading"><div><span className="eyebrow">YOUR CAST</span><h1>Character library</h1><p>Reusable identities with their own profiles and personality foundations.</p></div><button className="primary-button" onClick={onAdd}><Plus size={16} /> Create character</button></div>
    {characters.length === 0 ? <div className="empty-state"><Users size={28} /><h3>Your library is empty</h3><p>Generate characters as part of a world or add one yourself.</p><button className="secondary-button" onClick={onAdd}>Create a character</button></div> :
      <div className="character-list">{characters.map(c => <div className="character-row" key={c.id}>
        <Avatar src={c.avatarUrl} name={c.name} size="lg" />
        <div className="character-info"><strong>{c.name}</strong><span>@{c.username} · {c.worldCount} worlds</span><p>{c.bio || c.personality.description || "No biography added yet."}</p>
          {c.personality.traits?.length ? <div className="trait-list">{c.personality.traits.slice(0, 4).map(t => <span key={t}>{t}</span>)}</div> : null}</div>
        <button className="secondary-button" onClick={() => onMessage(c.id, c.name)}><MessageCircle size={15} /> Message</button>
      </div>)}</div>}
  </div>;
}

function MessagesPage({ conversations, activeId, onSelect, messages, draft, setDraft, onSend, characters, onStart }: {
  conversations: Conversation[]; activeId: string | null; onSelect: (id: string) => void; messages: Message[];
  draft: string; setDraft: (v: string) => void; onSend: (e: FormEvent) => void;
  characters: Character[]; onStart: (id: string, title: string) => void;
}) {
  return <div className="messages-layout">
    <aside className="conversation-sidebar"><div className="messages-title"><h1>Messages</h1><button className="icon-button"><PlusCircle size={20} /></button></div>
      <div className="conversation-search"><Search size={16} /><span>Search messages</span></div>
      {conversations.map(c => <button className={"conversation-row" + (activeId === c.id ? " active" : "")} key={c.id} onClick={() => onSelect(c.id)}>
        <Avatar name={c.title || c.lastMessage || "Conversation"} /><span className="conversation-copy"><strong>{c.title || "Conversation"}</strong><small>{c.lastMessage || "No messages yet"}</small></span>
      </button>)}
      {characters.length > 0 && <div className="start-message"><span className="eyebrow">START A CHAT</span>{characters.slice(0, 5).map(c => <button key={c.id} onClick={() => onStart(c.id, c.name)}><Avatar name={c.name} src={c.avatarUrl} size="sm" /><span>{c.name}</span><Plus size={15} /></button>)}</div>}
    </aside>
    <section className="conversation-view">
      {activeId ? <>
        <div className="conversation-header"><Avatar name={conversations.find(c => c.id === activeId)?.title || "Conversation"} /><div><strong>{conversations.find(c => c.id === activeId)?.title || "Conversation"}</strong><span>Direct conversation</span></div></div>
        <div className="message-history">
          {messages.length === 0 && <div className="empty-messages">This conversation is ready. Send the first message.</div>}
          {messages.map(m => <div className={"message-line " + (m.senderType === "user" ? "outgoing" : "incoming")} key={m.id}>
            {m.senderType === "character" && <Avatar name={m.displayName || m.username || "Character"} src={m.avatarUrl} size="sm" />}
            <div className="message-bubble"><p>{m.content}</p><span>{timeAgo(m.createdAt)}</span></div>
          </div>)}
        </div>
        <form className="message-composer" onSubmit={onSend}><input value={draft} onChange={e => setDraft(e.target.value)} maxLength={4000} placeholder="Message..." /><button className="primary-button" disabled={!draft.trim()}><Send size={17} /></button></form>
      </> : <div className="message-placeholder"><MessagesSquare size={32} /><h3>Your messages</h3><p>Choose a conversation or start one with a character from your library.</p></div>}
    </section>
  </div>;
}

function SearchPage({ value, setValue, onSearch, results, onMessage, onFollow }: {
  value: string; setValue: (v: string) => void; onSearch: (e?: FormEvent) => void;
  results: Record<string, unknown[]>; onMessage: (id: string, name: string) => void; onFollow: (id: string) => void;
}) {
  return <div className="narrow-page"><span className="eyebrow">DISCOVER</span><h1>Search</h1>
    <form className="search-form" onSubmit={onSearch}><Search size={18} /><input value={value} onChange={e => setValue(e.target.value)} placeholder="Search people, characters, worlds or posts" autoFocus /><button className="primary-button">Search</button></form>
    {Object.entries(results).map(([kind, list]) => <section className="search-results" key={kind}><h3>{kind}</h3>
      {list.map((item, index) => {
        const row = item as Record<string, unknown>;
        return <div className="search-result" key={String(row.id ?? index)}>
          <div><strong>{String(row.displayName ?? row.name ?? row.username ?? row.content ?? "Result")}</strong><span>{String(row.description ?? row.bio ?? row.username ?? "")}</span></div>
          {kind === "characters" && <button className="text-button" onClick={() => onMessage(String(row.id), String(row.name))}>Message</button>}
          {kind === "users" && <button className="secondary-button" onClick={() => onFollow(String(row.id))}>{row.following ? "Following" : "Follow"}</button>}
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

function NotificationsPage() {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  useEffect(() => { void api<{ notifications: Array<Record<string, unknown>> }>("/notifications").then(r => setItems(r.notifications)).catch(() => undefined); }, []);
  return <div className="narrow-page"><span className="eyebrow">YOUR ACTIVITY</span><h1>Notifications</h1>
    {items.length === 0 ? <div className="empty-state"><Bell size={26} /><h3>You're all caught up</h3><p>Likes, comments and character activity will appear here as they happen.</p></div> :
      <div className="notification-list">{items.map(item => <div className="notification-row" key={String(item.id)}><span className="notification-dot" /><div><strong>{String(item.message)}</strong><small>{timeAgo(String(item.createdAt))}</small></div></div>)}</div>}
  </div>;
}

function ProfilePage({ user, posts, onEdit }: { user: User; posts: PostItem[]; onEdit: () => void }) {
  const own = posts.filter(item => item.ownerId === user.id);
  return <div className="profile-page"><div className="profile-header"><Avatar src={user.avatar_url} name={user.display_name} size="xl" />
    <div className="profile-main"><div className="profile-name-row"><h1>{user.username}</h1><button className="secondary-button" onClick={onEdit}>Edit profile</button></div>
      <div className="profile-stats"><span><strong>{own.length}</strong> posts</span><span><strong>—</strong> followers</span><span><strong>—</strong> following</span></div>
      <strong>{user.display_name}</strong><p>{user.bio || "Share a little about yourself."}</p>
    </div></div>
    <div className="profile-tabs"><span className="selected">POSTS</span><span>REPLIES</span></div>
    {own.length === 0 ? <div className="empty-state"><MessageSquareText size={25} /><h3>No posts yet</h3><p>Your posts will be collected here.</p></div> : own.map(item => <div className="profile-post" key={item.id}>{item.content}<span>{timeAgo(item.createdAt)} · {item.likeCount} likes</span></div>)}
  </div>;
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
  const selected = catalog.find(item => item.id === providerId);
  const supportedModels = selected?.models ?? [];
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
        <div className="section-subheading"><h3>Recent model usage</h3><span>Successful requests</span></div>
        {usage.length === 0 ? <p className="muted small">Usage appears after the application makes an AI request.</p> :
          <div className="usage-list">{usage.map((item, i) => <div className="usage-row" key={i}><span>{String(item.task)}</span><strong>{String(item.model)}</strong><small>{String(item.requests)} requests · {String(item.durationMs)} ms</small></div>)}</div>}
        <p className="security-note"><ShieldCheck size={16} /> API keys are encrypted with AES-256-GCM using PROVIDER_ENCRYPTION_KEY. Set this server secret before saving a personal key. Never expose it in frontend configuration.</p>
      </section>
    </div>
  </div>;
}

function ContextColumn({ user, worlds, characters, activeWorldId, onSwitch, onWorlds, onCharacters }: {
  user: User; worlds: World[]; characters: Character[]; activeWorldId: string | null;
  onSwitch: () => void; onWorlds: () => void; onCharacters: () => void;
}) {
  const currentWorld = worlds.find(world => world.id === activeWorldId);
  return <aside className="right-context">
    <div className="account-overview"><Avatar src={user.avatar_url} name={user.display_name} size="lg" /><div className="account-copy"><strong>{user.username}</strong><span>{user.display_name}</span></div><button className="link-button" onClick={onSwitch}>Switch</button></div>
    <div className="right-section"><div className="right-section-head"><strong>Your worlds</strong><button className="link-button" onClick={onWorlds}>See all</button></div>
      {worlds.slice(0, 3).map(world => <div className="mini-row" key={world.id}><span className="mini-world-icon"><Globe2 size={15} /></span><div><strong>{world.name}</strong><span>{world.characterCount} characters</span></div></div>)}
      {worlds.length === 0 && <p className="muted small">Your worlds will appear here.</p>}
    </div>
    {currentWorld && <div className="right-section"><div className="right-section-head"><strong>World clock</strong><Clock3 size={15} /></div><div className="mini-row"><span className="mini-world-icon"><Clock3 size={15} /></span><div><strong>Day {currentWorld.dayNumber} · {currentWorld.currentTime}</strong><span>{currentWorld.currentDate}</span></div></div></div>}
    <div className="right-section"><div className="right-section-head"><strong>Character library</strong><button className="link-button" onClick={onCharacters}>See all</button></div>
      {characters.slice(0, 4).map(character => <div className="mini-row" key={character.id}><Avatar src={character.avatarUrl} name={character.name} size="sm" /><div><strong>{character.name}</strong><span>@{character.username}</span></div></div>)}
      {characters.length === 0 && <p className="muted small">Characters you create or generate will appear here.</p>}
    </div>
    <p className="footer-legal">About · Help · Privacy · Terms<br />© 2026 InstaChat</p>
  </aside>;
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

function StoryViewer({ story, onClose, onPrevious, onNext }: { story: Story; onClose: () => void; onPrevious: () => void; onNext: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === "ArrowLeft") onPrevious(); if (e.key === "ArrowRight") onNext(); };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrevious, onNext]);
  return <motion.div className="story-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <button className="story-close" onClick={onClose}><X size={25} /></button>
    <button className="story-arrow prev" onClick={onPrevious}><ArrowLeft size={24} /></button>
    <div className="story-canvas" style={{ background: story.background || "#1877F2" }}>
      <div className="story-progress"><span /></div><div className="story-viewer-head"><Avatar src={story.avatarUrl} name={story.displayName} size="sm" /><strong>{story.username}</strong><span>{timeAgo(story.createdAt)}</span><button onClick={onClose}><X size={17} /></button></div>
      <div className="story-viewer-copy">{story.content}</div>
    </div>
    <button className="story-arrow next" onClick={onNext}><ArrowRight size={24} /></button>
  </motion.div>;
}
