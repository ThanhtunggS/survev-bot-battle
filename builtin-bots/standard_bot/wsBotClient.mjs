// Standalone WsBotClient for Built-in Standard Bot (based on survev_freefireaim_extension @ b207a6c)
import { createWsBotClientClass } from "./runtime/createWsBotClient.mjs";
import { ExtensionBrainBridge } from "./ai/extensionBridge.mjs";

export const WsBotClient = createWsBotClientClass(ExtensionBrainBridge);
