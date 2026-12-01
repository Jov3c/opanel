import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VersionContext } from "@/contexts/api-context";
import { createMockVersionContext } from "@/test/contexts-helper";
import ChatPage from "./page";

afterEach(() => cleanup());

const { listeners, send } = vi.hoisted(() => ({
  listeners: new Map<string, (data: unknown) => void>(),
  send: vi.fn()
}));

vi.mock("@/lib/ws/chat", () => ({
  ChatClient: class {
    send = send;

    subscribe(type: string, listener: (data: unknown) => void) {
      listeners.set(type, listener);
    }

    close() {
      listeners.clear();
    }
  }
}));

vi.mock("../sub-page", () => ({
  SubPage: ({ children }: { children: ReactNode }) => <main>{children}</main>
}));

const message = (id: number) => ({ id, time: id, name: "Server", text: `Message ${id}` });
const page = (messages: ReturnType<typeof message>[], hasEarlier = false, requestId = 0) => ({
  requestId, messages, hasEarlier
});

it("clears the archive retry warning after recovery and keeps the loss notice", () => {
  render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  const retry = /chat\.archive-retrying|聊天记录写入失败/;
  const dropped = /chat\.archive-dropped|有 12 条聊天消息未能归档/;
  act(() => {
    listeners.get("init")?.(page([]));
    listeners.get("history-today")?.("2026-12-01");
    listeners.get("archive-status")?.({ retrying: true, dropped: { "2026-12-01": 12 } });
  });
  expect(screen.getByText(retry)).toBeInTheDocument();
  expect(screen.getByText(dropped)).toBeInTheDocument();

  act(() => listeners.get("archive-status")?.({ retrying: false, dropped: { "2026-12-01": 12 } }));
  expect(screen.queryByText(retry)).not.toBeInTheDocument();
  expect(screen.getByText(dropped)).toBeInTheDocument();
});

it("requests older pages and searches beyond the live window", async () => {
  const { container } = render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  act(() => {
    listeners.get("init")?.(page(Array.from({ length: 100 }, (_, index) => message(19901 + index)), true));
    listeners.get("history-today")?.("2026-12-01");
  });
  const count = () => container.querySelectorAll("[data-chat-message-id]").length;
  expect(count()).toBe(100);

  fireEvent.click(screen.getByRole("button", { name: /chat\.load-earlier|加载更早的消息/ }));
  expect(send).toHaveBeenLastCalledWith("history", expect.objectContaining({ requestId: 1, before: 19901 }));
  act(() => listeners.get("history")?.(page(Array.from({ length: 100 }, (_, index) => message(19801 + index)), true, 1)));
  expect(count()).toBe(200);

  fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
  fireEvent.change(screen.getByRole("textbox", { name: /chat\.search|搜索聊天记录/ }), { target: { value: "oldest" } });
  await waitFor(() => expect(send).toHaveBeenLastCalledWith("history", expect.objectContaining({
    requestId: 2, date: "2026-12-01", query: "oldest"
  })));
  act(() => listeners.get("history")?.(page([message(1)], false, 1)));
  expect(screen.queryByText("Message 1")).not.toBeInTheDocument();
  act(() => listeners.get("history")?.(page([message(1)], false, 2)));
  expect(count()).toBe(1);
  expect(screen.getByText("Message 1")).toBeInTheDocument();

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(count()).toBe(100);
  act(() => listeners.get("message")?.(message(20001)));
  expect(count()).toBe(100);
  expect(screen.getByText("Message 20001")).toBeInTheDocument();
  act(() => listeners.get("init")?.(page([])));
  expect(count()).toBe(0);
});

it("keeps the earliest loaded message and cursor while new live messages arrive", () => {
  render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  act(() => {
    listeners.get("init")?.(page(Array.from({ length: 100 }, (_, index) => message(101 + index)), true));
    listeners.get("history-today")?.("2026-12-01");
  });
  const earlier = /chat\.load-earlier|加载更早的消息/;
  fireEvent.click(screen.getByRole("button", { name: earlier }));
  act(() => listeners.get("history")?.(page(Array.from({ length: 100 }, (_, index) => message(1 + index)), false, 1)));
  act(() => listeners.get("message")?.(message(201)));
  expect(screen.getByText("Message 1")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: earlier })).not.toBeInTheDocument();
  expect(screen.queryByText("Message 201")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /chat\.latest|回到最新消息/ }));
  expect(screen.getByText("Message 201")).toBeInTheDocument();
  expect(screen.queryByText("Message 1")).not.toBeInTheDocument();
});

it("scrolls to the latest message when the paused list has not changed", () => {
  const { container } = render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  act(() => listeners.get("init")?.(page(Array.from({ length: 100 }, (_, index) => message(index + 1)))));
  const viewport = container.querySelector<HTMLDivElement>(".o-scrollbar")!;
  let scrollTop = 200;
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1200 },
    clientHeight: { value: 300 },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.min(value, 900); }
    }
  });
  fireEvent.scroll(viewport);
  fireEvent.click(screen.getByRole("button", { name: /chat\.latest|回到最新消息/ }));
  expect(viewport.scrollTop).toBe(900);
});

it("requests the selected date and switches back to live chat", async () => {
  render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  const live = { id: 2, time: 2, name: "Server", text: "Live message" };
  const archived = { id: 1, time: 1, name: "Server", text: "Archived message" };
  act(() => {
    listeners.get("init")?.(page([live]));
    listeners.get("history-dates")?.(["2026-12-01"]);
    listeners.get("history-today")?.("2026-12-01");
  });
  fireEvent.click(screen.getByRole("button", { name: /chat\.date|按日期查看/ }));
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" }).format(new Date("2026-12-01"));
  const unavailable = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" }).format(new Date("2026-12-02"));
  expect(screen.getByRole("button", { name: unavailable })).toBeDisabled();
  act(() => listeners.get("history-today")?.("2026-12-02"));
  expect(screen.getByRole("button", { name: unavailable })).toBeDisabled();
  act(() => listeners.get("history-dates")?.(["2026-12-01", "2026-12-02"]));
  expect(screen.getByRole("button", { name: unavailable })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: date }));
  await waitFor(() => expect(send).toHaveBeenLastCalledWith("history", expect.objectContaining({ requestId: 1, date: "2026-12-01" })));
  expect(screen.queryByText("Live message")).not.toBeInTheDocument();
  act(() => listeners.get("history")?.(page([live], false, 0)));
  expect(screen.queryByText("Live message")).not.toBeInTheDocument();
  act(() => listeners.get("history")?.(page([archived], false, 1)));
  expect(screen.getByText("Archived message")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "2026-12-01" }));
  fireEvent.click(screen.getByRole("button", { name: /chat\.live|返回实时聊天/ }));
  expect(screen.getByText("Live message")).toBeInTheDocument();
  expect(screen.queryByText("Archived message")).not.toBeInTheDocument();
});
