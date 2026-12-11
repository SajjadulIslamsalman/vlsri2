// The voice agent (Gemini Live) as the terminal sees it. SRI's AgentController is framework-free and
// lives above every panel, so a conversation keeps going while you open News or the chart; this file
// only bridges it to a store, and keeps the agent's "selected asset" in step with the shared asset.
import { getAgent, NO_KEY, type AgentController, type AgentView } from '../../agent/controller.ts';
import type { AgentState } from '../../agent/liveSession.ts';
import { writeStore } from '../../utils/safeStorage.ts';
import { createStore } from '../store.ts';
import { asset } from './market.ts';

export { NO_KEY };
export const agent: AgentController = getAgent();
export const voice = createStore<AgentView>(agent.getSnapshot());
export const isLive = (s: AgentState): boolean => s !== 'off' && s !== 'error';

let started = false;
export function startVoice(): void {
    if (started) return;
    started = true;
    agent.subscribe(() => voice.set(agent.getSnapshot())); // also binds the agent's own window/visibility listeners
    // the agent's tools read the asset from storage (it is what the original app persisted): write the chart's asset there
    writeStore('ultima_selected_asset', asset.get());
    asset.subscribe((a) => { writeStore('ultima_selected_asset', a); });
}
