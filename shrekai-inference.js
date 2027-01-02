function getConfig() {
    const token = (process.env.SHREKAI_WORKER_TOKEN || "").trim();
    const rawUrl = (process.env.SHREKAI_WORKER_URL || "").trim();
    const hfToken = (process.env.SHREKAI_HF_TOKEN || "").trim();

    if (!token || !rawUrl) return null;

    try {
        const parsed = new URL(rawUrl);
        const localHost = ["127.0.0.1", "localhost"].includes(parsed.hostname);
        const isHuggingFaceSpace = parsed.hostname.endsWith(".hf.space");

        if (!(parsed.protocol === "https:" || (parsed.protocol === "http:" && localHost))) {
            return null;
        }
        if (isHuggingFaceSpace && !hfToken) return null;

        return {
            token,
            hfToken,
            isHuggingFaceSpace,
            workerUrl: parsed.origin.replace(/\/$/, "")
        };
    } catch {
        return null;
    }
}

async function getShrekAIInferenceStatus() {
    const config = getConfig();
    if (!config) {
        return {
            ready: false,
            model: "ShrekBook AI Model 0.1",
            models: [
                { id: "stable", label: "Model 0.1 (stable)", available: false },
                { id: "development", label: "Latest development", available: false }
            ]
        };
    }

    const headers = {
        "X-ShrekAI-Token": config.token,
        Authorization: `Bearer ${config.isHuggingFaceSpace ? config.hfToken : config.token}`
    };

    try {
        const response = await fetch(`${config.workerUrl}/models`, { headers });
        if (response.ok) {
            const data = await response.json();
            return {
                ...data,
                ready: Boolean(data.ready),
                model: "ShrekBook AI Model 0.1",
                inference: config.isHuggingFaceSpace ? "huggingface-cpu-space" : "self-hosted-worker"
            };
        }
    } catch {
        // Older workers may not expose /models yet. Fall back to /health.
    }

    try {
        const response = await fetch(`${config.workerUrl}/health`, { headers });
        if (!response.ok) throw new Error("Worker health check failed.");
        return {
            ready: true,
            model: "ShrekBook AI Model 0.1",
            inference: config.isHuggingFaceSpace ? "huggingface-cpu-space" : "self-hosted-worker",
            default: "stable",
            models: [
                { id: "stable", label: "Model 0.1 (stable)", available: true },
                { id: "development", label: "Latest development (not published yet)", available: false }
            ]
        };
    } catch {
        return {
            ready: false,
            model: "ShrekBook AI Model 0.1",
            models: [
                { id: "stable", label: "Model 0.1 (stable)", available: false },
                { id: "development", label: "Latest development", available: false }
            ]
        };
    }
}

function buildPromptPayload(messages) {
    const clean = messages
        .filter(message =>
            message &&
            typeof message.role === "string" &&
            typeof message.content === "string" &&
            ["system", "user", "assistant"].includes(message.role)
        )
        .map(message => ({ role: message.role, content: message.content }));

    if (!clean.some(message => message.role === "user")) {
        throw new Error("At least one user message is required.");
    }

    const system = clean.find(message => message.role === "system")?.content || "";
    const conversation = clean.filter(message =>
        message.role === "user" || message.role === "assistant"
    );
    return JSON.stringify({ system, messages: conversation });
}

async function handleShrekAIGenerate(req, res) {
    const config = getConfig();

    if (!config) {
        return res.status(503).json({
            error: "The ShrekAI cloud inference service is not connected yet."
        });
    }

    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
            error: "A valid conversation message list is required."
        });
    }

    const selectedModel = req.body?.model === "development" ? "development" : "stable";

    let prompt;
    try {
        prompt = buildPromptPayload(messages);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    const headers = {
        "Content-Type": "application/json",
        "X-ShrekAI-Token": config.token,
        Authorization: `Bearer ${config.isHuggingFaceSpace ? config.hfToken : config.token}`
    };

    try {
        const response = await fetch(`${config.workerUrl}/generate`, {
            method: "POST",
            headers,
            body: JSON.stringify({ prompt, model: selectedModel })
        });

        let payload;
        try {
            payload = await response.json();
        } catch {
            throw new Error(`Worker returned invalid JSON (HTTP ${response.status}).`);
        }

        if (!response.ok) {
            throw new Error(payload?.detail || payload?.error ||
                `Worker request failed (HTTP ${response.status}).`);
        }
        if (typeof payload.response !== "string") {
            throw new Error("Worker returned no response text.");
        }

        return res.json({
            response: payload.response,
            model: payload.model || "ShrekBook AI Model 0.1",
            model_variant: payload.model_variant || selectedModel,
            training_step: payload.training_step || 0
        });
    } catch (error) {
        console.error("[ShrekAI Worker] Inference request failed:", error?.message || error);
        return res.status(502).json({
            error: error?.message?.includes("No development checkpoint")
                ? "The latest development checkpoint has not been published yet."
                : "The ShrekAI cloud worker could not complete the request. It may be starting or temporarily unavailable."
        });
    }
}

module.exports = {
    getShrekAIInferenceStatus,
    handleShrekAIGenerate,
    buildPromptPayload
};
