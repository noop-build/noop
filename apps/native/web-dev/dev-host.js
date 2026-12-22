// DEV HARNESS FOR VERIFICATION ONLY. NOT PRODUCT CODE.
// A NoopNativeHost (crates/noop_app/web/noop-native-host.d.ts) on top of serve.mjs's bridge
// to the local daemon. The sidebar derivation mirrors DaemonHost::load_sidebar.
export async function createDevHost(token) {
  // `&fixture=NAME`: answer from /fixture/NAME instead of the daemon ({ capabilities, responses
  // by method, sidebar, stream: { threadId, batches: [{ delayMs, events }] } }).
  const fixtureName = new URLSearchParams(location.search).get('fixture');
  const fixture = fixtureName ? await (await fetch(`/fixture/${fixtureName}`)).json() : null;
  if (fixture) window.__fixtureRequests = [];
  const request = fixture ? async (method, params) => {
    window.__fixtureRequests.push({ method, params });
    if (!(method in fixture.responses)) throw new Error(`no fixture answer for ${method}`);
    return structuredClone(fixture.responses[method]);
  } : async (method, params) => {
    const res = await fetch(`/rpc?t=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) });
    if (!res.ok) throw new Error(await res.text());
    const reply = await res.json();
    if (reply.error) throw new Error(reply.error);
    return reply.result;
  };
  const preview = (thread) => {
    for (const turn of [...(thread.turns?.data ?? [])].reverse()) {
      for (const item of [...(turn.items ?? [])].reverse()) {
        const text = item.type === 'agentMessage' ? item.text ?? '' : item.type === 'userMessage' ? (item.content ?? []).map((p) => p.text).filter((t) => typeof t === 'string').join('\n') : null;
        if (text === null || !text.trim() || text.trimStart().startsWith('<noop-session-instructions>')) continue;
        return [...text.replaceAll('```', ' ').replace(/[`*#>]/g, '').split(/\s+/).filter(Boolean).join(' ')].slice(0, 200).join('');
      }
    }
    return '';
  };
  // Page query: `theme=light|warm|dark|dim` passes a host theme; `caps=a,b` turns on optional
  // flags (e.g. `caps=teamPost`; `groupChat` is on unless `caps=-groupChat`).
  const query = new URLSearchParams(location.search);
  const extra = (query.get('caps') ?? '').split(',').filter(Boolean);
  const capabilities = { modelsList: true, threadGoal: true, harnessConfig: true, outputJson: true, groupChat: !extra.includes('-groupChat') };
  for (const flag of extra) if (!flag.startsWith('-')) capabilities[flag] = true;
  if (fixture) Object.assign(capabilities, fixture.capabilities ?? {});
  const theme = query.get('theme');
  if (theme) capabilities.appearance = true;
  return {
    capabilities,
    ...(theme ? { appearance: { theme } } : {}),
    request,
    watchThread(threadId, cursor, onBatch, onEnd) {
      if (fixture) {
        // Plays the fixture's batches for its stream thread; other threads get no events.
        let stopped = false;
        if (fixture.stream?.threadId === threadId) {
          (async () => {
            for (const batch of fixture.stream.batches) {
              await new Promise((r) => setTimeout(r, batch.delayMs));
              if (stopped) return;
              onBatch({ cursor: batch.cursor, events: batch.events });
            }
            window.__fixtureStreamDone = true;
          })();
        }
        return () => { stopped = true; };
      }
      const source = new EventSource(`/watch?t=${token}&threadId=${encodeURIComponent(threadId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      let done = false;
      const end = (reason) => { if (done) return; done = true; source.close(); onEnd(reason); };
      source.onmessage = (e) => { if (!done) onBatch(JSON.parse(e.data)); };
      source.addEventListener('end', (e) => end(e.data));
      source.onerror = () => end('connection error'); // no reconnect
      return () => { done = true; source.close(); };
    },
    async loadSidebar() {
      if (fixture) return structuredClone(fixture.sidebar);
      const state = await request('sidebar/get', {});
      const { bots, threadBots } = await request('bot/list', {});
      const { teams = [], parties = [], messages = [] } = await request('orchestration/snapshot', {});
      const ids = (await request('thread/list', {})).threads.map((t) => t.threadId);
      const threads = [];
      for (let i = 0; i < ids.length; i += 8) { // 8 in flight, as the daemon host
        threads.push(...(await Promise.all(ids.slice(i, i + 8).map((threadId) => request('thread/read', { threadId })))).map((r) => r.thread));
      }
      const botIds = new Set(bots.map((b) => b.botId));
      const members = new Set(parties.filter((p) => p.role === 'member').map((p) => p.threadId));
      const chats = [];
      for (const t of threads) {
        const botId = threadBots[t.threadId];
        if (t.status?.state === 'closed' || members.has(t.threadId) || state.archivedThreadIds?.[t.threadId] || !botIds.has(botId)) continue;
        const title = state.threadTitles?.[t.threadId] ?? (t.title?.trim() ? t.title : t.preview?.trim() ? t.preview : 'Chat');
        const viewed = state.lastViewedAt?.[t.threadId];
        const unread = viewed !== undefined && Date.parse(t.recencyAt) > (Date.parse(viewed) || 0);
        chats.push({ threadId: t.threadId, botId, title: title.split('\n')[0], preview: preview(t), activityAt: t.recencyAt ?? '', unread });
      }
      // Every open leader chat stays in `chats` so a team's Groups row finds its leader.
      for (const t of threads) {
        if (chats.some((c) => c.threadId === t.threadId) || !teams.some((team) => team.leaderThreadId === t.threadId) || t.status?.state === 'closed' || state.archivedThreadIds?.[t.threadId]) continue;
        chats.push({ threadId: t.threadId, botId: threadBots[t.threadId] ?? '', title: (t.title ?? 'Chat').split('\n')[0], preview: preview(t), activityAt: t.recencyAt ?? '', unread: false });
      }
      return { sections: state.sections ?? [], pinnedBotIds: state.pinnedBotIds ?? [], hiddenBotIds: state.hiddenBotIds ?? [], expandedBotIds: state.expandedBotIds ?? [],
        groupTitles: state.groupTitles ?? {}, bots: bots.filter((b) => !b.temporary), chats, teams, parties, teamMessages: messages };
    },
    switchToClassic() {
      window.__switchToClassicCalls = (window.__switchToClassicCalls ?? 0) + 1;
      console.log('noop dev host: switchToClassic()');
    },
  };
}
