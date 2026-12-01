package net.opanel.common.features;

import java.util.function.Consumer;

public interface ChatFeature {
    void broadcastChat(String text, Consumer<Boolean> completed);
}
