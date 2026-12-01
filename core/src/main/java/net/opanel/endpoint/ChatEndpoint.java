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
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Predicate;

public final class ChatEndpoint extends BaseEndpoint {
    private static final Path LEGACY_HISTORY_FILE = OPanel.OPANEL_DIR_PATH.resolve("chat-history.json");
    private static final Path ARCHIVE_DIRECTORY = OPanel.OPANEL_DIR_PATH.resolve("chat");
    private static final Gson GSON = new Gson();
    private static final int TEXT_LIMIT = 256;
    private static final int PAGE_SIZE = 100;
    private static final int ARCHIVE_QUEUE_LIMIT = 3000;

    private record HistoryRequest(long requestId, String date, Long before, String query, boolean caseSensitive) {}
    private record HistoryPage(long requestId, List<Message> messages, boolean hasEarlier) {}
    private record ArchiveStatus(boolean retrying, Map<LocalDate, Long> dropped) {}

    private record Message(long id, long time, String name, String uuid, String text) {}

    private final ChatFeature chat;
    private final List<Message> history = new ArrayList<>();
    private final List<Message> pendingArchive = new ArrayList<>();
    private final TreeSet<LocalDate> availableDates = new TreeSet<>();
    private final Map<LocalDate, Long> droppedArchiveMessages = new HashMap<>();
    private boolean hasEarlierLiveMessages;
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
    private boolean archiveQueueFull;
    private boolean archiveRetrying;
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
        sendMessage(ctx.session, archiveStatusPacket());
        clients.put(ctx.session, new Client(ctx.cookie("token"), 0L));
        subscribe(ctx.session, "send", String.class, this::sendChat);
        subscribe(ctx.session, "history", HistoryRequest.class, this::sendDayHistory);
    }

    private List<String> availableDateStrings() {
        return availableDates.stream().map(LocalDate::toString).toList();
    }

    private Packet<ArchiveStatus> archiveStatusPacket() {
        return new Packet<>("archive-status", new ArchiveStatus(archiveRetrying, Map.copyOf(droppedArchiveMessages)));
    }

    private void broadcastArchiveUpdate(Packet<?> packet) {
        for(var entry : List.copyOf(clients.entrySet())) {
            if(isAuthorized(entry.getValue().token())) sendMessage(entry.getKey(), packet);
        }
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
        sendMessage(session, new Packet<>("init", new HistoryPage(0, List.copyOf(history), hasEarlierLiveMessages)));
        sendMessage(session, new Packet<>("history-today", liveDate.toString()));
    }

    private void rollLiveDate() {
        LocalDate currentDate = LocalDate.now();
        if(currentDate.equals(liveDate) || closed) return;
        liveDate = currentDate;
        history.clear();
        hasEarlierLiveMessages = false;
        for(var entry : List.copyOf(clients.entrySet())) {
            if(isAuthorized(entry.getValue().token())) sendLiveHistory(entry.getKey());
        }
    }

    private void sendDayHistory(WsContext ctx, HistoryRequest request) {
        if(!isAuthorized(ctx.cookie("token"))) {
            ctx.closeSession(1008, "Unauthorized.");
            return;
        }
        if(request == null || request.date() == null || request.date().length() != 10
                || (request.query() != null && request.query().length() > TEXT_LIMIT)) return;
        try {
            LocalDate day = LocalDate.parse(request.date());
            String query = request.query() == null ? "" : request.query();
            String needle = request.caseSensitive() ? query : query.toLowerCase(Locale.ROOT);
            Predicate<Message> matches = message ->
                    (request.before() == null || message.id() < request.before())
                    && (needle.isEmpty() || matchesText(message.name(), needle, request.caseSensitive())
                        || matchesText(message.text(), needle, request.caseSensitive()));
            sendMessage(ctx.session, new Packet<>("history", readHistoryPage(day, request.requestId(), matches)));
        } catch (IOException | DateTimeParseException e) {
            sendMessage(ctx.session, new Packet<>("history-error", request.requestId()));
        }
    }

    private static boolean matchesText(String value, String needle, boolean caseSensitive) {
        return (caseSensitive ? value : value.toLowerCase(Locale.ROOT)).contains(needle);
    }

    private HistoryPage readHistoryPage(LocalDate day, long requestId, Predicate<Message> matches) throws IOException {
        var results = new TreeMap<Long, Message>();
        Consumer<Message> collect = message -> {
            if(!matches.test(message)) return;
            results.put(message.id(), message);
            if(results.size() > PAGE_SIZE + 1) results.pollFirstEntry();
        };
        synchronized(this) {
            for(Message message : pendingArchive) {
                if(messageDate(message).equals(day)) collect.accept(message);
            }
            if(day.equals(liveDate)) history.forEach(collect);
        }
        scanArchive(day, collect);
        boolean hasEarlier = results.size() > PAGE_SIZE;
        if(hasEarlier) results.pollFirstEntry();
        return new HistoryPage(requestId, List.copyOf(results.values()), hasEarlier);
    }

    private static LocalDate messageDate(Message message) {
        return Instant.ofEpochMilli(message.time()).atZone(ZoneId.systemDefault()).toLocalDate();
    }

    private void scanArchive(LocalDate day, Consumer<Message> accept) throws IOException {
        Path file = ARCHIVE_DIRECTORY.resolve(day + ".jsonl");
        if(!Files.exists(file)) return;
        try(var reader = Files.newBufferedReader(file)) {
            String line;
            while((line = reader.readLine()) != null) {
                Message message = parseArchivedMessage(line);
                if(message != null) accept.accept(message);
            }
        }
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
            var remaining = new HashSet<Long>();
            for(Message message : batch.getValue()) remaining.add(message.id());
            if(reconcileArchive) scanArchive(day, message -> remaining.remove(message.id()));
            Path file = ARCHIVE_DIRECTORY.resolve(day + ".jsonl");
            StringBuilder lines = new StringBuilder();
            for(Message message : batch.getValue()) {
                if(remaining.remove(message.id())) {
                    if(lines.isEmpty()) lines.append('\n');
                    lines.append(GSON.toJson(message)).append('\n');
                }
            }
            if(!lines.isEmpty()) Files.writeString(file, lines, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            synchronized(this) {
                if(availableDates.add(day)) {
                    broadcastArchiveUpdate(new Packet<>("history-dates", availableDateStrings()));
                }
            }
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
        enqueueArchive(message);
        rollLiveDate();
        LocalDate date = messageDate(message);
        boolean liveMessage = date.equals(liveDate);
        if(liveMessage) {
            if(history.size() == PAGE_SIZE) {
                history.removeFirst();
                hasEarlierLiveMessages = true;
            }
            history.add(message);
        }
        if(!liveMessage) return message.id();
        for(var entry : List.copyOf(clients.entrySet())) {
            var session = entry.getKey();
            if(isAuthorized(entry.getValue().token())) {
                sendMessage(session, new Packet<>("message", message));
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

    private void enqueueArchive(Message message) {
        if(pendingArchive.size() < ARCHIVE_QUEUE_LIMIT) {
            pendingArchive.add(message);
        } else {
            droppedArchiveMessages.merge(messageDate(message), 1L, Long::sum);
            if(!archiveQueueFull) {
                archiveQueueFull = true;
                plugin.logger.warn("Chat archive queue is full. New messages will be skipped until saving resumes.");
            }
            broadcastArchiveUpdate(archiveStatusPacket());
        }
    }

    private void loadHistory() {
        if(Files.exists(LEGACY_HISTORY_FILE)) {
            try(var reader = Files.newBufferedReader(LEGACY_HISTORY_FILE)) {
                Message[] saved = GSON.fromJson(reader, Message[].class);
                if(saved != null) {
                    for(Message message : saved) {
                        if(message == null || message.name() == null || message.text() == null) continue;
                        enqueueArchive(message);
                        availableDates.add(messageDate(message));
                    }
                }
            } catch (IOException | JsonParseException e) {
                plugin.logger.warn("Could not read legacy chat history.");
            }
        }
        try {
            HistoryPage page = readHistoryPage(liveDate, 0, message -> true);
            history.addAll(page.messages());
            hasEarlierLiveMessages = page.hasEarlier();
        } catch (IOException e) {
            plugin.logger.warn("Could not read today's chat history.");
        }
        if(!history.isEmpty()) availableDates.add(liveDate);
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
                archiveQueueFull = false;
                if(archiveRetrying) {
                    archiveRetrying = false;
                    broadcastArchiveUpdate(archiveStatusPacket());
                }
            }
            reconcileArchive = false;
        } catch (IOException e) {
            reconcileArchive = true;
            synchronized(this) {
                if(!archiveRetrying) {
                    archiveRetrying = true;
                    plugin.logger.warn("Could not save chat history. Retrying.");
                    broadcastArchiveUpdate(archiveStatusPacket());
                }
            }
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
