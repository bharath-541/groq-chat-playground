import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp, ArrowUpRight, ChevronDown, History, Layers3, LoaderCircle, LogOut, Menu, MessageCircle,
  MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, Sparkles, Terminal, X, Zap,
} from 'lucide-react';
import Markdown from 'react-markdown';
import { api, HttpError, sendTurn } from './api.js';

const modelLimit = 4000;

export function BrandIcon() {
  return <span className="brand-icon" aria-hidden="true"><Terminal size={19} strokeWidth={2.4} /></span>;
}

function currentChat() {
  return new URLSearchParams(window.location.search).get('chat');
}

function setChatInUrl(id) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('chat', id);
  else url.searchParams.delete('chat');
  window.history.replaceState(null, '', url);
}

function readSidebarPreference() {
  try { return localStorage.getItem('playground.sidebar') !== 'collapsed'; }
  catch { return true; }
}

function Sidebar({ user, opened, conversations, selected, loading, error, disabled, onNew, onOpen, onClose, onSignOut }) {
  return <aside id="history-sidebar" className={`sidebar${opened ? ' drawer-open' : ''}`} aria-label="Conversation history">
    <div className="sidebar-logo">
      <BrandIcon />
      <span>Playground</span>
      <button className="icon-button sidebar-close" aria-label="Close conversations" onClick={onClose}><X size={19} /></button>
    </div>
    <button className="new-chat" onClick={onNew} disabled={!user || disabled}>
      <Plus size={17} strokeWidth={2.3} /> New chat
    </button>
    <section className="history">
      <h2><History size={15} /> Recent chats</h2>
      {loading && <p className="history-empty" role="status">Loading your chats…</p>}
      {error && <p className="history-empty" role="alert">{error}</p>}
      {!conversations.length && !loading && !error &&
        <p className="history-empty">{user ? 'New conversations will appear here.' : 'Sign in to see your conversations.'}</p>}
      {!!conversations.length && <ul>
        {conversations.map(chat => <li key={chat.id}>
          <button className={`history-item${selected === chat.id ? ' selected' : ''}`} title={chat.title}
            aria-current={selected === chat.id ? 'true' : undefined} disabled={disabled} onClick={() => onOpen(chat.id)}>
            <MessageSquare size={15} /><span>{chat.title}</span>
          </button>
        </li>)}
      </ul>}
    </section>
    <div className="sidebar-footer">
      {user ? <>
        <div className="user-avatar" aria-hidden="true">{user.email[0]?.toUpperCase()}</div>
        <span className="user-email" title={user.email}>{user.email}</span>
        <button className="icon-button signout" aria-label="Sign out" title="Sign out" onClick={onSignOut} disabled={disabled}><LogOut size={17} /></button>
      </> : <span className="provider"><Zap size={15} /> Powered by Groq</span>}
    </div>
  </aside>;
}

function Hero({ user, checking, onAuth }) {
  return <div className="hero">
    <div className="hero-art" aria-hidden="true">
      <span className="hero-chat-back"><MessageSquare size={30} strokeWidth={1.55} /></span>
      <span className="hero-chat-front"><Sparkles size={29} strokeWidth={1.8} /></span>
      <span className="hero-star">✦</span>
      <span className="hero-dot" />
    </div>
    <h1>{user ? 'Start a conversation' : 'Your LLM playground'}</h1>
    <p>{user ? 'Choose a Groq model and send a message to get started.' : 'Chat with Groq models, switch between them, and pick up any conversation where you left off.'}</p>
    {!user && <div className="hero-actions">
      <button className="button button-primary" onClick={() => onAuth('signup')} disabled={checking}>Sign up <ArrowUpRight size={16} /></button>
      <button className="button button-secondary" onClick={() => onAuth('signin')} disabled={checking}>Sign in</button>
    </div>}
  </div>;
}

