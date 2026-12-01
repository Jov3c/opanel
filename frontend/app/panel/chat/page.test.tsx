import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("renders history in batches and searches older retained messages", () => {
  const { container } = render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  const history = Array.from({ length: 3000 }, (_, index) => ({
    id: index + 1,
    time: index + 1,
    name: "Server",
    text: `Message ${index + 1}`
  }));

  act(() => listeners.get("init")?.(history));
  const renderedCount = () => container.querySelectorAll("[data-chat-message-id]").length;
  expect(renderedCount()).toBe(100);
  expect(screen.getByText("Message 2901")).toBeInTheDocument();
  expect(screen.queryByText("Message 2900")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /chat\.load-earlier|加载更早的消息/ }));
  expect(renderedCount()).toBe(200);
  expect(screen.getByText("Message 2900")).toBeInTheDocument();

  fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
  const search = screen.getByRole("textbox", { name: /chat\.search|搜索聊天记录/ });
  fireEvent.change(search, { target: { value: "Message 1" } });
  expect(renderedCount()).toBe(100);
  fireEvent.change(search, { target: { value: "Message 1234" } });
  expect(renderedCount()).toBe(1);
  expect(screen.getByText("Message 1234")).toBeInTheDocument();

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(renderedCount()).toBe(100);
  expect(screen.getByText("Message 3000")).toBeInTheDocument();

  act(() => listeners.get("message")?.({
    id: 3001, time: 3001, name: "Server", text: "Message 3001"
  }));
  expect(screen.getByText("Message 3001")).toBeInTheDocument();
  fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
  fireEvent.change(screen.getByRole("textbox", { name: /chat\.search|搜索聊天记录/ }), {
    target: { value: "^Message 1$" }
  });
  const regexButton = container.querySelector("button:has(svg.lucide-regex)")!;
  fireEvent.click(regexButton);
  expect(screen.getByText("Message 1")).toBeInTheDocument();

  act(() => {
    listeners.get("init")?.([]);
    listeners.get("history-today")?.("2026-12-02");
  });
  expect(screen.queryByText("Message 1")).not.toBeInTheDocument();
});

it("requests the selected date and switches back to live chat", () => {
  render(
    <VersionContext.Provider value={createMockVersionContext({ chat: true })}>
      <ChatPage/>
    </VersionContext.Provider>
  );
  const live = { id: 2, time: 2, name: "Server", text: "Live message" };
  const archived = { id: 1, time: 1, name: "Server", text: "Archived message" };
  act(() => {
    listeners.get("init")?.([live]);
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
  expect(send).toHaveBeenCalledWith("history", "2026-12-01");
  expect(screen.queryByText("Live message")).not.toBeInTheDocument();
  act(() => listeners.get("history")?.({ date: "2026-11-30", messages: [live] }));
  expect(screen.queryByText("Live message")).not.toBeInTheDocument();
  act(() => listeners.get("history")?.({ date: "2026-12-01", messages: [archived] }));
  expect(screen.getByText("Archived message")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "2026-12-01" }));
  fireEvent.click(screen.getByRole("button", { name: /chat\.live|返回实时聊天/ }));
  expect(screen.getByText("Live message")).toBeInTheDocument();
  expect(screen.queryByText("Archived message")).not.toBeInTheDocument();
});
