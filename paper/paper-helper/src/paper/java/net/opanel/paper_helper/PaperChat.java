package net.opanel.paper_helper;

import io.papermc.paper.event.player.ChatEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import net.opanel.event.EventManager;
import net.opanel.event.EventType;
import net.opanel.event.OPanelPlayerChatEvent;
import org.bukkit.Bukkit;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.function.Consumer;

public final class PaperChat implements Listener {
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlayerChat(ChatEvent event) {
        var viewers = event.viewers();
        if(!viewers.contains(Bukkit.getConsoleSender()) || !viewers.containsAll(Bukkit.getOnlinePlayers())) return;

        var player = event.getPlayer();
        var text = PlainTextComponentSerializer.plainText().serialize(event.message());
        EventManager.get().emit(EventType.PLAYER_CHAT, new OPanelPlayerChatEvent(
                player.getName(), player.getUniqueId().toString(), text, System.currentTimeMillis()));
    }

    public static void broadcast(JavaPlugin plugin, TaskRunner runner, String text, Consumer<Boolean> completed) {
        runner.runTask(() -> {
            boolean success = false;
            try {
                success = Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "minecraft:say " + text);
            } catch (RuntimeException e) {
                plugin.getLogger().warning("Chat broadcast failed.");
            }
            completed.accept(success);
        });
    }
}
