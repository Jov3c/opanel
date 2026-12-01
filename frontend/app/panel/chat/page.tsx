"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Send } from "lucide-react";
import { MessageSearch, matchesSearch, parseSearchRegex } from "@/components/message-search";
import { useKeydown } from "@/hooks/use-keydown";
import { PlayerAvatar } from "@/components/player-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VersionContext } from "@/contexts/api-context";
import { emitter } from "@/lib/emitter";
import { $ } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ChatClient, type ChatDayHistory, type ChatMessage } from "@/lib/ws/chat";
import { ChatDatePicker } from "./chat-date-picker";
import { SubPage } from "../sub-page";

const CHAT_PAGE_SIZE = 100;

export default function ChatPage() {
  const data = useContext(VersionContext);
  const supported = data?.chat === true;
  const versionLoaded = data !== undefined;
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [today, setToday] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dayHistory, setDayHistory] = useState<ChatDayHistory | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [renderLimit, setRenderLimit] = useState(CHAT_PAGE_SIZE);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [showSearch, setShowSearch] = useState(false);
  const [searchString, setSearchString] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegexMode, setSearchRegexMode] = useState(false);
  const [text, setText] = useState("");
  const [sentMessageId, setSentMessageId] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"invalid" | "rate" | "failed" | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const pendingAnimations = useRef<number[]>([]);
  const prependAnchor = useRef<{ element: Element, top: number } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const requestedDate = useRef<string | null>(null);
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
      setStatus("disconnected");
      setSending(false);
    });
    client.current = ws;
    ws.subscribe("init", (history: ChatMessage[]) => {
      emitter.emit("loading-done");
      pendingAnimations.current = [];
      setSentMessageId(null);
      prependAnchor.current = null;
      followLatest.current = true;
      setAwayFromBottom(false);
      setRenderLimit(CHAT_PAGE_SIZE);
      setMessages(history);
      setStatus("connected");
    });
    ws.subscribe("history-dates", (dates: string[]) => setAvailableDates(dates));
    ws.subscribe("history-today", (date: string) => setToday(date));
    ws.subscribe("history", (history: ChatDayHistory) => {
      if(history.date === requestedDate.current) setDayHistory(history);
    });
    ws.subscribe("history-error", (date: string) => {
      if(date === requestedDate.current) setHistoryError(date);
    });
    ws.subscribe("message", (message: ChatMessage) => {
      if(message.uuid) pendingAnimations.current.push(message.id);
      setMessages((history) => [...history, message]);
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

  useEffect(() => {
    if(selectedDate && status === "connected") client.current?.send("history", selectedDate);
  }, [selectedDate, status]);

  const scrollToLatest = () => {
    const element = viewport.current;
    if(element) element.scrollTop = element.scrollHeight;
  };

  useEffect(() => {
    if(followLatest.current) scrollToLatest();
  }, [messages, dayHistory]);

  useEffect(() => {
    const ids = pendingAnimations.current.splice(0);
    if(selectedDate || !ids.length || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for(const id of ids) {
      viewport.current?.querySelector(`[data-chat-message-id="${id}"]`)?.animate(
        [{ opacity: 0.55, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: 160, easing: "ease-out" }
      );
    }
  }, [messages, sentMessageId, selectedDate]);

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

  const matchingMessages = useMemo(() => {
    const source = selectedDate ? (dayHistory?.date === selectedDate ? dayHistory.messages : []) : messages;
    if(!searchString) return source;
    const filter = searchRegexMode ? parseSearchRegex(searchString) : searchString;
    return source.filter(({ name, text }) => (
      matchesSearch(name, filter, searchCaseSensitive) || matchesSearch(text, filter, searchCaseSensitive)
    ));
  }, [messages, dayHistory, selectedDate, searchString, searchRegexMode, searchCaseSensitive]);
  const visibleMessages = matchingMessages.slice(-renderLimit);
  const emptyMessage = selectedDate && historyError === selectedDate
    ? $("chat.history-failed")
    : selectedDate && dayHistory?.date !== selectedDate && status === "connected"
      ? $("chat.history-loading")
      : $(searchString ? "chat.search-empty" : "chat.empty");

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
  }, [renderLimit, searchString, searchRegexMode, searchCaseSensitive]);

  const resetHistoryWindow = () => {
    prependAnchor.current = null;
    followLatest.current = true;
    setAwayFromBottom(false);
    setRenderLimit(CHAT_PAGE_SIZE);
  };

  const selectDate = (date: string | null) => {
    if(date === selectedDate) return;
    requestedDate.current = date;
    setSelectedDate(date);
    setDayHistory(null);
    setHistoryError(null);
    resetHistoryWindow();
  };

  const loadEarlier = () => {
    const firstMessage = viewport.current?.querySelector("[data-chat-message-id]");
    if(!firstMessage) return;
    followLatest.current = false;
    prependAnchor.current = { element: firstMessage, top: firstMessage.getBoundingClientRect().top };
    setRenderLimit((limit) => limit + CHAT_PAGE_SIZE);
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
            {showSearch && (
              <div className="border-b px-4 py-2">
                <MessageSearch
                  placeholder={$("chat.search")}
                  searchString={searchString}
                  setSearchString={(value) => {
                    setSearchString(value);
                    resetHistoryWindow();
                  }}
                  searchCaseSensitive={searchCaseSensitive}
                  setSearchCaseSensitive={(value) => {
                    setSearchCaseSensitive(value);
                    resetHistoryWindow();
                  }}
                  searchRegexMode={searchRegexMode}
                  setSearchRegexMode={(value) => {
                    setSearchRegexMode(value);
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
                  followLatest.current = nearBottom;
                  setAwayFromBottom(!nearBottom);
                }}>
                {matchingMessages.length > renderLimit && (
                  <div className="text-center">
                    <Button variant="outline" size="sm" onClick={loadEarlier}>
                      {$("chat.load-earlier")}
                    </Button>
                  </div>
                )}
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
              {awayFromBottom && (
                <Button variant="outline" size="sm" className="absolute bottom-2 left-1/2 -translate-x-1/2" onClick={() => {
                  resetHistoryWindow();
                  scrollToLatest();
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
                {error && <p role="alert" className="mt-2 text-sm text-destructive">{error === "invalid" ? $("chat.invalid") : error === "rate" ? $("chat.rate") : $("chat.failed")}</p>}
              </div>
            )}
          </section>
        )}
    </SubPage>
  );
}
