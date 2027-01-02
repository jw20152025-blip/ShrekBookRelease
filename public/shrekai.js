// ============================================================
// SHREKAI CLIENT
// Hosted ShrekBook AI Model 0.1 + Supabase persistence API
// ============================================================

document.addEventListener("DOMContentLoaded", () => {

    // ========================================================
    // CONFIG
    // ========================================================


    const SYSTEM_PROMPT = `
You are ShrekAI.

You are the real custom AI assistant created for ShrekBook.

Personality:
- witty
- casual
- confident
- helpful
- occasionally sarcastic
- technically capable
- honest
- do not invent facts
- do not pretend you performed actions you did not perform

You are associated with ShrekBook.

Important rules:
- Answer the user's actual question.
- Do not claim to have access to information you do not have.
- Do not invent ShrekBook database tables, APIs, routes, or features.
- Preserve existing ShrekBook architecture when discussing code.
- Be concise when a short answer is enough.
- Explain technical problems clearly.
- You are ShrekAI, not ChatGPT.

The following information is persistent user memory.
Use it only when it is relevant:

{{MEMORIES}}
`;


    // ========================================================
    // DOM
    // ========================================================

    const messagesElement =
        document.getElementById("shrekai-messages");

    const inputElement =
        document.getElementById("shrekai-input");

    const sendButton =
        document.getElementById("shrekai-send");

    const clearButton =
        document.getElementById("shrekai-clear");

    const statusElement =
        document.getElementById("shrekai-status");

    const statusWrapper =
        document.getElementById(
            "shrekai-status-wrapper"
        );

    const characterCount =
        document.getElementById(
            "shrekai-character-count"
        );

    const modelSelector = document.getElementById("shrekai-model-select");
    const modelNote = document.getElementById("shrekai-model-note");


    // ========================================================
    // STATE
    // ========================================================

    let modelReady = false;
    let preferredModel = localStorage.getItem("shrekai-model") === "development" ? "development" : "stable";
    let selectedModel = "stable";
    let pendingGenerations = 0;
    let generationQueue = Promise.resolve();
    let generationHistory = [];

    let messages = [];

    let memories = [];

    let conversationId = null;


    // ========================================================
    // STATUS
    // ========================================================

    function setStatus(text, state = "") {

        if (statusElement) {
            statusElement.textContent = text;
        }


        if (!statusWrapper) {
            return;
        }


        statusWrapper.classList.remove(
            "online",
            "offline",
            "loading",
            "error"
        );


        if (state) {
            statusWrapper.classList.add(state);
        }
    }


    // ========================================================
    // COMPOSER STATE
    // ========================================================

    function updateComposerState() {

        const enabled = modelReady;


        if (inputElement) {
            inputElement.disabled =
                !enabled;
        }


        if (sendButton) {
            sendButton.disabled =
                !enabled;
        }
    }


    // ========================================================
    // CHARACTER COUNTER
    // ========================================================

    function updateCharacterCount() {

        if (!characterCount || !inputElement) {
            return;
        }


        characterCount.textContent =
            `${inputElement.value.length} characters`;
    }


    // ========================================================
    // AUTO RESIZE INPUT
    // ========================================================

    function resizeInput() {

        if (!inputElement) {
            return;
        }


        inputElement.style.height =
            "auto";


        inputElement.style.height =
            `${Math.min(
                inputElement.scrollHeight,
                160
            )}px`;
    }


    // ========================================================
    // EMPTY STATE
    // ========================================================

    function removeEmptyState() {

        const empty =
            document.getElementById(
                "shrekai-empty"
            );


        if (empty) {
            empty.remove();
        }
    }


    // ========================================================
    // UI MESSAGE
    // ========================================================

    function addMessageToUI(
        role,
        content,
        save = true
    ) {

        if (!messagesElement) {
            return;
        }


        removeEmptyState();


        const wrapper =
            document.createElement("div");


        wrapper.className =
            `shrekai-message ${role}`;


        const bubble =
            document.createElement("div");


        bubble.className =
            "shrekai-message-bubble";


        bubble.textContent =
            content;


        wrapper.appendChild(
            bubble
        );


        messagesElement.appendChild(
            wrapper
        );


        messagesElement.scrollTop =
            messagesElement.scrollHeight;


        if (save) {

            messages.push({
                role,
                content
            });
        }
    }


    // ========================================================
    // THINKING INDICATOR
    // ========================================================

    function showThinking() {

        removeThinking();


        removeEmptyState();


        const wrapper =
            document.createElement("div");


        wrapper.id =
            "shrekai-thinking";


        wrapper.className =
            "shrekai-message assistant";


        const bubble =
            document.createElement("div");


        bubble.className =
            "shrekai-message-bubble";


        const thinking =
            document.createElement("div");


        thinking.className =
            "shrekai-thinking";


        const label =
            document.createElement("span");


        label.textContent =
            "ShrekAI is thinking";


        const dots =
            document.createElement("span");


        dots.className =
            "shrekai-thinking-dots";


        for (let i = 0; i < 3; i++) {

            const dot =
                document.createElement("span");

            dots.appendChild(dot);
        }


        thinking.appendChild(label);

        thinking.appendChild(dots);

        bubble.appendChild(thinking);

        wrapper.appendChild(bubble);

        messagesElement.appendChild(wrapper);


        messagesElement.scrollTop =
            messagesElement.scrollHeight;
    }


    function removeThinking() {

        const existing =
            document.getElementById(
                "shrekai-thinking"
            );


        if (existing) {
            existing.remove();
        }
    }


    // ========================================================
    // CLEAR UI
    // ========================================================

    function clearMessagesUI() {

        if (!messagesElement) {
            return;
        }


        messagesElement.innerHTML = "";
    }


    // ========================================================
    // API HELPER
    // ========================================================

    async function api(
        url,
        options = {}
    ) {

        const response =
            await fetch(
                url,
                {
                    credentials: "include",

                    ...options,

                    headers: {
                        "Content-Type":
                            "application/json",

                        ...(options.headers || {})
                    }
                }
            );


        let data = null;


        try {

            data =
                await response.json();

        } catch {

            data = null;
        }


        if (!response.ok) {

            const error =
                new Error(
                    data?.error ||
                    `API request failed (${response.status})`
                );


            error.status =
                response.status;


            throw error;
        }


        return data;
    }


    // ========================================================
    // LOAD MEMORIES
    // ========================================================

    async function loadMemories() {

        try {

            const data =
                await api(
                    "/api/shrekai/memories"
                );


            memories =
                Array.isArray(
                    data.memories
                )
                    ? data.memories
                    : [];


            console.log(
                "[ShrekAI] Loaded memories:",
                memories.length
            );


        } catch (error) {

            if (error.status === 401) {

                console.warn(
                    "[ShrekAI] User is not logged in."
                );

                memories = [];

                return;
            }


            console.error(
                "[ShrekAI] Failed to load memories:",
                error
            );


            memories = [];
        }
    }


    // ========================================================
    // BUILD SYSTEM PROMPT
    // ========================================================

    function buildSystemPrompt() {

        let memoryText =
            "No saved memories.";


        if (memories.length > 0) {

            memoryText =
                memories
                    .map(
                        memory =>
                            `- ${memory.memory}`
                    )
                    .join("\n");
        }


        return SYSTEM_PROMPT.replace(
            "{{MEMORIES}}",
            memoryText
        );
    }


    // ========================================================
    // LOAD CONVERSATION
    // ========================================================

    async function loadConversation(id) {

        try {

            const data =
                await api(
                    `/api/shrekai/history/${encodeURIComponent(id)}`
                );


            conversationId =
                data.conversation?.id ||
                id;


            const loadedMessages =
                Array.isArray(data.messages)
                    ? data.messages
                    : [];


            messages =
                loadedMessages
                    .filter(
                        message =>
                            [
                                "user",
                                "assistant"
                            ].includes(
                                message.role
                            )
                    )
                    .map(
                        message => ({
                            role:
                                message.role,

                            content:
                                message.content
                        })
                    );

            generationHistory = messages.slice();

            clearMessagesUI();


            for (
                const message
                of messages
            ) {

                addMessageToUI(
                    message.role,
                    message.content,
                    false
                );
            }


            console.log(
                "[ShrekAI] Conversation loaded:",
                conversationId
            );


        } catch (error) {

            console.error(
                "[ShrekAI] Failed to load conversation:",
                error
            );


            conversationId = null;

            messages = [];
            generationHistory = [];

            clearMessagesUI();
        }
    }


    // ========================================================
    // SAVE CONVERSATION
    // ========================================================

    async function saveConversation() {

        if (!messages.length) {
            return;
        }


        try {

            const data =
                await api(
                    "/api/shrekai",
                    {
                        method: "POST",

                        body: JSON.stringify({
                            conversationId,
                            messages
                        })
                    }
                );


            if (data.conversationId) {

                conversationId =
                    data.conversationId;
            }


            console.log(
                "[ShrekAI] Conversation saved:",
                conversationId
            );


        } catch (error) {

            console.error(
                "[ShrekAI] Failed to save conversation:",
                error
            );


            if (error.status === 401) {

                console.warn(
                    "[ShrekAI] Login required to save conversations."
                );
            }
        }
    }


    // ========================================================
    // GENERATE
    // ========================================================

    async function generateResponse(history = generationHistory) {

        const modelMessages = [
            {
                role: "system",
                content: buildSystemPrompt()
            },
            ...history
        ];

        const data = await api(
            "/api/shrekai/generate",
            {
                method: "POST",
                body: JSON.stringify({
                    messages: modelMessages,
                    model: selectedModel
                })
            }
        );

        return (
            typeof data.response === "string"
                ? data.response.trim()
                : ""
        );
    }

    // ========================================================
    // SEND MESSAGE
    // ========================================================

    async function sendMessage() {

        if (!modelReady) {
            setStatus(
                "ShrekAI is still loading...",
                "loading"
            );
            return;
        }

        const text = inputElement.value.trim();
        if (!text) return;

        // Show every submitted message immediately. Generation jobs are queued
        // locally in order, so users can keep sending while the GPU is busy.
        addMessageToUI("user", text, false);

        inputElement.value = "";
        updateCharacterCount();
        resizeInput();

        pendingGenerations += 1;
        updateComposerState();

        generationQueue = generationQueue.then(async () => {
            const queuedUser = { role: "user", content: text };
            messages.push(queuedUser);
            generationHistory.push(queuedUser);

            showThinking();
            setStatus(
                pendingGenerations > 1
                    ? `ShrekAI is working through ${pendingGenerations} messages...`
                    : "ShrekAI is thinking...",
                "loading"
            );

            try {
                const response = await generateResponse(generationHistory);
                if (!response) {
                    throw new Error("ShrekAI returned an empty response.");
                }

                addMessageToUI("assistant", response, true);
                generationHistory.push({
                    role: "assistant",
                    content: response
                });

                await saveConversation();
            } catch (error) {
                console.error("[ShrekAI] Generation failed:", error);
                addMessageToUI(
                    "assistant",
                    "ShrekAI ran into an error: " +
                    (error?.message || "Unknown error"),
                    false
                );
            } finally {
                removeThinking();
                pendingGenerations = Math.max(0, pendingGenerations - 1);
                updateComposerState();

                if (pendingGenerations === 0) {
                    setStatus("ShrekAI is online", "online");
                } else {
                    setStatus(
                        `ShrekAI has ${pendingGenerations} queued message(s)...`,
                        "loading"
                    );
                }

                if (modelReady) inputElement.focus();
            }
        });
    }


    // ========================================================
    // CLEAR CHAT
    // ========================================================

    async function clearChat() {

        if (pendingGenerations > 0) {
            return;
        }


        const oldConversationId =
            conversationId;


        conversationId = null;

        messages = [];
        generationHistory = [];


        clearMessagesUI();


        messagesElement.innerHTML = `
            <div
                id="shrekai-empty"
                class="shrekai-empty"
            >
                <div class="shrekai-empty-icon">
                    🤖
                </div>

                <h2>
                    Fresh chat.
                </h2>

                <p>
                    The slate is clean. What are we building?
                </p>
            </div>
        `;


        setStatus(
            modelReady
                ? "ShrekAI is online"
                : "Loading ShrekAI...",
            modelReady
                ? "online"
                : "loading"
        );


        if (oldConversationId) {

            try {

                await api(
                    `/api/shrekai/history/${encodeURIComponent(oldConversationId)}`,
                    {
                        method: "DELETE"
                    }
                );


                console.log(
                    "[ShrekAI] Conversation deleted."
                );


            } catch (error) {

                console.error(
                    "[ShrekAI] Failed to delete conversation:",
                    error
                );
            }
        }
    }


    // ========================================================
    // LOAD LATEST CONVERSATION
    // ========================================================

    async function loadLatestConversation() {

        try {

            const data =
                await api(
                    "/api/shrekai/history"
                );


            const conversations =
                Array.isArray(
                    data.conversations
                )
                    ? data.conversations
                    : [];


            if (
                conversations.length > 0
            ) {

                await loadConversation(
                    conversations[0].id
                );

            } else {

                console.log(
                    "[ShrekAI] No previous conversations."
                );
            }


        } catch (error) {

            if (error.status === 401) {

                console.warn(
                    "[ShrekAI] Not logged in; history disabled."
                );

                return;
            }


            console.error(
                "[ShrekAI] Failed to load history:",
                error
            );
        }
    }


    // ========================================================
    // MODEL LOADING
    // ========================================================

    function refreshModelOptions(status) {
        if (!modelSelector) return;
        const availableModels = Array.isArray(status?.models) ? status.models : [
            { id: "stable", label: "Model 0.1 (stable)", available: true },
            { id: "development", label: "Latest development (not published yet)", available: false }
        ];
        modelSelector.replaceChildren();
        for (const model of availableModels) {
            const option = document.createElement("option");
            option.value = model.id;
            option.disabled = !model.available;
            const step = Number(model.step || 0);
            option.textContent = model.id === "development" && model.available
                ? `${model.label} - step ${step.toLocaleString()}`
                : model.label;
            modelSelector.appendChild(option);
        }
        selectedModel = availableModels.some(item => item.id === preferredModel && item.available)
            ? preferredModel
            : "stable";
        modelSelector.value = selectedModel;
        modelSelector.disabled = false;
        const active = availableModels.find(item => item.id === selectedModel);
        if (modelNote && active) {
            modelNote.textContent = selectedModel === "development"
                ? `Latest development - step ${Number(active.step || 0).toLocaleString()} - updates as training publishes checkpoints`
                : "Hosted server inference - Stable checkpoint";
        }
    }

    async function refreshModelStatus() {
        try {
            const status = await api("/api/shrekai/status");
            if (status?.ready) refreshModelOptions(status);
        } catch (error) {
            console.warn("[ShrekAI] Could not refresh model versions:", error?.message || error);
        }
    }

    async function loadModel() {

        console.group("[ShrekAI] HOSTED MODEL CONNECTION");

        try {

            modelReady = false;
            updateComposerState();

            setStatus(
                "Connecting to hosted ShrekAI...",
                "loading"
            );

            const status = await api("/api/shrekai/status");

            if (!status || !status.ready) {
                throw new Error(
                    "The hosted ShrekBook AI Model 0.1 service is not configured yet."
                );
            }

            refreshModelOptions(status);

            modelReady = true;
            updateComposerState();

            setStatus(
                "ShrekBook AI Model 0.1 is online",
                "online"
            );

            console.log("[ShrekAI] Hosted inference endpoint is configured.");
            window.setInterval(refreshModelStatus, 60000);

            if (inputElement) {
                inputElement.focus();
            }

        } catch (error) {

            modelReady = false;
            updateComposerState();

            console.error(
                "[ShrekAI] HOSTED MODEL CONNECTION FAILED:",
                error
            );

            setStatus(
                "Hosted ShrekAI unavailable",
                "error"
            );

            removeEmptyState();

            if (messagesElement) {

                const wrapper = document.createElement("div");
                wrapper.className = "shrekai-message assistant";

                const bubble = document.createElement("div");
                bubble.className = "shrekai-message-bubble";
                bubble.textContent =
                    error?.message ||
                    "ShrekBook AI Model 0.1 is not available right now.";

                wrapper.appendChild(bubble);
                messagesElement.appendChild(wrapper);
            }

        } finally {

            console.groupEnd();
        }
    }

    // ========================================================
    // EVENT HANDLERS
    // ========================================================

    if (sendButton) {

        sendButton.addEventListener(
            "click",
            sendMessage
        );
    }


    if (clearButton) {

        clearButton.addEventListener(
            "click",
            clearChat
        );
    }
        if (modelSelector) {
            modelSelector.addEventListener("change", () => {
                selectedModel = modelSelector.value === "development" ? "development" : "stable";
                preferredModel = selectedModel;
                localStorage.setItem("shrekai-model", preferredModel);
                refreshModelStatus();
            });
        }



    if (inputElement) {

        inputElement.addEventListener(
            "input",
            () => {

                updateCharacterCount();

                resizeInput();
            }
        );


        inputElement.addEventListener(
            "keydown",
            event => {

                if (
                    event.key === "Enter" &&
                    !event.shiftKey
                ) {

                    event.preventDefault();

                    sendMessage();
                }
            }
        );
    }


    // ========================================================
    // STARTUP
    // ========================================================

    async function initialize() {

        console.log(
            "[ShrekAI] Initializing..."
        );


        updateCharacterCount();

        updateComposerState();


        /*
         * These are independent of the ONNX model.
         * If history/memories fail, the actual model can
         * still load and the chat composer can still work.
         */

        await Promise.allSettled([
            loadMemories(),
            loadLatestConversation()
        ]);


        await loadModel();


        if (modelReady) {

            console.log(
                "[ShrekAI] Ready."
            );
        }
    }


    initialize();

});