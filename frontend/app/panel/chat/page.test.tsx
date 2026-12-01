import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VersionContext } from "@/contexts/api-context";
import { createMockVersionContext } from "@/test/contexts-helper";
import ChatPage from "./page";

afterEach(() => cleanup());

const { listeners } = vi.hoisted(() => ({
  listeners: new Map<string, (data: unknown) => void>()
}));

vi.mock("@/lib/ws/chat", () => ({
  ChatClient: class {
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
  const history = Array.from({ length: 200 }, (_, index) => ({
    id: index + 1,
    time: index + 1,
    name: "Server",
    text: `Message ${index + 1}`
  }));

  act(() => listeners.get("init")?.(history));
  const renderedCount = () => container.querySelectorAll("[data-chat-message-id]").length;
  expect(renderedCount()).toBe(100);
  expect(screen.getByText("Message 101")).toBeInTheDocument();
  expect(screen.queryByText("Message 100")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /chat\.load-earlier|加载更早的消息/ }));
  expect(renderedCount()).toBe(200);
  expect(screen.getByText("Message 100")).toBeInTheDocument();

  fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
  const search = screen.getByRole("textbox", { name: /chat\.search|搜索聊天记录/ });
  fireEvent.change(search, { target: { value: "Message 1" } });
  expect(renderedCount()).toBe(100);
  fireEvent.change(search, { target: { value: "Message 123" } });
  expect(renderedCount()).toBe(1);
  expect(screen.getByText("Message 123")).toBeInTheDocument();

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(renderedCount()).toBe(100);
  expect(screen.getByText("Message 200")).toBeInTheDocument();


});
