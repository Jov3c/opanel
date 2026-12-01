package net.opanel.endpoint;

import io.javalin.websocket.WsCloseContext;
import io.javalin.websocket.WsConfig;
import io.javalin.websocket.WsContext;
import net.opanel.OPanel;
import net.opanel.common.features.ChatFeature;
import net.opanel.event.EventManager;
import net.opanel.event.EventType;
import net.opanel.event.OPanelPlayerChatEvent;
import net.opanel.web.JwtManager;
import org.eclipse.jetty.websocket.api.Session;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

public final class ChatEndpoint extends BaseEndpoint {
    private static final int HISTORY_LIMIT = 200;
    private static final int TEXT_LIMIT = 256;

    private record Message(long id, long time, String name, String uuid, String text) {}

    private final ChatFeature chat;
    private final ArrayDeque<Message> history = new ArrayDeque<>();
    private record Client(String token, long lastSend) {}

    private final Map<Session, Client> clients = new HashMap<>();
    private final Consumer<OPanelPlayerChatEvent> listener;
    private long messageId;
    private boolean closed;

    public ChatEndpoint(WsConfig ws, OPanel plugin, ChatFeature chat) {
        super(ws, plugin);
        this.chat = chat;
        listener = event -> publish(event.time, event.name, event.uuid, event.text);
        EventManager.get().on(EventType.PLAYER_CHAT, listener);
    }

    @Override
    public synchronized void onConnect(WsContext ctx) {
        sendMessage(ctx.session, new Packet<>("init", List.copyOf(history)));
        clients.put(ctx.session, new Client(ctx.cookie("token"), 0L));
        subscribe(ctx.session, "send", String.class, this::sendChat);
    }

    private void sendChat(WsContext ctx, String input) {
        if(!isAuthorized(ctx.cookie("token"))) {
            ctx.closeSession(1008, "Unauthorized.");
            return;
        }
        if(input == null || input.length() > TEXT_LIMIT * 2 || input.isBlank()
                || input.codePointCount(0, input.length()) > TEXT_LIMIT
                || input.codePoints().anyMatch(c -> Character.isISOControl(c) || c == 0x2028 || c == 0x2029)) {
            sendMessage(ctx.session, new Packet<>("send-error", "invalid"));
            return;
        }

        synchronized(this) {
            Client previous = clients.get(ctx.session);
            if(previous == null) return;
            long now = System.currentTimeMillis();
            if(now - previous.lastSend() < 500) {
                sendMessage(ctx.session, new Packet<>("send-error", "rate"));
                return;
            }
            clients.put(ctx.session, new Client(previous.token(), now));
        }

        String text = input.strip();
        chat.broadcastChat(text, success -> {
            if(success) {
                Long id = publish(System.currentTimeMillis(), "Server", null, text);
                if(id != null) sendMessage(ctx.session, new Packet<>("sent", id));
            } else {
                sendMessage(ctx.session, new Packet<>("send-error", "failed"));
            }
        });
    }

    private boolean isAuthorized(String token) {
        var config = plugin.getConfig();
        return token != null && JwtManager.verifyToken(token, config.accessKey, config.salt);
    }

    private synchronized Long publish(long time, String name, String uuid, String text) {
        if(closed) return null;
        int length = text.codePointCount(0, text.length());
        if(length > TEXT_LIMIT) text = text.substring(0, text.offsetByCodePoints(0, TEXT_LIMIT)) + "…";
        Message message = new Message(++messageId, time, name, uuid, text);
        if(history.size() == HISTORY_LIMIT) history.removeFirst();
        history.addLast(message);
        for(var entry : List.copyOf(clients.entrySet())) {
            var session = entry.getKey();
            if(isAuthorized(entry.getValue().token())) sendMessage(session, new Packet<>("message", message));
            else session.close(1008, "Unauthorized.", org.eclipse.jetty.websocket.api.Callback.NOOP);
        }
        return message.id();
    }

    @Override
    public synchronized void onClose(WsCloseContext ctx) {
        clients.remove(ctx.session);
    }

    @Override
    public synchronized void onShutdown() {
        EventManager.get().off(EventType.PLAYER_CHAT, listener);
        closed = true;
        history.clear();
        clients.clear();
    }
}
