"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { MessageSearch } from "@/components/message-search";
import { useKeydown } from "@/hooks/use-keydown";
import { PlayerAvatar } from "@/components/player-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VersionContext } from "@/contexts/api-context";
import { emitter } from "@/lib/emitter";
import { $ } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ChatClient, type ChatArchiveStatus, type ChatHistoryPage, type ChatMessage } from "@/lib/ws/chat";
import { ChatDatePicker } from "./chat-date-picker";
import { SubPage } from "../sub-page";

const CHAT_PAGE_SIZE = 100;
const EMPTY_PAGE: ChatHistoryPage = { requestId: 0, messages: [], hasEarlier: false };

export default function ChatPage() {
  const data = useContext(VersionContext);
  const supported = data?.chat === true;
  const versionLoaded = data !== undefined;
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [today, setToday] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dayHistory, setDayHistory] = useState(EMPTY_PAGE);
  const [liveHistory, setLiveHistory] = useState(EMPTY_PAGE);
  const [pausedLiveHistory, setPausedLiveHistory] = useState<ChatHistoryPage | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState<ChatArchiveStatus | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchString, setSearchString] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [text, setText] = useState("");
  const [sentMessageId, setSentMessageId] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"invalid" | "rate" | "failed" | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const pendingAnimations = useRef<number[]>([]);
  const prependAnchor = useRef<{ element: Element, top: number } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const requestId = useRef(0);
  const pendingHistory = useRef<{ id: number, browsing: boolean, prepend: boolean } | null>(null);
  const client = useRef<ChatClient>(null);

  useEffect(() => {
    if(!supported) {
      if(versionLoaded) emitter.emit("loading-done");
      return;
    }
    let active = true;
    const ws = new ChatClient(() => {
      if(!active) return;
      emitter.emit("loading-done");
      pendingHistory.current = null;
      prependAnchor.current = null;
      setLoadingHistory(false);
      setStatus("disconnected");
      setSending(false);
    });
    client.current = ws;
    ws.subscribe("init", (history: ChatHistoryPage) => {
      emitter.emit("loading-done");
      pendingAnimations.current = [];
      setSentMessageId(null);
      prependAnchor.current = null;
      followLatest.current = true;
      setAwayFromBottom(false);
      if(!pendingHistory.current?.browsing) {
        pendingHistory.current = null;
        setLoadingHistory(false);
      }
      setPausedLiveHistory(null);
      setLiveHistory(history);
      setStatus("connected");
    });
    ws.subscribe("history-dates", (dates: string[]) => setAvailableDates(dates));
    ws.subscribe("history-today", (date: string) => setToday(date));
    ws.subscribe("archive-status", (value: ChatArchiveStatus) => {
      if(active) setArchiveStatus(value);
    });
    ws.subscribe("history", (page: ChatHistoryPage) => {
      const pending = pendingHistory.current;
      if(!pending || page.requestId !== pending.id) return;
      pendingHistory.current = null;
      setLoadingHistory(false);
      if(pending.prepend) {
        const firstMessage = viewport.current?.querySelector("[data-chat-message-id]");
        if(firstMessage) prependAnchor.current = { element: firstMessage, top: firstMessage.getBoundingClientRect().top };
      }
      if(pending.browsing) {
        setDayHistory((current) => pending.prepend ? { ...page, messages: [...page.messages, ...current.messages] } : page);
      } else {
        setPausedLiveHistory((current) => current && { ...page, messages: [...page.messages, ...current.messages] });
      }
    });
    ws.subscribe("history-error", (id: number) => {
      if(pendingHistory.current?.id !== id) return;
      pendingHistory.current = null;
      prependAnchor.current = null;
      setLoadingHistory(false);
      setHistoryError(true);
    });
    ws.subscribe("message", (message: ChatMessage) => {
      if(message.uuid) pendingAnimations.current.push(message.id);
      setLiveHistory((history) => ({
        ...history,
        hasEarlier: history.hasEarlier || history.messages.length === CHAT_PAGE_SIZE,
        messages: [...history.messages.slice(1 - CHAT_PAGE_SIZE), message]
      }));
    });
    ws.subscribe("sent", (id: number) => {
      pendingAnimations.current.push(id);
      setSentMessageId(id);
      setSending(false);
      setText("");
    });
    ws.subscribe("send-error", (reason: "invalid" | "rate" | "failed") => {
      setSending(false);
      setError(reason);
    });
    return () => {
      active = false;
      client.current = null;
      ws.close();
    };
  }, [supported, attempt, versionLoaded]);

  const browsing = Boolean(selectedDate || searchString);
  const archiveDate = selectedDate ?? today;
  const archiveLosses = Object.entries(archiveStatus?.dropped ?? {})
    .filter(([date]) => date === archiveDate || !availableDates.includes(date));
  const retryingArchive = status === "connected" && archiveStatus?.retrying;
  const requestHistory = useCallback((date: string, query: string, caseSensitive: boolean, archiveView: boolean, before?: number) => {
    const id = ++requestId.current;
    pendingHistory.current = { id, browsing: archiveView, prepend: before !== undefined };
    setHistoryError(false);
    setLoadingHistory(true);
    try {
      client.current?.send("history", { requestId: id, date, query, caseSensitive, before });
    } catch {
      pendingHistory.current = null;
      prependAnchor.current = null;
      setLoadingHistory(false);
      setHistoryError(true);
    }
  }, []);

  useEffect(() => {
    if(!browsing || !archiveDate || status !== "connected") return;
    const timer = window.setTimeout(() => {
      requestHistory(archiveDate, searchString, searchCaseSensitive, true);
    }, searchString ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [archiveDate, browsing, requestHistory, searchCaseSensitive, searchString, status]);

  const scrollToLatest = () => {
    const element = viewport.current;
    if(element) element.scrollTop = element.scrollHeight;
  };

  useEffect(() => {
    const ids = pendingAnimations.current.splice(0);
    if(browsing || !ids.length || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for(const id of ids) {
      viewport.current?.querySelector(`[data-chat-message-id="${id}"]`)?.animate(
        [{ opacity: 0.55, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: 160, easing: "ease-out" }
      );
    }
  }, [liveHistory, sentMessageId, browsing]);

  useKeydown("f", { ctrl: true }, (event) => {
    if(!supported) return;
    event.preventDefault();
    setShowSearch(true);
  });
  useKeydown("Escape", {}, () => {
    if(!showSearch) return;
    setShowSearch(false);
    setSearchString("");
    resetHistoryWindow();
  });

  const currentPage = browsing ? dayHistory : (pausedLiveHistory ?? liveHistory);
  const visibleMessages = currentPage.messages;
  const emptyMessage = historyError
    ? $("chat.error.history")
    : loadingHistory ? $("chat.history-loading") : $(searchString ? "chat.search-empty" : "chat.empty");

  useLayoutEffect(() => {
    const element = viewport.current;
    if(!element) return;
    const anchor = prependAnchor.current;
    prependAnchor.current = null;
    if(anchor?.element.isConnected) {
      element.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
    } else if(followLatest.current) {
      scrollToLatest();
    }
  }, [visibleMessages, pausedLiveHistory]);

  const resetHistoryWindow = () => {
    pendingHistory.current = null;
    prependAnchor.current = null;
    followLatest.current = true;
    setAwayFromBottom(false);
    setDayHistory(EMPTY_PAGE);
    setLoadingHistory(false);
    setHistoryError(false);
    setPausedLiveHistory(null);
  };

  const selectDate = (date: string | null) => {
    if(date === selectedDate) return;
    setSelectedDate(date);
    resetHistoryWindow();
  };

  const loadEarlier = () => {
    const oldest = visibleMessages[0];
    if(!archiveDate || !oldest || loadingHistory || status !== "connected") return;
    followLatest.current = false;
    if(!browsing) setPausedLiveHistory((current) => current ?? liveHistory);
    requestHistory(archiveDate, searchString, searchCaseSensitive, browsing, oldest.id);
  };

  const send = () => {
    if(status !== "connected" || sending || !client.current || !text.trim()) return;
    if([...text].length > 256) {
      setError("invalid");
      return;
    }
    setError(null);
    setSending(true);
    try {
      client.current.send("send", text);
    } catch {
      setSending(false);
      setError("failed");
    }
  };

  return (
    <SubPage title={$("sidebar.server.chat")} showHeader={false} className="min-h-0 gap-0">
      {!supported
        ? <p className="text-muted-foreground">{data ? $("chat.unavailable") : $("chat.connecting")}</p>
        : (
          <section className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-hidden rounded-xl border bg-background">
            <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
              <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <span className={cn("size-2 rounded-full bg-muted-foreground", status === "connected" && "bg-green-500")}/>
                {status === "connected" ? $("chat.connected") : status === "connecting" ? $("chat.connecting") : $("chat.disconnected")}
              </span>
              <div className="flex items-center gap-2">
                {today && <ChatDatePicker today={today} selected={selectedDate} availableDates={availableDates} onSelect={selectDate}/>}
                {status === "disconnected" && (
                  <Button variant="outline" size="sm" onClick={() => {
                    setStatus("connecting");
                    setAttempt((value) => value + 1);
                  }}>
                    {$("chat.reconnect")}
                  </Button>
                )}
              </div>
            </div>
            {(retryingArchive || archiveLosses.length > 0) && (
              <div role="status" className="border-b bg-muted px-4 py-2 text-sm">
                {retryingArchive && <p>{$("chat.archive-retrying")}</p>}
                {archiveLosses.map(([date, count]) => <p key={date}>{$("chat.archive-dropped", date, count)}</p>)}
              </div>
            )}
            {showSearch && (
              <div className="border-b px-4 py-2">
                <MessageSearch
                  placeholder={$("chat.search")}
                  maxLength={256}
                  searchString={searchString}
                  setSearchString={(value) => {
                    setSearchString(value);
                    resetHistoryWindow();
                  }}
                  searchCaseSensitive={searchCaseSensitive}
                  setSearchCaseSensitive={(value) => {
                    setSearchCaseSensitive(value);
                    resetHistoryWindow();
                  }}/>
              </div>
            )}
            <div className="relative flex min-h-0 flex-1 flex-col">
              <div
                ref={viewport}
                className="o-scrollbar flex-1 space-y-4 overflow-y-auto p-4"
                onScroll={({ currentTarget }) => {
                  const nearBottom = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 32;
                  if(!browsing && !nearBottom) setPausedLiveHistory((current) => current ?? liveHistory);
                  followLatest.current = nearBottom && (browsing || pausedLiveHistory === null);
                  setAwayFromBottom(!nearBottom);
                }}>
                {currentPage.hasEarlier && (
                  <div className="text-center">
                    <Button variant="outline" size="sm" disabled={loadingHistory || status !== "connected"} onClick={loadEarlier}>
                      {$("chat.load-earlier")}
                    </Button>
                  </div>
                )}
                {historyError && visibleMessages.length > 0 && <p role="alert" className="text-center text-sm text-destructive">{$("chat.error.history")}</p>}
                {visibleMessages.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{emptyMessage}</p>}
                {visibleMessages.map(({ id, name, uuid, text, time }) => (
                  <div key={id} className={cn("flex flex-col items-start gap-1", !uuid && "items-end")}>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {uuid && <PlayerAvatar name={name} className="rounded-sm"/>}
                      <span className="font-semibold text-foreground">{name}</span>
                      <time dateTime={new Date(time).toISOString()}>
                        {new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </time>
                    </div>
                    <p data-chat-message-id={id} className={cn("max-w-[90%] rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", !uuid && "bg-primary text-primary-foreground")}>{text}</p>
                  </div>
                ))}
              </div>
              {(awayFromBottom || (!browsing && pausedLiveHistory !== null)) && (
                <Button variant="outline" size="sm" className="absolute bottom-2 left-1/2 -translate-x-1/2" onClick={() => {
                  followLatest.current = true;
                  setAwayFromBottom(false);
                  if(!browsing && pausedLiveHistory) {
                    if(pendingHistory.current && !pendingHistory.current.browsing) {
                      pendingHistory.current = null;
                      setLoadingHistory(false);
                    }
                    setPausedLiveHistory(null);
                    setHistoryError(false);
                  } else {
                    scrollToLatest();
                  }
                }}>
                  {$("chat.latest")}
                </Button>
              )}
            </div>
            {!selectedDate && (
              <div className="border-t p-3">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={$("chat.placeholder")}
                    placeholder={$("chat.placeholder")}
                    value={text}
                    readOnly={sending}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                      if(event.key === "Enter" && !event.nativeEvent.isComposing) send();
                    }}/>
                  <Button disabled={status !== "connected" || sending || !text.trim()} onClick={send}>
                    <Send />
                    {$("chat.send")}
                  </Button>
                </div>
                {error && <p role="alert" className="mt-2 text-sm text-destructive">{error === "invalid" ? $("chat.error.invalid") : error === "rate" ? $("chat.error.rate") : $("chat.error.send")}</p>}
              </div>
            )}
          </section>
        )}
    </SubPage>
  );
}
