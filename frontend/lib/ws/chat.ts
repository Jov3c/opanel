import { WebSocketClient } from ".";

export interface ChatMessage {
  id: number
  time: number
  name: string
  uuid?: string
  text: string
}

export class ChatClient extends WebSocketClient<"init" | "message" | "send" | "sent" | "send-error"> {
  constructor(private readonly disconnected: () => void) {
    super("/socket/chat");
  }

  protected onOpen() {}
  protected onClose() { this.disconnected(); }
  protected onError() { this.disconnected(); }
}
