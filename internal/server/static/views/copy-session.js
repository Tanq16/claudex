views.copySession = (() => {
    const conversationOf = (messages) => {
        const start = messages.findLastIndex((m) => m?.type === 'conversation_reset') + 1;
        const all = [];
        for (const m of messages.slice(start)) {
            if (!m) continue;
            const p = views.chat.promptText(m);
            if (p) {
                all.push({ role: 'user', text: p, slash: p.startsWith('/') });
                continue;
            }
            if (m.type !== 'assistant' || m.parent_tool_use_id || m.message?.model === '<synthetic>') continue;
            const text = (m.message?.content || []).filter((b) => b.type === 'text' && b.text?.trim()).map((b) => b.text).join('\n\n');
            if (text) all.push({ role: 'agent', text });
        }
        const out = [];
        for (const e of all.filter((x, i) => !x.slash || all[i + 1]?.role === 'agent')) {
            const last = out.at(-1);
            if (e.role === 'agent' && last?.role === 'agent') last.text += `\n\n${e.text}`;
            else out.push(e);
        }
        return out;
    };

    const copy = async (name, tags) => {
        let messages = views.chat.heldMessages(name);
        if (!messages) {
            try {
                messages = (await api.history(name)).messages || [];
            } catch (err) {
                return ui.toast(`Copy failed: ${err.message}`, { kind: 'error' });
            }
        }
        const items = conversationOf(messages);
        if (!items.length) return ui.toast('The conversation is empty', { icon: 'message-square-dashed' });
        await ui.copy(items.map((x) => (tags ? `[${x.role}]\n${x.text}` : x.text)).join('\n\n'));
        ui.toast('Copied to clipboard', { kind: 'success', icon: 'clipboard-check', timeout: 1800 });
    };

    return { copy };
})();
