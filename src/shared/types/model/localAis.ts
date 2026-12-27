/** An AI from Ollama's own library that can be loaded onto this computer. */
export interface LocalAiOffer {
  /** Its name in Ollama. */
  model: string;
  /** What people call it. */
  name: string;
  /** What is still to load of it, as far as FLUJO knows. */
  downloadBytes: number;
  /** What it takes while it answers with the whole context in mind. */
  memoryBytes: number;
  /** It fits into the graphics card or shares fast memory with it. */
  isQuick: boolean;
}

/** How far the loading of one AI is. The size grows while Ollama finds out what belongs to it. */
export interface LocalAiLoading {
  model: string;
  loadedBytes: number;
  totalBytes: number;
}

export interface LocalAiCapability {
  ollamaReachable: boolean;
  ollamaUrl: string;
  /** Ollama runs on the computer FLUJO runs on, so what fits there is known. */
  isOllamaHere: boolean;
  totalRamBytes: number;
  freeDiskBytes: number | null;
  /** What runs in Ollama, also what holds too little. */
  installedModels: string[];
  /** Installed and able to hold the whole context FLUJO works with, the newest first. */
  wholeContext: string[];
  /** Offered by Ollama and answered somewhere else, by `host`. */
  passedOn: { name: string; host: string }[];
  /** The ones that fit this computer, the best first. */
  offers: LocalAiOffer[];
  /** The least memory a computer needs for one of them. */
  leastRamBytes: number;
  loading: LocalAiLoading[];
}