function MessageThread({ turns, labels, canRetry, onRetry }) {
  return <ol className="thread" aria-label="Messages">
    {turns.map((turn, index) => <li className="turn" key={turn.id}>
      <div className="prompt-bubble"><span className="sr-only">You: </span>{turn.prompt}</div>
      <div className="response">
        <span className="assistant-avatar" aria-hidden="true"><Sparkles size={17} /></span>
        <div className="response-body">
          <div className="response-label">{labels.get(turn.replyModel ?? turn.model) ?? turn.replyModel ?? turn.model}</div>
          {turn.reply && <div className="markdown"><Markdown skipHtml components={{
            a: ({ href, title, children }) => <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>,
            img: () => null,
          }}>{turn.reply}</Markdown></div>}
          {!turn.reply && turn.state === 'pending' && <div className="typing" role="status" aria-label="Generating reply"><i /><i /><i /></div>}
          {turn.state === 'failed' && <div className="reply-error">
            <p role="status">{turn.error ?? 'The reply was interrupted.'}</p>
            {index === turns.length - 1 && <button type="button" className="retry" onClick={() => onRetry(turn)} disabled={!canRetry}>
              <RotateCcw size={14} /> Retry
            </button>}
          </div>}
        </div>
      </div>
    </li>)}
  </ol>;
}

