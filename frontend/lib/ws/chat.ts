import { WebSocketClient } from ".";

export interface ChatMessage {
  id: number
  time: number
  name: string
  uuid?: string
  text: string
}

export interface ChatHistoryPage {
  requestId: number
  hasEarlier: boolean
  messages: ChatMessage[]
}

export interface ChatArchiveStatus {
  retrying: boolean
  dropped: Record<string, number>
}

export class ChatClient extends WebSocketClient<"init" | "message" | "send" | "sent" | "send-error" | "history" | "history-error" | "history-today" | "history-dates" | "archive-status"> {
  constructor(private readonly disconnected: () => void) {
    super("/socket/chat");
  }

  protected onOpen() {}
  protected onClose() { this.disconnected(); }
  protected onError() { this.disconnected(); }
}
