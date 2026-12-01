package net.opanel.endpoint;

import com.google.gson.Gson;
import com.google.gson.JsonParseException;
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

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

public final class ChatEndpoint extends BaseEndpoint {
    private static final Path LEGACY_HISTORY_FILE = OPanel.OPANEL_DIR_PATH.resolve("chat-history.json");
    private static final Path ARCHIVE_DIRECTORY = OPanel.OPANEL_DIR_PATH.resolve("chat");
    private static final Gson GSON = new Gson();
    private static final int TEXT_LIMIT = 256;

    private record DayHistory(String date, List<Message> messages) {}

    private record Message(long id, long time, String name, String uuid, String text) {}

    private final ChatFeature chat;
    private final List<Message> history = new ArrayList<>();
    private final List<Message> pendingArchive = new ArrayList<>();
    private final TreeSet<LocalDate> availableDates = new TreeSet<>();
    private LocalDate liveDate = LocalDate.now();
    private record Client(String token, long lastSend) {}

    private final Map<Session, Client> clients = new HashMap<>();
    private final Consumer<OPanelPlayerChatEvent> listener;
    private final ScheduledExecutorService historyWriter = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "opanel-chat-history");
        thread.setDaemon(true);
        return thread;
    });
    private long messageId = System.currentTimeMillis() * 1000;
    private boolean reconcileArchive = true;
    private boolean closed;

    public ChatEndpoint(WsConfig ws, OPanel plugin, ChatFeature chat) {
        super(ws, plugin);
        this.chat = chat;
        loadAvailableDates();
        loadHistory();
        historyWriter.scheduleWithFixedDelay(this::flushHistory, 5, 5, TimeUnit.SECONDS);
        listener = event -> publish(event.time, event.name, event.uuid, event.text);
        EventManager.get().on(EventType.PLAYER_CHAT, listener);
    }

    @Override
    public synchronized void onConnect(WsContext ctx) {
        rollLiveDate();
        sendLiveHistory(ctx.session);
        sendMessage(ctx.session, new Packet<>("history-dates", availableDateStrings()));
        clients.put(ctx.session, new Client(ctx.cookie("token"), 0L));
        subscribe(ctx.session, "send", String.class, this::sendChat);
        subscribe(ctx.session, "history", String.class, this::sendDayHistory);

    }

    private List<String> availableDateStrings() {
        return availableDates.stream().map(LocalDate::toString).toList();
    }

    private void loadAvailableDates() {
        if(!Files.isDirectory(ARCHIVE_DIRECTORY)) return;
        try(var files = Files.list(ARCHIVE_DIRECTORY)) {
            for(Path file : files.filter(Files::isRegularFile).toList()) {
                String name = file.getFileName().toString();
                if(!name.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}\\.jsonl")) continue;
                try(var lines = Files.lines(file)) {
                    LocalDate day = LocalDate.parse(name.substring(0, 10));
                    if(lines.anyMatch(line -> parseArchivedMessage(line) != null)) availableDates.add(day);
                } catch (IOException | java.io.UncheckedIOException | DateTimeParseException e) {
                    plugin.logger.warn("Could not read chat archive date: " + name);
                }
            }
        } catch (IOException | java.io.UncheckedIOException e) {
            plugin.logger.warn("Could not list chat archives.");
        }
    }

    private void sendLiveHistory(Session session) {
        sendMessage(session, new Packet<>("init", List.copyOf(history)));
        sendMessage(session, new Packet<>("history-today", liveDate.toString()));
    }

    private void rollLiveDate() {
        LocalDate currentDate = LocalDate.now();
        if(currentDate.equals(liveDate) || closed) return;
        liveDate = currentDate;
        history.clear();
        for(var entry : List.copyOf(clients.entrySet())) {
            if(isAuthorized(entry.getValue().token())) sendLiveHistory(entry.getKey());
        }
    }

    private void sendDayHistory(WsContext ctx, String date) {
        if(!isAuthorized(ctx.cookie("token"))) {
            ctx.closeSession(1008, "Unauthorized.");
            return;
        }
        if(date == null || date.length() != 10) return;
        try {
            LocalDate day = LocalDate.parse(date);
            if(!day.toString().equals(date)) return;
            List<Message> pending;
            synchronized(this) {
                pending = pendingArchive.stream().filter(message -> messageDate(message).equals(day)).toList();
            }
            Map<Long, Message> messages = readArchive(day);
            for(Message message : pending) messages.put(message.id(), message);
            sendMessage(ctx.session, new Packet<>("history", new DayHistory(date, List.copyOf(messages.values()))));
        } catch (IOException | DateTimeParseException e) {
            sendMessage(ctx.session, new Packet<>("history-error", date));
        }
    }

    private static LocalDate messageDate(Message message) {
        return Instant.ofEpochMilli(message.time()).atZone(ZoneId.systemDefault()).toLocalDate();
    }

    private Map<Long, Message> readArchive(LocalDate day) throws IOException {
        Map<Long, Message> messages = new TreeMap<>();
        Path file = ARCHIVE_DIRECTORY.resolve(day + ".jsonl");
        if(!Files.exists(file)) return messages;
        try(var reader = Files.newBufferedReader(file)) {
            String line;
            while((line = reader.readLine()) != null) {
                Message message = parseArchivedMessage(line);
                if(message != null) messages.put(message.id(), message);
            }
        }
        return messages;
    }

    private static Message parseArchivedMessage(String line) {
        try {
            Message message = GSON.fromJson(line, Message.class);
            return message != null && message.name() != null && message.text() != null ? message : null;
        } catch (JsonParseException e) {
            return null;
        }
    }

    private void archiveMessages(List<Message> snapshot) throws IOException {
        Map<LocalDate, List<Message>> batches = new HashMap<>();
        for(Message message : snapshot) {
            batches.computeIfAbsent(messageDate(message), day -> new ArrayList<>()).add(message);
        }
        if(batches.isEmpty()) return;
        Files.createDirectories(ARCHIVE_DIRECTORY);
        for(var batch : batches.entrySet()) {
            LocalDate day = batch.getKey();
            Map<Long, Message> archived = reconcileArchive ? readArchive(day) : Map.of();
            Path file = ARCHIVE_DIRECTORY.resolve(day + ".jsonl");
            StringBuilder lines = new StringBuilder();
            for(Message message : batch.getValue()) {
                if(!archived.containsKey(message.id())) {
                    if(lines.isEmpty()) lines.append('\n');
                    lines.append(GSON.toJson(message)).append('\n');
                }
            }
            if(!lines.isEmpty()) Files.writeString(file, lines, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        }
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
        pendingArchive.add(message);
        rollLiveDate();
        LocalDate date = messageDate(message);
        boolean datesChanged = availableDates.add(date);
        boolean liveMessage = date.equals(liveDate);
        if(liveMessage) history.add(message);
        if(!datesChanged && !liveMessage) return message.id();
        var datesPacket = datesChanged ? new Packet<>("history-dates", availableDateStrings()) : null;
        for(var entry : List.copyOf(clients.entrySet())) {
            var session = entry.getKey();
            if(isAuthorized(entry.getValue().token())) {
                if(datesPacket != null) sendMessage(session, datesPacket);
                if(liveMessage) sendMessage(session, new Packet<>("message", message));
            } else {
                session.close(1008, "Unauthorized.", org.eclipse.jetty.websocket.api.Callback.NOOP);
            }
        }
        return message.id();
    }

    @Override
    public synchronized void onClose(WsCloseContext ctx) {
        clients.remove(ctx.session);
    }

    private void loadHistory() {
        Map<Long, Message> today = new TreeMap<>();
        try {
            today.putAll(readArchive(liveDate));
        } catch (IOException e) {
            plugin.logger.warn("Could not read today's chat history.");
        }
        if(Files.exists(LEGACY_HISTORY_FILE)) {
            try(var reader = Files.newBufferedReader(LEGACY_HISTORY_FILE)) {
                Message[] saved = GSON.fromJson(reader, Message[].class);
                if(saved != null) {
                    for(Message message : saved) {
                        if(message == null || message.name() == null || message.text() == null) continue;
                        pendingArchive.add(message);
                        availableDates.add(messageDate(message));
                        if(messageDate(message).equals(liveDate)) today.putIfAbsent(message.id(), message);
                    }
                }
            } catch (IOException | JsonParseException e) {
                plugin.logger.warn("Could not read legacy chat history.");
            }
        }
        if(!today.isEmpty()) availableDates.add(liveDate);
        history.addAll(today.values());
        for(Message message : history) messageId = Math.max(messageId, message.id());
    }

    private void flushHistory() {
        List<Message> snapshot;
        synchronized(this) {
            rollLiveDate();
            if(pendingArchive.isEmpty()) return;
            snapshot = List.copyOf(pendingArchive);
        }

        try {
            archiveMessages(snapshot);
            synchronized(this) {
                pendingArchive.subList(0, snapshot.size()).clear();
            }
            reconcileArchive = false;
        } catch (IOException e) {
            reconcileArchive = true;
            plugin.logger.warn("Could not save chat history.");
        }
    }

    @Override
    public void onShutdown() {
        EventManager.get().off(EventType.PLAYER_CHAT, listener);
        synchronized(this) {
            closed = true;
            clients.clear();
        }
        historyWriter.execute(this::flushHistory);
        historyWriter.shutdown();
        try {
            if(!historyWriter.awaitTermination(5, TimeUnit.SECONDS)) {
                plugin.logger.warn("Timed out while saving chat history.");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