export function Workspace({ user, checking, accountError, onAuth, onSignOut }) {
  const signedIn = Boolean(user);
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarPreference);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(signedIn);
  const [historyError, setHistoryError] = useState('');
  const [selected, setSelected] = useState(null);
  const [opening, setOpening] = useState(false);
  const [turns, setTurns] = useState([]);
  const [models, setModels] = useState([]);
  const [backupModel, setBackupModel] = useState(null);
  const [modelsLoading, setModelsLoading] = useState(signedIn);
  const [modelError, setModelError] = useState('');
  const [preferredModel, setPreferredModel] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const scroller = useRef(null);
  const composer = useRef(null);
  const pinned = useRef(true);
  const sendLock = useRef(false);
  const openingRequest = useRef(null);
  const drawerButton = useRef(null);
  const closeDrawerButton = useRef(null);
  const model = models.find(item => item.id === preferredModel)?.id ?? models[0]?.id ?? '';
  const pending = turns.at(-1)?.state === 'pending';
  const sendEnabled = signedIn && Boolean(model) && !opening && !sending && !pending;

  const loadHistory = useCallback(async (signal) => {
    try {
      const payload = await api('/api/chat/conversations', { signal });
      if (!signal?.aborted) {
        setConversations(payload.conversations);
        setHistoryError('');
      }
    } catch (error) {
      if (!signal?.aborted) setHistoryError(error.message);
    } finally {
      if (!signal?.aborted) setHistoryLoading(false);
    }
  }, []);

  const loadModels = useCallback(async (signal) => {
    setModelsLoading(true);
    setModelError('');
    try {
      const payload = await api('/api/chat/models', { signal });
      if (!signal?.aborted) {
        setModels(payload.models);
        setBackupModel(payload.backupModel ?? null);
        setPreferredModel(previous => previous || payload.defaultModel);
      }
    } catch (error) {
      if (!signal?.aborted) {
        setModels([]);
        setModelError(error.message);
      }
    } finally {
      if (!signal?.aborted) setModelsLoading(false);
    }
  }, []);

  const openChat = useCallback(async (chatId) => {
    openingRequest.current?.abort();
    const controller = new AbortController();
    openingRequest.current = controller;
    setDrawerOpen(false);
    setNotice('');
    setDraft('');
    setTurns([]);
    setSelected(chatId);
    setOpening(true);
    pinned.current = true;
    try {
      const { turns } = await api(`/api/chat/conversations/${encodeURIComponent(chatId)}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setChatInUrl(chatId);
      setTurns(turns);
      if (turns.length) setPreferredModel(turns.at(-1).model);
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(error.message);
      setSelected(null);
      setChatInUrl(null);
    } finally {
      if (!controller.signal.aborted) setOpening(false);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    loadHistory(controller.signal);
    loadModels(controller.signal);
    const chatId = currentChat();
    if (chatId) openChat(chatId);
    return () => {
      controller.abort();
      openingRequest.current?.abort();
    };
  }, [signedIn, loadHistory, loadModels, openChat]);

  useEffect(() => {
    if (!signedIn || !pending || sending || opening || !selected) return;
    const controller = new AbortController();
    let timer;
    async function refresh() {
      try {
        const { turns } = await api(`/api/chat/conversations/${encodeURIComponent(selected)}`, { signal: controller.signal });
        if (!controller.signal.aborted) setTurns(turns);
      } catch {
        // Keep the current conversation visible while the connection recovers.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 2400);
      }
    }
    timer = setTimeout(refresh, 2400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [signedIn, selected, pending, sending, opening]);

  useEffect(() => {
    if (!drawerOpen) return;
    closeDrawerButton.current?.focus();
    const dismiss = event => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        drawerButton.current?.focus();
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [drawerOpen]);

  useLayoutEffect(() => {
    if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [turns, opening]);

  useLayoutEffect(() => {
    if (!composer.current) return;
    composer.current.style.height = 'auto';
    composer.current.style.height = `${Math.min(composer.current.scrollHeight, 150)}px`;
  }, [draft]);

  function newChat() {
    openingRequest.current?.abort();
    setOpening(false);
    setSelected(null);
    setChatInUrl(null);
    setTurns([]);
    setDraft('');
    setNotice('');
    setDrawerOpen(false);
    pinned.current = true;
  }

  function toggleSidebar() {
    const next = !sidebarOpen;
    setSidebarOpen(next);
    try { localStorage.setItem('playground.sidebar', next ? 'expanded' : 'collapsed'); }
    catch { /* Storage is optional for layout preferences. */ }
  }

  async function submit(retryTurn) {
    const prompt = retryTurn?.prompt ?? draft.trim();
    if (!sendEnabled || !prompt || sendLock.current) return;
    sendLock.current = true;
    const snapshot = turns;
    const turn = { id: retryTurn?.id ?? crypto.randomUUID(), model: retryTurn?.model ?? model, prompt, reply: '', state: 'pending' };
    const patchTurn = update => setTurns(previous => previous.map(item => item.id === turn.id ? update(item) : item));
    let accepted = false;
    setNotice('');
    pinned.current = true;
    setSending(true);
    if (retryTurn) patchTurn(() => turn);
    else {
      setTurns(previous => [...previous, turn]);
      setDraft('');
    }
    try {
      await sendTurn({ conversationId: selected, turnId: turn.id, model: turn.model, prompt, retry: Boolean(retryTurn) }, (event, data) => {
        if (event === 'start') {
          accepted = true;
          setSelected(data.conversationId);
          setChatInUrl(data.conversationId);
          loadHistory();
        }
        if (event === 'delta') patchTurn(item => ({ ...item, reply: item.reply + data.text }));
        if (event === 'model') patchTurn(item => ({ ...item, replyModel: data.model }));
        if (event === 'done') patchTurn(item => ({ ...item, state: 'complete' }));
        if (event === 'error') patchTurn(item => ({ ...item, state: 'failed', reply: '', error: data.message }));
      });
    } catch (error) {
      if (!accepted && error instanceof HttpError) {
        setTurns(snapshot);
        if (!retryTurn) setDraft(draft);
        setNotice(error.message);
      } else {
        patchTurn(item => ({ ...item, state: 'failed', reply: '', error: error.message }));
      }
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }

  const labels = new Map(models.map(item => [item.id, item.label]));
  if (backupModel) labels.set(backupModel.id, backupModel.label);
  const activeConversation = conversations.find(chat => chat.id === selected);
  return (
    <div className={`app-shell${sidebarOpen ? '' : ' sidebar-collapsed'}`}>
      {drawerOpen && <button className="drawer-overlay" aria-label="Close conversation drawer" onClick={() => setDrawerOpen(false)} />}
      <div className={`sidebar-container${drawerOpen ? ' drawer-open' : ''}`} ref={element => {
        closeDrawerButton.current = element?.querySelector('.sidebar-close') ?? null;
      }}>
        <Sidebar user={user} opened={drawerOpen} conversations={conversations} selected={selected} loading={historyLoading}
          error={historyError} disabled={sending} onNew={newChat} onOpen={openChat} onClose={() => {
            setDrawerOpen(false);
            drawerButton.current?.focus();
          }} onSignOut={onSignOut} />
      </div>
      <main className="chat-panel">
        <header className="topbar">
          <div className="topbar-title">
            <button className="icon-button desktop-toggle" aria-label={sidebarOpen ? 'Hide conversations' : 'Show conversations'}
              title={sidebarOpen ? 'Hide conversations' : 'Show conversations'} aria-expanded={sidebarOpen}
              aria-controls="history-sidebar" onClick={toggleSidebar}>{sidebarOpen ? <PanelLeftClose size={20} /> : <PanelLeftOpen size={20} />}</button>
            <button ref={drawerButton} className="icon-button mobile-toggle" aria-label="Show conversations" aria-expanded={drawerOpen}
              aria-controls="history-sidebar" onClick={() => setDrawerOpen(true)}><Menu size={21} /></button>
            <div className="topbar-divider" />
            <span className="topbar-label" title={activeConversation?.title}>{activeConversation?.title ?? 'Chat playground'}</span>
          </div>
          <div className="model-picker">
            <Layers3 size={16} aria-hidden="true" />
            <select aria-label="Chat model" value={model} onChange={event => setPreferredModel(event.target.value)}
              disabled={!models.length || sending || opening || pending}>
              {!models.length && <option value="">{modelsLoading ? 'Loading models…' : 'Select model'}</option>}
              {models.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <ChevronDown size={15} className="picker-chevron" aria-hidden="true" />
          </div>
        </header>
        <div className="scroller" ref={scroller} onScroll={event => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        }}>
          {opening ? <div className="opening" role="status"><LoaderCircle size={20} /> Opening conversation…</div> :
            turns.length ? <MessageThread turns={turns} labels={labels} canRetry={sendEnabled} onRetry={submit} /> :
            <Hero user={user} checking={checking} onAuth={onAuth} />}
        </div>
        <div className="composer-area">
          <div className="composer-inner">
            {(accountError || modelError || notice) && <div className="notice" role="alert">
              <span>{accountError || notice || modelError}</span>
              {modelError && !notice && !accountError && <button className="retry" onClick={() => loadModels()}><RotateCcw size={14} /> Reload models</button>}
            </div>}
            <form className={`composer${sendEnabled ? '' : ' composer-disabled'}`} onSubmit={event => {
              event.preventDefault();
              submit();
            }}>
              <MessageCircle className="composer-icon" size={19} aria-hidden="true" />
              <textarea ref={composer} aria-label="Message" rows="1" value={draft} maxLength={modelLimit}
                placeholder={!user ? 'Sign in to send a message' : pending || sending ? 'Waiting for reply…' : 'Message a model…'}
                disabled={!sendEnabled} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit();
                  }
                }} />
              <button className="send" type="submit" aria-label="Send message" title="Send message" disabled={!sendEnabled || !draft.trim()}>
                {sending ? <LoaderCircle size={19} className="spinner" /> : <ArrowUp size={20} strokeWidth={2.3} />}
              </button>
            </form>
            {user && <div className="composer-hint"><kbd>Enter</kbd> to send <span>·</span> <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line</div>}
          </div>
        </div>
      </main>
    </div>
  );
}
